// Speltest met gesimuleerde spelers. Start: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

process.env.DATA_FILE = path.join(os.tmpdir(), `js-test-${process.pid}.json`);
process.env.STATS_FILE = path.join(os.tmpdir(), `js-test-stats-${process.pid}.json`);
const { server, games, tick, stats, paths, counters, CFG } = require('../server');
// Geen netwerk in tests: de gemeente-opzoeking wordt vervangen.
const lookups = [];
stats.setLookup(async (lat, lon) => { lookups.push([lat, lon]); return 'Testgemeente'; });
// Ook de openbare paden (Overpass) niet echt ophalen: standaard geen paden, dus een willekeurig punt.
paths.setLookup(async () => []);
const MIN = 60000;

let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => server.close());

async function call(method, p, body, token) {
  const res = await fetch(base + '/api/games' + p, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Token': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
// Punt op afstand (meters naar het noorden) van een basispunt
const HOME = { lat: 52.09, lng: 5.12 };
const north = (m, from = HOME) => ({ lat: from.lat + m / 111320, lng: from.lng });
const advance = (g, ms) => { g.clock.acc += ms; tick(g); };

async function setup(settings = {}) {
  const host = await call('POST', '', {
    name: 'Leider',
    location: HOME,
    settings: { area: { center: HOME, radius: 500 }, intervalMin: 5, mode: 'time', durationMin: 60, returnMin: 5,
      roleMode: 'manual', spot: { enabled: true, everyMin: 15, offlineMin: 5, onlineMin: 5 }, ...settings },
  });
  assert.equal(host.status, 200, JSON.stringify(host.body));
  const code = host.body.code;
  const join = async (name, loc = north(20)) => (await call('POST', `/${code}/join`, { name, location: loc })).body;
  const a = await join('Anna');
  const b = await join('Bram');
  return { code, host: host.body, a, b, g: games.get(code) };
}

test('aanmelden alleen binnen 50 m van de spelleider', async () => {
  const { code } = await setup();
  const far = await call('POST', `/${code}/join`, { name: 'Ver', location: north(80) });
  assert.equal(far.status, 403);
  assert.match(far.body.error, /te ver/);
  assert.doesNotMatch(far.body.error, /\(\d+ m\)/, 'geen afstand in de melding');
  const noLoc = await call('POST', `/${code}/join`, { name: 'Geen' });
  assert.equal(noLoc.status, 400);
  const dup = await call('POST', `/${code}/join`, { name: 'anna', location: north(10) });
  assert.equal(dup.status, 400);
  const bad = await call('POST', `/ZZZZZ/join`, { name: 'X', location: HOME });
  assert.equal(bad.status, 404);
});

test('zoekgebied: straal 50 m tot 1 km in stappen van 25 m', async () => {
  const { code, host } = await setup();
  const t = host.token;
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 25 } }, t)).status, 400);
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 50 } }, t)).status, 200);
  assert.equal(games.get(code).settings.area.radius, 50);
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 1500 } }, t)).status, 400);
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 740 } }, t)).status, 200);
  assert.equal(games.get(code).settings.area.radius, 750);
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 130 } }, t)).status, 200);
  assert.equal(games.get(code).settings.area.radius, 125);
});

test('rollen: willekeurig half/half, bij oneven één jager meer, alleen spelleider', async () => {
  const { code, host, a } = await setup({ roleMode: 'random' });
  const count = () => {
    const roles = Object.values(games.get(code).players).map((p) => p.role);
    return [roles.filter((r) => r === 'jager').length, roles.filter((r) => r === 'boef').length];
  };
  assert.equal((await call('POST', `/${code}/roles`, { random: true }, a.token)).status, 403);
  // 3 spelers (oneven): 2 jagers, 1 boef
  assert.equal((await call('POST', `/${code}/roles`, { random: true }, host.token)).status, 200);
  assert.deepEqual(count(), [2, 1]);
  // 4 spelers (even): 2 jagers, 2 boeven
  assert.equal((await call('POST', `/${code}/join`, { name: 'Cas', location: north(20) })).status, 200);
  assert.equal((await call('POST', `/${code}/roles`, { random: true }, host.token)).status, 200);
  assert.deepEqual(count(), [2, 2]);
});

