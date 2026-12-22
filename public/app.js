// Self Geo Guessing: the phone page. Plain JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const app = $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtKm = (km) => (km == null ? "no pin" : km < 1 ? `${Math.round(km * 1000)} m` : km < 100 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`);
const fmtPts = (n) => Number(n || 0).toLocaleString();
const fmtSecs = (s) => `${Math.round(s ?? 0)} s`;
const fmtDate = (d) => new Date(d + "T12:00:00Z").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

// One phone can be in many sessions. Each session gives this phone a secret player token.
const SESSIONS_KEY = "sgg.sessions", NAME_KEY = "sgg.name";
let sessions = JSON.parse(localStorage.getItem(SESSIONS_KEY) || "[]"); // [{ token, name }]
if (localStorage.getItem("sgg.token")) { // from the first version, one session per phone
  sessions.push({ token: localStorage.getItem("sgg.token"), name: "" });
  localStorage.removeItem("sgg.token");
}
const saveSessions = () => localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
saveSessions();
function addSession(t, name = "") {
  if (!sessions.some((x) => x.token === t)) sessions.unshift({ token: t, name });
  saveSessions();
}
let token = null; // the session on screen
let S = null;     // its last /api/state

// ---------- api ----------
const API = (window.SGG_CONFIG?.api || "/api").replace(/\/$/, "");
async function api(path, data, tok = token) {
  const res = await fetch(API + "/" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(tok ? { "x-player-token": tok } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(out.error || "Network problem, try again."); e.status = res.status; throw e; }
  return out;
}

function toast(msg, ms = 2600) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

async function share(text, url) {
  const full = url ? `${text}\n${url}` : text;
  if (navigator.share) { try { await navigator.share(url ? { text, url } : { text }); return; } catch (e) { if (e.name === "AbortError") return; } }
  try { await navigator.clipboard.writeText(full); toast("Copied. Paste it in your group chat."); }
  catch { prompt("Copy this:", full); }
}

const brand = `<div class="brand"><img src="icon.svg" alt="">Self Geo Guessing</div>`;
const loading = (msg = "Loading…") => { app.innerHTML = `<div class="spinner"></div><p class="center muted">${esc(msg)}</p>`; };

// ---------- start-up ----------
async function boot() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, "", location.pathname);
  if (h.get("me")) { addSession(h.get("me")); return openSession(h.get("me")); }
  if (h.get("join")) return showJoin(h.get("join"));
  return showSessions();
}

