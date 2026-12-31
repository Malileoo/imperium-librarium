"""Yerel EPUB okuma paneli. Yalnızca Python standart kütüphanesi kullanır."""
import hashlib
import hmac
import ipaddress
import json
import mimetypes
import os
import posixpath
import re
import secrets
import socket
import sys
import threading
import urllib.request
import webbrowser
import zipfile
import xml.etree.ElementTree as ET
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

PANEL = Path(__file__).resolve().parent
ROOT = PANEL.parent
STATIC = PANEL / "static"
DATA = Path(os.environ.get("PANEL_DATA") or PANEL / "veri")
STATE_FILE = DATA / "durum.json"
JOURNAL_FILE = DATA / "defter.json"  # alıntılar ve günlük sayfa sayıları
CACHE_FILE = DATA / "kutuphane.json"
PORT = int(os.environ.get("PANEL_PORT", "8830"))

NS = {
    "c": "urn:oasis:names:tc:opendocument:xmlns:container",
    "o": "http://www.idpf.org/2007/opf",
    "d": "http://purl.org/dc/elements/1.1/",
    "n": "http://www.daisy.org/z3986/2005/ncx/",
}

BOOKS = {}  # id -> kayıt
LAN = "--telefon" in sys.argv  # ev ağındaki cihazlara aç (anahtarlı bağlantıyla)
KEY_FILE = DATA / "anahtar.txt"
state_lock = threading.Lock()

# POST adresleri ve kabul edilen en büyük gövde (bayt)
POST_LIMITS = {"/api/state": 10_000, "/api/journal": 10_000, "/api/import": 5_000_000}
# Kayıtlara yalnızca bu alanlar, bu sınırlar içinde yazılır
PATCH_NUMBERS = {"opened": (int, 2**53), "finished": (int, 2**53), "chapter": (int, 99_999),
                 "percent": (int, 100), "ratio": (float, 1)}
QUOTE_TEXTS = {"id": 40, "text": 1500, "book": 16, "title": 300, "author": 300, "file": 600, "label": 300}
QUOTE_NUMBERS = {"chapter": 99_999, "offset": 2**31, "length": 9_999, "created": 2**53}
MAX_QUOTES = 5000
MAX_DAY_PAGES = 9999


def clean(name):
    """'03 - The Traitor_s Hand' -> "The Traitor's Hand" (baştaki sıra numarası atılır)."""
    name = re.sub(r"^\d+(\.\d+)?\s*-\s*", "", name)
    return name.replace("_s ", "'s ").replace("_", "'")


def resolve(base, href):
    return posixpath.normpath(posixpath.join(posixpath.dirname(base), unquote(href)))


def read_package(z):
    container = ET.fromstring(z.read("META-INF/container.xml"))
    opf_path = container.find(".//c:rootfile", NS).get("full-path")
    opf = ET.fromstring(z.read(opf_path))
    manifest = {
        i.get("id"): (resolve(opf_path, i.get("href")), i.get("media-type", ""), i.get("properties", ""))
        for i in opf.findall("o:manifest/o:item", NS)
    }
    return opf, manifest


def find_cover(opf, manifest):
    for _, (path, mtype, props) in manifest.items():
        if "cover-image" in props:
            return path
    for meta in opf.findall("o:metadata/o:meta", NS):
        if meta.get("name") == "cover":
            item = manifest.get(meta.get("content"))
            if item and item[1].startswith("image/"):
                return item[0]
    for key, (path, mtype, _) in manifest.items():
        if mtype.startswith("image/") and "cover" in (key + path).lower():
            return path
    return None


def describe(path):
    rel = path.relative_to(ROOT)
    parts = rel.parts
    # parts[0] ana koleksiyon klasörü, parts[1] evren, aradakiler seri
    folders = parts[1:-1] if len(parts) > 2 else parts[:-1]
    stem = path.stem
    title = clean(stem)
    author = ""
    if " - " in title:
        title, author = title.rsplit(" - ", 1)
    cover = None
    try:
        with zipfile.ZipFile(path) as z:
            opf, manifest = read_package(z)
            cover = find_cover(opf, manifest)
            meta_author = opf.findtext("o:metadata/d:creator", "", NS)
            author = author or (meta_author or "").strip()
    except Exception as err:  # bozuk dosya listede kalsın, sorunu bildir
        print(f"Uyarı: {rel} okunamadı: {err}")
    number = re.match(r"^(\d+(\.\d+)?)\s*-", stem)
    return {
        "title": title,
        "author": author,
        "universe": clean(folders[0]) if folders else "Diğer",
        "series": " › ".join(clean(f) for f in folders[1:]),
        "number": number.group(1) if number else "",
        "cover": cover,
        "file": rel.as_posix(),
    }


