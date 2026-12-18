// Self Geo Guessing: the phone page. Plain JS, no build step.
const $ = (s, el = document) => el.querySelector(s);
const app = $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtKm = (km) => (km == null ? "no pin" : km < 1 ? `${Math.round(km * 1000)} m` : km < 100 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`);
const fmtPts = (n) => Number(n || 0).toLocaleString();
const fmtSecs = (s) => `${Math.round(s ?? 0)} s`;
const fmtDate = (d) => new Date(d + "T12:00:00Z").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const TOKEN_KEY = "sgg.token";
let token = localStorage.getItem(TOKEN_KEY);
let S = null; // last /api/state

// ---------- api ----------
const API = (window.SGG_CONFIG?.api || "/api").replace(/\/$/, "");
async function api(path, data) {
  const res = await fetch(API + "/" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-player-token": token } : {}) },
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
  if (h.get("me")) { token = h.get("me"); localStorage.setItem(TOKEN_KEY, token); }
  const join = h.get("join");
  if (location.hash) history.replaceState(null, "", location.pathname);
  if (join && !token) return showJoin(join);
  if (join && token) toast("You're already in a group on this phone.");
  if (!token) return showWelcome();
  return showHome();
}

function showWelcome() {
  app.innerHTML = `${brand}
    <h1>Five places a day, guessed with friends.</h1>
    <p class="muted">Every day brings 5 random street views from anywhere in the world. Each of you plays when it suits you, and everyone sees the results once the last friend has guessed.</p>
    <form class="card" id="f">
      <h3>Start a group</h3>
      <label for="gname">Group name</label><input id="gname" type="text" maxlength="40" placeholder="The Wanderers" required>
      <label for="name">Your name</label><input id="name" type="text" maxlength="20" placeholder="Luca" required autocomplete="nickname">
      <p class="small muted" style="margin-top:12px">The day changes at midnight where you are now (${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}).</p>
      <button class="btn primary big" style="margin-top:6px">Create group</button>
      <div class="error" id="err"></div>
    </form>
    <p class="small muted center">Got an invite? Open the link your friend sent you.</p>`;
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("#f button"); btn.disabled = true;
    try {
      const r = await api("groups", { groupName: $("#gname").value, name: $("#name").value, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
      token = r.token; localStorage.setItem(TOKEN_KEY, token);
      showHome({ justCreated: true });
    } catch (err) { $("#err").textContent = err.message; btn.disabled = false; }
  };
}

async function showJoin(code) {
  loading();
  let info;
  try { info = await api("join-info?code=" + encodeURIComponent(code)); }
  catch (e) { app.innerHTML = `${brand}<h1>Hmm.</h1><p>${esc(e.message)}</p><button class="btn" id="new">Start your own group</button>`; $("#new").onclick = showWelcome; return; }
  if (info.full) { app.innerHTML = `${brand}<h1>${esc(info.groupName)} is full</h1><p class="muted">A group has at most 4 players: ${esc(info.members.join(", "))}.</p>`; return; }
  app.innerHTML = `${brand}
    <h1>Join ${esc(info.groupName)}</h1>
    <p class="muted">Playing already: ${esc(info.members.join(", "))}</p>
    <form class="card" id="f">
      <label for="name">Your name</label><input id="name" type="text" maxlength="20" required autocomplete="nickname">
      <button class="btn primary big" style="margin-top:14px">Join</button>
      <div class="error" id="err"></div>
      <p class="small muted" style="margin:12px 0 0">No account or password. This phone remembers you.</p>
    </form>`;
  $("#name").focus();
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("#f button"); btn.disabled = true;
    try {
      const r = await api("join", { code, name: $("#name").value });
      token = r.token; localStorage.setItem(TOKEN_KEY, token);
      showHome();
    } catch (err) { $("#err").textContent = err.message; btn.disabled = false; }
  };
}

// ---------- home ----------
const HOME = location.origin + location.pathname.replace(/index\.html$/, "");
const inviteUrl = () => `${HOME}#join=${S.group.joinCode}`;
const myUrl = () => `${HOME}#me=${token}`;

async function showHome(opts = {}) {
  closePlay();
  if (!S) loading();
  try { S = await api("state"); }
  catch (e) {
    if (e.status === 401) { localStorage.removeItem(TOKEN_KEY); token = null; return showWelcome(); }
    app.innerHTML = `${brand}<p class="error">${esc(e.message)}</p><button class="btn" id="retry">Try again</button>`;
    $("#retry").onclick = () => showHome(opts); return;
  }
  const today = S.days[0];
  const oldest = [...S.days].reverse().find((d) => d.mine === "todo");
  const full = S.members.length >= 4;
  let hero;
  if (oldest) {
    const behind = S.toPlay > 1 ? `<p class="muted">You have ${S.toPlay} days waiting. They go oldest first.</p>` : "";
    hero = `<div class="card hero stack">
      <div class="row between"><h3>Day ${oldest.number}${oldest.date === S.today ? " · today" : ` · ${esc(fmtDate(oldest.date))}`}</h3><span class="chip todo">To play</span></div>
      ${behind}
      <p class="small muted">${S.rounds} places, ${S.roundSeconds} seconds each. Once a place is on screen its clock runs, even if you close the app.</p>
      <button class="btn primary big" id="playbtn">Play</button></div>`;
  } else {
    hero = `<div class="card hero"><h3>You're all caught up</h3><p class="muted" style="margin:0">Day ${today.number + 1} arrives at midnight (${esc(S.group.tz)}).</p></div>`;
  }
  const dayRows = S.days.slice(0, 30).map((d) => {
    let right;
    if (d.revealed) right = `<button class="btn primary" data-day="${d.date}">Results</button>`;
    else if (d.mine === "done") right = `<button class="btn" data-day="${d.date}">Waiting</button>`;
    else right = `<span class="chip todo">To play</span>`;
    const others = d.waitingOn.map((n) => (n === S.me.name ? "you" : n));
    const sub = d.revealed ? "Revealed" : others.length ? `Waiting on ${others.join(", ")}` : "";
    return `<div class="day"><div><div class="when">Day ${d.number} <span class="muted small">${esc(fmtDate(d.date))}</span></div><div class="small muted">${esc(sub)}</div></div>${right}</div>`;
  }).join("");
  app.innerHTML = `${brand}
    <div class="topline"><h1>${esc(S.group.name)}</h1></div>
    <div class="row wrap small">${S.members.map((m) => `<span class="row" style="gap:6px"><span class="dot c${m.color}"></span>${esc(m.name)}</span>`).join("")}</div>
    ${opts.justCreated ? `<div class="card stack"><h3>Invite your friends</h3><p class="muted small">Send this link to your group chat. Up to 3 friends can join.</p><button class="btn primary" id="invite2">Share invite link</button></div>` : ""}
    ${hero}
    <h2>Days</h2>
    <div class="card" style="padding-top:4px;padding-bottom:4px">${dayRows}</div>
    <div class="row wrap" style="margin-top:16px">
      <button class="btn" id="standings">Standings</button>
      ${full ? "" : `<button class="btn" id="invite">Invite friends</button>`}
      <button class="btn ghost" id="mylink">My link</button>
    </div>
    <p class="small muted" style="margin-top:18px">Street photos © Mapillary contributors (CC BY-SA). Maps © OpenStreetMap contributors.</p>`;
  $("#playbtn")?.addEventListener("click", startPlaying);
  for (const b of app.querySelectorAll("[data-day]")) b.onclick = () => showDay(b.dataset.day);
  $("#standings").onclick = showStandings;
  const inv = () => share(`Join "${S.group.name}" on Self Geo Guessing: 5 places a day, play whenever you like.`, inviteUrl());
  $("#invite")?.addEventListener("click", inv);
  $("#invite2")?.addEventListener("click", inv);
  $("#mylink").onclick = showMyLink;
}

function showMyLink() {
  app.innerHTML = `${brand}<h1>Your personal link</h1>
    <p class="muted">Open this on a new phone, or after clearing your browser, to get back in as ${esc(S.me.name)}. Keep it to yourself: anyone with it can play as you.</p>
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
    if (r.caughtUp) { toast("All caught up!"); return showHome(); }
    if (r.generating) { loading(`Picking the day's places… ${r.found} of 5 found`); await new Promise((ok) => setTimeout(ok, 600)); continue; }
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
  $("#play-day").textContent = `Day ${r.number}`;
  $("#sheet").classList.remove("open");
  $("#sheet-label").textContent = "Open map";
  setTimer(r.remainingMs);

  // guess map
  if (!P.map) {
    P.map = L.map("guess-map", { worldCopyJump: true, zoomControl: false, attributionControl: true, minZoom: 1 }).setView([20, 0], 1);
    tiles().addTo(P.map);
    P.map.on("click", (e) => placePin(e.latlng));
  } else {
    P.map.setView([20, 0], 1);
  }
  if (P.marker) { P.marker.remove(); P.marker = null; }
  updateGuessBtn();

  // panorama
  const mockBox = $("#mock-pano");
  if (r.mock || S.mapillaryToken === "mock") {
    mockBox.hidden = false;
    $("#mock-hint").textContent = `(The answer is near ${r.imageId.slice(5)}.)`;
    beginClock();
  } else {
    mockBox.hidden = true;
    if (!P.viewer) {
      P.viewer = new mapillary.Viewer({
        accessToken: S.mapillaryToken,
        container: "pano",
        imageId: r.imageId,
        component: { cover: false, bearing: true, sequence: true, direction: true, zoom: true, spatial: false },
      });
      P.viewer.on("image", beginClock);
      addEventListener("resize", () => P.viewer?.resize());
    } else {
      P.viewer.moveTo(r.imageId).then(beginClock).catch(beginClock);
    }
    setTimeout(beginClock, 8000); // start anyway if the photo is slow to appear
  }
}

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

function tiles() {
  return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" });
}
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
}