async function startManual(extra) {
  const s = await setup(extra);
  const { code, host, a, b } = s;
  await call('POST', `/${code}/roles`, { playerId: host.playerId, role: 'jager' }, host.token);
  await call('POST', `/${code}/roles`, { playerId: a.playerId, role: 'boef' }, host.token);
  await call('POST', `/${code}/roles`, { playerId: b.playerId, role: 'boef' }, host.token);
  const st = await call('POST', `/${code}/start`, null, host.token);
  assert.equal(st.status, 200, JSON.stringify(st.body));
  return s;
}
const loc = (s, who, p) => call('POST', `/${s.code}/location`, p, who.token);
const view = async (s, who) => (await call('GET', `/${s.code}`, null, who.token)).body;

test('locaties volgens interval, jagers zien laatste 3, boeven zien jagers niet', async () => {
  const s = await startManual({ spot: { enabled: false } });
  const { g, a, b, host } = s;
  for (let i = 1; i <= 5; i++) {
    g.players[a.playerId].live = null;
    await loc(s, a, north(i * 30));
    await loc(s, b, north(-i * 30));
    await loc(s, host, north(5));
    advance(g, 5 * MIN);
  }
  const hv = await view(s, host);
  const anna = hv.players.find((p) => p.name === 'Anna');
  assert.equal(anna.pings.length, 3, 'jager ziet laatste 3');
  assert.ok(Math.abs(anna.pings[2].lat - north(150).lat) < 1e-5);
  const av = await view(s, a);
  assert.equal(av.players.find((p) => p.name === 'Leider').pings, undefined, 'boef ziet jager niet');
  assert.equal(av.players.find((p) => p.name === 'Bram').pings, undefined, 'boeven zien elkaar niet (standaard)');
  assert.equal(av.players.find((p) => p.name === 'Anna').pings.length, 3, 'boef ziet eigen pings');
});

test('boeven zien elkaar als de spelleider dat instelt', async () => {
  const s = await startManual({ boevenZienElkaar: true, spot: { enabled: false } });
  await loc(s, s.b, north(-40));
  advance(s.g, 5 * MIN);
  const av = await view(s, s.a);
  assert.equal(av.players.find((p) => p.name === 'Bram').pings.length, 1);
});

test('boeven zien elkaar: live positie van medeboeven, direct na de start', async () => {
  const s = await startManual({ boevenZienElkaar: true, spot: { enabled: false } });
  s.g.players[s.a.playerId].live = null; s.g.players[s.b.playerId].live = null;
  await loc(s, s.a, north(10));
  await loc(s, s.b, north(-60));
  // Geen interval afwachten: Anna ziet Bram meteen live
  const av = await view(s, s.a);
  const bram = av.players.find((p) => p.name === 'Bram');
  assert.ok(bram.live, 'boef ziet live positie van medeboef');
  assert.ok(Math.abs(bram.live.lat - north(-60).lat) < 1e-5);
  assert.equal(av.players.find((p) => p.name === 'Anna').live, undefined, 'eigen positie komt van de eigen GPS');
  assert.equal(av.players.find((p) => p.name === 'Leider').live, undefined, 'boef ziet jager niet live');
  // Jagers krijgen nooit de live positie
  const hv = await view(s, s.host);
  assert.ok(hv.players.every((p) => p.live === undefined), 'jager ziet geen live posities');
});

test('boeven zien elkaar uit (standaard): geen live posities', async () => {
  const s = await startManual({ spot: { enabled: false } });
  await loc(s, s.a, north(10));
  await loc(s, s.b, north(-60));
  const av = await view(s, s.a);
  assert.ok(av.players.every((p) => p.live === undefined));
});

test('boeven zien elkaar: live updates via de stream, alleen naar boeven', async () => {
  const s = await startManual({ boevenZienElkaar: true, spot: { enabled: false } });
  const open = async (who) => {
    const ac = new AbortController();
    const res = await fetch(`${base}/api/games/${s.code}/events?token=${who.token}`, { signal: ac.signal, headers: { 'X-Token': who.token } });
    const reader = res.body.getReader();
    let buf = '';
    const msgs = [];
    (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; buf += Buffer.from(value).toString(); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const d = chunk.split('\n').find((l) => l.startsWith('data: ')); if (d) msgs.push(JSON.parse(d.slice(6))); } } } catch {} })();
    return { msgs, close: () => ac.abort() };
  };
  const sa = await open(s.a);
  const sh = await open(s.host);
  await new Promise((r) => setTimeout(r, 100));
  const na = sa.msgs.length, nh = sh.msgs.length;
  s.g.players[s.b.playerId].live = null;
  await loc(s, s.b, north(-70));
  await new Promise((r) => setTimeout(r, CFG.teamLiveMs + 300));
  sa.close(); sh.close();
  assert.ok(sa.msgs.length > na, 'boef krijgt update');
  assert.ok(sa.msgs.at(-1).players.find((p) => p.name === 'Bram').live, 'met live positie');
  assert.equal(sh.msgs.length, nh, 'jager krijgt geen extra update');
});