def scan():
    DATA.mkdir(exist_ok=True)
    try:
        cache = json.loads(CACHE_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        cache = {}
    files = sorted((p for p in ROOT.rglob("*.epub") if PANEL not in p.parents),
                   key=lambda p: p.relative_to(ROOT).as_posix().lower())
    fresh = {}
    for i, path in enumerate(files, 1):
        rel = path.relative_to(ROOT).as_posix()
        stamp = f"{path.stat().st_size}-{int(path.stat().st_mtime)}"
        entry = cache.get(rel)
        if not entry or entry["stamp"] != stamp:
            entry = {"stamp": stamp, "info": describe(path)}
        fresh[rel] = entry
        book_id = hashlib.sha1(rel.encode("utf-8")).hexdigest()[:16]
        BOOKS[book_id] = dict(entry["info"], id=book_id)
        if i % 100 == 0:
            print(f"  {i}/{len(files)} kitap tarandı")
    CACHE_FILE.write_text(json.dumps(fresh, ensure_ascii=False), "utf-8")


def book_detail(book_id):
    """Okuma sırası (spine) ve içindekiler."""
    with zipfile.ZipFile(ROOT / BOOKS[book_id]["file"]) as z:
        opf, manifest = read_package(z)
        spine_el = opf.find("o:spine", NS)
        spine = [manifest[r.get("idref")][0] for r in spine_el.findall("o:itemref", NS)
                 if r.get("idref") in manifest]
        sizes = [z.getinfo(p).file_size if p in z.NameToInfo else 0 for p in spine]
        toc = []
        ncx = manifest.get(spine_el.get("toc"))
        if ncx:
            def walk(node, depth):
                for point in node.findall("n:navPoint", NS):
                    label = point.findtext("n:navLabel/n:text", "", NS).strip()
                    src = point.find("n:content", NS).get("src", "")
                    href, _, anchor = src.partition("#")
                    toc.append({"label": label, "path": resolve(ncx[0], href),
                                "anchor": unquote(anchor), "depth": depth})
                    walk(point, depth + 1)
            nav_map = ET.fromstring(z.read(ncx[0])).find("n:navMap", NS)
            if nav_map is not None:
                walk(nav_map, 0)
    return {"spine": spine, "sizes": sizes, "toc": toc}


def load_json(path):
    try:
        return json.loads(path.read_text("utf-8"))
    except FileNotFoundError:
        return {}


def write_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), "utf-8")
    os.replace(tmp, path)


def bounded(value, high, kind=int):
    value = kind(value)
    if value != value:  # NaN tarayıcıda okunamayan JSON üretir
        raise ValueError("sayı değil")
    return min(max(value, 0), high)


def clean_patch(patch):
    out = {k: bounded(patch[k], high, kind) for k, (kind, high) in PATCH_NUMBERS.items() if k in patch}
    out.update({k: bool(patch[k]) for k in ("fav", "done") if k in patch})
    return out


def clean_quote(quote):
    out = {k: str(quote.get(k) or "")[:size] for k, size in QUOTE_TEXTS.items()}
    out.update({k: bounded(quote.get(k) or 0, high) for k, high in QUOTE_NUMBERS.items()})
    if not out["id"] or not out["text"].strip():
        raise ValueError("boş alıntı")
    return out


def clean_day(day):
    if not re.fullmatch(r"\d{4}-\d\d-\d\d", day, re.ASCII):
        raise ValueError("gün")
    return date.fromisoformat(day).isoformat()


def save_state(patches):
    patches = {book_id: clean_patch(patch) for book_id, patch in patches.items()}
    with state_lock:
        state = load_json(STATE_FILE)
        for book_id, patch in patches.items():
            state.setdefault(book_id, {}).update(patch)
        write_json(STATE_FILE, state)


