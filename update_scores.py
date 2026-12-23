"""Look up scores, release dates and artwork for every drafted game.

Metacritic scores come from the review box in each game's Wikipedia article, because
Metacritic has no public API and RAWG has almost no scores for games after 2023.
Release dates and artwork come from RAWG, and are skipped when there is no RAWG key.

Used by the local app's "Refresh scores" button and by the daily GitHub Action.
Hand-entered scores live in league.json, so nothing here can overwrite them.
"""
import datetime
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAWG = os.environ.get("RAWG_BASE", "https://api.rawg.io/api")
WIKI = "https://en.wikipedia.org/w/api.php"
AGENT = {"User-Agent": "fantasy-game-draft/1.0"}
WIKI_GAP = 6.5  # seconds; Wikipedia allows unidentified apps 10 requests a minute
last_wiki = 0.0


def get_json(url, params):
    req = urllib.request.Request(url + "?" + urllib.parse.urlencode(params), headers=AGENT)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                return json.load(res)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 3:
                raise
            wait = e.headers.get("Retry-After", "")
            time.sleep(min(int(wait) + 1, 60) if wait.isdigit() else 5 * (attempt + 1))


def rawg_get(path, key, **params):
    return get_json(RAWG + path, {**params, "key": key})


def write_json(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)


# ---------- Wikipedia ----------
def wiki_pages(**params):
    """Return ({title: wikitext}, {requested title: final title})."""
    base = {"action": "query", "format": "json", "formatversion": 2, "redirects": 1,
            "prop": "revisions", "rvprop": "content", "rvslots": "main", **params}
    global last_wiki
    pages, alias, more = {}, {}, {}
    while True:
        time.sleep(max(0, last_wiki + WIKI_GAP - time.monotonic()))
        last_wiki = time.monotonic()
        data = get_json(WIKI, {**base, **more})
        q = data.get("query", {})
        for kind in ("normalized", "redirects"):
            for r in q.get(kind, []):
                alias[r["from"]] = r["to"]
        for p in q.get("pages", []):
            if p.get("revisions"):
                pages[p["title"]] = p["revisions"][0]["slots"]["main"]["content"]
        # Follow long results, but not to further pages of a search, which never run out.
        if "rvcontinue" not in data.get("continue", {}):
            return pages, alias
        more = data["continue"]


def clean(text):
    text = html.unescape(text).replace("\u00a0", " ")
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"<ref[^>]*/>", "", text)
    text = re.sub(r"<ref.*?</ref>", "", text, flags=re.S)
    text = re.sub(r"\{\{\s*(two pixel space|nbsp|br)\s*\}\}", "", text, flags=re.I)
    text = re.sub(r"\{\{\s*(?:efn|refn|note)\b(?:[^{}]|\{\{[^{}]*\}\})*\}\}", "", text, flags=re.I)  # footnotes
    return re.sub(r"\{\{abbr\|([^|}]*)\|[^}]*\}\}", r"\1", text, flags=re.I)


def release_years(text):
    """Years in the release field of a game article's infobox."""
    if not re.search(r"\{\{\s*Infobox video game\b", text, re.I):
        return set()
    m = re.search(r"\n\s*\|\s*released?\s*=(.*?)(?=\n\s*\|\s*\w+\s*=|\n\s*\}\}\s*\n|\Z)", text, re.S | re.I)
    return {int(y) for y in re.findall(r"\b(?:19|20)\d\d\b", m[1])} if m else set()


def released_in(text, year):
    return year in release_years(text)


def metacritic(text):
    """Metacritic scores by platform, e.g. {"PC": 92, "PS5": 89}."""
    m = re.search(r"\n\s*\|\s*MC\s*=(.*?)(?=\n\s*\||\n\s*\}\})", text, re.S)
    out = {}
    if m:
        for line in re.sub(r"<[^>]+>", "\n", m[1]).split("\n"):
            # Usually one platform per line, named before or after its score.
            parts = re.split(r"(\d{1,3})/100", line)
            for k in range(1, len(parts), 2):
                around = [re.sub(r"[^A-Za-z0-9 ]", " ", x).strip() for x in (parts[k - 1], parts[k + 1])]
                if int(parts[k]) <= 100:
                    out.setdefault(around[0] or (around[1] if len(parts) == 3 else "") or "All", int(parts[k]))
    # Some articles use one field per platform instead: | MC_NS = 87/100
    for name, score in re.findall(r"\n\s*\|\s*MC_(\w+)\s*=\s*(\d{1,3})\b", text):
        if int(score) <= 100:
            out.setdefault(name, int(score))
    return out