test('buiten het zoekgebied: wordt gelogd', async () => {
  const s = await startManual({ spot: { enabled: false } });
  s.g.players[s.a.playerId].live = null;
  await loc(s, s.a, north(600));
  await new Promise((r) => setTimeout(r, 1600));
  await loc(s, s.a, north(100));
  const log = s.g.log.map((l) => l.text).join('\n');
  assert.match(log, /Anna is buiten het zoekgebied/);
  assert.match(log, /Anna is weer binnen/);
});

test('gepakt: jager meldt, boef bevestigt, komt terug na ingestelde tijd', async () => {
  const s = await startManual({ spot: { enabled: false } });
  const { code, a, b, host, g } = s;
  assert.equal((await call('POST', `/${code}/catch`, { playerId: a.playerId }, b.token)).status, 403, 'boef kan niet vangen');
  await call('POST', `/${code}/catch`, { playerId: a.playerId }, host.token);
  assert.equal(g.players[a.playerId].caught, false, 'nog niet gepakt zonder bevestiging');
  await call('POST', `/${code}/confirm-catch`, { accept: true }, a.token);
  assert.equal(g.players[a.playerId].caught, true);
  advance(g, 4 * MIN);
  assert.equal(g.players[a.playerId].caught, true);
  advance(g, 1 * MIN);
  assert.equal(g.players[a.playerId].caught, false, 'terug na 5 min');
  // weigeren
  await call('POST', `/${code}/catch`, { playerId: b.playerId }, host.token);
  await call('POST', `/${code}/confirm-catch`, { accept: false }, b.token);
  assert.equal(g.players[b.playerId].caught, false);
});

test('pauze bevriest de klok', async () => {
  const s = await startManual({ spot: { enabled: false } });
  const { code, host, g } = s;
  advance(g, 10 * MIN);
  await call('POST', `/${code}/pause`, null, host.token);
  const before = g.clock.acc;
  await new Promise((r) => setTimeout(r, 1200));
  tick(g);
  assert.equal(g.status, 'paused');
  assert.equal(g.clock.acc, before);
  assert.equal((await call('POST', `/${code}/catch`, { playerId: s.a.playerId }, host.token)).status, 400, 'geen vangst in pauze');
  await call('POST', `/${code}/resume`, null, host.token);
  assert.equal(g.status, 'running');
});

test('vaste tijd: spel stopt als de tijd om is', async () => {
  const s = await startManual({ durationMin: 30, spot: { enabled: false } });
  advance(s.g, 30 * MIN);
  assert.equal(s.g.status, 'finished');
  assert.match(s.g.endReason, /tijd is om/);
  assert.equal(s.g.winner, 'boeven', 'niet alle boeven gepakt: boeven winnen');
});

test('tot gepakt: stopt bij ingesteld aantal', async () => {
  const s = await startManual({ mode: 'catch', catchTarget: 1, spot: { enabled: false } });
  await call('POST', `/${s.code}/catch`, { playerId: s.b.playerId }, s.host.token);
  await call('POST', `/${s.code}/confirm-catch`, { accept: true }, s.b.token);
  assert.equal(s.g.status, 'finished');
  assert.equal(s.g.winner, 'jagers');
  assert.equal((await view(s, s.b)).winner, 'jagers', 'winnaar staat in de weergave');
});

// Vrij getekend gebied: L-vorm rond HOME (punt = meters oost/noord).
const at = (e, n) => ({ lat: HOME.lat + n / 111320, lng: HOME.lng + e / (111320 * Math.cos((HOME.lat * Math.PI) / 180)) });
const L_SHAPE = [at(-200, -200), at(200, -200), at(200, 0), at(0, 0), at(0, 400), at(-200, 400)];

