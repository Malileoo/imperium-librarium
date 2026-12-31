"""GitHub Pages sitesi ve EPUB kapaklarını üretir; EPUB kitaplarını yayınlamaz."""
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import zipfile
import mimetypes
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
BOOKS = ROOT / "Kitaplarım"
SITE = "https://github.com/Malileoo/imperium-librarium.git"


def book_id(path):
    return hashlib.sha1(path.encode("utf-8")).digest()[:8].hex()


def extract_cover(epub_path):
    sys.path.insert(0, str(ROOT / "panel"))
    from server import read_package, find_cover

    with zipfile.ZipFile(epub_path) as z:
        opf, manifest = read_package(z)
        cover = find_cover(opf, manifest)
        if not cover:
            return None, None
        data = z.read(cover)
        media_type = next(
            (m for p, m, _ in manifest.values() if p == cover), ""
        )
        ext = PurePosixPath(cover).suffix.lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
            ext = mimetypes.guess_extension(media_type) or ".jpg"
        return data, ext


def write_catalog():
    sys.path.insert(0, str(ROOT / "panel"))
    from server import describe

    files = sorted(BOOKS.rglob("*.epub"))
    if not files:
        raise RuntimeError("Kitaplarım içinde EPUB bulunamadı.")

    authors = {}
    for path in files:
        rel = path.relative_to(ROOT).as_posix()
        author = describe(path)["author"]
        if author:
            authors[rel] = author

    (BOOKS / "books.json").write_text(
        json.dumps(authors, ensure_ascii=False), "utf-8"
    )
    print(f"{len(files)} kitap tarandı; {len(authors)} yazar kaydı.")


def extract_covers(out):
    cover_dir = out / "covers"
    cover_dir.mkdir(parents=True, exist_ok=True)
    index = {}
    files = sorted(BOOKS.rglob("*.epub"))

    for number, path in enumerate(files, 1):
        rel = path.relative_to(ROOT).as_posix()
        try:
            data, ext = extract_cover(path)
            if data:
                name = book_id(rel) + ext
                (cover_dir / name).write_bytes(data)
                index[book_id(rel)] = "covers/" + name
        except Exception as exc:
            print(f"Kapak atlandı: {path.name}: {exc}")

        if number % 50 == 0:
            print(f"Kapaklar: {number}/{len(files)}")

    (cover_dir / "index.json").write_text(
        json.dumps(index, ensure_ascii=False), "utf-8"
    )
    print(f"Toplam {len(index)} kapak çıkarıldı.")


def build(out):
    out.mkdir(parents=True, exist_ok=True)
    static = ROOT / "panel" / "static"

    for name in ("style.css", "app.js", "cinzel.ttf", "OFL.txt"):
        shutil.copy(static / name, out / name)

    html = (static / "index.html").read_text("utf-8")
    tag = '<script src="app.js"></script>'
    if tag not in html:
        raise RuntimeError("index.html içinde app.js etiketi bulunamadı.")

    html = html.replace(
        tag,
        '<script src="db.js"></script>\n'
        '<script src="depo.js"></script>\n'
        '<script src="web.js"></script>'
    )
    (out / "index.html").write_text(html, "utf-8")

    for name in ("sw.js", "db.js", "depo.js", "web.js"):
        shutil.copy(ROOT / "web" / name, out / name)

    extract_covers(out)
    (out / ".nojekyll").write_text("")


def git(*args, cwd=ROOT):
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True,
        capture_output=True, text=True
    ).stdout.strip()


def publish():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        out = Path(tmp)
        build(out)
        git("init", "-q", "-b", "gh-pages", cwd=out)

        for key in ("user.name", "user.email"):
            value = git("config", key)
            if value:
                git("config", key, value, cwd=out)

        git("add", "-A", cwd=out)
        git("commit", "-q", "-m", "Kapaklar ve canlı site", cwd=out)
        git("push", "-q", "-f", SITE, "gh-pages", cwd=out)
        print("GitHub Pages yayınlandı.")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    write_catalog()
    if len(sys.argv) > 2 and sys.argv[1] == "--build":
        build(Path(sys.argv[2]))
    else:
        publish()