def load_journal():
    return {"days": {}, "quotes": [], **load_json(JOURNAL_FILE)}


def add_quotes(journal, quotes):
    known = {q["id"] for q in journal["quotes"]}
    for quote in quotes:
        if quote["id"] not in known and len(journal["quotes"]) < MAX_QUOTES:
            known.add(quote["id"])
            journal["quotes"].append(quote)


def save_journal(data):
    """Tek değişiklik: {day, pages} sayfa ekler, {quote} alıntı ekler, {remove} alıntı siler."""
    if "quote" in data:
        quote = clean_quote(data["quote"])
    elif "remove" not in data:
        day, pages = clean_day(data["day"]), bounded(data["pages"], 10)
    with state_lock:
        journal = load_journal()
        if "quote" in data:
            add_quotes(journal, [quote])
        elif "remove" in data:
            journal["quotes"] = [q for q in journal["quotes"] if q["id"] != data["remove"]]
        else:
            journal["days"][day] = min(journal["days"].get(day, 0) + pages, MAX_DAY_PAGES)
        write_json(JOURNAL_FILE, journal)


def import_backup(data):
    """Yedeği var olan kayıtlarla birleştirir; aynı dosyayı iki kez yüklemek bir şeyi değiştirmez."""
    days = {clean_day(d): bounded(n, MAX_DAY_PAGES) for d, n in data["days"].items()}
    quotes = [clean_quote(q) for q in data["quotes"]]
    save_state({book_id: patch for book_id, patch in data["state"].items() if book_id in BOOKS})
    with state_lock:
        journal = load_journal()
        for day, pages in days.items():
            journal["days"][day] = max(journal["days"].get(day, 0), pages)
        add_quotes(journal, quotes)
        write_json(JOURNAL_FILE, journal)


def access_key():
    """Telefon bağlantısındaki gizli anahtar. Dosyayı silmek eski bağlantıları geçersiz kılar."""
    try:
        return KEY_FILE.read_text("ascii").strip() or new_key()
    except FileNotFoundError:
        return new_key()


def new_key():
    DATA.mkdir(exist_ok=True)
    key = secrets.token_urlsafe(16)
    KEY_FILE.write_text(key, "ascii")
    return key


