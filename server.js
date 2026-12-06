// Jachtseizoen - server zonder externe afhankelijkheden (Node.js 20+).
// Start: node server.js
//
// Privacy: geen accounts, alleen een bijnaam per spel. De live positie van een
// speler blijft op de server; alleen de "pings" volgens de spelregels worden
// met andere spelers gedeeld. Spellen worden automatisch gewist.

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const G = require('./lib/geo');
const { createStats } = require('./lib/stats');
const { createPaths } = require('./lib/paths');

const CFG = {
  port: Number(process.env.PORT) || 3000,
  dataFile: process.env.DATA_FILE || path.join(__dirname, 'data', 'games.json'),
  statsFile: process.env.STATS_FILE || null, // standaard: stats.json naast games.json
  statsRegion: process.env.STATS_REGION !== 'off', // gemeente opzoeken via PDOK
  publicPaths: process.env.PUBLIC_PATHS !== 'off', // geheime plek alleen op openbare paden (OpenStreetMap)
  joinRadiusM: Number(process.env.JOIN_RADIUS_M) || 50, // meedoen alleen binnen zoveel meter van de spelleider
  joinCheck: process.env.JOIN_CHECK !== 'off', // 'off' alleen voor testen
  deleteAfterFinishH: Number(process.env.DELETE_AFTER_FINISH_HOURS) || 3,
  deleteIdleH: Number(process.env.DELETE_IDLE_HOURS) || 24, // spel dat nooit is afgesloten
  arriveRadiusM: Number(process.env.ARRIVE_RADIUS_M) || 15,
  onlinePingSec: Number(process.env.ONLINE_PING_SECONDS) || 10,
  staleLocationSec: 90,
  maxPlayers: 40,
  visiblePings: 3,
  teamLiveMs: 3000, // boeven zien elkaar: live positie hooguit elke 3 s bijwerken
  codeLength: 6,
  maxGames: Number(process.env.MAX_GAMES) || 5000,
  maxStreamsPerPlayer: 2,
  // Alleen aanzetten achter een reverse proxy die X-Forwarded-For zelf zet (Caddy, nginx).
  trustProxy: process.env.TRUST_PROXY === '1',
  // Limieten per IP-adres (en per spel), tegen raden van spelcodes, afstand-peilen en overbelasting.
  limits: {
    api: { max: 1200, windowMs: 60e3 }, // alle API-verzoeken
    create: { max: 20, windowMs: 3600e3 }, // nieuwe spellen
    miss: { max: 30, windowMs: 10 * 60e3 }, // onbekende spelcode of ongeldige token
    joinFarIp: { max: 10, windowMs: 10 * 60e3 }, // meedoen geweigerd wegens afstand, per IP
    joinFarGame: { max: 30, windowMs: 10 * 60e3 }, // idem, per spel (ongeacht IP)
  },
};

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIN = 60e3;

/** @type {Map<string, any>} */
const games = new Map();

// Statistieken (alleen tellers; worden niet met de spellen gewist)
const stats = createStats({ file: CFG.statsFile || path.join(path.dirname(CFG.dataFile), 'stats.json'), region: CFG.statsRegion });

// Openbare wegen en paden per spel, voor de geheime plek (alleen in het geheugen)
const paths = createPaths({ enabled: CFG.publicPaths });

// ---------------------------------------------------------------- opslag
function load() {
  try {
    for (const g of JSON.parse(fs.readFileSync(CFG.dataFile, 'utf8'))) games.set(g.code, g);
  } catch { /* nog geen data */ }
}
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.mkdirSync(path.dirname(CFG.dataFile), { recursive: true });
    const tmp = CFG.dataFile + '.tmp';
    fs.writeFile(tmp, JSON.stringify([...games.values()]), (err) => {
      if (!err) fs.rename(tmp, CFG.dataFile, () => {});
    });
  }, 1000);
}
function deleteGame(code) {
  games.delete(code);
  paths.forget(code);
  clearTimeout(teamTimers.get(code)?.timer); teamTimers.delete(code);
  for (const s of streams.get(code) || []) s.res.end();
  streams.delete(code);
}
function cleanup() {
  const now = Date.now();
  for (const [code, g] of games) {
    const finishedOld = g.status === 'finished' && now - g.finishedAt > CFG.deleteAfterFinishH * 3600e3;
    const idle = now - g.updatedAt > CFG.deleteIdleH * 3600e3;
    if (finishedOld || idle) deleteGame(code);
  }
  save();
}

