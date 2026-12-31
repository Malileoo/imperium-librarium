"""Canlı siteyi (gh-pages dalı) panel/static + web dosyalarından üretip yükler.

Siteye kitap girmez. Kitaplarım/books.json (yazar bilgileri) her yayında yenilenir;
kitaplarla birlikte private depoya gönderilir.
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BOOKS = ROOT / "Kitaplarım"
# Site ayrı, herkese açık bir depodan yayınlanır; kitaplar ve kaynak kod private depoda (origin) kalır
SITE = "https://github.com/Malileoo/imperium-librarium.git"
MB = 1_000_000


def write_catalog():
    """Dosya adında yazarı olmayan kitapların yazarını EPUB'dan okuyup books.json'a yazar."""
    sys.path.insert(0, str(ROOT / "panel"))
    from server import describe

    files = sorted(BOOKS.rglob("*.epub"))
    if not files:
        return print("Kitaplarım/ boş; katalog yazılmadı.")
    authors, total = {}, 0
    for path in files:
        size = path.stat().st_size
        total += size
        rel = path.relative_to(ROOT).as_posix()
        if size > 100 * MB:
            print(f"UYARI: GitHub 100 MB üstü dosyayı kabul etmez: {rel}")
        elif size > 50 * MB:
            print(f"Uyarı: 50 MB üstü dosya: {rel}")
        author = describe(path)["author"]
        if author:
            authors[rel] = author
    (BOOKS / "books.json").write_text(json.dumps(authors, ensure_ascii=False, indent=0), "utf-8")
    print(f"{len(files)} kitap, {total / MB:.0f} MB; {len(authors)} yazar kaydı: Kitaplarım/books.json")
    if total > 5000 * MB:
        print("Uyarı: GitHub depoların 5 GB altında kalmasını öneriyor.")


def build(out):
    static = ROOT / "panel" / "static"
    for name in ("style.css", "app.js", "cinzel.ttf", "OFL.txt"):
        shutil.copy(static / name, out / name)
    html = (static / "index.html").read_text("utf-8")
    tag = '<script src="app.js"></script>'
    assert tag in html
    html = html.replace(tag, '<script src="db.js"></script>\n<script src="depo.js"></script>\n<script src="web.js"></script>')
    (out / "index.html").write_text(html, "utf-8")
    for name in ("sw.js", "db.js", "depo.js", "web.js"):
        shutil.copy(ROOT / "web" / name, out / name)
    (out / ".nojekyll").write_text("")


def git(*args, cwd=ROOT):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def publish():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        out = Path(tmp)
        build(out)
        git("init", "-q", "-b", "gh-pages", cwd=out)
        for key in ("user.name", "user.email"):
            git("config", key, git("config", key), cwd=out)
        git("add", "-A", cwd=out)
        git("commit", "-q", "-m", "Canlı site", cwd=out)
        git("push", "-q", "-f", SITE, "gh-pages", cwd=out)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    write_catalog()
    if len(sys.argv) > 2 and sys.argv[1] == "--build":
        build(Path(sys.argv[2]))
    else:
        publish()