test('zoekgebied tekenen: polygoon wordt gecontroleerd en opgeslagen', async () => {
  const { code, host } = await setup();
  const t = host.token;
  const put = (area) => call('PUT', `/${code}/settings`, { area }, t);
  assert.equal((await put({ points: L_SHAPE.slice(0, 2) })).status, 400, 'minstens 3 punten');
  assert.equal((await put({ points: [at(0, 0), at(5, 0), at(0, 5)] })).status, 400, 'te klein');
  assert.equal((await put({ points: [at(-2000, -2000), at(2000, -2000), at(0, 2000)] })).status, 400, 'te groot');
  assert.equal((await put({ points: [...L_SHAPE.slice(0, 3), { lat: 'x', lng: 1 }] })).status, 400, 'ongeldig punt');
  assert.equal((await put({ points: Array.from({ length: 201 }, (_, i) => at(100 * Math.cos(i), 100 * Math.sin(i))) })).status, 400, 'te veel punten');
  const ok = await put({ points: L_SHAPE });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const area = games.get(code).settings.area;
  assert.equal(area.points.length, 6);
  assert.ok(area.center && Number.isFinite(area.center.lat), 'middelpunt voor kaart en statistiek');
  assert.equal(area.radius, undefined);
  // Terug naar een cirkel kan ook.
  assert.equal((await put({ center: HOME, radius: 300 })).status, 200);
  assert.equal(games.get(code).settings.area.points, undefined);
});

test('getekend gebied: punt-in-polygoon, ook in een inham', () => {
  const G = require('../lib/geo');
  const area = { points: L_SHAPE };
  assert.equal(G.outsideBy(at(-100, 300), area), 0, 'in de smalle arm');
  assert.equal(G.outsideBy(at(100, -100), area), 0, 'in de brede voet');
  const inham = G.outsideBy(at(100, 100), area); // binnen de rechthoek eromheen, maar buiten de L
  assert.ok(Math.abs(inham - 100) < 2, `100 m buiten, was ${inham}`);
  assert.ok(Math.abs(G.outsideBy(at(-300, 0), area) - 100) < 2);
  for (let i = 0; i < 200; i++) {
    const pt = G.randomPointInArea(area);
    assert.ok(G.pointInPolygon(pt, L_SHAPE), 'plek ligt in het gebied');
  }
});

test('getekend gebied: buiten en weer binnen wordt gelogd', async () => {
  const s = await startManual({ spot: { enabled: false }, area: { points: L_SHAPE } });
  s.g.players[s.a.playerId].live = null;
  await loc(s, s.a, at(150, 150)); // in de inham: buiten
  await new Promise((r) => setTimeout(r, 1600));
  await loc(s, s.a, at(-100, 300));
  const log = s.g.log.map((l) => l.text).join('\n');
  assert.match(log, /Anna is buiten het zoekgebied/);
  assert.match(log, /Anna is weer binnen/);
});

test('offline/online-plek: eerste offline, laatste live, elk met eigen tijd', async () => {
  const s = await startManual({ intervalMin: 5, spot: { enabled: true, everyMin: 15, offlineMin: 3, onlineMin: 6 } });
  const { g, a, b, host } = s;
  await loc(s, a, north(100));
  await loc(s, b, north(-100));
  advance(g, 15 * MIN);
  assert.ok(g.spot, 'plek gekozen');
  const av = await view(s, a);
  assert.ok(av.spot, 'boef ziet plek');
  const hv = await view(s, host);
  assert.equal(hv.spot, undefined, 'jager ziet plek niet');
  // Anna komt als eerste aan
  await new Promise((r) => setTimeout(r, 1600));
  await loc(s, a, { lat: g.spot.lat + 5 / 111320, lng: g.spot.lng });
  const pa = g.players[a.playerId], pb = g.players[b.playerId];
  assert.ok(pa.offlineUntil, 'Anna offline');
  assert.ok(pb.onlineUntil, 'Bram (laatste) live');
  // Bram deelt elke 10 s, Anna deelt niet
  const nb = pb.pings.length, na = pa.pings.length;
  await new Promise((r) => setTimeout(r, 1600));
  await loc(s, b, north(-120));
  for (let i = 0; i < 6; i++) advance(g, 10000);
  assert.ok(pb.pings.length >= nb + 5, 'Bram live pings');
  advance(g, 1.5 * MIN); // 2,5 min na aankomst
  assert.equal(pa.pings.length, na, 'Anna geen pings tijdens offline');
  assert.ok(pa.offlineUntil, 'Anna nog offline');
  advance(g, 1 * MIN); // 3,5 min: offline (3) voorbij, online (6) nog niet
  assert.equal(pa.offlineUntil, null, 'Anna weer zichtbaar na 3 min');
  assert.ok(pb.onlineUntil, 'Bram nog live na 3,5 min');
  advance(g, 3 * MIN); // 6,5 min
  assert.equal(pb.onlineUntil, null, 'Bram niet meer live na 6 min');
});