def words(title):
    plain = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode().lower()
    plain = re.sub(r"\(.*?\)", " ", plain).replace("'", "")
    return set(re.findall(r"[a-z0-9]+", plain)) - {"the", "a", "of", "and"}


def title_guesses(game):
    """Likely article titles: the plain title first, then the forms used for ambiguous names."""
    if game.get("article"):
        return [[game["article"]], []]
    t = re.sub(r"[\[\]{}|<>#_]", " ", game["title"]).strip()
    small = re.sub(r"(?<=\w )(Of|The|And|A|In|To|For)(?= )", lambda m: m[1].lower(), t)
    return [[t, small], [f"{small} ({game['year']} video game)", f"{small} (video game)"]]


def wiki_scores(games):
    """Yield (game, article title, article text). Raises OSError if Wikipedia can't be reached."""
    left = list(games)
    for step in (0, 1):
        guesses = [list(dict.fromkeys(title_guesses(g)[step])) for g in left]
        wanted = sorted({n for ns in guesses for n in ns})
        pages, alias = {}, {}
        for i in range(0, len(wanted), 50):
            p, a = wiki_pages(titles="|".join(wanted[i:i + 50]))
            pages.update(p)
            alias.update(a)
        missed = []
        for g, ns in zip(left, guesses):
            ends = [alias.get(alias.get(n, n), alias.get(n, n)) for n in ns]
            hit = next((n for n in ends if n in pages and released_in(clean(pages[n]), g["year"])), None)
            if hit:
                yield g, hit, clean(pages[hit])
            else:
                missed.append(g)
        left = missed
    for g in left:  # differently named articles; only worth a search once the game is out
        if g["upcoming"]:
            continue
        near, _ = wiki_pages(generator="search", gsrsearch=g["title"] + " video game", gsrlimit=4)
        mine = words(g["title"])
        for title, text in near.items():
            theirs = words(title)
            if theirs and mine and (theirs <= mine or mine <= theirs) and released_in(clean(text), g["year"]):
                yield g, title, clean(text)
                break


# ---------- refresh ----------
def refresh(data_dir, key):
    league = json.loads((data_dir / "league.json").read_text(encoding="utf-8"))
    scores = json.loads((data_dir / "scores.json").read_text(encoding="utf-8"))
    today = datetime.date.today().isoformat()
    games, failed = [], 0

    def look(p):
        try:
            return rawg_get("/games/" + urllib.parse.quote(str(p["rawg"]), safe=""), key)
        except (OSError, ValueError):
            return None

    wanted = [p for s in league["seasons"] if s["phase"] != "final" for p in s["picks"] if key and p.get("rawg")]
    with ThreadPoolExecutor(4) as pool:
        found = {p["pid"]: g for p, g in zip(wanted, pool.map(look, wanted))}
    for s in league["seasons"]:
        if s["phase"] == "final":
            continue
        for p in s["picks"]:
            old = scores["games"].get(p["pid"], {})
            if old.get("title") != p["title"]:
                old = {}
            entry = scores["games"][p["pid"]] = {**old, "title": p["title"]}
            if p["pid"] in found:
                g = found[p["pid"]]
                if g:
                    entry.update(released=g.get("released"), image=g.get("background_image") or old.get("image"),
                                 mc=g.get("metacritic_url") or None)
                else:
                    failed += 1
            date = p.get("date") or entry.get("released") or p.get("released")
            games.append({"pid": p["pid"], "title": p["title"], "year": s["year"], "article": old.get("article"), "upcoming": bool(date and (date > today or int(date[:4]) > s["year"]))})
    for g, article, text in wiki_scores(games):
        found = metacritic(text)
        entry = scores["games"][g["pid"]]
        entry["article"] = article
        entry["older"] = min(release_years(text)) < g["year"]  # a port or remaster: scores may be the original's
        if found:  # keep the last known scores if an edit temporarily removes them
            entry["platforms"] = found
    scores["checkedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    write_json(data_dir / "scores.json", scores)
    return {"checked": len(games), "failed": failed,
            "scored": sum(bool(scores["games"][g["pid"]].get("platforms")) for g in games)}


if __name__ == "__main__":
    print(refresh(ROOT / "site" / "data", os.environ.get("RAWG_API_KEY", "").strip()))
    sys.exit(0)