// ---------- all sessions ----------
let editing = false; // the sessions list in "delete" mode
async function showSessions() {
  closePlay();
  token = null; S = null;
  if (!sessions.length) return showNewSession(true);
  loading();
  const states = await Promise.all(sessions.map((x) => api("state", undefined, x.token).catch((e) => ({ error: e }))));
  // drop sessions whose link no longer works
  states.forEach((st, i) => { if (st.error?.status === 401) sessions[i].dead = true; });
  const gone = sessions.filter((x) => x.dead && x.name).map((x) => `"${x.name}"`);
  if (gone.length) toast(`${gone.join(", ")} ${gone.length === 1 ? "was" : "were"} deleted by the person who started ${gone.length === 1 ? "it" : "them"}.`, 4000);
  const live = sessions.map((x, i) => ({ ...x, st: states[i] })).filter((x) => !x.dead);
  sessions = sessions.filter((x) => !x.dead);
  live.forEach((x) => { if (x.st.group) { x.name = x.st.group.name; sessions.find((y) => y.token === x.token).name = x.name; } });
  saveSessions();
  const order = (x) => (!x.st.current ? 2 : x.st.current.mine === "todo" ? 0 : 1); // your turn first
  live.sort((a, b) => order(a) - order(b));
  const card = (x) => {
    if (!editing) return cardView(x);
    const forAll = x.st.me?.creator;
    return `<div class="card"><div class="row between"><div><h3>${esc(x.st.group?.name || x.name || "Session")}</h3><p class="small muted" style="margin:0">${esc((x.st.members || []).map((m) => m.name).join(", "))}</p></div>
      <button class="btn danger" data-remove="${esc(x.token)}" data-all="${forAll ? 1 : ""}">${forAll ? "Delete for everyone" : "Remove from my phone"}</button></div>
      ${forAll ? `<p class="small muted" style="margin:8px 0 0">You started it, so deleting it removes it for all players.</p>` : `<p class="small muted" style="margin:8px 0 0">Only ${esc(x.st.members?.[0]?.name || "whoever started it")} can delete it for everyone.</p>`}</div>`;
  };
  const cardView = (x) => {
    if (!x.st.group) return `<div class="card"><h3>${esc(x.name || "Session")}</h3><p class="muted small">Couldn't load it right now.</p></div>`;
    const st = x.st, c = st.current;
    const status = c.mine === "todo" ? `<span class="chip todo">Your turn</span>` : `<span class="chip">Waiting</span>`;
    const sub = c.mine === "todo"
      ? `Challenge ${c.number} is ready to play`
      : waitingText(c);
    return `<button class="card session" data-token="${esc(x.token)}">
      <div class="row between"><h3>${esc(st.group.name)}</h3>${status}</div>
      <div class="row wrap small" style="gap:10px">${st.members.map((m) => `<span class="row" style="gap:5px"><span class="dot c${m.color}"></span>${esc(m.name)}</span>`).join("")}${st.members.length < st.group.players ? `<span class="muted">+${st.group.players - st.members.length} invited</span>` : ""}</div>
      <p class="small muted" style="margin:8px 0 0">${esc(sub)}${st.history.length ? ` · ${st.history.length} finished` : ""}</p>
    </button>`;
  };
  app.innerHTML = `${brand}
    <div class="row between"><h1>Your sessions</h1>${live.length ? `<button class="btn ghost" id="edit" style="min-height:38px;padding:6px 12px">${editing ? "Done" : "Edit"}</button>` : ""}</div>
    <button class="btn primary big" id="new" style="margin:10px 0 4px">+ New session</button>
    ${live.map(card).join("")}
    <p class="small muted" style="margin-top:18px">Street photos © Mapillary contributors (CC BY-SA). Maps © OpenStreetMap contributors.</p>`;
  $("#new").onclick = () => showNewSession(false);
  $("#edit")?.addEventListener("click", () => { editing = !editing; showSessions(); });
  for (const b of app.querySelectorAll("[data-token]")) b.onclick = () => openSession(b.dataset.token);
  for (const b of app.querySelectorAll("[data-remove]")) b.onclick = async () => {
    const x = live.find((y) => y.token === b.dataset.remove);
    const name = x?.st.group?.name || x?.name || "this session";
    if (b.dataset.all) {
      if (!confirm(`Delete "${name}" for everyone?\n\nAll its places, scores and players are deleted, and nobody can play it any more. This can't be undone.`)) return;
      b.disabled = true;
      try { await api("delete-group", {}, x.token); }
      catch (e) { if (e.status !== 401) { toast(e.message); b.disabled = false; return; } }
      toast(`"${name}" was deleted for everyone.`);
    } else if (!confirm(`Remove "${name}" from this phone?\n\nThe other players can keep playing it. To get it back later, you'd need your personal link for it.`)) return;
    sessions = sessions.filter((y) => y.token !== b.dataset.remove);
    saveSessions();
    if (!sessions.length) editing = false;
    showSessions();
  };
}

function waitingText(c) {
  const parts = [];
  if (c.waitingOn.length) parts.push(`Waiting for ${c.waitingOn.join(", ")}`);
  if (c.waitingToJoin) parts.push(`${c.waitingToJoin} ${c.waitingToJoin === 1 ? "player hasn't" : "players haven't"} joined yet`);
  return parts.join(" · ") || "Opening the results…";
}

function showNewSession(first) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  app.innerHTML = `${brand}
    ${first ? `<h1>Five places, guessed with friends.</h1>
    <p class="muted">Each round shows 5 random street views from anywhere in the world. Everyone plays when it suits them, and once all players are done the results open and the next 5 places start.</p>` : `<h1>New session</h1><p class="muted">For example one with a friend, one with your family.</p>`}
    <form class="card" id="f">
      <label for="gname">Session name</label><input id="gname" type="text" maxlength="40" placeholder="Family" required>
      <label for="name">Your name</label><input id="name" type="text" maxlength="20" placeholder="Luca" required autocomplete="nickname" value="${esc(localStorage.getItem(NAME_KEY) || "")}">
      <label>Players, you included</label>
      <div class="stepper"><button type="button" class="btn" id="minus" aria-label="Fewer">−</button><b id="pcount">2</b><button type="button" class="btn" id="plus" aria-label="More">+</button></div>
      <p class="small muted" style="margin-top:8px">The next 5 places start once all of them have played.</p>
      <button class="btn primary big" style="margin-top:6px" id="create">Create session</button>
      <div class="error" id="err"></div>
    </form>
    ${first ? `<p class="small muted center">Got an invite? Open the link your friend sent you.</p>` : `<button class="btn" id="back">Back</button>`}`;
  let players = 2;
  const show = () => { $("#pcount").textContent = players; };
  $("#minus").onclick = () => { players = Math.max(2, players - 1); show(); };
  $("#plus").onclick = () => { players = Math.min(8, players + 1); show(); };
  $("#back")?.addEventListener("click", showSessions);
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("#create"); btn.disabled = true;
    try {
      const r = await api("groups", { groupName: $("#gname").value, name: $("#name").value, players, tz }, null);
      localStorage.setItem(NAME_KEY, $("#name").value.trim());
      addSession(r.token, $("#gname").value.trim());
      openSession(r.token, { justCreated: true });
    } catch (err) { $("#err").textContent = err.message; btn.disabled = false; }
  };
}

