// Self Geo Guessing: the game server. Runs as a Supabase Edge Function in production
// (supabase/functions/api) and on a local Cloudflare dev server for tests (src/worker.js).
// env.DB is a small D1-style database handle; the SQL works in both Postgres and SQLite.
import { PLACES } from "./places.js";

const ROUNDS = 5;
const ROUND_MS = 60_000;
const GRACE_MS = 5_000;      // network slack before a guess counts as late
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const SCALE_KM = 2000;       // points = 1000 * e^(-d / s)
const PERFECT_KM = 20;       // 1% of s: full 1,000 points
const MAX_FETCHES = 90;      // Street View lookups per request (these lookups are free at Google)
const FIND_RADIUS_M = 100;   // a random point counts only if Street View has a photo this close

// Google's free allowance per calendar month (Pacific time). The game pauses itself at 90% of
// either one, so it never reaches the part that costs money. Check the numbers if Google changes them:
// https://developers.google.com/maps/billing-and-pricing/pricing
const FREE_PER_MONTH = { pano: 5_000, map: 10_000 }; // Dynamic Street View, Dynamic Maps
const STOP_AT = 0.9;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-player-token, authorization, apikey, x-client-info",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

// path: the part after ".../api", e.g. "/state"
export async function handleApi(req, env, path) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  let res;
  try {
    res = await route(req, env, new URL(req.url), path);
  } catch (e) {
    if (e instanceof HttpError) res = json({ error: e.message }, e.status);
    else { console.error(e); res = json({ error: "Something went wrong on the server." }, 500); }
  }
  res.headers.set("cache-control", "no-store");
  for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
  return res;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

async function route(req, env, url, path) {
  const p = "/api" + path, m = req.method;
  if (p === "/api/groups" && m === "POST") return createGroup(req, env);
  if (p === "/api/join-info" && m === "GET") return joinInfo(env, url.searchParams.get("code"));
  if (p === "/api/join" && m === "POST") return join(req, env);
  const me = await auth(req, env);
  if (p === "/api/state" && m === "GET") return state(env, me);
  if (p === "/api/play" && m === "POST") return play(env, me);
  if (p === "/api/google" && m === "POST") return googleLoad(req, env);
  if (p === "/api/start" && m === "POST") return start(req, env, me);
  if (p === "/api/guess" && m === "POST") return guess(req, env, me);
  if (p === "/api/day" && m === "GET") return day(env, me, url.searchParams.get("date"));
  if (p === "/api/standings" && m === "GET") return standings(env, me);
  if (p === "/api/players" && m === "POST") return setPlayers(req, env, me);
  if (p === "/api/delete-group" && m === "POST") return deleteGroup(env, me);
  throw new HttpError(404, "Not found");
}

// ---------- helpers ----------
const rid = (bytes = 18) => {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const joinCode = () => {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => abc[b % abc.length]).join("");
};
export const todayIn = (tz, now = Date.now()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
export const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const validTz = (tz) => { try { todayIn(tz); return true; } catch { return false; } };
const cleanName = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
async function body(req) { try { return await req.json(); } catch { throw new HttpError(400, "Bad request"); } }

export function haversineKm(a, b, c, d) {
  const R = 6371.0088, r = Math.PI / 180;
  const x = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}
export const pointsFor = (km) => (km == null ? 0 : km <= PERFECT_KM ? 1000 : Math.round(1000 * Math.exp(-km / SCALE_KM)));

async function auth(req, env) {
  const token = req.headers.get("x-player-token") || "";
  if (!token) throw new HttpError(401, "Not signed in");
  const me = await env.DB.prepare(
    `SELECT m.id, m.name, m.color, m.token, g.id AS group_id, g.name AS group_name, g.join_code, g.players,
            (SELECT m2.id FROM members m2 WHERE m2.group_id = g.id ORDER BY m2.created_at LIMIT 1) AS creator_id
     FROM members m JOIN groups g ON g.id = m.group_id WHERE m.token = ?`
  ).bind(token).first();
  if (!me) throw new HttpError(401, "This link is not valid any more");
  return me;
}

const clampPlayers = (n) => Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, Math.round(Number(n)) || 0));

