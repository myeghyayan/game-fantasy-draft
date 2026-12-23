"use strict";
const $ = s => document.querySelector(s);
const COLORS = ["#c8322d", "#1f6fc4", "#24804a", "#a8580c", "#8a3fa8", "#0b7f86", "#b8336f", "#5c6b1e", "#5559c7", "#80564a", "#4f6675", "#9c2f4b"];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const copy = v => JSON.parse(JSON.stringify(v));
let league, scores, admin = null, year = null, pool = [], poolMsg = "", query = "", clock = null, busy = false, searchNo = 0;

/* ---------- rules ---------- */
const season = () => league.seasons.find(s => s.year === year);
const total = s => s.rounds * s.players.length;
function turn(s, n) { // whose pick is number n (from 0)?
  const p = s.players.length, round = Math.floor(n / p), i = n % p;
  return s.players[s.snake && round % 2 ? p - 1 - i : i];
}
function info(s, pick) { // a pick merged with its looked-up data
  const g = scores.games[pick.pid] || {};
  const found = Object.values(g.platforms || {});
  const released = pick.date || ("released" in g ? g.released : pick.released) || null;
  const manual = pick.override != null;
  const inYear = !!released && released.slice(0, 4) === String(s.year);
  // House rule: use the platform with the most reviews. Only the commissioner can see those counts
  // (on Metacritic), so when platform scores differ, `lead` holds their answer. Until then, guess.
  const p = g.platforms || {}, known = pick.lead in p, unsure = !manual && !known && pick.status !== "delayed" && new Set(found).size > 1;
  const auto = found.length ? p[known ? pick.lead : ["PS5", "PC", "NS2", "NS"].find(k => k in p)] ?? found[0] : null;
  // House rule: a game that misses the season's year scores 0. Known as soon as its date moves to a later
  // year; otherwise once the season ends. RAWG uses December 31 for "sometime this year", so that isn't proof.
  const over = s.phase === "final" || today() > `${s.year}-12-31`;
  const out = !!g.article || (inYear && released <= today() && !released.endsWith("-12-31")), later = !!released && +released.slice(0, 4) > s.year;
  const delayed = !manual && pick.status !== "out" && (pick.status === "delayed" || (auto == null && (later || (over && !out))));
  return { ...pick, released, manual, delayed, older: !manual && !!found.length && g.older, auto, unsure, platforms: g.platforms, article: g.article, inYear, image: g.image || pick.image,
    score: manual ? pick.override : delayed ? 0 : auto };
}
function result(s, player) {
  const games = s.picks.filter(p => p.player === player.id).map(p => info(s, p));
  const zero = s.missing === "zero" && s.phase === "final";
  const counted = games.map(g => ({ g, v: g.score ?? (zero ? 0 : null) })).filter(x => x.v != null).sort((a, b) => a.v - b.v);
  const early = counted.length <= s.drop;
  if (!early) counted.splice(0, s.drop).forEach(x => x.g.dropped = true);
  else if (s.phase !== "final") counted.splice(0, counted.length, ...counted.filter(x => !x.g.delayed)); // too soon for a 0 to be fair
  const avg = counted.length ? counted.reduce((t, x) => t + x.v, 0) / counted.length : null;
  return { player, games, early, avg };
}
function standings(s) {
  const rows = s.players.map(p => result(s, p))
    .sort((a, b) => (a.avg == null) - (b.avg == null) || a.early - b.early || b.avg - a.avg);
  rows.forEach((r, i) => {
    const up = rows[i - 1];
    r.rank = r.avg == null ? "–" : up && up.avg === r.avg && up.early === r.early ? up.rank : i + 1;
  });
  return rows;
}