// ---------------------------------------------------------------- helpers
const rid = (n = 16) => crypto.randomBytes(n).toString('hex');
function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do c = Array.from({ length: CFG.codeLength }, () => letters[crypto.randomInt(letters.length)]).join('');
  while (games.has(c));
  return c;
}
const clean = (s, max = 16) => String(s ?? '').replace(/[<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const clampInt = (v, lo, hi, def) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : def);
const validLatLng = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const fail = (status, msg) => { throw new HttpError(status, msg); };

// Alleen echte spelers (eigen eigenschap), nooit iets uit de prototype-keten zoals "__proto__".
const getPlayer = (g, id) => (typeof id === 'string' && Object.hasOwn(g.players, id) ? g.players[id] : null);

// ---------------------------------------------------------------- limieten
/** @type {Map<string, {n: number, reset: number}>} */
const counters = new Map();
function clientIp(req) {
  if (CFG.trustProxy) {
    // De proxy voegt het echte adres als laatste toe; eerdere waarden kan de client zelf verzinnen.
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress || '?';
}
function isLimited(kind, key) {
  const c = counters.get(`${kind}:${key}`);
  return !!c && Date.now() < c.reset && c.n >= CFG.limits[kind].max;
}
function count(kind, key) {
  const k = `${kind}:${key}`;
  const now = Date.now();
  let c = counters.get(k);
  if (!c || now >= c.reset) counters.set(k, (c = { n: 0, reset: now + CFG.limits[kind].windowMs }));
  c.n++;
}
const TOO_MANY = 'Te veel pogingen. Wacht een paar minuten en probeer het opnieuw.';
function pruneCounters() {
  const now = Date.now();
  for (const [k, c] of counters) if (now >= c.reset) counters.delete(k);
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 50e3) { reject(new HttpError(413, 'Te groot')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new HttpError(400, 'Ongeldige gegevens')); }
    });
  });
}

// ---------------------------------------------------------------- instellingen
const DEFAULT_SETTINGS = {
  area: null, // cirkel { center: {lat,lng}, radius: 50..1000 (stappen van 25) } of getekend { points: [{lat,lng}..], center }
  intervalMin: 5, // boeven delen elke X minuten hun locatie
  mode: 'time', // 'time' = vaste speeltijd, 'catch' = tot X boeven gepakt
  durationMin: 60, // speeltijd (mode time)
  returnMin: 5, // gepakte boef komt na X minuten terug (mode time)
  catchTarget: 0, // aantal te pakken boeven (mode catch), 0 = alle
  boevenZienElkaar: false,
  roleMode: 'random', // 'random' of 'manual'
  spot: { enabled: true, everyMin: 15, offlineMin: 5, onlineMin: 5 }, // offline/online-mechaniek
};

// Vrij getekend zoekgebied: 3..200 punten, niet te klein en niet te groot.
function parsePolygon(raw) {
  if (raw.length < 3) fail(400, 'Teken een gebied met minstens 3 punten.');
  if (raw.length > 200) fail(400, 'Het gebied heeft te veel punten (max 200).');
  if (!raw.every(validLatLng)) fail(400, 'Ongeldig punt in het zoekgebied.');
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  const points = raw.map((p) => ({ lat: r6(+p.lat), lng: r6(+p.lng) }));
  const b = G.bounds(points);
  if (G.distance({ lat: b.south, lng: b.west }, { lat: b.north, lng: b.east }) > 3000) fail(400, 'Het gebied is te groot (max 3 km van hoek tot hoek).');
  if (G.polygonArea(points) < 2000) fail(400, 'Het gebied is te klein. Teken het wat groter.');
  return { points, center: { lat: r6((b.south + b.north) / 2), lng: r6((b.west + b.east) / 2) } };
}

function applySettings(g, s) {
  const cur = g.settings;
  if (s.area !== undefined) {
    if (s.area === null) cur.area = null;
    else if (s.area && Array.isArray(s.area.points)) cur.area = parsePolygon(s.area.points);
    else {
      if (!s.area || !validLatLng(s.area.center)) fail(400, 'Kies een middelpunt voor het zoekgebied.');
      const r = Math.round(Number(s.area.radius) / 25) * 25;
      if (!(r >= 50 && r <= 1000)) fail(400, 'De straal moet tussen 50 m en 1 km liggen.');
      cur.area = { center: { lat: +s.area.center.lat, lng: +s.area.center.lng }, radius: r };
    }
  }
  if (s.intervalMin !== undefined) cur.intervalMin = clampInt(s.intervalMin, 1, 60, cur.intervalMin);
  if (s.mode !== undefined) cur.mode = s.mode === 'catch' ? 'catch' : 'time';
  if (s.durationMin !== undefined) cur.durationMin = clampInt(s.durationMin, 5, 480, cur.durationMin);
  if (s.returnMin !== undefined) cur.returnMin = clampInt(s.returnMin, 0, 120, cur.returnMin);
  if (s.catchTarget !== undefined) cur.catchTarget = clampInt(s.catchTarget, 0, CFG.maxPlayers, cur.catchTarget);
  if (s.boevenZienElkaar !== undefined) cur.boevenZienElkaar = !!s.boevenZienElkaar;
  if (s.roleMode !== undefined) cur.roleMode = s.roleMode === 'manual' ? 'manual' : 'random';
  if (s.spot && typeof s.spot === 'object') {
    if (s.spot.enabled !== undefined) cur.spot.enabled = !!s.spot.enabled;
    if (s.spot.everyMin !== undefined) cur.spot.everyMin = clampInt(s.spot.everyMin, 2, 120, cur.spot.everyMin);
    // durationMin (oud): één tijd voor allebei
    if (s.spot.durationMin !== undefined) cur.spot.offlineMin = cur.spot.onlineMin = clampInt(s.spot.durationMin, 1, 60, cur.spot.offlineMin);
    if (s.spot.offlineMin !== undefined) cur.spot.offlineMin = clampInt(s.spot.offlineMin, 1, 60, cur.spot.offlineMin);
    if (s.spot.onlineMin !== undefined) cur.spot.onlineMin = clampInt(s.spot.onlineMin, 1, 60, cur.spot.onlineMin);
  }
}

