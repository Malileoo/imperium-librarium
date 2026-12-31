"""Canlı siteyi (gh-pages dalı) panel/static + web dosyalarından üretip yükler."""
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def build(out):
    static = ROOT / "panel" / "static"
    for name in ("style.css", "app.js", "cinzel.ttf", "OFL.txt"):
        shutil.copy(static / name, out / name)
    html = (static / "index.html").read_text("utf-8")
    tag = '<script src="app.js"></script>'
    assert tag in html
    html = html.replace(tag, '<script src="db.js"></script>\n<script src="web.js"></script>')
    (out / "index.html").write_text(html, "utf-8")
    for name in ("sw.js", "db.js", "web.js"):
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
        git("push", "-q", "-f", git("remote", "get-url", "origin"), "gh-pages", cwd=out)


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--build":
        build(Path(sys.argv[2]))
    else:
        publish()