// ---------- sessions (stored as "groups") ----------
async function createGroup(req, env) {
  const b = await body(req);
  const groupName = cleanName(b.groupName, 40), name = cleanName(b.name, 20);
  const players = clampPlayers(b.players);
  const tz = validTz(b.tz) ? b.tz : "UTC";
  if (!groupName || !name) throw new HttpError(400, "Pick a session name and your name.");
  if (!players) throw new HttpError(400, `Pick ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
  const gid = rid(9), mid = rid(9), token = rid(24), code = joinCode(), now = Date.now(), today = todayIn(tz);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO groups (id,name,tz,join_code,start_date,created_at,players) VALUES (?,?,?,?,?,?,?)")
      .bind(gid, groupName, tz, code, today, now, players),
    env.DB.prepare("INSERT INTO members (id,group_id,name,token,color,joined_date,created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(mid, gid, name, token, 0, today, now),
  ]);
  return json({ token, joinCode: code });
}

async function joinInfo(env, code) {
  const g = await env.DB.prepare("SELECT id, name, players FROM groups WHERE join_code = ?").bind(String(code || "").toUpperCase()).first();
  if (!g) throw new HttpError(404, "This invite link doesn't match any session.");
  const { results } = await env.DB.prepare("SELECT name FROM members WHERE group_id = ? ORDER BY created_at").bind(g.id).all();
  return json({ groupName: g.name, players: g.players, members: results.map((r) => r.name), full: results.length >= g.players });
}

async function join(req, env) {
  const b = await body(req);
  const name = cleanName(b.name, 20);
  if (!name) throw new HttpError(400, "Type your name.");
  const g = await env.DB.prepare("SELECT * FROM groups WHERE join_code = ?").bind(String(b.code || "").toUpperCase()).first();
  if (!g) throw new HttpError(404, "This invite link doesn't match any session.");
  const { results } = await env.DB.prepare("SELECT name, color FROM members WHERE group_id = ?").bind(g.id).all();
  if (results.length >= g.players) throw new HttpError(409, `This session is full (${g.players} players).`);
  if (results.some((r) => r.name.toLowerCase() === name.toLowerCase()))
    throw new HttpError(409, "Someone in this session already has that name. If it's you, open your own link instead.");
  const used = new Set(results.map((r) => r.color));
  let color = 0; while (used.has(color)) color++;
  const token = rid(24);
  await env.DB.prepare("INSERT INTO members (id,group_id,name,token,color,joined_date,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(rid(9), g.id, name, token, color, todayIn(g.tz), Date.now()).run();
  return json({ token });
}

// The creator can delete the whole session, for everyone: its places, guesses and players.
// Everyone's links stop working; their phones drop the session next time they open the game.
async function deleteGroup(env, me) {
  if (me.id !== me.creator_id) throw new HttpError(403, "Only the person who started the session can delete it for everyone.");
  const g = me.group_id;
  for (const t of ["days", "guesses", "rounds", "members"]) await env.DB.prepare(`DELETE FROM ${t} WHERE group_id = ?`).bind(g).run();
  await env.DB.prepare("DELETE FROM groups WHERE id = ?").bind(g).run();
  return json({ deleted: true });
}

// The creator can change the number of players, e.g. when someone never joins.
async function setPlayers(req, env, me) {
  if (me.id !== me.creator_id) throw new HttpError(403, "Only the person who started the session can change this.");
  const players = clampPlayers((await body(req)).players);
  const n = (await env.DB.prepare("SELECT CAST(COUNT(*) AS INTEGER) AS n FROM members WHERE group_id = ?").bind(me.group_id).first()).n;
  if (!players || players < n) throw new HttpError(400, `Pick between ${Math.max(n, MIN_PLAYERS)} and ${MAX_PLAYERS}.`);
  await env.DB.prepare("UPDATE groups SET players = ? WHERE id = ?").bind(players, me.group_id).run();
  return json({ players });
}

// ---------- challenges ----------
// A session plays one challenge (5 places) at a time. When every player has finished it, it is
// revealed and the next challenge opens. Challenges are stored under a key "0001", "0002", …
// (in the column named date, from the first version, which had one challenge per calendar day).
const keyOf = (n) => String(n).padStart(4, "0");

async function loadGroup(env, me) {
  const [members, done, revealed] = await env.DB.batch([
    env.DB.prepare("SELECT id, name, color FROM members WHERE group_id = ? ORDER BY created_at").bind(me.group_id),
    env.DB.prepare("SELECT member_id, date, CAST(COUNT(*) AS INTEGER) AS n FROM guesses WHERE group_id = ? AND guessed_at IS NOT NULL GROUP BY member_id, date").bind(me.group_id),
    env.DB.prepare("SELECT date FROM days WHERE group_id = ? ORDER BY date").bind(me.group_id),
  ]);
  const finished = new Set(done.results.filter((r) => r.n >= ROUNDS).map((r) => r.member_id + "|" + r.date));
  const g = { members: members.results, finished, revealed: revealed.results.map((r) => r.date) };
  // The open challenge is the first one not yet revealed. Reveal it if everyone is done
  // (this also catches a lowered player count), then the next one opens.
  const firstOpen = () => { let n = 1; while (g.revealed.includes(keyOf(n))) n++; return keyOf(n); };
  let cur = firstOpen();
  while (g.members.length >= me.players && g.members.every((m) => finished.has(m.id + "|" + cur))) {
    await env.DB.prepare("INSERT INTO days (group_id, date, revealed_at) VALUES (?,?,?) ON CONFLICT DO NOTHING").bind(me.group_id, cur, Date.now()).run();
    g.revealed.push(cur);
    g.revealed.sort();
    cur = firstOpen();
  }
  g.current = cur;
  return g;
}

function challengeInfo(me, g, key) {
  const revealed = g.revealed.includes(key);
  const playedBy = g.members.filter((m) => g.finished.has(m.id + "|" + key));
  return {
    date: key,
    number: Number(key),
    revealed,
    playedBy: playedBy.map((m) => m.name),
    waitingOn: revealed ? [] : g.members.filter((m) => !g.finished.has(m.id + "|" + key)).map((m) => m.name),
    waitingToJoin: revealed ? 0 : Math.max(0, me.players - g.members.length),
    mine: g.finished.has(me.id + "|" + key) ? "done" : "todo",
  };
}

async function state(env, me) {
  const g = await loadGroup(env, me);
  return json({
    me: { name: me.name, color: me.color, creator: me.id === me.creator_id },
    group: { name: me.group_name, joinCode: me.join_code, players: me.players },
    members: g.members.map((m) => ({ name: m.name, color: m.color })),
    current: challengeInfo(me, g, g.current),
    history: g.revealed.slice().reverse().map((k) => challengeInfo(me, g, k)),
    mock: isMock(env),
    rounds: ROUNDS,
    roundSeconds: ROUND_MS / 1000,
  });
}

// ---------- Google's free allowance ----------
// The page asks here before it creates a Street View viewer or a map, the two things Google charges
// for. Each one is counted; near the end of the free allowance the answer is no and the game pauses
// until the next month. The Google key is only handed out together with a yes.
async function googleLoad(req, env) {
  const b = await body(req);
  const month = todayIn("America/Los_Angeles").slice(0, 7);
  for (const kind of ["pano", "map"]) {
    if (!b[kind]) continue;
    // Count and check in one step, so players loading at the same moment can't slip past the limit.
    const row = await env.DB.prepare(
      `INSERT INTO google_loads (month, kind, n) VALUES (?, ?, 1)
       ON CONFLICT (month, kind) DO UPDATE SET n = google_loads.n + 1 WHERE google_loads.n < ? RETURNING n`
    ).bind(month, kind, Math.floor(FREE_PER_MONTH[kind] * STOP_AT)).first();
    if (!row) {
      const [y, mo] = month.split("-").map(Number);
      const back = new Date(Date.UTC(y, mo, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
      throw new HttpError(429, `The game is paused until ${back}: this month's free Google ${kind === "pano" ? "Street View" : "Maps"} allowance is almost used up.`);
    }
  }
  return json({ key: isMock(env) ? "" : env.GOOGLE_MAPS_BROWSER_KEY });
}

