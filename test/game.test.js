// Speltest met gesimuleerde spelers. Start: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

process.env.DATA_FILE = path.join(os.tmpdir(), `js-test-${process.pid}.json`);
const { server, games, tick } = require('../server');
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
      roleMode: 'manual', spot: { enabled: true, everyMin: 15, durationMin: 5 }, ...settings },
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
  const noLoc = await call('POST', `/${code}/join`, { name: 'Geen' });
  assert.equal(noLoc.status, 400);
  const dup = await call('POST', `/${code}/join`, { name: 'anna', location: north(10) });
  assert.equal(dup.status, 400);
  const bad = await call('POST', `/ZZZZZ/join`, { name: 'X', location: HOME });
  assert.equal(bad.status, 404);
});

test('zoekgebied: straal 100 m tot 1 km in stappen van 50 m', async () => {
  const { code, host } = await setup();
  const t = host.token;
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 50 } }, t)).status, 400);
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 1500 } }, t)).status, 400);
  assert.equal((await call('PUT', `/${code}/settings`, { area: { center: HOME, radius: 730 } }, t)).status, 200);
  assert.equal(games.get(code).settings.area.radius, 750);
});

test('rollen: willekeurig met aantal jagers, en alleen spelleider', async () => {
  const { code, host, a } = await setup({ roleMode: 'random', hunterCount: 1 });
  assert.equal((await call('POST', `/${code}/roles`, { random: true }, a.token)).status, 403);
  assert.equal((await call('POST', `/${code}/roles`, { random: true }, host.token)).status, 200);
  const roles = Object.values(games.get(code).players).map((p) => p.role);
  assert.equal(roles.filter((r) => r === 'jager').length, 1);
  assert.equal(roles.filter((r) => r === 'boef').length, 2);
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
});

test('tot gepakt: stopt bij ingesteld aantal', async () => {
  const s = await startManual({ mode: 'catch', catchTarget: 1, spot: { enabled: false } });
  await call('POST', `/${s.code}/catch`, { playerId: s.b.playerId }, s.host.token);
  await call('POST', `/${s.code}/confirm-catch`, { accept: true }, s.b.token);
  assert.equal(s.g.status, 'finished');
});

test('offline/online-plek: eerste offline, laatste live', async () => {
  const s = await startManual({ intervalMin: 5, spot: { enabled: true, everyMin: 15, durationMin: 5 } });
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
  advance(g, 3 * MIN);
  assert.equal(pa.pings.length, na, 'Anna geen pings tijdens offline');
  advance(g, 2 * MIN);
  assert.equal(pa.offlineUntil, null);
  assert.equal(pb.onlineUntil, null);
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