/* ---------- helpers ---------- */
const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-"); };
const day = d => d ? new Date(d + "T12:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "No date yet";
const colorOf = p => `--c:${COLORS[p.color % COLORS.length]}`;
const art = url => /^https:\/\//.test(url || "") ? `background-image:url(&quot;${esc(encodeURI(decodeURI(url)).replace(/"/g, "%22"))}&quot;)` : "";
const chip = (v, unsure) => v == null ? "" : `<span class="score ${v >= 75 ? "good" : v >= 50 ? "mid" : "bad"}" ${unsure ? 'title="Platform not confirmed yet"' : ""}>${esc(v)}${unsure ? "?" : ""}</span>`;
const slug = t => t.normalize("NFKD").replace(/[\u0300-\u036f'’.]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const isMc = u => /^https:\/\/(www\.)?metacritic\.com\//.test(u || "");
function mcLink(p) { // typed-in link, else RAWG's, else Metacritic's usual address format
  const g = scores.games[p.pid] || {};
  return [p.mc, g.mc].find(isMc) || `https://www.metacritic.com/game/${slug((g.article || p.title).replace(/ \(.*?\)$/, ""))}/`;
}
const mcTag = (p, text) => `<a class="mc" href="${esc(mcLink(p))}" target="_blank" rel="noopener" title="View on Metacritic" aria-label="${esc(p.title)} on Metacritic">${text}</a>`;
const nameOf = (s, id) => s.players.find(p => p.id === id)?.name;
function toast(msg, stay) { $("#toast").textContent = msg; clearTimeout(toast.t); if (!stay) toast.t = setTimeout(() => $("#toast").textContent = "", 5000); }
async function api(path, body) {
  const r = await fetch("api/" + path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw Error(j.error);
  return j;
}
async function change(fn) { // edit a copy, save it, then show it
  if (busy) return false;
  busy = true;
  try {
    const next = copy(league);
    fn(next.seasons.find(s => s.year === year), next);
    next.rev = (await api("league", next)).rev;
    league = next;
    return true;
  } catch (e) { toast("Not saved: " + e.message); return false; }
  finally { busy = false; }
}
const card = (g, n) => {
  return `<div class="card ${g.dropped ? "drop" : ""}" style="${art(g.image)}" title="${esc(g.title)}${g.dropped ? " (dropped)" : ""}">${chip(g.score, g.unsure)}<b>${esc(g.title)}${g.delayed ? " (delayed)" : ""}</b>${admin ? `<button class="hit" data-act="edit" data-n="${n}" aria-label="Edit ${esc(g.title)}"></button>` : ""}${mcTag(g, "MC ↗")}</div>`;
};

/* ---------- views ---------- */
function viewStandings(s) {
  if (!s) return `<h1>No draft yet</h1><p class="empty">${admin ? 'Head to <a href="#setup">Setup</a> to add players and start your first season.' : "Check back after draft night."}</p>`;
  if (s.sealed) return `<h1>The ${s.year} results are sealed</h1><p class="empty">Final scores stay hidden until the winner's reveal.</p>${admin ? `<div class="row"><button class="go" data-act="finale">Start the winner's reveal</button><button data-act="seal">Unseal without the reveal</button></div>` : ""}`;
  const rows = standings(s), all = s.picks.map((p, n) => ({ ...info(s, p), n }));
  const lead = rows.filter(r => r.rank === 1), names = lead.map(r => r.player.name).join(" and ");
  const title = !lead.length ? `The ${s.year} race hasn't started` : s.phase === "final" ? `${names} ${lead.length > 1 ? "share" : "won"} ${s.year}` : `${names} ${lead.length > 1 ? "are tied" : "leads"} ${lead.length > 1 ? "in " : ""}${s.year}`;
  const soon = all.filter(g => g.score == null && g.inYear && g.released >= today()).sort((a, b) => a.released.localeCompare(b.released)).slice(0, 8);
  const waiting = all.filter(g => g.score == null && g.inYear && g.released < today());
  const out = all.filter(g => g.score == null && !g.inYear);
  const late = all.filter(g => g.delayed), best = all.filter(g => g.score != null && !g.delayed).sort((a, b) => b.score - a.score).slice(0, 5);
  const li = (g, right) => `<li><span><strong>${mcTag(g, esc(g.title))}</strong><span class="dim">${esc(nameOf(s, g.player))}</span></span>${right}</li>`;
  const list = (h, a, f) => a.length ? `<section><h2>${h}</h2><ul class="list">${a.map(f).join("")}</ul></section>` : "";
  const fix = g => admin ? `<button data-act="edit" data-n="${g.n}">Add score</button>` : `<span class="dim">${day(g.released)}</span>`;
  return `<div class="row top"><h1>${esc(title)}</h1>${admin ? `<div class="row"><button data-act="refresh">Refresh scores</button><button data-act="publish" ${admin.canPublish ? "" : 'disabled title="The public site is not set up yet"'}>Publish to friends</button></div>` : ""}</div>
  ${rows.map(r => `<section class="team ${r.rank === 1 ? "lead" : ""}" style="${colorOf(r.player)}"><span class="rank">${r.rank}</span><div><h2>${esc(r.player.name)}</h2><span>${r.games.filter(g => g.score != null && !g.delayed).length} of ${r.games.length} scored${r.games.some(g => g.delayed) ? `, ${r.games.filter(g => g.delayed).length} delayed` : ""}${r.early && r.avg != null ? ", early" : ""}</span></div><span class="avg">${r.avg == null ? "–" : r.avg.toFixed(1)}</span><div class="strip">${r.games.map(g => card(g, all.findIndex(a => a.pid === g.pid))).join("")}</div></section>`).join("")}
  ${admin ? leadHtml(s) + compareHtml(s) : ""}
  <p class="dim">Average Metacritic score with the lowest ${s.drop} dropped. Drops start once a player has more than ${s.drop} scores; until then the average is marked early. A game delayed out of ${s.year} scores 0 and can be one of the dropped scores. For games on several platforms, the platform with the most reviews counts${all.some(g => g.unsure) ? "; a ? means that platform isn't confirmed yet" : ""}.</p>
  <div class="cols">${list("Coming up", soon, g => li(g, `<span>${day(g.released)}</span>`))}${list("Out, waiting for a score", waiting, g => li(g, fix(g)))}${list("Top scores", best, g => li(g, chip(g.score, g.unsure)))}${list(`Delayed out of ${s.year}, scores 0`, late, g => li(g, `<span class="dim">${day(g.released)}</span>`))}${list(`No ${s.year} date`, out, g => li(g, `<span class="dim">${day(g.released)}</span>`))}</div>`;
}
const unsureCount = s => s.picks.filter(p => info(s, p).unsure).length;
function finaleZeros(s) { // what will count as 0 once the season is final, so nobody is surprised by it
  const late = s.picks.map(p => info({ ...s, phase: "final" }, p)).filter(g => g.delayed);
  return late.length ? `<p>These will score 0 for not coming out in ${s.year}: <strong>${late.map(g => esc(g.title)).join(", ")}</strong>. If one did come out, click it on the Standings page and correct it.</p>` : "";
}
function compareHtml(s) {
  const all = s.picks.map((p, n) => ({ ...info(s, p), n })).filter(g => g.sheet != null);
  if (!all.length) return "";
  if (!all.some(g => scores.games[g.pid])) return `<section class="panel"><h2>Compared with your sheet</h2><p>This fills in once the score lookup finishes. If it doesn't, click Refresh scores.</p></section>`;
  const gap = g => g.score == null ? 999 : Math.abs(g.score - g.sheet), diff = all.filter(g => gap(g) >= .05).sort((a, b) => gap(b) - gap(a));
  const theirs = { ...s, picks: s.picks.map(p => ({ ...p, override: p.sheet ?? p.override })) }, f = v => v == null ? "–" : String(+v.toFixed(1));
  const places = g => Object.keys(g.platforms || {}).length > 1 && !g.delayed ? Object.entries(g.platforms).map(([k, v]) => esc(`${k} ${v}`)).join(", ") : g.delayed ? "Not out in " + s.year : g.score == null ? "No score found, so add it by hand" : "";
  return `<section class="panel"><h2>Compared with your sheet</h2><p>${all.length - diff.length} of ${all.length} scores match.${unsureCount(s) ? " A ? means the platform isn't confirmed yet, so that score may change." : ""}</p>
  <div class="scroll"><table class="cmp"><thead><tr><th>Player average</th><th>Yours</th><th>App</th><th></th></tr></thead><tbody>${s.players.map(p => `<tr><td>${esc(p.name)}</td><td>${f(result(theirs, p).avg)}</td><td>${f(result(s, p).avg)}</td><td></td></tr>`).join("")}</tbody>
  ${diff.length ? `<thead><tr><th>Scores that differ</th><th>Yours</th><th>App</th><th>By platform</th></tr></thead><tbody>${diff.map(g => `<tr><td>${mcTag(g, esc(g.title))} <span class="dim">${esc(nameOf(s, g.player))}</span></td><td>${f(g.sheet)}</td><td>${f(g.score)}${g.unsure ? "?" : ""}</td><td>${[places(g), g.older ? "Came out before " + s.year + ", so check these are for the new version" : ""].filter(Boolean).join(". ")} <button data-act="edit" data-n="${g.n}">Edit</button></td></tr>`).join("")}</tbody>` : ""}</table></div>
  <div class="row"><button data-act="usesheet">Use my scores instead</button><button data-act="nosheet">Keep the app's scores</button></div></section>`;
}
function leadHtml(s) {
  const open = s.picks.map((p, n) => ({ ...info(s, p), n })).filter(g => g.unsure);
  return !open.length ? "" : `<section class="panel lead-ask"><h2>Which platform has the most reviews?</h2><p>Open each game on Metacritic, then click the platform with the most critic reviews. Until you do, its score shows a ?.</p><ul class="list">${open.map(g => `<li><strong>${mcTag(g, esc(g.title) + " ↗")}</strong><span class="row">${Object.entries(g.platforms).map(([k, v]) => `<button data-act="lead" data-n="${g.n}" data-k="${esc(k)}">${esc(k)} ${esc(v)}</button>`).join("")}</span></li>`).join("")}</ul></section>`;
}
function boardHtml(s) {
  const p = s.players.length;
  let h = s.players.map(x => `<div class="who" style="${colorOf(x)}">${esc(x.name)}</div>`).join("");
  for (let r = 0; r < s.rounds; r++) for (let c = 0; c < p; c++) {
    const mine = s.picks.filter(x => x.player === s.players[c].id), pick = mine[r];
    const n = pick ? s.picks.indexOf(pick) : r * p + (s.snake && r % 2 ? p - 1 - c : c);
    h += `<div class="cell" style="${colorOf(s.players[c])}">${pick ? card(s.sealed ? { ...info(s, pick), score: null } : info(s, pick), n) : s.imported ? "" : `<div class="slot ${n === s.picks.length && s.phase === "draft" ? "now" : ""}">${r + 1}.${n % p + 1}</div>`}</div>`;
  }
  return `<div class="scroll"><div class="board" style="--p:${p};grid-template-columns:repeat(${p},minmax(0,1fr))">${h}</div></div>`;
}
const viewBoard = s => !s || s.phase === "setup" ? `<h1>Draft board</h1><p class="empty">The board fills in on draft night.</p>` : `<div class="row top"><h1>${s.year} draft board</h1></div>${boardHtml(s)}`;
function poolHtml(s) {
  const taken = new Set(s.picks.map(p => p.title.toLowerCase())), ids = new Set(s.picks.map(p => p.rawg).filter(Boolean));
  const typed = query.trim();
  return (poolMsg ? `<p class="dim">${esc(poolMsg)}</p>` : "") + `<div class="pool" style="${colorOf(turn(s, s.picks.length))}">${pool.map((g, i) => {
    const gone = ids.has(g.rawg) || taken.has(g.title.toLowerCase()), off = g.released && g.released.slice(0, 4) !== String(s.year);
    return `<button class="card" data-act="choose" data-i="${i}" style="${art(g.image)}" ${gone ? "disabled" : ""}><b>${esc(g.title)}</b><small>${gone ? "Already drafted" : (off ? "Not " + s.year + ": " : "") + day(g.released)}</small></button>`;
  }).join("")}</div>` + (typed ? `<p><button data-act="custom">Draft “${esc(typed)}” as typed</button></p>` : "");
}
function viewDraft(s) {
  if (!s || s.phase === "setup") return `<h1>Draft room</h1><p class="empty">Set the players and order in <a href="#setup">Setup</a> first.</p>`;
  const n = s.picks.length;
  if (s.phase !== "draft") return `<div class="row top"><h1>The ${s.year} draft is complete</h1><div class="row">${s.imported ? "" : `<button data-act="undo">Undo last pick</button>`}<a href="#standings">See standings</a></div></div>${boardHtml(s)}`;
  const who = turn(s, n), p = s.players.length;
  const next = Array.from({ length: Math.min(6, total(s) - n - 1) }, (_, i) => turn(s, n + 1 + i));
  return `<section class="clock" style="${colorOf(who)}"><div><p>Round ${Math.floor(n / p) + 1}, pick ${n % p + 1} (${n + 1} of ${total(s)})</p><h1>${esc(who.name)}</h1><p>is on the clock</p></div>
  <div>${s.timer ? `<div class="time" id="time"></div>` : ""}<div class="row">${s.timer ? `<button data-act="pause" id="pause"></button><button data-act="reset">Reset clock</button>` : ""}<button data-act="undo" ${n ? "" : "disabled"}>Undo last pick</button></div></div></section>
  ${next.length ? `<div class="next">Up next ${next.map(x => `<span style="${colorOf(x)}">${esc(x.name)}</span>`).join("")}</div>` : ""}
  <div class="finder"><input id="q" type="search" placeholder="Search for a game" aria-label="Search for a game" value="${esc(query)}" autocomplete="off"><button data-act="popular">Most anticipated</button></div>
  <div id="pool">${poolHtml(s)}</div><h2>Draft board</h2>${boardHtml(s)}`;
}
function viewSetup(s) {
  const nextYear = Math.max(new Date().getFullYear() + 1, ...league.seasons.map(x => x.year + 1));
  const lock = s && s.picks.length > 0;
  return `<div class="row top"><h1>Setup</h1></div>
  ${!s ? "" : `<form id="f-season"><h2>${s.year} season</h2>${lock ? `<p class="dim">${s.imported ? "These picks were pasted in. To change the players or games, clear them and paste again." : "The draft has started, so players, rounds and order are locked. To change them, undo every pick."}</p>` : `
    <label>Players, one per line<textarea id="players" rows="6">${esc(s.players.map(p => p.name).join("\n"))}</textarea></label>`}
    <div class="grid">${lock ? "" : `<label>Games each<input id="rounds" type="number" min="3" max="30" value="${s.rounds}" required></label>
    <label>Order<select id="snake"><option value="1">Snake (reverses each round)</option><option value="" ${s.snake ? "" : "selected"}>Same every round</option></select></label>`}
    <label>Seconds per pick (0 for no clock)<input id="timer" type="number" min="0" max="3600" value="${s.timer}" required></label>
    <label>Released games that never get a score<select id="missing"><option value="ignore">Don't count</option><option value="zero" ${s.missing === "zero" ? "selected" : ""}>Count as 0</option></select></label></div>
    <button class="go">Save season</button></form>`}
  ${s && !lock ? `<section class="panel"><h2>Draft order</h2><p>${s.players.length > 1 ? "This is the first-round order. Changing Snake or other settings doesn't change it." : "Type your players above, then draw a random order or save to arrange them yourself."}</p><ol class="order" id="order">${s.players.map((p, i) => `<li style="${colorOf(p)}">${i + 1}<span>${esc(p.name)}</span><button data-act="up" data-i="${i}" ${i ? "" : "disabled"} aria-label="Move ${esc(p.name)} up">↑</button></li>`).join("")}</ol><div class="row"><button data-act="shuffle">Draw random order</button>${s.players.length > 1 ? `<button class="go" data-act="start">Start the draft</button>` : ""}</div></section>` : ""}
  ${s && !lock ? importHtml(s) : ""}
  ${s && lock && s.phase !== "draft" ? `<section class="panel"><h2>Season finale</h2><p>${s.phase === "final" ? "This season is final. Its scores no longer update." : s.sealed ? "Results are sealed. Standings are hidden until the reveal." : "Check the standings first, then seal them so nobody sees the winner early. The reveal goes through each player's games one by one, then crowns the champion."}</p>${s.phase !== "final" && unsureCount(s) ? `<p><strong>${unsureCount(s)} of the scores still need a platform confirmed on the Standings page, which could change the result.</strong></p>` : ""}${s.phase !== "final" ? finaleZeros(s) : ""}
    <div class="row"><button class="go" data-act="finale">${s.phase === "final" ? "Replay the reveal" : "Start the winner's reveal"}</button>${s.phase === "final" ? "" : `<button data-act="seal">${s.sealed ? "Unseal results" : "Seal results"}</button>`}<button data-act="final">${s.phase === "final" ? "Reopen season" : "Mark final without the reveal"}</button>${s.imported ? `<button data-act="clear">Clear pasted picks</button>` : ""}</div></section>` : ""}
  <form id="f-key"><h2>Game search</h2><p>${admin.hasKey ? "Your RAWG key is saved on this computer." : 'Get a free key at <a href="https://rawg.io/apidocs" target="_blank" rel="noopener">rawg.io/apidocs</a>, then paste it here. It stays on this computer.'}</p><label>RAWG key<input id="key" type="password" autocomplete="off" required></label><button>${admin.hasKey ? "Replace key" : "Save key"}</button></form>
  <form id="f-league"><h2>League</h2><label>League name<input id="lname" value="${esc(league.name)}" required></label><button>Save name</button></form>
  <form id="f-new"><h2>Add a season</h2><p>Players carry over from the season you have selected.</p><label>Release year<input id="newyear" type="number" min="1990" max="2100" value="${nextYear}" required></label><button>Add season</button></form>`;
}

/* ---------- paste in a past season ---------- */
let draftIn = null; // rows being checked before they are saved
const isScore = c => /^\d{1,3}(\.\d+)?$/.test(c) && +c <= 100;
const inYear = (g, y) => g.released?.slice(0, 4) === String(y);
function parsePaste(text, layout) {
  const rows = text.split(/\r?\n/).map(l => (l.includes("\t") || layout !== "rows" ? l.split("\t") : l.split(",")).map(c => c.trim())).filter(r => r.some(Boolean));
  const out = [], add = (player, title, score) => { if (player && title) out.push({ player, title, score: score ?? "" }); };
  // A row of names, then a row of Game / Release Date / Score headings for each player
  const h = rows.findIndex((r, i) => i && i < 4 && r.some(c => /^(games?|titles?)$/i.test(c)));
  if (h > 0) {
    const cols = rows[h].flatMap((c, i) => /^(games?|titles?)$/i.test(c) ? [i] : []);
    cols.forEach((c, k) => {
      const end = cols[k + 1] ?? Infinity, name = rows[h - 1].slice(k ? c : 0, Math.min(end, rows[h - 1].length)).find(Boolean);
      const sc = rows[h].findIndex((x, i) => i > c && i < end && /score|metacritic/i.test(x));
      for (const r of rows.slice(h + 1)) if (!/^(avg|average|total|final)\b/i.test(r[0] || r[c] || "")) add(name, r[c], isScore(r[sc] || "") ? r[sc] : "");
    });
  } else if (layout === "rows") {
    let who = "";
    rows.forEach((r, i) => {
      if (!i && /^(players?|names?|person|who|drafter)$/i.test(r[0])) return;
      who = r[0] || who;
      add(who, r[1], r.slice(2).find(isScore));
    });
  } else {
    const [head, ...body] = rows, cols = [];
    (head || []).forEach((h, i) => {
      const vals = body.map(r => r[i]).filter(Boolean), numeric = vals.length && vals.every(isScore);
      if (/score|metacritic/i.test(h) || (!h && numeric)) { if (cols.length) cols[cols.length - 1].score = i; }
      else if (h && !numeric && !/^(rounds?|picks?|#|no\.?)$/i.test(h)) cols.push({ name: h, i });
    });
    for (const c of cols) for (const r of body)
      if (!r.some(x => /^(avg|average|total|final)\b.{0,12}$/i.test(x || "")) && !isScore(r[c.i] || "")) add(c.name, r[c.i], isScore(r[c.score] || "") ? r[c.score] : "");
  }
  return out;
}
const SHORT = { gta: "grand theft auto", mh: "monster hunter", mgs: "metal gear solid", ac: "assassins creed", ff: "final fantasy", cod: "call of duty", re: "resident evil", dq: "dragon quest", kh: "kingdom hearts", tes: "the elder scrolls", kcd: "kingdom come deliverance", poe: "path of exile", dbd: "dead by daylight", mk: "mortal kombat" };
const ROMAN = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9" };
const plain = t => t.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const longer = t => plain(t).map((w, i) => (!i && SHORT[w]) || w).join(" ");
const tokens = t => longer(t).split(" ").map(w => ROMAN[w] || w).filter(w => !/^(the|of|and|a|to)$/.test(w));
const alike = (a, b) => a === b || (Math.min(a.length, b.length) > 3 && !/\d/.test(a + b) && Math.abs(a.length - b.length) < 3 && (a.startsWith(b) || b.startsWith(a)));
function likeness(mine, theirs) { // share of my words found in their title, and the reverse
  const a = mine.filter(w => theirs.some(x => alike(w, x))).length / mine.length, b = theirs.filter(w => mine.some(x => alike(w, x))).length / theirs.length;
  const joined = theirs.join(""), whole = mine.join("");
  return joined === whole ? [1, 1] : joined.startsWith(whole) ? [1, b] : [a, b]; // "Night Reign" is "Nightreign"
}
async function matchRow(row, y) {
  row.options = []; row.pick = "typed"; row.sure = false;
  const mine = tokens(row.title), found = new Map(), wide = longer(row.title);
  const look = async (q, near) => (await api(`games?year=${y}&q=${encodeURIComponent(q)}${near ? "&near=1" : ""}`)).games.forEach(g => found.set(g.rawg, g));
  const rank = () => [...found.values()].map(g => {
    const t = tokens(g.title); if (!t.length || !mine.length) return { g, a: 0, b: 0, v: 0 };
    const [a, b] = likeness(mine, t);
    if (mine.some(w => /^[a-z]$/.test(w) && !t.includes(w))) return { g, a: 0, b: 0, v: 0 }; // "Chronicles X" isn't "Chronicles"
    const off = g.released ? Math.abs(g.released.slice(0, 4) - y) : 1, nums = x => x.filter(w => /\d/.test(w)); // a different number is a different game
    return { g, a, b, v: a * 2 + b * .7 + (off ? off < 2 ? .4 : 0 : 1) - (nums(t).some(n => !mine.includes(n)) ? .6 : 0) + (a === 1 && b === 1 && g.released && off < 3 ? 1 : 0) };
  }).sort((x, z) => z.v - x.v);
  try {
    const exact = () => { const x = rank()[0]; return x && x.a === 1 && x.b === 1 && inYear(x.g, y); };
    await look(wide, true); if (!exact()) await look(wide);
    if (!(rank()[0]?.a > .9) && mine.length > 2) await look(mine.slice(0, -1).join(" "), true); // the last word may be wrong ("Mario Kart 9")
  } catch (e) { row.error = e.message; return; }
  const best = rank(); row.options = best.slice(0, 10).map(x => x.g);
  if (best[0]?.a >= .6) { row.pick = 0; row.sure = best[0].a === 1 && best[0].b === 1 && inYear(best[0].g, y); }
}
function importHtml(s) {
  if (!draftIn || draftIn.year !== s.year) return `<form id="f-paste"><h2>Already drafted ${s.year}?</h2><p>Copy the picks from your spreadsheet and paste them here instead of running the draft. Include the row with the player names. Scores and other columns are fine to include.</p>
    <label>How is it laid out?<select id="layout"><option value="blocks">A block per player: name on top, then Game and Score columns</option><option value="cols">One column per player, names in the top row</option><option value="rows">One row per game: player, game, score</option></select></label>
    <label>If there are scores in it<select id="usescores"><option value="compare">Look scores up, and show me how they compare with mine</option><option value="use">Use my scores</option></select></label>
    <label>Paste from your spreadsheet<textarea id="paste" rows="8" required></textarea></label><button class="go">Match games</button></form>`;
  const d = draftIn, check = d.rows.filter(r => !r.sure).length;
  if (!d.ready) return `<section class="panel"><h2>Matching ${d.rows.length} games…</h2><p id="matched"></p></section>`;
  return `<form id="f-import"><h2>Check ${d.rows.length} picks</h2><p>${check ? `${check} need a look. They're marked and listed first.` : "Every game matched."} Nothing is saved yet.</p><div class="scroll"><table><thead><tr><th>Player</th><th>Your sheet</th><th>Matched game</th><th>${d.compare ? "Your score" : "Score"}</th></tr></thead><tbody>${d.rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.sure - b.r.sure).map(({ r, i }) => `<tr class="${r.sure ? "" : "unsure"}"><td>${esc(r.player)}</td><td>${esc(r.title)}</td><td><select data-row="${i}" aria-label="Match for ${esc(r.title)}">${r.options.map((g, j) => `<option value="${j}" ${r.pick === j ? "selected" : ""}>${esc(g.title)} (${day(g.released)})</option>`).join("")}<option value="typed" ${r.pick === "typed" ? "selected" : ""}>Use my title, no artwork</option><option value="skip" ${r.pick === "skip" ? "selected" : ""}>Leave this out</option></select></td><td><input data-score="${i}" type="number" min="0" max="100" step="any" placeholder="${draftIn.compare ? "None" : "Look up"}" value="${esc(r.score)}" aria-label="Score for ${esc(r.title)}"></td></tr>`).join("")}</tbody></table></div><div class="row"><button class="go">Save picks</button><button type="button" data-act="unpaste">Start over</button></div></form>`;
}
document.addEventListener("change", e => {
  const { row, score } = e.target.dataset;
  if (row) draftIn.rows[row].pick = /^\d+$/.test(e.target.value) ? +e.target.value : e.target.value;
  if (score) draftIn.rows[score].score = e.target.value;
});

/* ---------- winner's reveal ---------- */
let show = null;
function startFinale() { // players in draft order, so the running order gives nothing away
  const s = { ...season(), phase: "final" }, rows = standings(s);
  if (rows[0].avg == null) return toast("There are no scores to reveal yet.");
  const steps = [{ intro: true }];
  for (const p of s.players) {
    const r = rows.find(x => x.player.id === p.id);
    r.games.forEach((_, n) => steps.push({ r, n }));
    steps.push({ r, total: true });
  }
  show = { s, rows, steps: [...steps, { champ: true }], i: 0 };
  $("#finale").showModal(); drawFinale();
}
function stepFinale(by) {
  const to = Math.max(0, Math.min(show.steps.length - 1, show.i + by));
  if (to !== show.i) { show.i = to; drawFinale(); }
}
function drawFinale() {
  const { s, rows, steps, i } = show, { r, n, total, intro, champ } = steps[i], el = $("#finale"), avg = x => x.avg == null ? "–" : x.avg.toFixed(1);
  const winners = rows.filter(x => x.rank === 1), done = steps.slice(0, i + 1).filter(x => x.total).map(x => x.r), g = r?.games[n];
  const score = x => x.score == null ? `<span class="score none">No score</span>` : chip(x.score);
  let html, next;
  if (intro) { html = `<p>${esc(league.name)}</p><h1>The ${s.year} results</h1>`; next = "Begin"; }
  else if (champ) {
    html = `<p>Your ${s.year} champion${winners.length > 1 ? "s" : ""}</p><h1>${winners.map(w => esc(w.player.name)).join(" and ")}</h1>
      <ol class="final">${rows.map((x, k) => `<li style="${colorOf(x.player)};--d:${1.4 + k * .25}s"><span>${x.rank}</span><b>${esc(x.player.name)}</b><span>${avg(x)}</span></li>`).join("")}</ol>`;
  } else {
    // The two lowest are only crossed out with the total: doing it sooner would give scores away.
    const cards = r.games.map((x, k) => `<div class="card ${total && x.dropped ? "drop" : ""} ${k === n ? "now" : ""}" style="${art(x.image)}">${total || k <= n ? `<span class="${k === n ? "pop" : ""}">${score(x)}</span>` : ""}<b>${esc(x.title)}</b></div>`).join("");
    html = `<h2>${esc(r.player.name)}</h2>` + (total
      ? `<div class="big total"><p>${r.games.some(x => x.dropped) ? `Lowest ${s.drop} dropped. Final score` : "Final score"}</p><h1 class="pop">${avg(r)}</h1></div>`
      : `<div class="big" style="${art(g.image)}"><p>Game ${n + 1} of ${r.games.length}</p><h1>${esc(g.title)}</h1><div class="pop">${score(g)}${g.delayed ? `<em>Delayed out of ${s.year}</em>` : ""}</div></div>`) + `<div class="strip">${cards}</div>`;
    next = total ? (steps[i + 1].champ ? "Crown the champion" : `Next: ${esc(steps[i + 1].r.player.name)}`) : n === r.games.length - 1 ? "Final score" : "Next game";
  }
  el.style.cssText = champ ? colorOf(winners[0].player) : r ? colorOf(r.player) : "--c:#231d1e";
  el.innerHTML = `<div class="stage">${html}</div><div class="row">${next ? `<button class="go" data-act="next">${next}</button>` : season().phase === "final" ? "" : `<button class="go" data-act="official">Make it official</button>`}
    ${i ? `<button data-act="back">Back</button>` : ""}${g && n < r.games.length - 1 ? `<button data-act="skip">Skip to final score</button>` : ""}<button data-act="endshow">Close</button>
    ${!champ && done.length ? `<span class="sofar">Scores so far ${done.map((x, k) => `<b class="${total && k === done.length - 1 ? "pop" : ""}" style="${colorOf(x.player)}">${esc(x.player.name)} ${avg(x)}</b>`).join("")}</span>` : ""}</div>` +
    (champ ? Array.from({ length: 90 }, () => `<i style="left:${Math.random() * 100}%;background:${COLORS[Math.random() * COLORS.length | 0]};animation-delay:${Math.random() * 2}s"></i>`).join("") : "");
  el.querySelector("button").focus({ preventScroll: true }); el.scrollTop = 0;
  if (g) { if (g.score != null) beep(180 + g.score * 5, .35, .8); }
  else if (total) { for (let k = 0; k < 10; k++) beep(110, .07, k * .08); [523, 659].forEach(f => beep(f, .8, .9)); }
  else if (champ) [[392, 0], [523, .2], [659, .4], [784, .6], [523, 1], [659, 1], [1047, 1]].forEach(([f, t]) => beep(f, t < 1 ? .3 : 1.6, t));
}
document.addEventListener("keydown", e => {
  if (!$("#finale").open || !["ArrowRight", "ArrowLeft"].includes(e.key)) return;
  e.preventDefault(); stepFinale(e.key === "ArrowRight" ? 1 : -1);
});

/* ---------- render ---------- */
function render() {
  const tabs = [["standings", "Standings"], ["board", "Board"], ...(admin ? [["draft", "Draft room"], ["setup", "Setup"]] : [])];
  const view = tabs.find(t => "#" + t[0] === location.hash)?.[0] || "standings", s = season();
  document.title = $("#brand").textContent = league.name;
  $("#nav").innerHTML = tabs.map(t => `<a href="#${t[0]}" ${t[0] === view ? 'aria-current="page"' : ""}>${t[1]}</a>`).join("");
  $("#year").innerHTML = league.seasons.map(x => `<option ${x.year === year ? "selected" : ""}>${x.year}</option>`).join("");
  $("#year").hidden = !league.seasons.length;
  $("#checked").textContent = scores.checkedAt ? `Scores last checked ${new Date(scores.checkedAt).toLocaleString()}.` : "";
  $("#app").innerHTML = { standings: viewStandings, board: viewBoard, draft: viewDraft, setup: viewSetup }[view](s);
  if (view === "draft" && s?.phase === "draft") {
    if (!clock || clock.n !== s.picks.length || clock.year !== year) resetClock(s);
    tick();
    if (!pool.length && !query && !poolMsg) search("");
  }
}
function resetClock(s) { clock = { n: s.picks.length, year, left: s.timer, running: false, last: 0 }; }
function tick() {
  const el = $("#time"); if (!el || !clock) return;
  const now = Date.now();
  if (clock.running && $("#reveal").hidden) {
    const before = clock.left; clock.left = Math.max(0, clock.left - (now - clock.last) / 1000);
    if (Math.ceil(before) !== Math.ceil(clock.left) && clock.left <= 5) beep(clock.left ? 660 : 220, clock.left ? .08 : .6);
    if (!clock.left) clock.running = false;
  }
  clock.last = now;
  const t = Math.ceil(clock.left);
  el.textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
  el.classList.toggle("out", !t);
  $("#pause").textContent = clock.running ? "Pause clock" : "Start clock"; $("#pause").disabled = !t;
}
setInterval(tick, 200);

let audio;
function beep(freq, len, at = 0) {
  try {
    audio ||= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
    o.type = "triangle"; o.frequency.value = freq; g.gain.setValueAtTime(.2, t); g.gain.exponentialRampToValueAtTime(.001, t + len);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len);
  } catch { /* sound is optional */ }
}
function reveal(s, pick, n) {
  const p = s.players.find(x => x.id === pick.player), el = $("#reveal");
  el.style.cssText = colorOf(p);
  if (/^https:\/\//.test(pick.image || "")) el.style.backgroundImage = `url("${encodeURI(decodeURI(pick.image)).replace(/"/g, "%22")}")`;
  el.innerHTML = `<p>With pick ${n + 1}, <em>${esc(p.name)}</em> selects</p><h1>${esc(pick.title)}</h1>` +
    Array.from({ length: 60 }, () => `<i style="left:${Math.random() * 100}%;background:${COLORS[Math.random() * COLORS.length | 0]};animation-delay:${1 + Math.random()}s"></i>`).join("");
  el.hidden = false;
  [392, 392, 523].forEach((f, i) => beep(f, .3, i * .18)); [523, 659, 784].forEach(f => beep(f, 1.2, .9));
  clearTimeout(reveal.t); reveal.t = setTimeout(() => el.hidden = true, 5500);
}
$("#reveal").onclick = () => $("#reveal").hidden = true;

/* ---------- actions ---------- */
async function search(text) {
  const no = ++searchNo;
  let games = [], msg = "";
  try { games = (await api(`games?year=${year}&q=${encodeURIComponent(text)}`)).games; if (!games.length) msg = "No games found. You can draft the title as typed."; }
  catch (e) { msg = e.message; }
  if (no !== searchNo) return; // a newer search has started
  pool = games; poolMsg = msg;
  const s = season();
  if ($("#pool") && s && s.picks.length < total(s)) $("#pool").innerHTML = poolHtml(s);
}
function dialog(html) { $("#dlg").innerHTML = html; $("#dlg").showModal(); }
let chosen = null, editing = null;
function confirmPick(g) {
  const s = season(), who = turn(s, s.picks.length);
  if (s.picks.some(p => p.title.toLowerCase() === g.title.toLowerCase())) return toast("That game is already drafted.");
  chosen = g;
  dialog(`<h2>${esc(who.name)} drafts ${esc(g.title)}?</h2><p>${day(g.released)}</p>${g.released && g.released.slice(0, 4) !== String(s.year) ? `<p><strong>This isn't listed as a ${s.year} release.</strong></p>` : ""}<div class="row"><button class="go" data-act="lock" autofocus>Lock it in</button><button data-act="close">Cancel</button></div>`);
}
const acts = {
  async usesheet() { if (await change(s => s.picks.forEach(p => { if (p.sheet != null) p.override = p.sheet; delete p.sheet; }))) { render(); toast("Your sheet's scores are now used."); } },
  async nosheet() { if (await change(s => s.picks.forEach(p => { delete p.sheet; }))) { render(); toast("Keeping the app's scores."); } },
  async lead(b) { if (await change(s => { s.picks[+b.dataset.n].lead = b.dataset.k; })) render(); },
  finale: startFinale,
  next: () => stepFinale(1),
  back: () => stepFinale(-1),
  skip: () => { show.i = show.steps.findIndex((x, k) => k > show.i && x.total); drawFinale(); },
  endshow: () => $("#finale").close(),
  async official() { if (await change(s => { s.phase = "final"; s.sealed = false; })) { $("#finale").close(); location.hash = "standings"; render(); } },
  async seal() { if (await change(s => { s.sealed = !s.sealed; })) { render(); toast(season().sealed ? "Results sealed." : "Results unsealed."); } },
  unpaste: () => { draftIn = null; render(); },
  clear: () => dialog(`<h2>Clear the ${year} picks?</h2><p>This removes every pasted pick and score for ${year}, so you can paste again.</p><div class="row"><button class="go" data-act="clearit">Clear picks</button><button data-act="close">Keep them</button></div>`),
  async clearit() { if (await change(s => { s.picks = []; s.phase = "setup"; s.imported = s.sealed = false; })) { $("#dlg").close(); render(); } },
  close: () => $("#dlg").close(),
  choose: b => confirmPick(pool[b.dataset.i]),
  custom: () => confirmPick({ title: query.trim(), rawg: null, released: null, image: null }),
  popular: () => { query = ""; $("#q").value = ""; search(""); },
  pause: () => { clock.running = !clock.running; clock.last = Date.now(); tick(); },
  reset: () => { resetClock(season()); tick(); },
  async lock() {
    const g = chosen, keep = clock && (clock.running || !clock.left); if (!g) return;
    let pick;
    if (!await change(s => {
      pick = { pid: crypto.randomUUID(), player: turn(s, s.picks.length).id, title: g.title, rawg: g.rawg, released: g.released, image: g.image, override: null };
      s.picks.push(pick); if (s.picks.length === total(s)) s.phase = "season";
    })) return;
    chosen = null; $("#dlg").close();
    const s = season(); reveal(s, pick, s.picks.length - 1);
    if (query) { query = ""; pool = []; poolMsg = ""; }
    render(); if (clock && keep && s.phase === "draft") { clock.running = true; clock.last = Date.now(); }
  },
  undo() {
    const s = season(), p = s.picks[s.picks.length - 1];
    dialog(`<h2>Undo ${esc(p.title)}?</h2><p>${esc(nameOf(s, p.player))} goes back on the clock.</p><div class="row"><button class="go" data-act="undoit">Undo pick</button><button data-act="close">Keep it</button></div>`);
  },
  async undoit() { if (await change(s => { s.picks.pop(); s.phase = "draft"; })) { $("#dlg").close(); render(); } },
  async up(b) { const i = +b.dataset.i; if (await saveSeason() && await change(s => { [s.players[i - 1], s.players[i]] = [s.players[i], s.players[i - 1]]; })) render(); },
  async shuffle() {
    if (!await saveSeason()) return;
    render();
    const ok = await change(s => { const a = s.players; for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } });
    if (!ok) return;
    const el = $("#order"), spans = [...el.querySelectorAll("span")], names = season().players.map(p => p.name);
    el.classList.add("spin");
    const spin = setInterval(() => { spans.forEach(x => x.textContent = names[Math.random() * names.length | 0]); beep(300 + Math.random() * 300, .05); }, 90);
    setTimeout(() => { clearInterval(spin); beep(784, .8); if (location.hash === "#setup") render(); }, 1800);
  },
  async start() { if (await saveSeason() && await change(s => { s.phase = "draft"; })) { clock = null; location.hash = "draft"; } },
  async final() { if (await change(s => { s.phase = s.phase === "final" ? "season" : "final"; s.sealed = false; })) { render(); toast("Season updated."); } },
  edit(b) {
    const s = season(); editing = +b.dataset.n;
    const p = s.picks[editing], g = info(s, p);
    dialog(`<h2>${esc(p.title)}</h2><p>Drafted by ${esc(nameOf(s, p.player))}. <a href="${esc(mcLink(p))}" target="_blank" rel="noopener">View on Metacritic</a></p>
    <form id="f-edit"><label>Title<input id="e-title" value="${esc(p.title)}" required></label>
    <label>Metacritic score (blank uses the looked-up score)<input id="e-score" type="number" min="0" max="100" step="any" value="${p.override ?? ""}" placeholder="${g.auto ?? "None yet"}"></label>
    ${g.platforms ? `<p class="dim">Looked up: ${Object.entries(g.platforms).map(([k, v]) => esc(`${k} ${v}`)).join(", ")}, from <a href="https://en.wikipedia.org/wiki/${encodeURIComponent(g.article)}" target="_blank" rel="noopener">${esc(g.article)}</a>.${g.older ? " It first came out before " + s.year + ", so check the score is for the right version." : ""}</p>` : ""}
    ${Object.keys(g.platforms || {}).length > 1 ? `<label>Platform with the most reviews<select id="e-lead"><option value="">Not confirmed</option>${Object.entries(g.platforms).map(([k, v]) => `<option value="${esc(k)}" ${p.lead === k ? "selected" : ""}>${esc(k)} (${esc(v)})</option>`).join("")}</select></label>` : ""}
    <label>Did it come out in ${s.year}?<select id="e-status"><option value="">Go by its release date</option><option value="out" ${p.status === "out" ? "selected" : ""}>Yes</option><option value="delayed" ${p.status === "delayed" ? "selected" : ""}>No, delayed (scores 0)</option></select></label>
    <label>Release date (blank uses the looked-up date)<input id="e-date" type="date" value="${esc(p.date || "")}"></label>
    <label>Metacritic link (only if the one above is wrong)<input id="e-mc" type="url" value="${esc(p.mc || "")}" placeholder="${esc(mcLink(p))}"></label>
    <div class="row"><button class="go">Save</button><button type="button" data-act="close">Cancel</button></div></form>`);
  },
  async refresh(b) {
    b.disabled = true; b.textContent = "Checking…"; toast("Looking up scores. This can take a minute or two…", true);
    try { const r = await api("refresh", {}); scores = await load("scores"); toast(`Checked ${r.checked} games and found scores for ${r.scored}.`); }
    catch (e) { toast(e.message); }
    render();
  },
  async publish(b) {
    b.disabled = true; b.textContent = "Publishing…";
    try { await api("publish", {}); scores = await load("scores"); toast("Published. The site updates in a minute or two."); }
    catch (e) { toast("Not published: " + e.message); }
    render();
  },
};
document.addEventListener("click", e => { const b = e.target.closest("[data-act]"); if (b && !b.disabled) acts[b.dataset.act](b); });
document.addEventListener("input", e => {
  if (e.target.id !== "q") return;
  query = e.target.value; clearTimeout(search.t); searchNo++;
  $("#pool").innerHTML = poolHtml(season());
  search.t = setTimeout(() => search(query.trim()), 350);
});
$("#year").onchange = e => { year = +e.target.value; pool = []; poolMsg = ""; query = ""; clock = null; render(); };
async function saveSeason() { // save whatever is in the season form, typed but unsaved changes included
  if (!$("#f-season").reportValidity()) return false;
    const v = id => $(id)?.value, names = v("#players")?.split("\n").map(x => x.trim()).filter(Boolean);
    if (names && new Set(names.map(n => n.toLowerCase())).size !== names.length) return toast("Two players have the same name."), false;
    if (names && (names.length < 2 || names.length > COLORS.length)) return toast(`Add between 2 and ${COLORS.length} players.`), false;
    if (!(await change(s => {
      if (names) {
        const kept = names.map(n => s.players.find(p => p.name.toLowerCase() === n.toLowerCase()));
        const used = new Set(kept.filter(Boolean).map(p => p.color));
        s.players = names.map((name, i) => {
          if (kept[i]) return { ...kept[i], name };
          const color = COLORS.findIndex((_, c) => !used.has(c)); used.add(color);
          return { id: crypto.randomUUID(), name, color };
        });
        s.rounds = +v("#rounds"); s.snake = !!v("#snake");
      }
      s.timer = +v("#timer"); s.missing = v("#missing");
    }))) return false;
  clock = null;
  return true;
}
const forms = {
  "f-paste": async () => {
    const rows = parsePaste($("#paste").value, $("#layout").value), y = year;
    if (!rows.length) return toast("No picks found. Check the layout and paste again.");
    if (new Set(rows.map(r => r.player.toLowerCase())).size > COLORS.length) return toast("That looks like too many players. Try the other layout.");
    const d = draftIn = { year: y, rows, ready: false, compare: $("#usescores").value === "compare" }; render();
    let at = 0, done = 0;
    await Promise.all([1, 2, 3, 4, 5].map(async () => { while (at < rows.length) { await matchRow(rows[at++], y); if ($("#matched")) $("#matched").textContent = `${++done} of ${rows.length}`; } }));
    if (draftIn !== d) return;
    d.ready = true; render();
    const bad = rows.find(r => r.error); if (bad) toast(bad.error);
  },
  "f-import": async () => {
    const rows = draftIn.rows.filter(r => r.pick !== "skip");
    if (!rows.length) return toast("There are no picks to save.");
    const ok = await change(s => {
      const old = s.players, used = new Set(); s.players = [];
      const who = name => {
        let p = s.players.find(x => x.name.toLowerCase() === name.toLowerCase());
        if (!p) {
          const was = old.find(x => x.name.toLowerCase() === name.toLowerCase());
          let color = was && !used.has(was.color) ? was.color : COLORS.findIndex((_, c) => !used.has(c) && !old.some(x => x.color === c));
          if (color < 0) color = COLORS.findIndex((_, c) => !used.has(c));
          used.add(color); s.players.push(p = { id: was?.id ?? crypto.randomUUID(), name, color });
        }
        return p.id;
      };
      s.picks = rows.map(r => {
        const g = r.options[r.pick] || { title: r.title, rawg: null, released: null, image: null };
        return { pid: crypto.randomUUID(), player: who(r.player), title: g.title, rawg: g.rawg, released: g.released, image: g.image, override: draftIn.compare || r.score === "" ? null : +r.score, ...(draftIn.compare && r.score !== "" ? { sheet: +r.score } : {}) };
      });
      s.rounds = Math.max(...s.players.map(p => s.picks.filter(x => x.player === p.id).length));
      s.phase = "season"; s.imported = true;
    });
    if (!ok) return;
    draftIn = null; location.hash = "standings"; toast("Picks saved. Looking up scores, which can take a minute or two…", true);
    try { const r = await api("refresh", {}); scores = await load("scores"); toast(`Picks saved. Scores found for ${r.scored} of ${r.checked} games.`); }
    catch (e) { toast("Picks saved, but the score lookup failed: " + e.message); }
    render();
  },
  "f-season": async () => { if (await saveSeason()) { render(); toast("Season saved."); } },
  "f-key": async () => { try { await api("key", { key: $("#key").value }); admin.hasKey = true; pool = []; poolMsg = ""; render(); toast("Key saved."); } catch (e) { toast(e.message); } },
  "f-league": async () => { const name = $("#lname").value.trim(); if (name && await change((s, l) => { l.name = name; })) { render(); toast("Name saved."); } },
  "f-new": async () => {
    const y = +$("#newyear").value, from = season();
    if (league.seasons.some(s => s.year === y)) return toast(`${y} already exists.`);
    if (await change((s, l) => {
      l.seasons.push({ year: y, phase: "setup", rounds: from?.rounds ?? 10, snake: from?.snake ?? true, timer: from?.timer ?? 90, drop: 2, missing: from?.missing ?? "ignore", players: copy(from?.players ?? []), picks: [] });
      l.seasons.sort((a, b) => b.year - a.year);
    })) { year = y; pool = []; poolMsg = ""; clock = null; render(); scrollTo(0, 0); }
  },
  "f-edit": async () => {
    const title = $("#e-title").value.trim(), sc = $("#e-score").value, date = $("#e-date").value, mc = $("#e-mc").value.trim(), lead = $("#e-lead"), status = $("#e-status").value;
    if (mc && !isMc(mc)) return toast("That link should start with https://www.metacritic.com/");
    if (title && await change(s => { const p = s.picks[editing]; p.title = title; p.override = sc === "" ? null : +sc; p.date = date || null; p.mc = mc || null; if (lead) p.lead = lead.value || null; p.status = status || null; })) { $("#dlg").close(); render(); }
  },
};
document.addEventListener("submit", e => { e.preventDefault(); forms[e.target.id]?.(); });
addEventListener("hashchange", () => { render(); scrollTo(0, 0); });

/* ---------- start ---------- */
const load = async f => { const r = await fetch(`data/${f}.json?t=${Date.now()}`); if (!r.ok) throw Error(r.status); return r.json(); };
(async () => {
  try { [league, scores] = await Promise.all([load("league"), load("scores")]); }
  catch { $("#app").innerHTML = `<p class="empty">The league couldn't be loaded. Reload the page to try again.</p>`; return; }
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) try { admin = await api("status"); } catch { /* read-only copy */ }
  year = league.seasons[0]?.year ?? null;
  render();
})();
