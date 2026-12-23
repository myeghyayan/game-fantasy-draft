# Fantasy Game Draft

Double-click **Start Draft.command** to open the commissioner's app at http://localhost:8765.
Only that local copy can edit. The published site is the same page, read-only.

- `site/` – the page, plus `data/league.json` (players, picks, manual scores) and `data/scores.json` (looked-up scores)
- `server.py` – local app: saving, game search, publishing
- `update_scores.py` – Metacritic scores from each game's Wikipedia article, dates and art from RAWG; also run daily by `.github/workflows/site.yml`
- `backups/` – a copy of the league before each save (last 200, not published)
- `.env` – your RAWG key (not published)

Scoring: the lowest two scores are dropped, and the rest are averaged. Until a player has three
scores nothing is dropped and the average is marked "early". A game delayed out of the season's year scores 0,
and that 0 can be one of the two dropped. This applies as soon as its release date moves to a later year, or
when the season ends if it still isn't out. Released games that never get a score don't count, unless
"count as 0" is chosen. A looked-up score only counts if Wikipedia lists a release in the season's year;
a score typed in by hand always counts.

When platforms have different scores, the one with the most reviews counts. Review counts are only on
Metacritic, whose terms bar automated access, so the commissioner confirms the platform with a click.
Until then the app guesses (PS5, then PC) and marks the score with a "?".

Game data and images from [RAWG](https://rawg.io). Scores as reported on [Wikipedia](https://en.wikipedia.org).