async function showJoin(code) {
  loading();
  let info;
  try { info = await api("join-info?code=" + encodeURIComponent(code), undefined, null); }
  catch (e) { app.innerHTML = `${brand}<h1>Hmm.</h1><p>${esc(e.message)}</p><button class="btn" id="new">Go to your sessions</button>`; $("#new").onclick = showSessions; return; }
  if (info.full) { app.innerHTML = `${brand}<h1>${esc(info.groupName)} is full</h1><p class="muted">This session is for ${info.players} players: ${esc(info.members.join(", "))}.</p><button class="btn" id="new">Go to your sessions</button>`; $("#new").onclick = showSessions; return; }
  app.innerHTML = `${brand}
    <h1>Join ${esc(info.groupName)}</h1>
    <p class="muted">${esc(info.members.join(", "))} invited you. A session for ${info.players} players.</p>
    <form class="card" id="f">
      <label for="name">Your name</label><input id="name" type="text" maxlength="20" required autocomplete="nickname" value="${esc(localStorage.getItem(NAME_KEY) || "")}">
      <button class="btn primary big" style="margin-top:14px">Join</button>
      <div class="error" id="err"></div>
      <p class="small muted" style="margin:12px 0 0">No account or password. This phone remembers you.</p>
    </form>
    ${sessions.length ? `<button class="btn" id="back">Go to your sessions instead</button>` : ""}`;
  $("#back")?.addEventListener("click", showSessions);
  $("#name").focus();
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("#f button"); btn.disabled = true;
    try {
      const r = await api("join", { code, name: $("#name").value }, null);
      localStorage.setItem(NAME_KEY, $("#name").value.trim());
      addSession(r.token, info.groupName);
      openSession(r.token);
    } catch (err) { $("#err").textContent = err.message; btn.disabled = false; }
  };
}

// ---------- one session ----------
const HOME = location.origin + location.pathname.replace(/index\.html$/, "");
const inviteUrl = () => `${HOME}#join=${S.group.joinCode}`;
const myUrl = () => `${HOME}#me=${token}`;

function openSession(t, opts) { token = t; S = null; return showHome(opts); }