$("#sheet-handle").onclick = () => {
  const open = $("#sheet").classList.toggle("open");
  $("#sheet-label").textContent = open ? "Back to the street" : "Open map";
  setTimeout(() => P.map?.invalidateSize(), 280);
};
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
  document.body.style.overflow = "";
  cancelAnimationFrame(P.raf);
}

function showRoundResult(res, r, timeUp) {
  const msg = res.pin == null ? (timeUp ? "Time ran out with no pin." : "No pin.")
    : res.points === 1000 ? "Spot on!" : res.points >= 900 ? "So close!" : res.points >= 500 ? "Nice one." : res.points >= 150 ? "Right part of the world?" : "Far off this time.";
  app.innerHTML = `${brand}
    <div class="row between"><h1>Round ${r.idx + 1} / 5</h1><span class="muted">Day ${r.number}</span></div>
    <p class="muted">${esc(msg)}</p>
    <div class="map" id="rmap"></div>
    <div class="stats" style="margin-top:12px">
      <div><b>${fmtPts(res.points)}</b><span>points</span></div>
      <div><b>${esc(fmtKm(res.distanceKm))}</b><span>off</span></div>
      <div><b>${esc(fmtSecs(res.seconds))}</b><span>time</span></div>
    </div>
    <p style="margin-top:14px"><b>${esc(res.answer.place)}</b></p>
    <p class="small muted">Other players' pins stay hidden until everyone has played.</p>
    <button class="btn primary big" id="next" style="margin-top:8px">${res.dayDone ? "See your day" : "Next round"}</button>`;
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
  const head = `${brand}<div class="row between"><h1>Day ${d.number}</h1><span class="muted">${esc(fmtDate(d.date))}</span></div>`;

  if (!d.revealed) {
    const nudge = `Self Geo Guessing, Day ${d.number}: ${d.playedBy.join(", ")} ${d.playedBy.length === 1 ? "has" : "have"} played. Waiting on ${d.waitingOn.join(", ")}!`;
    app.innerHTML = `${head}
      <div class="card hero center"><div class="muted small">Your total</div><div class="big-number">${fmtPts(mine?.total)}</div><div class="muted small">out of 5,000 · ${esc(fmtSecs(mine?.seconds))}</div></div>
      <div class="card"><h3>Waiting for ${d.waitingOn.length} ${d.waitingOn.length === 1 ? "friend" : "friends"}</h3>
        <p class="muted">${esc(d.waitingOn.join(", "))} still ${d.waitingOn.length === 1 ? "has" : "have"} to play. Everyone's pins and the board open once they have.</p>
        <button class="btn primary" id="nudge">Nudge in the group chat</button></div>
      <h2>Your rounds</h2>
      ${d.rounds.map((r) => { const g = d.guesses.find((x) => x.idx === r.idx); return `<div class="day"><div><div class="when">${r.idx + 1}. ${esc(r.place)}</div><div class="small muted">${esc(fmtKm(g?.distance_km))} · ${esc(fmtSecs(g?.seconds))}</div></div><b>${fmtPts(g?.points)}</b></div>`; }).join("")}
      <div class="row wrap" style="margin-top:18px"><button class="btn big" id="home">${S && S.toPlay > (opts.justFinished ? 1 : 0) ? "Play the next day" : "Back"}</button></div>`;
    $("#nudge").onclick = () => share(nudge, HOME);
    $("#home").onclick = () => (S && S.toPlay > (opts.justFinished ? 1 : 0) ? startPlaying() : showHome());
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
    <div style="margin-top:22px"><button class="btn big" id="home">Back</button></div>`;
  for (const r of d.rounds) resultMap($("#m" + r.idx), r, d.guesses.filter((g) => g.idx === r.idx && g.lat != null));
  $("#home").onclick = () => showHome();
}

// ---------- standings ----------
async function showStandings() {
  loading();
  let s;
  try { s = await api("standings"); } catch (e) { toast(e.message); return showHome(); }
  app.innerHTML = `${brand}<h1>Standings</h1>
    <p class="muted">${s.days} revealed ${s.days === 1 ? "day" : "days"}. Days still waiting on someone don't count yet.</p>
    <div class="card"><table class="board"><thead><tr><th>Player</th><th class="num">Wins</th><th class="num">Week</th><th class="num">Month</th><th class="num">All</th></tr></thead><tbody>
    ${s.table.map((t) => `<tr class="c${t.color}"><td><span class="row" style="gap:6px"><span class="dot"></span>${esc(t.name)}</span></td><td class="num"><b>${t.wins}</b></td><td class="num">${fmtPts(t.week)}</td><td class="num">${fmtPts(t.month)}</td><td class="num">${fmtPts(t.total)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted">Nothing revealed yet.</td></tr>`}
    </tbody></table></div>
    <p class="small muted">Wins: days you topped the board. Week starts Monday.</p>
    <button class="btn" id="home">Back</button>`;
  $("#home").onclick = () => showHome();
}

boot();