// ---------------------------------------------------------------- spelklok
// Alle speltijden (interval, speeltijd, terugkeertijd, offline/online) lopen
// op de spelklok. Die staat stil tijdens pauze.
function gameNow(g, now = Date.now()) {
  return g.clock.acc + (g.clock.since ? now - g.clock.since : 0);
}
const players = (g) => Object.values(g.players);
const boeven = (g) => players(g).filter((p) => p.role === 'boef');
const activeBoeven = (g) => boeven(g).filter((p) => !p.caught);

function log(g, text, kind = 'info') {
  g.log.push({ t: Date.now(), gt: g.status === 'lobby' ? null : gameNow(g), text, kind });
  if (g.log.length > 500) g.log.splice(0, g.log.length - 500);
  g.dirty = true;
}

function newPlayer(name) {
  return {
    id: rid(6), token: rid(), name, role: null,
    live: null, pings: [], caught: false, releaseAt: null, pendingCatch: null,
    offlineUntil: null, onlineUntil: null, nextPingAt: null, nextOnlinePingAt: null,
    outside: false, staleLogged: false, catches: 0, timesCaught: 0,
  };
}

// ---------------------------------------------------------------- weergave per speler
// Mag boef `me` de live positie van medeboef `p` zien?
function teamLive(g, me, p) {
  return g.settings.boevenZienElkaar && (g.status === 'running' || g.status === 'paused')
    && me.role === 'boef' && p.role === 'boef' && p.id !== me.id;
}

// Jagers zien de laatste 3 pings van elke boef. Boeven zien hun eigen pings,
// die van andere boeven alleen als de spelleider dat heeft ingesteld, en
// nooit de jagers.
function viewFor(g, me) {
  const gt = gameNow(g);
  const s = g.settings;
  const list = players(g).map((p) => {
    const out = {
      id: p.id, name: p.name, role: p.role, host: p.id === g.hostId, caught: p.caught,
      releaseAt: p.releaseAt, offlineUntil: p.offlineUntil, onlineUntil: p.onlineUntil,
      pendingCatch: !!p.pendingCatch, catches: p.catches, timesCaught: p.timesCaught,
    };
    const canSee = p.role === 'boef' && (me.role === 'jager' || p.id === me.id || (me.role === 'boef' && s.boevenZienElkaar) || g.status === 'finished');
    if (canSee) out.pings = p.pings.slice(-CFG.visiblePings);
    // Boeven zien elkaar: medeboeven zien elkaars actuele (live) positie,
    // niet alleen de pings die ook de jagers krijgen.
    if (teamLive(g, me, p) && p.live && Date.now() - p.live.t <= CFG.staleLocationSec * 1000) {
      out.live = { lat: p.live.lat, lng: p.live.lng, acc: p.live.acc, t: p.live.t };
    }
    return out;
  });
  const view = {
    code: g.code,
    status: g.status,
    settings: s,
    hostId: g.hostId,
    clock: { gameMs: gt, serverTime: Date.now(), running: g.status === 'running' },
    endReason: g.endReason || null,
    winner: g.winner || null,
    me: {
      id: me.id, name: me.name, role: me.role, host: me.id === g.hostId, caught: me.caught,
      nextPingAt: me.nextPingAt, offlineUntil: me.offlineUntil, onlineUntil: me.onlineUntil,
      pendingCatch: me.pendingCatch ? { byName: getPlayer(g, me.pendingCatch.by)?.name || '?' } : null,
      outside: me.outside,
    },
    players: list,
    log: g.log.slice(-100),
    deleteAt: g.status === 'finished' ? g.finishedAt + CFG.deleteAfterFinishH * 3600e3 : null,
  };
  if (g.spot && (me.role === 'boef' || g.status === 'finished')) {
    view.spot = { lat: g.spot.lat, lng: g.spot.lng, arrived: g.spot.arrived, done: g.spot.done, createdAt: g.spot.createdAt };
  }
  if (g.status !== 'lobby' && g.spotNextAt != null) view.spotNextAt = g.spotNextAt;
  return view;
}