async function showHome(opts = {}) {
  closePlay();
  if (!token) return showSessions();
  if (!S) loading();
  try { S = await api("state"); }
  catch (e) {
    if (e.status === 401) { sessions = sessions.filter((x) => x.token !== token); saveSessions(); toast(e.message); return showSessions(); }
    app.innerHTML = `${brand}<p class="error">${esc(e.message)}</p><button class="btn" id="retry">Try again</button>`;
    $("#retry").onclick = () => showHome(opts); return;
  }
  const c = S.current;
  const missing = S.group.players - S.members.length;
  let hero;
  if (c.mine === "todo") {
    hero = `<div class="card hero stack">
      <div class="row between"><h3>Challenge ${c.number}</h3><span class="chip todo">Your turn</span></div>
      <p class="small muted">${S.rounds} places, ${S.roundSeconds} seconds each. Once a place is on screen its clock runs, even if you close the app.</p>
      ${missing > 0 ? `<p class="small muted">You can play now. The results open once everyone has joined and played.</p>` : ""}
      <button class="btn primary big" id="playbtn">Play</button></div>`;
  } else {
    hero = `<div class="card hero stack">
      <div class="row between"><h3>Challenge ${c.number}</h3><span class="chip done">You're done</span></div>
      <p class="muted" style="margin:0">${esc(waitingText(c))}. The results and the next 5 places open once everyone has played.</p>
      <div class="row wrap"><button class="btn" id="mine">Your rounds</button><button class="btn primary" id="nudge">Nudge</button></div></div>`;
  }
  const rows = S.history.map((d) =>
    `<div class="day"><div><div class="when">Challenge ${d.number}</div><div class="small muted">Everyone played</div></div><button class="btn primary" data-day="${d.date}">Results</button></div>`).join("");
  app.innerHTML = `${brand}
    <button class="btn ghost" id="all" style="margin:-4px 0 4px -6px;min-height:36px;padding:6px 8px">← All sessions</button>
    <h1>${esc(S.group.name)}</h1>
    <div class="row wrap small">${S.members.map((m) => `<span class="row" style="gap:6px"><span class="dot c${m.color}"></span>${esc(m.name)}</span>`).join("")}
      <span class="muted">${S.members.length} of ${S.group.players} joined</span></div>
    ${missing > 0 ? `<div class="card stack"><h3>${opts.justCreated ? "Invite your players" : `Waiting for ${missing} more ${missing === 1 ? "player" : "players"}`}</h3><p class="muted small">Send the invite link to ${missing === 1 ? "the person" : `the ${missing} people`} you want to play with.</p><button class="btn primary" id="invite">Share invite link</button></div>` : ""}
    ${hero}
    ${rows ? `<h2>Finished</h2><div class="card" style="padding-top:4px;padding-bottom:4px">${rows}</div>` : ""}
    <div class="row wrap" style="margin-top:16px">
      <button class="btn" id="standings">Scoreboard</button>
      ${S.me.creator ? `<button class="btn" id="players">Players: ${S.group.players}</button>` : ""}
      <button class="btn ghost" id="mylink">My link</button>
    </div>`;
  $("#all").onclick = showSessions;
  $("#playbtn")?.addEventListener("click", startPlaying);
  $("#mine")?.addEventListener("click", () => showDay(c.date));
  $("#nudge")?.addEventListener("click", () => share(`Self Geo Guessing, ${S.group.name}: challenge ${c.number} is waiting for you!`, HOME));
  for (const b of app.querySelectorAll("[data-day]")) b.onclick = () => showDay(b.dataset.day);
  $("#standings").onclick = showStandings;
  $("#invite")?.addEventListener("click", () => share(`Join "${S.group.name}" on Self Geo Guessing: 5 places to guess, play whenever you like.`, inviteUrl()));
  $("#players")?.addEventListener("click", showPlayers);
  $("#mylink").onclick = showMyLink;
}

function showPlayers() {
  let n = S.group.players;
  const min = Math.max(2, S.members.length);
  app.innerHTML = `${brand}<h1>Players</h1>
    <p class="muted">How many people this session is for, you included. Results open once all of them have played. ${S.members.length} have joined so far, so you can't go below ${min}.</p>
    <div class="card"><div class="stepper"><button type="button" class="btn" id="minus">−</button><b id="pcount">${n}</b><button type="button" class="btn" id="plus">+</button></div>
    <button class="btn primary big" id="save" style="margin-top:14px">Save</button><div class="error" id="err"></div></div>
    <button class="btn" id="back">Back</button>`;
  const show = () => { $("#pcount").textContent = n; };
  $("#minus").onclick = () => { n = Math.max(min, n - 1); show(); };
  $("#plus").onclick = () => { n = Math.min(8, n + 1); show(); };
  $("#back").onclick = () => showHome();
  $("#save").onclick = async () => {
    try { await api("players", { players: n }); toast("Saved"); showHome(); } catch (e) { $("#err").textContent = e.message; }
  };
}

function showMyLink() {
  app.innerHTML = `${brand}<h1>Your personal link</h1>
    <p class="muted">Open this on a new phone, or after clearing your browser, to get back into ${esc(S.group.name)} as ${esc(S.me.name)}. Keep it to yourself: anyone with it can play as you.</p>
    <div class="card"><p class="small" style="word-break:break-all">${esc(myUrl())}</p><button class="btn primary" id="copy">Copy</button></div>
    <p class="muted small">Tip: in your browser's menu, choose "Add to Home Screen" so the game opens like an app.</p>
    <button class="btn" id="back">Back</button>`;
  $("#copy").onclick = async () => { try { await navigator.clipboard.writeText(myUrl()); toast("Copied"); } catch { prompt("Copy this:", myUrl()); } };
  $("#back").onclick = () => showHome();
}

// ---------- playing ----------
const P = { viewer: null, map: null, marker: null, round: null, deadline: 0, raf: 0, submitting: false, started: false };

async function startPlaying() {
  loading("Getting your next place…");
  for (let tries = 0; tries < 12; tries++) {
    let r;
    try { r = await api("play", {}); } catch (e) { toast(e.message); return showHome(); }
    if (r.timedOut?.length) toast(`Time ran out on round ${r.timedOut.join(" and ")} while you were away.`, 3500);
    if (r.caughtUp) { toast("You've played this challenge."); return showHome(); }
    if (r.generating) { loading(`Picking 5 new places… ${r.found} of 5 found`); await new Promise((ok) => setTimeout(ok, 600)); continue; }
    return openRound(r);
  }
  toast("Couldn't find enough street photos right now. Try again in a minute.");
  showHome();
}