// ---------- playing ----------
// Returns the round this player should see now, in the session's open challenge.
async function play(env, me) {
  const g = await loadGroup(env, me);
  const date = g.current;
  const { results: rows } = await env.DB.prepare(
    "SELECT idx, started_at, guessed_at FROM guesses WHERE member_id = ? AND date = ? ORDER BY idx"
  ).bind(me.id, date).all();
  const timedOut = [];
  if (rows.filter((r) => r.guessed_at != null).length >= ROUNDS) return json({ caughtUp: true, timedOut });

  const rounds = await ensureDay(env, me, date);
  if (rounds.length < ROUNDS) return json({ generating: true, found: rounds.length, date });

  for (let idx = 0; idx < ROUNDS; idx++) {
    const row = rows.find((r) => r.idx === idx);
    if (row && row.guessed_at != null) continue;
    if (row && Date.now() - row.started_at > ROUND_MS + GRACE_MS) {
      await finishGuess(env, me, date, idx, row.started_at, null, null, rounds[idx]); // closed the app and ran out of time
      timedOut.push(idx + 1);
      continue;
    }
    const imageId = await currentPano(env, rounds[idx]);
    return json({
      date,
      number: Number(date),
      idx,
      imageId,
      startedAt: row ? row.started_at : null,
      remainingMs: row ? Math.max(0, ROUND_MS - (Date.now() - row.started_at)) : ROUND_MS,
      timedOut,
      mock: imageId.startsWith("mock:"),
    });
  }
  return json({ caughtUp: true, timedOut });
}