// ---------------------------------------------------------------- live updates (SSE)
/** @type {Map<string, Set<{res: http.ServerResponse, playerId: string}>>} */
const streams = new Map();
function broadcast(g) {
  const set = streams.get(g.code);
  if (!set) return;
  for (const s of set) {
    const me = getPlayer(g, s.playerId);
    if (!me) { s.res.write('event: kicked\ndata: {}\n\n'); s.res.end(); set.delete(s); continue; }
    s.res.write(`data: ${JSON.stringify(viewFor(g, me))}\n\n`);
  }
}
// Alleen de boeven een nieuwe weergave sturen (live posities van medeboeven),
// hooguit eens per CFG.teamLiveMs per spel. Wordt niet opgeslagen.
const teamTimers = new Map(); // code -> { timer, sentAt } (niet in het spel-object: dat wordt opgeslagen)
function broadcastTeam(g) {
  const tt = teamTimers.get(g.code) || { timer: null, sentAt: 0 };
  teamTimers.set(g.code, tt);
  if (tt.timer) return;
  const send = () => {
    tt.timer = null;
    tt.sentAt = Date.now();
    if (!games.has(g.code)) { teamTimers.delete(g.code); return; }
    const set = streams.get(g.code);
    if (!set) return;
    for (const s of set) {
      const me = getPlayer(g, s.playerId);
      if (me && me.role === 'boef') s.res.write(`data: ${JSON.stringify(viewFor(g, me))}\n\n`);
    }
  };
  const wait = CFG.teamLiveMs - (Date.now() - tt.sentAt);
  if (wait <= 0) send();
  else { tt.timer = setTimeout(send, wait); tt.timer.unref?.(); }
}
function commit(g) {
  g.updatedAt = Date.now();
  g.dirty = false;
  save();
  broadcast(g);
}

// ---------------------------------------------------------------- spelregels
function startGame(g) {
  const s = g.settings;
  if (!s.area) fail(400, 'Stel eerst het zoekgebied in.');
  const ps = players(g);
  if (ps.some((p) => !p.role)) fail(400, 'Nog niet iedereen heeft een rol.');
  if (!ps.some((p) => p.role === 'jager')) fail(400, 'Er is minstens één jager nodig.');
  if (!ps.some((p) => p.role === 'boef')) fail(400, 'Er is minstens één boef nodig.');
  g.status = 'running';
  g.clock = { acc: 0, since: Date.now() };
  g.startedAt = Date.now();
  g.spot = null;
  g.spotNextAt = s.spot.enabled ? s.spot.everyMin * MIN : null;
  for (const p of ps) {
    Object.assign(p, {
      pings: [], caught: false, releaseAt: null, pendingCatch: null, offlineUntil: null, onlineUntil: null,
      outside: false, staleLogged: false, catches: 0, timesCaught: 0,
      nextPingAt: p.role === 'boef' ? s.intervalMin * MIN : null, nextOnlinePingAt: null,
    });
  }
  const modeText = s.mode === 'time' ? `speeltijd ${s.durationMin} min` : `tot ${catchTarget(g)} boef/boeven gepakt zijn`;
  log(g, `Het spel is gestart (${modeText}). Boeven delen elke ${s.intervalMin} min hun locatie.`, 'start');
  if (s.spot.enabled) paths.prepare(g.code, s.area); // niet afwachten: tot de paden er zijn, geldt een willekeurig punt
  stats.onStart(g); // niet afwachten: de gemeente-opzoeking mag de start niet ophouden
}

function catchTarget(g) {
  const n = boeven(g).length;
  const t = g.settings.catchTarget;
  return t > 0 ? Math.min(t, n) : n;
}

// winner: 'jagers', 'boeven' of null (bijv. gestopt door de spelleider)
function endGame(g, reason, winner = null) {
  if (g.status === 'finished') return;
  if (g.clock.since) { g.clock.acc = gameNow(g); g.clock.since = null; }
  g.status = 'finished';
  paths.forget(g.code);
  g.finishedAt = Date.now();
  g.endReason = reason;
  g.winner = winner;
  stats.onFinish(g, g.clock.acc);
  for (const p of players(g)) p.pendingCatch = null;
  log(g, `Het spel is afgelopen: ${reason}`, 'end');
}

function makePing(g, p, gt, kind) {
  const now = Date.now();
  if (!p.live || now - p.live.t > CFG.staleLocationSec * 1000) {
    if (!p.staleLogged) {
      log(g, `${p.name} deelt geen actuele locatie (app dicht of scherm uit?)`, 'warn');
      p.staleLogged = true;
    }
    return;
  }
  p.staleLogged = false;
  p.pings.push({ lat: p.live.lat, lng: p.live.lng, acc: p.live.acc, t: now, gt, kind });
  if (p.pings.length > 20) p.pings.shift();
  g.dirty = true;
}