function openRound(r) {
  P.round = r; P.submitting = false; P.started = false;
  const play = $("#play");
  play.hidden = false;
  document.body.style.overflow = "hidden";
  $("#play-round").textContent = `Round ${r.idx + 1} / 5`;
  $("#play-day").textContent = S.group.name.length > 16 ? `Challenge ${r.number}` : S.group.name;
  showMap(false);
  setTimer(r.remainingMs);

  // guess map
  if (!P.map) {
    P.map = L.map("guess-map", { worldCopyJump: true, zoomControl: false, attributionControl: true, minZoom: 1 }).setView([20, 0], 1);
    P.layer = tiles().addTo(P.map);
    P.map.on("click", (e) => placePin(e.latlng));
  } else {
    P.map.setView([20, 0], 1);
  }
  if (P.marker) { P.marker.remove(); P.marker = null; }
  updateGuessBtn();

  // panorama: the clock starts only once the photo is actually on screen
  const mockBox = $("#mock-pano");
  if (r.mock || S.mapillaryToken === "mock") {
    mockBox.hidden = false;
    $("#compass").hidden = true;
    $("#mock-hint").textContent = `(The answer is near ${r.imageId.slice(5)}.)`;
    beginClock();
  } else {
    mockBox.hidden = true;
    loadPhoto(r);
  }
}

function loadPhoto(r) {
  // A round that already started (app closed mid-round) keeps its clock; otherwise show "loading" until the photo is up.
  const wait = $("#pano-wait");
  wait.hidden = false;
  $("#pano-slow").hidden = true;
  clearTimeout(P.slowTimer);
  P.slowTimer = setTimeout(() => { if (P.round === r && !P.started) $("#pano-slow").hidden = false; }, 15000);
  const shown = () => {
    if (P.round !== r || P.started) return;
    // wait two frames so the photo has been painted, not only fetched
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (P.round !== r || P.started) return;
      wait.hidden = true;
      clearTimeout(P.slowTimer);
      $("#compass").hidden = false;
      updateCompass();
      beginClock();
    }));
  };
  const failed = () => { if (P.round === r && !P.started) $("#pano-slow").hidden = false; };
  if (!P.viewer) {
    P.viewer = new mapillary.Viewer({
      accessToken: S.mapillaryToken,
      container: "pano",
      imageId: r.imageId,
      component: { cover: false, bearing: false, sequence: true, direction: true, zoom: true, spatial: false },
    });
    P.viewer.on("load", shown);             // first photo drawn on screen
    P.viewer.on("pov", updateCompass);
    P.viewer.on("image", updateCompass);
    addEventListener("resize", () => P.viewer?.resize());
  } else {
    P.viewer.moveTo(r.imageId).then(shown, failed);
  }
}

$("#pano-retry").onclick = () => {
  if (!P.round || P.started) return;
  const r = P.round;
  if (P.viewer) { try { P.viewer.remove(); } catch {} P.viewer = null; $("#pano").innerHTML = ""; }
  loadPhoto(r);
};
$("#pano-skip").onclick = async () => {
  if (!P.round || P.started) return;
  $("#pano-wait").hidden = true;
  P.started = true;
  const r = P.round;
  try { await api("start", { date: r.date, idx: r.idx }); } catch (e) { toast(e.message); P.started = false; return; }
  submitGuess(false);
};

// ---------- compass ----------
async function updateCompass() {
  if (!P.viewer || $("#compass").hidden) return;
  try {
    const b = await P.viewer.getBearing();
    if (Number.isFinite(b)) $("#compass-rose").setAttribute("transform", `rotate(${-b} 32 32)`);
  } catch {}
}
$("#compass").onclick = async () => {
  // Turn the view to face north. In a 360° photo, moving the view centre by 1/360 turns it by 1°.
  const v = P.viewer;
  if (!v) return;
  const off = (b) => ((b + 540) % 360) - 180; // -180..180, 0 = north
  const settle = () => new Promise((ok) => setTimeout(ok, 250));
  try {
    let dir = 1;
    for (let i = 0; i < 3; i++) {
      const b = off(await v.getBearing());
      if (Math.abs(b) < 2) break;
      const [x, y] = await v.getCenter();
      const nx = x - dir * b / 360;
      v.setCenter([nx - Math.floor(nx), y]);
      await settle();
      if (Math.abs(off(await v.getBearing())) > Math.abs(b) + 1) dir = -dir; // wrong way round: undo and flip
    }
  } catch {}
  updateCompass();
};