// The clock starts when the panorama is on screen. Calling again never restarts it.
async function start(req, env, me) {
  const { date, idx } = await body(req);
  await requireRound(env, me, date, idx);
  await env.DB.prepare("INSERT INTO guesses (member_id, group_id, date, idx, started_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING")
    .bind(me.id, me.group_id, date, idx, Date.now()).run();
  const row = await env.DB.prepare("SELECT started_at FROM guesses WHERE member_id=? AND date=? AND idx=?").bind(me.id, date, idx).first();
  return json({ startedAt: row.started_at, remainingMs: Math.max(0, ROUND_MS - (Date.now() - row.started_at)) });
}

async function requireRound(env, me, date, idx) {
  const r = await env.DB.prepare("SELECT * FROM rounds WHERE group_id=? AND date=? AND idx=?").bind(me.group_id, date, idx).first();
  if (!r) throw new HttpError(404, "No such round");
  return r;
}

async function guess(req, env, me) {
  const b = await body(req);
  const round = await requireRound(env, me, b.date, b.idx);
  const row = await env.DB.prepare("SELECT * FROM guesses WHERE member_id=? AND date=? AND idx=?").bind(me.id, b.date, b.idx).first();
  if (!row) throw new HttpError(409, "This round hasn't started.");
  if (row.guessed_at != null) return json(await roundResult(env, me, b.date, b.idx, round)); // already saved: same answer again
  const ok = Number.isFinite(b.lat) && Number.isFinite(b.lng) && Math.abs(b.lat) <= 90;
  const late = Date.now() - row.started_at > ROUND_MS + GRACE_MS;
  const lng = ok ? ((((b.lng + 180) % 360) + 360) % 360) - 180 : null;
  await finishGuess(env, me, b.date, b.idx, row.started_at, ok && !late ? b.lat : null, ok && !late ? lng : null, round);
  return json(await roundResult(env, me, b.date, b.idx, round));
}

async function finishGuess(env, me, date, idx, startedAt, lat, lng, round) {
  const now = Date.now();
  const km = lat == null ? null : haversineKm(lat, lng, round.lat, round.lng);
  const seconds = Math.min(ROUND_MS, now - startedAt) / 1000;
  await env.DB.prepare(
    "UPDATE guesses SET guessed_at=?, lat=?, lng=?, distance_km=?, points=?, seconds=? WHERE member_id=? AND date=? AND idx=? AND guessed_at IS NULL"
  ).bind(now, lat, lng, km, pointsFor(km), seconds, me.id, date, idx).run();
}

async function roundResult(env, me, date, idx, round) {
  const row = await env.DB.prepare("SELECT * FROM guesses WHERE member_id=? AND date=? AND idx=?").bind(me.id, date, idx).first();
  const { results } = await env.DB.prepare(
    "SELECT points, seconds FROM guesses WHERE member_id=? AND date=? AND guessed_at IS NOT NULL"
  ).bind(me.id, date).all();
  return {
    date, idx, number: Number(date),
    answer: { lat: round.lat, lng: round.lng, place: round.place, imageId: round.image_id },
    pin: row.lat == null ? null : { lat: row.lat, lng: row.lng },
    distanceKm: row.distance_km, points: row.points, seconds: row.seconds,
    dayDone: results.length >= ROUNDS,
    dayTotal: results.reduce((s, r) => s + r.points, 0),
  };
}