// Wordt elke seconde aangeroepen voor lopende spellen.
function tick(g) {
  if (g.status !== 'running') return;
  const gt = gameNow(g);
  const s = g.settings;

  // Verlopen vangverzoeken
  for (const p of boeven(g)) {
    if (p.pendingCatch && Date.now() - p.pendingCatch.at > 2 * MIN) { p.pendingCatch = null; g.dirty = true; }
  }

  // Gepakte boeven terug in het spel (mode tijd)
  for (const p of boeven(g)) {
    if (p.caught && p.releaseAt != null && gt >= p.releaseAt) {
      p.caught = false; p.releaseAt = null;
      p.nextPingAt = gt + s.intervalMin * MIN;
      log(g, `${p.name} is weer in het spel`, 'release');
    }
  }

  // Offline/online verlopen
  for (const p of boeven(g)) {
    if (p.offlineUntil != null && gt >= p.offlineUntil) {
      p.offlineUntil = null;
      log(g, `${p.name} is niet meer offline en deelt weer elke ${s.intervalMin} min`, 'spot');
    }
    if (p.onlineUntil != null && gt >= p.onlineUntil) {
      p.onlineUntil = null; p.nextOnlinePingAt = null;
      log(g, `${p.name} deelt niet meer live`, 'spot');
    }
  }

  // Pings
  for (const p of activeBoeven(g)) {
    if (p.onlineUntil != null) {
      if (p.nextOnlinePingAt == null || gt >= p.nextOnlinePingAt) {
        makePing(g, p, gt, 'online');
        p.nextOnlinePingAt = gt + CFG.onlinePingSec * 1000;
      }
    }
    if (p.nextPingAt != null && gt >= p.nextPingAt) {
      p.nextPingAt = gt + s.intervalMin * MIN;
      if (p.offlineUntil != null) continue; // offline: deze ping vervalt
      if (p.onlineUntil != null) continue; // deelt toch al live
      makePing(g, p, gt, 'interval');
      if (p.pings.at(-1)?.gt === gt) log(g, `Locatie van ${p.name} gedeeld`, 'ping');
    }
  }

  // Nieuwe plek voor offline/online
  if (s.spot.enabled && g.spotNextAt != null && gt >= g.spotNextAt) {
    g.spotNextAt = gt + s.spot.everyMin * MIN;
    if (activeBoeven(g).length > 0) {
      const pt = paths.randomPoint(g.code, s.area);
      g.spot = { lat: pt.lat, lng: pt.lng, createdAt: gt, arrived: [], done: false };
      log(g, `Nieuwe plek gekozen! De eerste boef daar gaat ${s.spot.offlineMin} min offline, de laatste deelt ${s.spot.onlineMin} min live.`, 'spot');
    }
  }

  // Einde
  if (s.mode === 'time' && gt >= s.durationMin * MIN) {
    const free = activeBoeven(g).length;
    endGame(g, free > 0 ? `de tijd is om. ${free} boef/boeven niet gepakt.` : 'de tijd is om.', free > 0 ? 'boeven' : 'jagers');
  }

  if (g.dirty) commit(g);
}

function checkSpotArrival(g, p) {
  const spot = g.spot;
  if (!spot || spot.done || p.role !== 'boef' || p.caught || spot.arrived.includes(p.id)) return;
  if (G.distance(p.live, spot) > CFG.arriveRadiusM) return;
  const s = g.settings;
  const gt = gameNow(g);
  spot.arrived.push(p.id);
  const active = activeBoeven(g);
  if (spot.arrived.length === 1) {
    p.offlineUntil = gt + s.spot.offlineMin * MIN;
    p.onlineUntil = null;
    log(g, `${p.name} was als eerste bij de plek en is ${s.spot.offlineMin} min offline!`, 'spot');
  } else {
    log(g, `${p.name} is ook bij de plek`, 'spot');
  }
  const remaining = active.filter((b) => !spot.arrived.includes(b.id));
  if (remaining.length === 1 && active.length >= 2) {
    const last = remaining[0];
    last.onlineUntil = gt + s.spot.onlineMin * MIN;
    last.offlineUntil = null;
    last.nextOnlinePingAt = null;
    spot.done = true;
    log(g, `${last.name} is als laatste over en deelt ${s.spot.onlineMin} min live de locatie!`, 'spot');
  } else if (remaining.length === 0) {
    spot.done = true;
  }
  g.dirty = true;
}

function updateLocation(g, p, body) {
  if (!validLatLng(body)) fail(400, 'Ongeldige locatie');
  const now = Date.now();
  p.live = {
    lat: Math.round(body.lat * 1e6) / 1e6,
    lng: Math.round(body.lng * 1e6) / 1e6,
    acc: Number.isFinite(body.accuracy) ? Math.round(body.accuracy) : null,
    t: now,
  };
  if (g.status !== 'running') return;
  const area = g.settings.area;
  if (area) {
    const d = G.outsideBy(p.live, area);
    if (!p.outside && d > 10) {
      p.outside = true;
      log(g, `${p.name} is buiten het zoekgebied gekomen`, 'outside');
    } else if (p.outside && d === 0) {
      p.outside = false;
      log(g, `${p.name} is weer binnen het zoekgebied`, 'inside');
    }
  }
  checkSpotArrival(g, p);
  // Directe ping als een boef weer locatie deelt nadat hij "stil" was
  if (p.role === 'boef' && p.staleLogged) {
    p.staleLogged = false;
    log(g, `${p.name} deelt weer locatie`, 'info');
  }
}