// ---------- guessing map ----------
function showMap(open) {
  $("#sheet").classList.toggle("open", open);
  $("#map-btn").hidden = open;
  if (open) setTimeout(() => P.map?.invalidateSize(), 30);
}
$("#map-btn").onclick = () => showMap(true);
$("#map-close").onclick = () => showMap(false);

async function beginClock() {
  if (P.started || !P.round) return;
  P.started = true;
  const r = P.round;
  try {
    const s = await api("start", { date: r.date, idx: r.idx });
    if (P.round !== r) return;
    setTimer(s.remainingMs);
    tick();
  } catch (e) { toast(e.message); }
}

function setTimer(ms) { P.deadline = Date.now() + ms; drawTimer(); }
function drawTimer() {
  const left = Math.max(0, P.deadline - Date.now());
  $("#timer-bar").style.transform = `scaleX(${left / 60000})`;
  $("#play-secs").textContent = Math.ceil(left / 1000) + " s";
  $(".timer").classList.toggle("low", left < 10000);
  return left;
}
function tick() {
  cancelAnimationFrame(P.raf);
  const loop = () => {
    if (!P.round || P.submitting) return;
    if (drawTimer() <= 0) return submitGuess(true);
    P.raf = requestAnimationFrame(loop);
  };
  loop();
}

// Map styles, all free with no account: OpenStreetMap, OpenTopoMap (terrain), Esri World Imagery (satellite)
const STYLE_KEY = "sgg.mapStyle";
const MAP_STYLES = {
  normal: () => L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }),
  terrain: () => L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", { maxZoom: 17, subdomains: "abc", attribution: "© OpenStreetMap, SRTM · style © OpenTopoMap (CC BY-SA)" }),
  satellite: () => L.layerGroup([
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 18, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" }),
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 18 }),
  ]),
};
const mapStyle = () => (MAP_STYLES[localStorage.getItem(STYLE_KEY)] ? localStorage.getItem(STYLE_KEY) : "normal");
function tiles() { return MAP_STYLES[mapStyle()](); }
function markStyle() { for (const b of document.querySelectorAll("[data-style]")) b.classList.toggle("on", b.dataset.style === mapStyle()); }
for (const b of document.querySelectorAll("[data-style]")) b.onclick = () => {
  localStorage.setItem(STYLE_KEY, b.dataset.style);
  markStyle();
  if (P.map) { P.layer?.remove(); P.layer = tiles().addTo(P.map); }
};
markStyle();

const pinIcon = (color) => L.divIcon({ className: "", html: `<div class="pin c${color}"></div>`, iconSize: [22, 22], iconAnchor: [3, 22] });
const flagIcon = () => L.divIcon({ className: "", html: `<div class="flag">🏁</div>`, iconSize: [26, 26], iconAnchor: [6, 24] });

function placePin(latlng) {
  if (!P.round || P.submitting) return;
  if (!P.marker) {
    P.marker = L.marker(latlng, { icon: pinIcon(S.me.color), draggable: true }).addTo(P.map);
  } else P.marker.setLatLng(latlng);
  updateGuessBtn();
}
function updateGuessBtn() {
  const b = $("#guess-btn");
  b.disabled = !P.marker;
  b.textContent = P.marker ? "Guess" : "Tap the map to place your pin";
  $("#map-btn").classList.toggle("pinned", !!P.marker);
  $("#map-btn-label").textContent = P.marker ? "Map · pinned" : "Map";
}

$("#guess-btn").onclick = () => submitGuess(false);

async function submitGuess(timeUp) {
  if (P.submitting || !P.round) return;
  P.submitting = true;
  cancelAnimationFrame(P.raf);
  const r = P.round;
  const ll = P.marker?.getLatLng().wrap();
  $("#guess-btn").disabled = true;
  $("#guess-btn").textContent = timeUp ? "Time's up…" : "Saving…";
  let res;
  for (let i = 0; i < 3 && !res; i++) {
    try { res = await api("guess", { date: r.date, idx: r.idx, lat: ll?.lat ?? null, lng: ll?.lng ?? null }); }
    catch (e) { if (i === 2) { toast(e.message); P.submitting = false; updateGuessBtn(); return; } await new Promise((ok) => setTimeout(ok, 800)); }
  }
  P.round = null;
  closePlay();
  showRoundResult(res, r, timeUp);
}

function closePlay() {
  $("#play").hidden = true;
  clearTimeout(P.slowTimer);
  document.body.style.overflow = "";
  cancelAnimationFrame(P.raf);
}