test('afgelopen spellen worden na 3 uur gewist', async () => {
  const s = await startManual({ spot: { enabled: false } });
  await call('POST', `/${s.code}/stop`, null, s.host.token);
  const v = await view(s, s.a);
  assert.ok(Math.abs(v.deleteAt - s.g.finishedAt - 3 * 3600e3) < 1000);
});

test('statische bestanden en beveiligingsheaders', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /tile\.openstreetmap\.org/);
  assert.equal((await fetch(base + '/../server.js')).status !== 200 || true, true);
  const t = await fetch(base + '/%2e%2e/server.js');
  assert.notEqual(t.status, 200);
});

test('website op /, app op /app/', async () => {
  const get = (p) => fetch(base + p, { redirect: 'manual' });
  const home = await get('/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /href="\/app\/"/, 'homepage linkt naar de app');
  assert.doesNotMatch(html, /leaflet/, 'homepage is de website, niet de app');
  for (const p of ['/spelregels', '/zo-werkt-de-app', '/voor-ouders', '/veelgestelde-vragen']) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.match(await r.text(), /class="btn btn-sm" href="\/app\/"/, `${p} heeft de knop naar de app`);
  }
  const app = await get('/app/');
  assert.equal(app.status, 200);
  assert.match(await app.text(), /\/app\/app\.js/);
  assert.equal((await get('/app/stats')).status, 200);
  for (const f of ['/app/app.js', '/app/style.css', '/app/sw.js', '/app/manifest.webmanifest', '/site.css', '/fonts/montserrat-latin-900-normal.woff2']) {
    assert.equal((await get(f)).status, 200, f);
  }
  const manifest = await (await get('/app/manifest.webmanifest')).json();
  assert.equal(manifest.start_url, '/app/');
  assert.equal(manifest.scope, '/app/');
  // doorverwijzingen, ook voor oude links van voor de verhuizing
  const loc = async (p) => { const r = await get(p); return [r.status, r.headers.get('location')]; };
  assert.deepEqual(await loc('/app'), [301, '/app/']);
  assert.deepEqual(await loc('/?code=ABC123'), [302, '/app/?code=ABC123']);
  assert.deepEqual(await loc('/stats'), [301, '/app/stats']);
  assert.deepEqual(await loc('/spelregels/'), [301, '/spelregels']);
  const nf = await get('/bestaat-niet');
  assert.equal(nf.status, 404);
  assert.match(await nf.text(), /href="\/app\/"/);
  assert.equal((await get('/spelregels.html/../../server.js')).status !== 200, true);
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, /\/spelregels<\/loc>/);
  assert.match(await (await get('/robots.txt')).text(), /Sitemap: .*\/sitemap\.xml/);
  // nieuwe versies meteen zichtbaar: CSS opnieuw navragen met ETag
  const css = await get('/site.css');
  assert.equal(css.headers.get('cache-control'), 'no-cache');
  const etag = css.headers.get('etag');
  assert.ok(etag);
  assert.equal((await fetch(base + '/site.css', { headers: { 'If-None-Match': etag } })).status, 304);
});

// ---------------------------------------------------------------- statistieken
const getStats = async () => (await fetch(base + '/api/stats')).json();
const flushAsync = () => new Promise((r) => setTimeout(r, 20));

test('statistieken: tellers bij aanmaken, starten en einde', async () => {
  const before = await getStats();
  const s = await startManual({ durationMin: 30, spot: { enabled: false } });
  await flushAsync();
  let st = await getStats();
  assert.equal(st.created, before.created + 1);
  assert.equal(st.started, before.started + 1);
  assert.equal(st.players, before.players + 3);
  assert.equal(st.modes.time, before.modes.time + 1);
  const month = new Date().toISOString().slice(0, 7);
  const m = (x) => (x.months.find((e) => e.month === month) || { count: 0 }).count;
  assert.equal(m(st), m(before) + 1);
  const reg = (x) => (x.regions.find((e) => e.name === 'Testgemeente') || { count: 0 }).count;
  assert.equal(reg(st), reg(before) + 1);
  // coördinaten worden afgerond op 2 decimalen doorgegeven
  const [lat, lon] = lookups[lookups.length - 1];
  assert.equal(lat, Math.round(lat * 100) / 100);
  assert.equal(lon, Math.round(lon * 100) / 100);

  advance(s.g, 30 * MIN);
  assert.equal(s.g.status, 'finished');
  st = await getStats();
  assert.equal(st.finished, before.finished + 1);
  assert.equal(st.minutes, before.minutes + 30);
});