def lan_address():
    """Yerel ağdaki IP adresi (paket gönderilmez, yalnızca yönlendirme tablosuna bakılır)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.168.255.255", 9))
            return s.getsockname()[0]
        except OSError:
            return None


def phone_url():
    ip = lan_address() if LAN else None
    return f"http://{ip}:{PORT}/?k={access_key()}" if ip else None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def local_request(self):
        # Başka sitelerin panele istek atmasını engeller (DNS rebinding / CSRF)
        hosts = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
        if LAN:  # yalnızca bağlantının geldiği IP adresi; alan adıyla erişilemez
            hosts.add(f"{self.connection.getsockname()[0]}:{PORT}")
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (not origin or urlsplit(origin).netloc in hosts)

    def is_local_machine(self):
        ip = ipaddress.ip_address(self.client_address[0])
        return ip.is_loopback or str(ip) == self.connection.getsockname()[0]

    def has_key(self, value):
        return hmac.compare_digest(value.encode("utf-8"), access_key().encode("ascii"))

    def authorized(self):
        """Bu bilgisayar serbest; diğer cihazlar anahtar çerezi ister."""
        if self.is_local_machine():
            return True
        if not ipaddress.ip_address(self.client_address[0]).is_private:
            return False
        cookies = dict(c.strip().partition("=")[::2] for c in self.headers.get("Cookie", "").split(";"))
        return self.has_key(cookies.get("panel_key", ""))

    def send(self, body, ctype, status=200, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data):
        self.send(json.dumps(data, ensure_ascii=False).encode("utf-8"),
                  "application/json; charset=utf-8", extra={"Cache-Control": "no-store"})

    def do_GET(self):
        if not self.local_request():
            return self.send_error(403)
        url = urlsplit(self.path)
        path = unquote(url.path)
        key = parse_qs(url.query).get("k", [""])[0]
        if path == "/" and key and self.has_key(key):
            return self.send(b"", "text/plain", status=303, extra={
                "Location": "/",
                "Set-Cookie": f"panel_key={key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax",
            })
        if not self.authorized():
            return self.send("Erişim için bilgisayardaki telefon bağlantısını kullan.".encode("utf-8"),
                             "text/plain; charset=utf-8", status=403)
        try:
            if path == "/api/phone":
                return self.send_json({"url": phone_url() if self.is_local_machine() else None})
            if path == "/api/library":
                return self.send_json(list(BOOKS.values()))
            if path == "/api/state":
                return self.send_json(load_json(STATE_FILE))
            if path == "/api/journal":
                return self.send_json(load_journal())
            parts = path.lstrip("/").split("/", 2)
            if parts[:2] == ["api", "book"]:
                return self.send_json(book_detail(parts[2]))
            if parts[0] == "cover":
                book = BOOKS[parts[1]]
                return self.send_entry(book, book["cover"])
            if parts[0] == "book":
                return self.send_entry(BOOKS[parts[1]], parts[2])
            name = path.lstrip("/") or "index.html"
            if name in ("index.html", "app.js", "style.css", "cinzel.ttf"):
                ctype = "font/ttf" if name.endswith(".ttf") else mimetypes.guess_type(name)[0] or "text/javascript"
                return self.send((STATIC / name).read_bytes(), f"{ctype}; charset=utf-8",
                                 extra={"Cache-Control": "no-cache"})
            self.send_error(404)
        except (KeyError, IndexError):
            self.send_error(404)
        except ConnectionError:
            pass

    def send_entry(self, book, name):
        if not name:
            return self.send_error(404)
        with zipfile.ZipFile(ROOT / book["file"]) as z:
            body = z.read(name)
        lower = name.lower()
        if lower.endswith((".xhtml", ".html", ".htm", ".xml")):
            ctype = "application/xhtml+xml" if not lower.endswith((".html", ".htm")) else "text/html"
        else:
            ctype = mimetypes.guess_type(lower)[0] or "application/octet-stream"
        self.send(body, ctype, extra={
            # Kitap içeriğinde betik çalışmaz, dışarıya istek gitmez
            "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; "
                                       "style-src 'self' 'unsafe-inline'; font-src 'self'; sandbox allow-same-origin",
            "Cache-Control": "max-age=3600",
        })

    def do_POST(self):
        if not self.local_request() or not self.authorized() or self.headers.get("Content-Type") != "application/json":
            return self.send_error(403)
        limit = POST_LIMITS.get(self.path)
        if not limit:
            return self.send_error(404)
        try:
            length = int(self.headers["Content-Length"])
            if not 0 <= length <= limit:
                return self.send_error(413)
            data = json.loads(self.rfile.read(length))
            if self.path == "/api/state":
                book_id = data.pop("id")
                if book_id not in BOOKS:
                    return self.send_error(404)
                save_state({book_id: data})
            elif self.path == "/api/journal":
                save_journal(data)
            else:
                import_backup(data)
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
            return self.send_error(400)
        self.send_json({"ok": True})


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # Windows'ta ikinci kopyanın aynı portu kapmasını önler


def main():
    # Windows konsolunun kod sayfası Türkçe karakterleri yazamayabilir
    if sys.stdout:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    url = f"http://127.0.0.1:{PORT}/"
    try:
        server = Server(("0.0.0.0" if LAN else "127.0.0.1", PORT), Handler)
    except OSError:
        try:
            with urllib.request.urlopen(url, timeout=3) as res:
                ours = "<title>Imperium Librarium</title>" in res.read().decode("utf-8", "replace")
        except OSError:
            ours = False
        if not ours:
            sys.exit(f"{PORT} portunu başka bir program kullanıyor; okuma paneli açılamadı.")
        print(f"Panel zaten açık: {url}")
        if "--no-browser" not in sys.argv:
            webbrowser.open(url)
        return
    print("Kütüphane taranıyor (ilk açılışta biraz sürer)...")
    scan()
    print(f"{len(BOOKS)} kitap hazır: {url}\nKapatmak için bu pencereyi kapat.")
    if phone_url():
        print(f"\nTelefondan (aynı Wi-Fi): {phone_url()}")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