// ---------- results ----------
async function day(env, me, date) {
  if (!/^\d{4}$/.test(date || "")) throw new HttpError(400, "Bad challenge");
  const g = await loadGroup(env, me);
  if (date > g.current) throw new HttpError(404, "This challenge hasn't started yet.");
  const info = challengeInfo(me, g, date);
  const [{ results: rounds }, { results: guesses }] = await env.DB.batch([
    env.DB.prepare("SELECT idx, image_id, lat, lng, place FROM rounds WHERE group_id=? AND date=? ORDER BY idx").bind(me.group_id, date),
    env.DB.prepare(
      `SELECT g.idx, g.lat, g.lng, g.distance_km, g.points, g.seconds, m.name, m.color, CASE WHEN m.id = ? THEN 1 ELSE 0 END AS me
       FROM guesses g JOIN members m ON m.id = g.member_id
       WHERE g.group_id=? AND g.date=? AND g.guessed_at IS NOT NULL ORDER BY g.idx`
    ).bind(me.id, me.group_id, date),
  ]);
  // Before the reveal: only your own rounds, and only the answers to rounds you have guessed.
  const visible = info.revealed ? guesses : guesses.filter((x) => x.me);
  const known = new Set(visible.map((x) => x.idx));
  const board = {};
  for (const x of visible) {
    const b = (board[x.name] ||= { name: x.name, color: x.color, total: 0, seconds: 0, rounds: [] });
    b.total += x.points; b.seconds += x.seconds; b.rounds[x.idx] = x.points;
  }
  return json({
    ...info,
    nextOpen: info.revealed && g.current > date, // the next challenge is ready to play
    rounds: rounds.filter((r) => known.has(r.idx)).map((r) => ({ idx: r.idx, lat: r.lat, lng: r.lng, place: r.place, imageId: r.image_id })),
    guesses: visible.map(({ me: _m, ...x }) => x),
    board: Object.values(board).sort((a, b) => b.total - a.total || a.seconds - b.seconds),
  });
}

async function standings(env, me) {
  await loadGroup(env, me); // makes sure a just-finished challenge counts
  const { results } = await env.DB.prepare(
    `SELECT g.date, m.name, m.color, CAST(SUM(g.points) AS INTEGER) AS total, CAST(SUM(g.seconds) AS FLOAT) AS seconds
     FROM guesses g JOIN members m ON m.id = g.member_id JOIN days d ON d.group_id = g.group_id AND d.date = g.date
     WHERE g.group_id = ? AND g.guessed_at IS NOT NULL GROUP BY g.date, m.id`
  ).bind(me.group_id).all();
  const byKey = {};
  for (const r of results) (byKey[r.date] ||= []).push(r);
  const table = {};
  for (const rows of Object.values(byKey)) {
    rows.sort((a, b) => b.total - a.total || a.seconds - b.seconds);
    rows.forEach((r, i) => {
      const t = (table[r.name] ||= { name: r.name, color: r.color, total: 0, wins: 0, played: 0, best: 0 });
      t.total += r.total; t.played++; t.best = Math.max(t.best, r.total);
      if (i === 0 && rows.length > 1) t.wins++;
    });
  }
  for (const t of Object.values(table)) t.average = Math.round(t.total / t.played);
  return json({ challenges: Object.keys(byKey).length, table: Object.values(table).sort((a, b) => b.wins - a.wins || b.total - a.total) });
}

// ---------- the picker ----------
// Without both Google keys the game runs on placeholder pictures (local testing).
const isMock = (env) => !env.GOOGLE_MAPS_SERVER_KEY || !env.GOOGLE_MAPS_BROWSER_KEY;
const PANO = "gsv:"; // image ids of Google Street View photos; ids without it are old Mapillary photos