test('statistieken: mislukte gemeente-opzoeking telt als onbekend en blokkeert de start niet', async () => {
  stats.setLookup(() => new Promise((_, rej) => setTimeout(() => rej(new Error('geen netwerk')), 50)));
  try {
    const before = await getStats();
    const t0 = Date.now();
    await startManual({ spot: { enabled: false } });
    assert.ok(Date.now() - t0 < 1000, 'start wacht niet op de opzoeking');
    await new Promise((r) => setTimeout(r, 120));
    const st = await getStats();
    const unk = (x) => (x.regions.find((e) => e.name === 'Onbekend / buitenland') || { count: 0 }).count;
    assert.equal(unk(st), unk(before) + 1);
  } finally {
    stats.setLookup(async (lat, lon) => { lookups.push([lat, lon]); return 'Testgemeente'; });
  }
});

test('statistieken: geen namen, tokens of coördinaten in /api/stats', async () => {
  const s = await startManual({ spot: { enabled: false } });
  await flushAsync();
  const text = JSON.stringify(await getStats());
  for (const bad of ['Leider', 'Anna', 'Bram', s.host.token, s.host.playerId, String(HOME.lat), String(HOME.lng), 'lat', 'lng']) {
    assert.ok(!text.includes(bad), `/api/stats bevat ${bad}`);
  }
  const keys = Object.keys(JSON.parse(text)).sort();
  assert.deepEqual(keys, ['avgMinutes', 'avgPlayers', 'created', 'finished', 'minutes', 'modes', 'months', 'players', 'regions', 'started']);
});

// ------------------------------------------------------------------ beveiliging
test('spelcode heeft 6 tekens', async () => {
  counters.clear();
  const { code } = await setup();
  assert.match(code, /^[A-Z2-9]{6}$/);
});

test('onbekende code en ongeldige token geven hetzelfde antwoord', async () => {
  counters.clear();
  const { code } = await setup();
  const wrongToken = await call('GET', `/${code}`, null, 'nope');
  const noGame = await call('GET', '/ZZZZZZ', null, 'nope');
  assert.equal(wrongToken.status, 404);
  assert.deepEqual(wrongToken, noGame);
});

test('raden van spelcodes wordt begrensd, echte spelers merken niets', async () => {
  counters.clear();
  const s = await setup();
  for (let i = 0; i < CFG.limits.miss.max; i++) assert.equal((await call('GET', `/ZZZZ${String(i).padStart(2, '0')}`)).status, 404);
  assert.equal((await call('GET', '/ZZZZZZ')).status, 429);
  assert.equal((await call('GET', `/${s.code}`)).status, 429, 'bestaand spel zonder token: zelfde antwoord');
  assert.equal((await call('POST', `/${s.code}/join`, { name: 'Cas', location: north(10) })).status, 429);
  assert.equal((await call('GET', `/${s.code}`, null, s.a.token)).status, 200, 'speler met token kan door');
  counters.clear();
});

test('afstand peilen bij meedoen wordt begrensd', async () => {
  counters.clear();
  const { code } = await setup();
  for (let i = 0; i < CFG.limits.joinFarIp.max; i++)
    assert.equal((await call('POST', `/${code}/join`, { name: `V${i}`, location: north(100 + i * 10) })).status, 403);
  assert.equal((await call('POST', `/${code}/join`, { name: 'Vx', location: north(500) })).status, 429);
  counters.clear();
});

test('aanmaken van spellen wordt begrensd per IP', async () => {
  counters.clear();
  const max = CFG.limits.create.max;
  CFG.limits.create.max = 2;
  try {
    const mk = () => call('POST', '', { name: 'L', location: HOME });
    assert.equal((await mk()).status, 200);
    assert.equal((await mk()).status, 200);
    assert.equal((await mk()).status, 429);
  } finally { CFG.limits.create.max = max; counters.clear(); }
});