function assignRandomRoles(g) {
  const ps = players(g);
  if (ps.length < 2) fail(400, 'Er zijn minstens 2 spelers nodig.');
  // Even aantal: half/half. Oneven: één jager meer dan boeven.
  const hunters = Math.ceil(ps.length / 2);
  const shuffled = ps.map((p) => [crypto.randomInt(1e9), p]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  shuffled.forEach((p, i) => { p.role = i < hunters ? 'jager' : 'boef'; });
  log(g, `De rollen zijn willekeurig verdeeld: ${hunters} jager(s), ${ps.length - hunters} boef/boeven`, 'roles');
}

// ---------------------------------------------------------------- API
const NOT_FOUND = 'Spel niet gevonden. Klopt de code?';
async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api, games, CODE, action
  const method = req.method;
  const ip = clientIp(req);
  if (isLimited('api', ip)) fail(429, TOO_MANY);
  count('api', ip);

  if (parts[1] === 'stats' && parts.length === 2 && method === 'GET') return json(res, 200, stats.snapshot());
  if (parts[1] !== 'games') fail(404, 'Onbekend');

  // Nieuw spel
  if (method === 'POST' && parts.length === 2) {
    if (isLimited('create', ip)) fail(429, 'Je hebt veel spellen aangemaakt. Probeer het later nog eens.');
    if (games.size >= CFG.maxGames) fail(503, 'Het is erg druk. Probeer het later nog eens.');
    const body = await readBody(req);
    const name = clean(body.name);
    if (!name) fail(400, 'Vul een bijnaam in.');
    const host = newPlayer(name);
    const g = {
      code: newCode(), status: 'lobby', hostId: host.id,
      settings: structuredClone(DEFAULT_SETTINGS),
      players: { [host.id]: host }, log: [],
      clock: { acc: 0, since: null }, spot: null, spotNextAt: null,
      createdAt: Date.now(), updatedAt: Date.now(), startedAt: null, finishedAt: null, endReason: null,
    };
    if (body.settings) applySettings(g, body.settings);
    if (validLatLng(body.location)) updateLocation(g, host, body.location);
    games.set(g.code, g);
    count('create', ip);
    stats.onCreate();
    log(g, `${name} heeft het spel gemaakt en is spelleider`, 'info');
    commit(g);
    return json(res, 200, { code: g.code, playerId: host.id, token: host.token });
  }

  // Onbekende code en ongeldige token geven hetzelfde antwoord, en mislukte pogingen
  // worden geteld: zo kan niemand bestaande spelcodes raden. Spelers met een geldige
  // token (bijv. op hetzelfde wifi-netwerk) merken niets van de limiet.
  const notFound = () => {
    if (isLimited('miss', ip)) fail(429, TOO_MANY);
    count('miss', ip);
    fail(404, NOT_FOUND);
  };
  const g = games.get(String(parts[2] || '').toUpperCase());
  if (!g) notFound();
  const action = parts[3] || '';

  // Meedoen (alleen in de lobby en binnen 50 m van de spelleider)
  if (method === 'POST' && action === 'join') {
    if (isLimited('miss', ip)) fail(429, TOO_MANY); // zelfde antwoord als bij een onbekende code
    const body = await readBody(req);
    const name = clean(body.name);
    if (!name) fail(400, 'Vul een bijnaam in.');
    if (g.status !== 'lobby') fail(400, 'Dit spel is al begonnen.');
    if (players(g).length >= CFG.maxPlayers) fail(400, 'Het spel is vol.');
    if (players(g).some((p) => p.name.toLowerCase() === name.toLowerCase())) fail(400, 'Die naam is al bezet in dit spel.');
    if (CFG.joinCheck) {
      if (!validLatLng(body.location)) fail(400, 'Geef de app toestemming voor je locatie om mee te doen.');
      const host = g.players[g.hostId];
      if (!host.live || Date.now() - host.live.t > 3 * MIN)
        fail(400, 'De spelleider moet de app open hebben om je toe te laten. Probeer het zo nog eens.');
      if (isLimited('joinFarIp', ip) || isLimited('joinFarGame', g.code)) fail(429, TOO_MANY);
      // Geen afstand in de melding: daarmee zou je de plek van de spelleider kunnen uitrekenen.
      if (G.distance(body.location, host.live) > CFG.joinRadiusM) {
        count('joinFarIp', ip);
        count('joinFarGame', g.code);
        fail(403, `Je bent te ver van de spelleider. Je moet binnen ${CFG.joinRadiusM} m staan.`);
      }
    }
    const p = newPlayer(name);
    g.players[p.id] = p;
    if (validLatLng(body.location)) updateLocation(g, p, body.location);
    log(g, `${name} doet mee`, 'join');
    commit(g);
    return json(res, 200, { code: g.code, playerId: p.id, token: p.token });
  }

  // Alles hieronder vereist een token
  const token = req.headers['x-token'] || url.searchParams.get('token');
  const me = typeof token === 'string' && token ? players(g).find((p) => p.token === token) : null;
  if (!me) notFound();
  const isHost = me.id === g.hostId;

  if (method === 'GET' && action === '') return json(res, 200, viewFor(g, me));

  if (method === 'GET' && action === 'events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`retry: 3000\ndata: ${JSON.stringify(viewFor(g, me))}\n\n`);
    if (!streams.has(g.code)) streams.set(g.code, new Set());
    const entry = { res, playerId: me.id };
    const set = streams.get(g.code);
    // Maximaal een paar streams per speler: de oudste wordt gesloten.
    const mine = [...set].filter((s) => s.playerId === me.id);
    for (const old of mine.slice(0, Math.max(0, mine.length - CFG.maxStreamsPerPlayer + 1))) { old.res.end(); set.delete(old); }
    set.add(entry);
    req.on('close', () => streams.get(g.code)?.delete(entry));
    return;
  }

  const body = method === 'GET' ? {} : await readBody(req);

  if (method === 'POST' && action === 'location') {
    if (me.live && Date.now() - me.live.t < 1500) return json(res, 200, { ok: true }); // te vaak
    updateLocation(g, me, body);
    if (g.dirty) commit(g);
    else if (g.status === 'running' && g.settings.boevenZienElkaar && me.role === 'boef') broadcastTeam(g);
    return json(res, 200, { ok: true, outside: me.outside });
  }

  // Jager meldt: ik heb deze boef gepakt
  if (method === 'POST' && action === 'catch') {
    if (g.status !== 'running') fail(400, 'Het spel loopt niet.');
    if (me.role !== 'jager') fail(403, 'Alleen jagers kunnen iemand pakken.');
    const target = getPlayer(g, body.playerId);
    if (!target || target.role !== 'boef' || target.caught) fail(400, 'Deze boef kan nu niet gepakt worden.');
    target.pendingCatch = { by: me.id, at: Date.now() };
    commit(g);
    return json(res, 200, { ok: true });
  }

  // Boef bevestigt (of weigert) dat hij gepakt is
  if (method === 'POST' && action === 'confirm-catch') {
    if (g.status !== 'running') fail(400, 'Het spel loopt niet.');
    if (!me.pendingCatch) fail(400, 'Er is geen vangst om te bevestigen.');
    const hunter = getPlayer(g, me.pendingCatch.by);
    me.pendingCatch = null;
    if (body.accept) {
      const gt = gameNow(g);
      me.caught = true;
      me.timesCaught++;
      if (hunter) hunter.catches++;
      me.offlineUntil = null; me.onlineUntil = null;
      me.releaseAt = g.settings.mode === 'time' ? gt + g.settings.returnMin * MIN : null;
      log(g, `${me.name} is gepakt door ${hunter?.name || 'een jager'}!`, 'caught');
      if (g.settings.mode === 'catch') {
        const caughtCount = boeven(g).filter((b) => b.caught).length;
        if (caughtCount >= catchTarget(g)) endGame(g, `de jagers hebben ${caughtCount} boef/boeven gepakt.`, 'jagers');
      }
      if (g.spot && !g.spot.done) {
        g.spot.arrived = g.spot.arrived.filter((x) => x !== me.id);
      }
    } else {
      log(g, `${me.name} zegt niet gepakt te zijn (melding van ${hunter?.name || 'een jager'})`, 'warn');
    }
    commit(g);
    return json(res, 200, { ok: true });
  }

  if (method === 'POST' && action === 'leave') {
    delete g.players[me.id];
    log(g, `${me.name} heeft het spel verlaten`, 'leave');
    if (isHost) {
      const next = players(g)[0];
      if (!next) { deleteGame(g.code); save(); return json(res, 200, { ok: true }); }
      g.hostId = next.id;
      log(g, `${next.name} is nu spelleider`, 'info');
    }
    commit(g);
    return json(res, 200, { ok: true });
  }

  // ---- alleen de spelleider
  if (!isHost) fail(403, 'Alleen de spelleider kan dit.');

  if (method === 'PUT' && action === 'settings') {
    if (g.status !== 'lobby') fail(400, 'Instellingen kunnen alleen voor de start worden aangepast.');
    applySettings(g, body);
    commit(g);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'roles') {
    if (g.status !== 'lobby') fail(400, 'Rollen kunnen alleen voor de start worden verdeeld.');
    if (body.random) assignRandomRoles(g);
    else {
      const target = getPlayer(g, body.playerId);
      if (!target || !['jager', 'boef'].includes(body.role)) fail(400, 'Ongeldige rol');
      target.role = body.role;
    }
    commit(g);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'start') {
    if (g.status !== 'lobby') fail(400, 'Het spel is al gestart.');
    startGame(g);
    commit(g);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'pause') {
    if (g.status !== 'running') fail(400, 'Het spel loopt niet.');
    g.clock.acc = gameNow(g); g.clock.since = null;
    g.status = 'paused';
    for (const p of players(g)) p.pendingCatch = null;
    log(g, 'De jacht is gepauzeerd. Alle klokken staan stil.', 'pause');
    commit(g);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'resume') {
    if (g.status !== 'paused') fail(400, 'Het spel is niet gepauzeerd.');
    g.clock.since = Date.now();
    g.status = 'running';
    log(g, 'De jacht gaat weer verder!', 'resume');
    commit(g);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'stop') {
    if (g.status === 'lobby' || g.status === 'finished') fail(400, 'Het spel loopt niet.');
    endGame(g, 'gestopt door de spelleider.');
    commit(g);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && action === 'kick') {
    const target = getPlayer(g, body.playerId);
    if (!target || target.id === me.id) fail(400, 'Ongeldig');
    delete g.players[target.id];
    log(g, `${target.name} is verwijderd door de spelleider`, 'leave');
    commit(g);
    return json(res, 200, { ok: true });
  }
  fail(404, 'Onbekende actie');
}