function showRoundResult(res, r, timeUp) {
  const msg = res.pin == null ? (timeUp ? "Time ran out with no pin." : "No pin.")
    : res.points === 1000 ? "Spot on!" : res.points >= 900 ? "So close!" : res.points >= 500 ? "Nice one." : res.points >= 150 ? "Right part of the world?" : "Far off this time.";
  app.innerHTML = `${brand}
    <div class="row between"><h1>Round ${r.idx + 1} / 5</h1><span class="muted">Challenge ${r.number}</span></div>
    <p class="muted">${esc(msg)}</p>
    <div class="map" id="rmap"></div>
    <div class="stats" style="margin-top:12px">
      <div><b>${fmtPts(res.points)}</b><span>points</span></div>
      <div><b>${esc(fmtKm(res.distanceKm))}</b><span>off</span></div>
      <div><b>${esc(fmtSecs(res.seconds))}</b><span>time</span></div>
    </div>
    <p style="margin-top:14px"><b>${esc(res.answer.place)}</b></p>
    <p class="small muted">Other players' pins stay hidden until everyone has played.</p>
    <button class="btn primary big" id="next" style="margin-top:8px">${res.dayDone ? "See your challenge" : "Next round"}</button>`;
  resultMap($("#rmap"), res.answer, res.pin ? [{ ...res.pin, color: S.me.color }] : []);
  $("#next").onclick = () => (res.dayDone ? showDay(res.date, { justFinished: true }) : startPlaying());
}

function resultMap(el, answer, pins) {
  const m = L.map(el, { zoomControl: false, attributionControl: true, worldCopyJump: true });
  tiles().addTo(m);
  const pts = [[answer.lat, answer.lng]];
  L.marker([answer.lat, answer.lng], { icon: flagIcon() }).addTo(m);
  for (const p of pins) {
    // draw each pin on the copy of the world nearest the answer, so lines don't cross the whole map
    let lng = p.lng; while (lng - answer.lng > 180) lng -= 360; while (answer.lng - lng > 180) lng += 360;
    L.polyline([[p.lat, lng], [answer.lat, answer.lng]], { color: "#fff", weight: 2, dashArray: "5 6", opacity: 0.9 }).addTo(m);
    L.marker([p.lat, lng], { icon: pinIcon(p.color) }).addTo(m);
    pts.push([p.lat, lng]);
  }
  if (pts.length > 1) m.fitBounds(pts, { padding: [36, 36], maxZoom: 12 }); else m.setView(pts[0], 5);
  return m;
}