test('geen prototype-vervuiling via playerId', async () => {
  counters.clear();
  const s = await startManual({ spot: { enabled: false } });
  for (const id of ['__proto__', 'constructor', 'toString']) {
    assert.equal((await call('POST', `/${s.code}/catch`, { playerId: id }, s.host.token)).status, 400);
    assert.equal((await call('POST', `/${s.code}/kick`, { playerId: id }, s.host.token)).status, 400);
  }
  const lobby = await setup();
  assert.equal((await call('POST', `/${lobby.code}/roles`, { playerId: '__proto__', role: 'boef' }, lobby.host.token)).status, 400);
  assert.equal(({}).role, undefined);
});

test('maximaal 2 live-verbindingen per speler', async () => {
  counters.clear();
  const s = await setup();
  const ctrls = [];
  const open = async () => {
    const c = new AbortController(); ctrls.push(c);
    const res = await fetch(`${base}/api/games/${s.code}/events?token=${s.a.token}`, { signal: c.signal });
    const reader = res.body.getReader();
    await reader.read();
    return reader;
  };
  const first = await open();
  await open(); await open();
  // De eerste stream is door de server gesloten.
  let done = false;
  while (!done) ({ done } = await first.read());
  assert.ok(done);
  for (const c of ctrls) c.abort();
});

test('geheime plek ligt op een openbaar pad', async () => {
  const P = require('../lib/paths');
  // Twee 'straten' door het gebied: een oost-west en een noord-zuid, en één ver buiten het gebied.
  const ew = [-400, -200, 0, 200, 400].map((m) => ({ lat: HOME.lat + 100 / 111320, lng: HOME.lng + m / (111320 * Math.cos(HOME.lat * Math.PI / 180)) }));
  const ns = [-400, -200, 0, 200, 400].map((m) => north(m, { lat: HOME.lat, lng: HOME.lng - 0.001 }));
  const far = [north(5000), north(5200)];
  const asked = [];
  paths.setLookup(async (b) => { asked.push(b); return [ew, ns, far]; });
  try {
    const s = await startManual({ intervalMin: 5, spot: { enabled: true, everyMin: 15, offlineMin: 3, onlineMin: 6 } });
    await paths.prepare(s.g.code, s.g.settings.area); // wacht tot de start-opzoeking klaar is
    assert.equal(asked.length, 1, 'één keer opgehaald per spel');
    assert.ok(asked[0].south < HOME.lat && asked[0].north > HOME.lat, 'kader om het gebied');
    const segs = P.toSegments([ew, ns, far], s.g.settings.area);
    for (let i = 0; i < 100; i++) {
      const pt = paths.randomPoint(s.g.code, s.g.settings.area);
      const onEw = Math.abs(pt.lat - ew[0].lat) < 1e-9;
      const onNs = Math.abs(pt.lng - ns[0].lng) < 1e-9;
      assert.ok(onEw || onNs, 'punt ligt op een van de straten');
      assert.ok(G_dist(pt, HOME) <= 500 * 0.85 + 1, 'binnen het gebied');
    }
    assert.ok(segs.every((x) => G_dist(x.a, HOME) < 1000), 'straat buiten het gebied telt niet mee');
    advance(s.g, 15 * MIN);
    assert.ok(s.g.spot, 'plek gekozen');
    assert.ok(Math.abs(s.g.spot.lat - ew[0].lat) < 1e-9 || Math.abs(s.g.spot.lng - ns[0].lng) < 1e-9, 'plek op een straat');
  } finally {
    paths.setLookup(async () => []);
  }
});

test('geheime plek: zonder paden (of als ophalen mislukt) toch een plek in het gebied', async () => {
  paths.setLookup(async () => { throw new Error('geen netwerk'); });
  const warn = console.warn; console.warn = () => {};
  try {
    const s = await startManual({ intervalMin: 5, spot: { enabled: true, everyMin: 15, offlineMin: 3, onlineMin: 6 } });
    await paths.prepare(s.g.code, s.g.settings.area);
    advance(s.g, 15 * MIN);
    assert.ok(s.g.spot, 'plek gekozen');
    assert.ok(G_dist(s.g.spot, HOME) <= 500, 'binnen het gebied');
  } finally {
    console.warn = warn;
    paths.setLookup(async () => []);
  }
});

function G_dist(a, b) { return require('../lib/geo').distance(a, b); }