// Picks 5 random Street View places for a challenge, from 5 different countries, and keeps them in
// the database. Runs the first time anyone in the session needs the challenge; if it takes long to
// find coverage, it saves what it has and the page asks again.
async function ensureDay(env, me, date) {
  const load = async () =>
    (await env.DB.prepare("SELECT * FROM rounds WHERE group_id=? AND date=? ORDER BY idx").bind(me.group_id, date).all()).results;
  let rounds = await load();
  const used = new Set(rounds.map((r) => r.country));
  const budget = { left: MAX_FETCHES };
  while (rounds.length < ROUNDS) {
    const p = await pickPlace(env, used, budget);
    if (!p) break;
    await env.DB.prepare("INSERT INTO rounds (group_id,date,idx,image_id,lat,lng,place,country) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
      .bind(me.group_id, date, rounds.length, p.id, p.lat, p.lng, p.place, p.country).run();
    rounds = await load(); // another player may have filled it at the same moment
    rounds.forEach((r) => used.add(r.country));
  }
  return rounds;
}

// One random place in a country that isn't in `used` yet, or null when the budget runs out.
async function pickPlace(env, used, budget) {
  while (budget.left > 0) {
    const pool = PLACES.filter((p) => !used.has(p[1]));
    if (!pool.length) return null;
    const [name, country, lat0, lng0] = pool[Math.floor(Math.random() * pool.length)];
    const near = (size) => ({
      lat: lat0 + (Math.random() - 0.5) * size,
      lng: lng0 + ((Math.random() - 0.5) * size) / Math.max(0.2, Math.cos((lat0 * Math.PI) / 180)),
    });
    let found = null;
    for (const size of [0.1, 0.1, 0.4]) { // first look near the centre, then wider
      if (isMock(env)) { found = { id: `mock:${name}`, ...near(size) }; break; }
      const points = Array.from({ length: Math.min(6, budget.left) }, () => near(size));
      budget.left -= points.length;
      const panos = await Promise.all(points.map((p) => findPano(env, p.lat, p.lng, FIND_RADIUS_M).catch(() => null)));
      const hit = panos.findIndex((x) => x?.google); // Google's own photos, so players can walk around
      if (hit >= 0) { found = { id: panos[hit].id, ...points[hit] }; break; }
    }
    if (!found) { used.add(country); continue; } // no coverage there; try another country
    const km = haversineKm(lat0, lng0, found.lat, found.lng);
    // The answer is our own random point, at most 100 m from the photo: Google's terms allow
    // keeping photo ids, but not the coordinates Google returns.
    return { ...found, country, place: km < 8 ? `${name}, ${country}` : `${Math.round(km)} km from ${name}, ${country}` };
  }
  return null;
}

// The photo to show for a round. Google's photo ids can change over time, and challenges opened
// before the move to Google hold Mapillary ids: both get the nearest Street View photo instead.
// The answer stays the same, so guesses already made stay fair.
async function currentPano(env, round) {
  const id = round.image_id;
  if (isMock(env) || id.startsWith("mock:")) return id;
  try {
    if (id.startsWith(PANO) && (await streetView(env, { pano: id.slice(PANO.length) }))) return id;
    let next = null;
    for (const radius of [FIND_RADIUS_M, 1000, 10_000, 50_000]) {
      next = await findPano(env, round.lat, round.lng, radius);
      if (next) break;
    }
    if (next) return replaceRound(env, round, { ...round, id: next.id });
    // Nothing within 50 km (rare): a new place for whoever still has to play this round.
    const { results } = await env.DB.prepare("SELECT country FROM rounds WHERE group_id=? AND date=?").bind(round.group_id, round.date).all();
    const p = await pickPlace(env, new Set(results.map((r) => r.country)), { left: MAX_FETCHES });
    if (p) return replaceRound(env, round, p);
  } catch (e) { console.error("street view", e.message); }
  if (id.startsWith(PANO)) return id; // Google didn't answer the check: the photo most likely still works
  throw new HttpError(503, "Couldn't reach Street View right now. Try again in a minute.");
}

async function replaceRound(env, round, p) {
  await env.DB.prepare("UPDATE rounds SET image_id=?, lat=?, lng=?, place=?, country=? WHERE group_id=? AND date=? AND idx=? AND image_id=?")
    .bind(p.id, p.lat, p.lng, p.place, p.country, round.group_id, round.date, round.idx, round.image_id).run();
  // if another player got here first, everyone uses theirs
  const row = await env.DB.prepare("SELECT image_id FROM rounds WHERE group_id=? AND date=? AND idx=?").bind(round.group_id, round.date, round.idx).first();
  return row.image_id;
}

async function findPano(env, lat, lng, radius) {
  const d = await streetView(env, { location: `${lat.toFixed(6)},${lng.toFixed(6)}`, radius: String(radius), source: "outdoor" });
  return d && { id: PANO + d.pano_id, google: /google/i.test(d.copyright || "") };
}

// Street View metadata lookup. Free and unlimited. Null when there is no photo; throws when Google refuses.
async function streetView(env, params) {
  const q = new URLSearchParams({ ...params, key: env.GOOGLE_MAPS_SERVER_KEY });
  const res = await fetch("https://maps.googleapis.com/maps/api/streetview/metadata?" + q);
  const d = await res.json();
  if (d.status === "OK") return d;
  if (d.status === "ZERO_RESULTS" || d.status === "NOT_FOUND") return null;
  console.log("street view", d.status, d.error_message || "");
  throw new Error(d.status);
}