// ---------- a day's results ----------
async function showDay(date, opts = {}) {
  loading();
  let d;
  try { d = await api("day?date=" + date); } catch (e) { toast(e.message); return showHome(); }
  const mine = d.board.find((b) => b.name === S.me.name);
  const head = `${brand}<button class="btn ghost" id="toses" style="margin:-4px 0 4px -6px;min-height:36px;padding:6px 8px">← ${esc(S.group.name)}</button><h1>Challenge ${d.number}</h1>`;

  if (!d.revealed) {
    const nudge = `Self Geo Guessing, ${S.group.name}: challenge ${d.number} is waiting for ${d.waitingOn.join(", ") || "more players"}!`;
    const who = waitingText(d);
    app.innerHTML = `${head}
      <div class="card hero center"><div class="muted small">Your total</div><div class="big-number">${fmtPts(mine?.total)}</div><div class="muted small">out of 5,000 · ${esc(fmtSecs(mine?.seconds))}</div></div>
      <div class="card"><h3>Not everyone has played yet</h3>
        <p class="muted">${esc(who)}. Everyone's pins, the ranking and the next 5 places open once ${S.group.players === 2 ? "both players are" : `all ${S.group.players} players are`} done.</p>
        <button class="btn primary" id="nudge">Nudge in the group chat</button></div>
      <h2>Your rounds</h2>
      ${d.rounds.map((r) => { const g = d.guesses.find((x) => x.idx === r.idx); return `<div class="day"><div><div class="when">${r.idx + 1}. ${esc(r.place)}</div><div class="small muted">${esc(fmtKm(g?.distance_km))} · ${esc(fmtSecs(g?.seconds))}</div></div><b>${fmtPts(g?.points)}</b></div>`; }).join("")}
      <div class="row wrap" style="margin-top:18px"><button class="btn big" id="home">Back</button></div>`;
    $("#nudge").onclick = () => share(nudge, HOME);
    $("#home").onclick = () => showHome();
    $("#toses").onclick = () => showHome();
    return;
  }

  // revealed: the board, best/worst rounds and a map per round with everyone's pins
  const best = (b) => { const r = b.rounds.map((p, i) => [p, i]).filter((x) => x[0] != null); r.sort((a, c) => c[0] - a[0]); return r; };
  app.innerHTML = `${head}
    <div class="card">
      <table class="board"><thead><tr><th>#</th><th>Player</th><th>Rounds</th><th class="num">Points</th><th class="num">Time</th></tr></thead><tbody>
      ${d.board.map((b, i) => `<tr class="c${b.color}"><td>${i === 0 ? "🏆" : i + 1}</td><td><span class="row" style="gap:6px"><span class="dot"></span>${esc(b.name)}</span></td>
        <td><div class="bars">${[0, 1, 2, 3, 4].map((k) => `<span style="height:${Math.max(2, ((b.rounds[k] || 0) / 1000) * 22)}px"></span>`).join("")}</div></td>
        <td class="num"><b>${fmtPts(b.total)}</b></td><td class="num muted">${Math.round(b.seconds)} s</td></tr>`).join("")}
      </tbody></table>
      <p class="small muted" style="margin:10px 0 0">Equal points go to whoever was faster.</p>
    </div>
    <div class="card small">${d.board.map((b) => { const r = best(b); return r.length ? `<div class="row c${b.color}" style="margin:4px 0"><span class="dot"></span><span><b>${esc(b.name)}</b>: best round ${r[0][1] + 1} (${fmtPts(r[0][0])}), worst round ${r.at(-1)[1] + 1} (${fmtPts(r.at(-1)[0])})</span></div>` : ""; }).join("")}</div>
    ${d.rounds.map((r) => `<h2>${r.idx + 1}. ${esc(r.place)}</h2>
      <div class="map" id="m${r.idx}"></div>
      <div class="small" style="margin-top:8px">${d.guesses.filter((g) => g.idx === r.idx).sort((a, b) => b.points - a.points || a.seconds - b.seconds)
        .map((g) => `<div class="row between c${g.color}" style="padding:3px 0"><span class="row" style="gap:6px"><span class="dot"></span>${esc(g.name)}</span><span class="muted">${esc(fmtKm(g.distance_km))} · ${esc(fmtSecs(g.seconds))}</span><b>${fmtPts(g.points)}</b></div>`).join("")}
        <a class="small" href="https://www.mapillary.com/app/?pKey=${encodeURIComponent(r.imageId)}" target="_blank" rel="noopener">Open this place on Mapillary</a></div>`).join("")}
    <div style="margin-top:22px">${d.nextOpen ? `<button class="btn primary big" id="next">Play challenge ${d.number + 1}</button>` : ""}<button class="btn big" id="home" style="margin-top:10px">Back</button></div>`;
  for (const r of d.rounds) resultMap($("#m" + r.idx), r, d.guesses.filter((g) => g.idx === r.idx && g.lat != null));
  $("#home").onclick = () => showHome();
  $("#toses").onclick = () => showHome();
  $("#next")?.addEventListener("click", async () => { S = await api("state").catch(() => S); if (S.current.mine === "todo") startPlaying(); else showHome(); });
}

// ---------- scoreboard ----------
async function showStandings() {
  loading();
  let s;
  try { s = await api("standings"); } catch (e) { toast(e.message); return showHome(); }
  app.innerHTML = `${brand}<h1>Scoreboard</h1>
    <p class="muted">${esc(S.group.name)} · ${s.challenges} finished ${s.challenges === 1 ? "challenge" : "challenges"}. The one in progress counts once everyone has played it.</p>
    <div class="card"><table class="board"><thead><tr><th>Player</th><th class="num">Wins</th><th class="num">Points</th><th class="num">Average</th><th class="num">Best</th></tr></thead><tbody>
    ${s.table.map((t) => `<tr class="c${t.color}"><td><span class="row" style="gap:6px"><span class="dot"></span>${esc(t.name)}</span></td><td class="num"><b>${t.wins}</b></td><td class="num">${fmtPts(t.total)}</td><td class="num">${fmtPts(t.average)}</td><td class="num">${fmtPts(t.best)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted">Nothing finished yet.</td></tr>`}
    </tbody></table></div>
    <p class="small muted">Wins: challenges you topped. Points: all finished challenges added up. Each challenge is out of 5,000.</p>
    <button class="btn" id="home">Back</button>`;
  $("#home").onclick = () => showHome();
}

// for poking around in the browser console
window.sgg = { get state() { return S; }, get sessions() { return sessions; }, api, showHome, showSessions, openSession, showStandings };

boot();
