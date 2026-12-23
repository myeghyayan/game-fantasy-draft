"""Commissioner's app. Runs only on this computer: python3 server.py"""
import argparse
import datetime
import json
import os
import subprocess
import threading
import urllib.error
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import update_scores as us

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "site"
ENV = ROOT / ".env"
LOCK = threading.Lock()
SLOW = threading.Lock()  # score lookups and publishing take a while, and must not block saving
args = None


def api_key():
    if os.environ.get("RAWG_API_KEY"):
        return os.environ["RAWG_API_KEY"].strip()
    if ENV.exists():
        for line in ENV.read_text().splitlines():
            if line.startswith("RAWG_API_KEY="):
                return line.split("=", 1)[1].strip()
    return ""


def git(*cmd):
    r = subprocess.run(["git", *cmd], cwd=ROOT, capture_output=True, text=True, timeout=90)
    if r.returncode:
        raise RuntimeError((r.stderr or r.stdout).strip()[-400:])
    return r.stdout.strip()


def can_publish():
    if args.data != SITE / "data" or not (ROOT / ".git").exists():
        return False
    try:
        return bool(git("remote", "get-url", "origin"))
    except (RuntimeError, OSError):
        return False


def publish():
    git("add", "site/data/league.json")
    if git("diff", "--cached", "--name-only"):
        git("commit", "-m", "Update league")
    # The daily GitHub job owns scores.json, so take its copy.
    git("checkout", "--", "site/data/scores.json")
    git("pull", "--rebase", "--autostash", "origin", "main")
    git("push", "origin", "HEAD:main")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(SITE), **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def reply(self, value, code=200):
        body = json.dumps(value).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        """Only this app's own page may talk to the server."""
        hosts = {f"localhost:{args.port}", f"127.0.0.1:{args.port}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (
            origin is None or urlparse(origin).netloc in hosts)

    def do_GET(self):
        if not self.local():
            return self.reply({"error": "Not allowed"}, 403)
        url = urlparse(self.path)
        if url.path == "/api/status":
            return self.reply({"commissioner": True, "hasKey": bool(api_key()), "canPublish": can_publish()})
        if url.path == "/api/games":
            return self.games(parse_qs(url.query))
        if url.path in ("/data/league.json", "/data/scores.json"):
            return self.reply(json.loads((args.data / Path(url.path).name).read_text(encoding="utf-8")))
        super().do_GET()

    def games(self, q):
        if not api_key():
            return self.reply({"error": "Add a RAWG key in Setup to search games."}, 400)
        year = int(q["year"][0])
        text = q.get("q", [""])[0].strip()
        params = {"page_size": 20}
        if text:
            params["search"] = text
            if q.get("near"):  # only games from about that year
                params["dates"] = f"{year - 1}-01-01,{year + 1}-12-31"
        else:
            params.update(dates=f"{year}-01-01,{year}-12-31", ordering="-added")
        try:
            found = us.rawg_get("/games", api_key(), **params)["results"]
        except urllib.error.HTTPError as e:
            msg = "RAWG rejected the API key. Check it in Setup." if e.code == 401 else f"RAWG returned an error ({e.code})."
            return self.reply({"error": msg}, 502)
        except (OSError, ValueError, KeyError):
            return self.reply({"error": "Couldn't reach RAWG. You can still type a title in."}, 502)
        games = [{"rawg": g["id"], "title": g["name"], "released": g.get("released"),
                  "tba": bool(g.get("tba")), "image": g.get("background_image")} for g in found]
        if text:  # undated or in-season games first; sort is stable, so relevance is kept
            games.sort(key=lambda g: not (not g["released"] or g["released"][:4] == str(year)))
        self.reply({"games": games})

    def do_POST(self):
        if not self.local() or self.headers.get("Content-Type") != "application/json":
            return self.reply({"error": "Not allowed"}, 403)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or "{}")
            path = urlparse(self.path).path
            with SLOW if path in ("/api/refresh", "/api/publish") else LOCK:
                self.route(path, body)
        except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as e:
            self.reply({"error": str(e)}, 500)

    def route(self, path, body):
        if path == "/api/league":
            file = args.data / "league.json"
            current = json.loads(file.read_text(encoding="utf-8"))
            if body.get("rev") != current["rev"]:
                return self.reply({"error": "The league changed in another tab. Reload this page."}, 409)
            if not isinstance(body.get("seasons"), list):
                return self.reply({"error": "Invalid league data"}, 400)
            backups = args.data / "backups" if args.data != SITE / "data" else ROOT / "backups"
            backups.mkdir(exist_ok=True)
            us.write_json(backups / f"league-{datetime.datetime.now():%Y%m%d-%H%M%S}.json", current)
            for old in sorted(backups.glob("league-*.json"))[:-200]:
                old.unlink()
            body["rev"] = current["rev"] + 1
            us.write_json(file, body)
            return self.reply({"rev": body["rev"]})
        if path == "/api/key":
            key = str(body.get("key", "")).strip()
            if not key.isalnum():
                return self.reply({"error": "That doesn't look like a RAWG key."}, 400)
            ENV.touch(mode=0o600)
            ENV.write_text(f"RAWG_API_KEY={key}\n")
            return self.reply({"ok": True})
        if path == "/api/refresh":
            return self.reply(us.refresh(args.data, api_key()))
        if path == "/api/publish":
            if not can_publish():
                return self.reply({"error": "The public site isn't set up yet."}, 400)
            publish()
            return self.reply({"ok": True})
        self.reply({"error": "Not found"}, 404)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--data", type=lambda p: Path(p).resolve(), default=SITE / "data")
    ap.add_argument("--open", action="store_true", help="open the app in your browser")
    args = ap.parse_args()
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        if args.open:  # most likely already running, so just show it
            webbrowser.open(f"http://localhost:{args.port}")
        raise SystemExit(f"Port {args.port} is in use. The draft app may already be running.")
    print(f"Draft app running at http://localhost:{args.port}  (close this window to stop)")
    if args.open:
        webbrowser.open(f"http://localhost:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