// ---------------------------------------------------------------- statische bestanden
// Website op /, de app (PWA) op /app/. Gedeelde bestanden (lettertypes, iconen, Leaflet) staan in de root van public/.
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin', // OpenStreetMap-tegels vereisen een Referer
  'Permissions-Policy': 'geolocation=(self)',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
};
// Websitepagina's (zonder .html in de URL); staan ook in sitemap.xml
const SITE_PAGES = ['/', '/spelregels', '/zo-werkt-de-app', '/voor-ouders', '/veelgestelde-vragen'];

function redirect(res, location, status = 301) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-cache' });
  res.end();
}
// Basis-URL voor sitemap en robots.txt: SITE_URL, anders afgeleid van het verzoek.
function siteUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/+$/, '');
  const proto = CFG.trustProxy && req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : 'https';
  const host = String(req.headers['x-forwarded-host'] && CFG.trustProxy ? req.headers['x-forwarded-host'] : req.headers.host || 'localhost')
    .replace(/[^a-zA-Z0-9.:-]/g, '');
  return `${proto === 'http' ? 'http' : 'https'}://${host}`;
}
function sendText(res, type, body) {
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
  res.end(body);
}

function serveStatic(req, res, url) {
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  const qs = url.search || '';

  // Oude links van voor de verhuizing van de app naar /app/
  if (p === '/' && url.searchParams.has('code')) return redirect(res, '/app/' + qs, 302);
  if (p === '/stats') return redirect(res, '/app/stats');
  if (p === '/index.html') return redirect(res, '/');
  if (p === '/app') return redirect(res, '/app/' + qs);

  if (p === '/robots.txt') return sendText(res, TYPES['.txt'], `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${siteUrl(req)}/sitemap.xml\n`);
  if (p === '/sitemap.xml') {
    const base = siteUrl(req);
    return sendText(res, TYPES['.xml'], `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
      [...SITE_PAGES, '/app/'].map((u) => `  <url><loc>${base}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
  }

  let status = 200;
  if (p.startsWith('/app/') && !path.extname(p)) p = '/app/index.html'; // alle app-schermen (/app/, /app/stats)
  else if (p === '/') p = '/index.html';
  else if (p.length > 1 && p.endsWith('/') && SITE_PAGES.includes(p.slice(0, -1))) return redirect(res, p.slice(0, -1) + qs);
  else if (!path.extname(p)) {
    if (SITE_PAGES.includes(p)) p += '.html';
    else { p = '/404.html'; status = 404; }
  }
  const file = path.join(PUBLIC_DIR, path.normalize(p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) {
      return fs.readFile(path.join(PUBLIC_DIR, '404.html'), (e2, page) => {
        res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache' });
        res.end(e2 ? 'Niet gevonden' : page);
      });
    }
    const ext = path.extname(file);
    // HTML, CSS, JS en manifest altijd even navragen (met ETag, dus meestal een kleine 304), zodat een nieuwe
    // versie meteen zichtbaar is. Lettertypes, iconen en plaatjes veranderen zelden en mogen een dag in de cache.
    const revalidate = ['.html', '.css', '.js', '.webmanifest', '.json', '.txt', '.xml'].includes(ext);
    const etag = '"' + crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20) + '"';
    if (status === 200 && req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': revalidate ? 'no-cache' : 'public, max-age=86400' });
      return res.end();
    }
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': revalidate ? 'no-cache' : 'public, max-age=86400',
      ETag: etag,
    };
    if (p === '/app/sw.js') headers['Service-Worker-Allowed'] = '/app/';
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return json(res, 200, { ok: true, games: games.size });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res, url);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Er ging iets mis.' });
  }
});

// ---------------------------------------------------------------- opstarten
load();
for (const g of games.values()) g.dirty = false;
setInterval(() => { for (const g of games.values()) tick(g); }, 1000).unref();
setInterval(cleanup, 5 * MIN).unref();
setInterval(pruneCounters, MIN).unref();
setInterval(() => { for (const set of streams.values()) for (const s of set) s.res.write(': ping\n\n'); }, 20e3).unref();

if (require.main === module) {
  server.listen(CFG.port, () => console.log(`Jachtseizoen draait op poort ${CFG.port}`));
  const shutdown = () => {
    fs.mkdirSync(path.dirname(CFG.dataFile), { recursive: true });
    fs.writeFileSync(CFG.dataFile, JSON.stringify([...games.values()]));
    try { stats.flush(); } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { server, games, CFG, tick, gameNow, stats, paths, counters };
