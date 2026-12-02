/* Jachtseizoen - de app (gewoon JavaScript, geen build-stap nodig). */
'use strict';

// ------------------------------------------------------------------ hulpjes
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MIN = 60000;

function fmtDuration(ms) {
  if (ms == null || !isFinite(ms)) return '–';
  ms = Math.max(0, ms);
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
function fmtAgo(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s geleden`;
  const m = Math.floor(s / 60);
  return `${m} min geleden`;
}
const fmtTime = (t) => new Date(t).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });

function distance(a, b) {
  const R = 6371000, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function fmtDist(m) { return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`; }

function toast(text, ms = 3000) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}
function buzz(pattern) { try { navigator.vibrate && navigator.vibrate(pattern); } catch {} }

// Eenvoudig pop-upvenster. buttons: [{label, cls, value}]
function modal(html, buttons = [{ label: 'OK', value: true }]) {
  return new Promise((resolve) => {
    const m = $('#modal');
    m.innerHTML = `<div class="box">${html}<div class="btns" style="margin-top:1rem">${buttons
      .map((b, i) => `<button class="btn ${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div></div>`;
    m.classList.remove('hidden');
    m.querySelectorAll('[data-i]').forEach((btn) => btn.addEventListener('click', () => {
      m.classList.add('hidden'); m.innerHTML = '';
      resolve(buttons[+btn.dataset.i].value);
    }));
  });
}
const closeModal = () => { $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; };

// ------------------------------------------------------------------ opslag van de sessie
const Session = {
  get() { try { return JSON.parse(localStorage.getItem('js-session')); } catch { return null; } },
  set(s) { localStorage.setItem('js-session', JSON.stringify(s)); },
  clear() { localStorage.removeItem('js-session'); },
  get lastName() { return localStorage.getItem('js-name') || ''; },
  set lastName(n) { localStorage.setItem('js-name', n); },
};

async function api(method, path, body) {
  const s = Session.get();
  const res = await fetch(`/api/games${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(s ? { 'X-Token': s.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data.error || 'Er ging iets mis. Is er internet?');
    err.status = res.status;
    throw err;
  }
  return data;
}

// ------------------------------------------------------------------ locatie
const Geo = {
  pos: null, // {lat, lng, accuracy, t}
  watchId: null,
  listeners: new Set(),
  error: null,
  start() {
    if (this.watchId != null || !navigator.geolocation) return;
    this.watchId = navigator.geolocation.watchPosition(
      (p) => {
        this.error = null;
        this.pos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, t: Date.now() };
        this.listeners.forEach((fn) => fn(this.pos));
      },
      (e) => { this.error = e; this.listeners.forEach((fn) => fn(null)); },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 }
    );
  },
  stop() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
  },
  // Eenmalig een verse positie (met nette foutmelding)
  once() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Deze telefoon kan geen locatie geven.'));
      if (this.pos && Date.now() - this.pos.t < 10000) return resolve(this.pos);
      navigator.geolocation.getCurrentPosition(
        (p) => {
          this.pos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, t: Date.now() };
          resolve(this.pos);
        },
        (e) => reject(new Error(e.code === 1
          ? 'De app mag je locatie niet gebruiken. Zet locatie aan voor deze website in je instellingen.'
          : 'Je locatie kon niet worden bepaald. Probeer het buiten nog eens.')),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
      );
    });
  },
};

// Scherm aan houden tijdens het spel (een web-app kan geen locatie delen met het scherm uit).
const Wake = {
  lock: null, wanted: false,
  async on() {
    this.wanted = true;
    if (!('wakeLock' in navigator) || this.lock) return;
    try {
      this.lock = await navigator.wakeLock.request('screen');
      this.lock.addEventListener('release', () => { this.lock = null; });
    } catch { /* bijv. batterijbesparing */ }
  },
  off() { this.wanted = false; if (this.lock) this.lock.release(); this.lock = null; },
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Wake.wanted) Wake.on();
  if (document.visibilityState === 'visible' && Game.view) Game.sendLocation(true);
});

// ------------------------------------------------------------------ kaart
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
function makeMap(el, center, zoom = 16) {
  const map = L.map(el, { zoomControl: true, attributionControl: true }).setView(center || [52.1, 5.1], center ? zoom : 7);
  L.tileLayer(TILE_URL, { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
  return map;
}
const meIcon = () => L.circleMarker([0, 0], { radius: 9, color: 'white', weight: 3, fillColor: '#2563eb', fillOpacity: 1 });

// ------------------------------------------------------------------ router
const app = $('#app');
function go(screen, arg) {
  Game.teardown();
  closeModal();
  ({ home: renderHome, create: renderCreate, join: renderJoin, game: renderGame })[screen](arg);
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ startscherm
function renderHome() {
  const s = Session.get();
  app.innerHTML = `
    <div class="home">
      <div class="logo">🏃‍♂️🔦</div>
      <h1>Jachtseizoen</h1>
      <p>Boeven vluchten, jagers zoeken. Wie wint?</p>
      ${s ? `<button class="btn oranje" id="resume">Terug naar spel ${esc(s.code)}</button>` : ''}
      <button class="btn wit" id="join">Meedoen met een code</button>
      <button class="btn" id="create" style="background:#065f46">Nieuw spel maken</button>
      <p class="muted" style="color:#fff;opacity:.8;margin-top:1rem">Geen account nodig. Je locatie wordt alleen gedeeld tijdens het spel en alles wordt na afloop gewist.</p>
    </div>`;
  $('#join').onclick = () => go('join');
  $('#create').onclick = () => go('create');
  if (s) $('#resume').onclick = () => go('game');
}

// ------------------------------------------------------------------ meedoen
function renderJoin(prefill) {
  const code = prefill || new URLSearchParams(location.search).get('code') || '';
  app.innerHTML = `
    <div class="page">
      <button class="back" id="back">← Terug</button>
      <div class="card">
        <h2>Meedoen</h2>
        <label for="code">Spelcode</label>
        <input id="code" class="code" type="text" maxlength="5" autocomplete="off" autocapitalize="characters" value="${esc(code)}">
        <label for="name">Je bijnaam</label>
        <input id="name" type="text" maxlength="16" autocomplete="off" value="${esc(Session.lastName)}" placeholder="Geen echte naam nodig">
        <p class="muted">Je moet bij de spelleider staan (binnen 50 m). De app vraagt daarom om je locatie.</p>
        <div id="err"></div>
        <button class="btn" id="go">Meedoen</button>
      </div>
    </div>`;
  $('#back').onclick = () => go('home');
  $('#go').onclick = async () => {
    const btn = $('#go');
    const code = $('#code').value.trim().toUpperCase();
    const name = $('#name').value.trim();
    $('#err').innerHTML = '';
    if (code.length !== 5) return ($('#err').innerHTML = '<div class="error">De code heeft 5 tekens.</div>');
    if (!name) return ($('#err').innerHTML = '<div class="error">Vul een bijnaam in.</div>');
    btn.disabled = true; btn.textContent = 'Locatie bepalen…';
    try {
      const pos = await Geo.once();
      btn.textContent = 'Meedoen…';
      const r = await api('POST', `/${code}/join`, { name, location: pos });
      Session.set(r); Session.lastName = name;
      history.replaceState(null, '', '/');
      go('game');
    } catch (e) {
      $('#err').innerHTML = `<div class="error">${esc(e.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Meedoen';
    }
  };
}

// ------------------------------------------------------------------ instellingen (aanmaken + wijzigen)
const DEFAULTS = {
  area: null, intervalMin: 5, mode: 'time', durationMin: 60, returnMin: 5, catchTarget: 0,
  boevenZienElkaar: false, roleMode: 'random', hunterCount: 1, spot: { enabled: true, everyMin: 15, durationMin: 5 },
};

function settingsForm(s) {
  return `
    <div class="card">
      <h3>Zoekgebied</h3>
      <p class="muted">Tik op de kaart om het midden te kiezen. Kies daarna hoe groot het gebied is.</p>
      <div id="setmap" class="mapbox"></div>
      <label>Straal: <span id="rval">${s.area ? s.area.radius : 300}</span> m</label>
      <input id="radius" type="range" min="100" max="1000" step="50" value="${s.area ? s.area.radius : 300}">
      <button class="btn grijs klein" id="here" type="button">📍 Midden op mijn plek</button>
    </div>
    <div class="card">
      <h3>Spelregels</h3>
      <label>Spelvorm</label>
      <div class="seg" id="mode">
        <button type="button" data-v="time" class="${s.mode === 'time' ? 'on' : ''}">Vaste tijd</button>
        <button type="button" data-v="catch" class="${s.mode === 'catch' ? 'on' : ''}">Tot gepakt</button>
      </div>
      <div id="mode-time" class="${s.mode === 'time' ? '' : 'hidden'}">
        <div class="row">
          <div><label for="durationMin">Speeltijd (min)</label><input id="durationMin" type="number" min="5" max="480" value="${s.durationMin}"></div>
          <div><label for="returnMin">Gepakt: terug na (min)</label><input id="returnMin" type="number" min="0" max="120" value="${s.returnMin}"></div>
        </div>
      </div>
      <div id="mode-catch" class="${s.mode === 'catch' ? '' : 'hidden'}">
        <label for="catchTarget">Spel stopt als er zoveel boeven gepakt zijn</label>
        <select id="catchTarget">
          <option value="0" ${s.catchTarget === 0 ? 'selected' : ''}>Alle boeven</option>
          ${Array.from({ length: 20 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${s.catchTarget === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <label for="intervalMin">Boeven delen hun locatie elke (min)</label>
      <input id="intervalMin" type="number" min="1" max="60" value="${s.intervalMin}">
      <label class="check"><input id="bze" type="checkbox" ${s.boevenZienElkaar ? 'checked' : ''}> Boeven zien elkaar op de kaart</label>
    </div>
    <div class="card">
      <h3>Rollen</h3>
      <div class="seg" id="roleMode">
        <button type="button" data-v="random" class="${s.roleMode === 'random' ? 'on' : ''}">Willekeurig</button>
        <button type="button" data-v="manual" class="${s.roleMode === 'manual' ? 'on' : ''}">Zelf indelen</button>
      </div>
      <div id="rm-random" class="${s.roleMode === 'random' ? '' : 'hidden'}">
        <label for="hunterCount">Aantal jagers</label>
        <input id="hunterCount" type="number" min="1" max="20" value="${s.hunterCount}">
      </div>
      <p class="muted">De rollen worden verdeeld als iedereen is aangemeld.</p>
    </div>
    <div class="card">
      <h3>Offline/online-plek</h3>
      <label class="check"><input id="spotOn" type="checkbox" ${s.spot.enabled ? 'checked' : ''}> Aan</label>
      <p class="muted">De app kiest steeds een geheime plek in het gebied. De eerste boef die er is gaat offline, de laatste deelt live de eigen locatie.</p>
      <div class="row">
        <div><label for="spotEvery">Nieuwe plek elke (min)</label><input id="spotEvery" type="number" min="2" max="120" value="${s.spot.everyMin}"></div>
        <div><label for="spotDur">Hoe lang (min)</label><input id="spotDur" type="number" min="1" max="60" value="${s.spot.durationMin}"></div>
      </div>
    </div>`;
}

// Koppelt het formulier aan een kaart; geeft een functie terug die de instellingen leest.
function bindSettings(s) {
  const st = structuredClone(s);
  const pos = Geo.pos;
  const center = st.area ? [st.area.center.lat, st.area.center.lng] : pos ? [pos.lat, pos.lng] : null;
  const map = makeMap($('#setmap'), center, 15);
  let circle = null, marker = null;
  const draw = () => {
    if (!st.area) return;
    const c = [st.area.center.lat, st.area.center.lng];
    if (!circle) {
      circle = L.circle(c, { radius: st.area.radius, color: '#16a34a', fillOpacity: 0.12 }).addTo(map);
      marker = L.circleMarker(c, { radius: 6, color: '#14532d', fillOpacity: 1 }).addTo(map);
    } else { circle.setLatLng(c).setRadius(st.area.radius); marker.setLatLng(c); }
    map.fitBounds(circle.getBounds(), { padding: [20, 20] });
  };
  const setCenter = (lat, lng) => { st.area = { center: { lat, lng }, radius: +$('#radius').value }; draw(); };
  map.on('click', (e) => setCenter(e.latlng.lat, e.latlng.lng));
  $('#radius').oninput = () => {
    $('#rval').textContent = $('#radius').value;
    if (st.area) { st.area.radius = +$('#radius').value; draw(); }
  };
  $('#here').onclick = async () => {
    try { const p = await Geo.once(); setCenter(p.lat, p.lng); } catch (e) { toast(e.message); }
  };
  if (!center) Geo.once().then((p) => map.setView([p.lat, p.lng], 15)).catch(() => {});
  draw();
  setTimeout(() => map.invalidateSize(), 100);

  const seg = (id, key, toggles) => {
    $(`#${id}`).querySelectorAll('button').forEach((b) => (b.onclick = () => {
      st[key] = b.dataset.v;
      $(`#${id}`).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      Object.entries(toggles).forEach(([v, el]) => $(el).classList.toggle('hidden', v !== st[key]));
    }));
  };
  seg('mode', 'mode', { time: '#mode-time', catch: '#mode-catch' });
  seg('roleMode', 'roleMode', { random: '#rm-random' });

  return () => ({
    area: st.area,
    mode: st.mode,
    roleMode: st.roleMode,
    durationMin: +$('#durationMin').value,
    returnMin: +$('#returnMin').value,
    catchTarget: +$('#catchTarget').value,
    intervalMin: +$('#intervalMin').value,
    boevenZienElkaar: $('#bze').checked,
    hunterCount: +$('#hunterCount').value,
    spot: { enabled: $('#spotOn').checked, everyMin: +$('#spotEvery').value, durationMin: +$('#spotDur').value },
  });
}

function renderCreate() {
  Geo.start();
  app.innerHTML = `
    <div class="page">
      <button class="back" id="back">← Terug</button>
      <div class="card">
        <h2>Nieuw spel</h2>
        <label for="name">Je bijnaam (jij bent de spelleider)</label>
        <input id="name" type="text" maxlength="16" autocomplete="off" value="${esc(Session.lastName)}">
        <p class="muted">Als spelleider speel je zelf ook mee, als jager of als boef.</p>
      </div>
      ${settingsForm(DEFAULTS)}
      <div id="err"></div>
      <button class="btn" id="go">Spel aanmaken</button>
    </div>`;
  $('#back').onclick = () => go('home');
  const read = bindSettings(DEFAULTS);
  $('#go').onclick = async () => {
    const btn = $('#go');
    const name = $('#name').value.trim();
    const settings = read();
    $('#err').innerHTML = '';
    const err = (m) => { $('#err').innerHTML = `<div class="error">${esc(m)}</div>`; };
    if (!name) return err('Vul je bijnaam in.');
    if (!settings.area) return err('Tik op de kaart om het zoekgebied te kiezen.');
    btn.disabled = true; btn.textContent = 'Locatie bepalen…';
    try {
      const pos = await Geo.once();
      const r = await api('POST', '', { name, settings, location: pos });
      Session.set(r); Session.lastName = name;
      go('game');
    } catch (e) {
      err(e.message); btn.disabled = false; btn.textContent = 'Spel aanmaken';
    }
  };
}

// ------------------------------------------------------------------ het spel
const Game = {
  view: null, es: null, map: null, layers: null, meMarker: null, areaLayer: null,
  receivedAt: 0, timer: null, lastSent: 0, sendTimer: null, wasOutside: false, prevStatus: null,
  shownCatch: false, lastLogLen: 0, fitted: false, panel: 'main',

  teardown() {
    if (this.es) this.es.close();
    clearInterval(this.timer); clearInterval(this.sendTimer);
    Geo.listeners.delete(this.onPos);
    if (this.map) this.map.remove();
    Object.assign(this, { view: null, es: null, map: null, layers: null, meMarker: null, areaLayer: null, fitted: false, prevStatus: null, shownCatch: false, panel: 'main' });
    Wake.off();
  },

  // Huidige speltijd (ms), doorgerekend sinds het laatste bericht van de server.
  gameNow() {
    const c = this.view.clock;
    return c.running ? c.gameMs + (Date.now() - this.receivedAt) : c.gameMs;
  },
  // Omzetten van servertijd naar tijd op deze telefoon
  localTime(serverT) { return serverT + (this.receivedAt - this.view.clock.serverTime); },

  async sendLocation(force) {
    if (!Geo.pos || !this.view) return;
    if (!force && Date.now() - this.lastSent < 4000) return;
    this.lastSent = Date.now();
    try { await api('POST', `/${this.view.code}/location`, Geo.pos); } catch (e) { if (e.status === 401) this.lost(); }
  },

  lost() {
    Session.clear();
    this.teardown();
    modal('<h2>Je zit niet meer in dit spel</h2><p>Het spel is afgelopen en gewist, of je bent verwijderd.</p>').then(() => go('home'));
  },
};

function renderGame() {
  const s = Session.get();
  if (!s) return go('home');
  app.innerHTML = `
    <div class="game">
      <div class="topbar">
        <div class="title">Jachtseizoen <span id="tcode" class="muted" style="color:#bbf7d0"></span></div>
        <span id="trole"></span>
        <button class="iconbtn" id="tlog">Logboek</button>
        <button class="iconbtn" id="tmenu">☰</button>
      </div>
      <div class="banners" id="banners"></div>
      <div class="gamemap" id="gamemap"></div>
      <div class="panel" id="panel"><p class="center muted">Verbinden…</p></div>
    </div>`;

  Game.map = makeMap($('#gamemap'), null);
  Game.layers = L.layerGroup().addTo(Game.map);
  Game.areaLayer = L.layerGroup().addTo(Game.map);
  Game.meMarker = meIcon();

  Game.onPos = (pos) => {
    if (pos) {
      Game.meMarker.setLatLng([pos.lat, pos.lng]);
      if (!Game.map.hasLayer(Game.meMarker)) Game.meMarker.addTo(Game.map);
      Game.sendLocation(false);
    }
    updateBanners();
  };
  Geo.listeners.add(Game.onPos);
  Geo.start();
  if (Geo.pos) Game.onPos(Geo.pos);
  Game.sendTimer = setInterval(() => Game.sendLocation(false), 5000);

  $('#tlog').onclick = showLog;
  $('#tmenu').onclick = showMenu;

  connect(s);
  Game.timer = setInterval(tickUI, 1000);
}

function connect(s) {
  const es = new EventSource(`/api/games/${s.code}/events?token=${encodeURIComponent(s.token)}`);
  Game.es = es;
  es.onmessage = (ev) => onView(JSON.parse(ev.data));
  es.addEventListener('kicked', () => Game.lost());
  es.onerror = async () => {
    // Controleren of het spel nog bestaat; anders probeert EventSource het zelf opnieuw.
    try { await api('GET', `/${s.code}`); } catch (e) { if (e.status === 401 || e.status === 404) Game.lost(); }
  };
}

function onView(v) {
  const prev = Game.view;
  Game.view = v;
  Game.receivedAt = Date.now();

  // Meldingen bij veranderingen
  if (prev) {
    if (prev.status !== v.status) {
      if (v.status === 'running' && prev.status === 'lobby') { buzz([300, 100, 300]); toast('Het spel is gestart!'); }
      if (v.status === 'paused') { buzz(200); toast('Pauze!'); }
      if (v.status === 'running' && prev.status === 'paused') { buzz(200); toast('De jacht gaat verder!'); }
      if (v.status === 'finished') buzz([500, 100, 500]);
    }
    if (prev.me.role !== v.me.role && v.me.role) toast(v.me.role === 'jager' ? 'Je bent JAGER!' : 'Je bent BOEF!', 4000);
    if (!prev.me.caught && v.me.caught) { buzz([400, 100, 400]); toast('Je bent gepakt!'); }
    if (prev.me.caught && !v.me.caught && v.status === 'running') { buzz(300); toast('Je bent weer in het spel!'); }
    if (!prev.me.offlineUntil && v.me.offlineUntil) { buzz([100, 50, 100]); toast('Je bent offline! Niemand ziet je.', 4000); }
    if (!prev.me.onlineUntil && v.me.onlineUntil) { buzz([400, 100, 400]); toast('Je deelt nu LIVE je locatie!', 4000); }
    if (v.spot && (!prev.spot || prev.spot.createdAt !== v.spot.createdAt) && v.me.role === 'boef') { buzz([100, 50, 100, 50, 100]); toast('Nieuwe plek op de kaart! ⭐', 4000); }
  }
  if (v.status === 'running' || v.status === 'paused' || v.status === 'lobby') Wake.on(); else Wake.off();

  // Vangverzoek voor mij als boef
  if (v.me.pendingCatch && !Game.shownCatch) {
    Game.shownCatch = true;
    buzz([300, 100, 300, 100, 300]);
    modal(`<h2>Gepakt?</h2><p><b>${esc(v.me.pendingCatch.byName)}</b> zegt dat je gepakt bent. Klopt dat?</p>`,
      [{ label: 'Ja, gepakt', cls: 'rood', value: true }, { label: 'Nee', cls: 'grijs', value: false }])
      .then((accept) => api('POST', `/${v.code}/confirm-catch`, { accept }).catch((e) => toast(e.message)))
      .finally(() => { Game.shownCatch = false; });
  }
  if (!v.me.pendingCatch && Game.shownCatch) { closeModal(); Game.shownCatch = false; }

  $('#tcode').textContent = v.code;
  $('#trole').innerHTML = roleBadge(v.me);
  drawMap();
  renderPanel();
  updateBanners();
  if ($('#logbox')) fillLog();
}

function roleBadge(p) {
  if (p.caught) return '<span class="badge caught">gepakt</span>';
  if (!p.role) return '<span class="badge none">nog geen rol</span>';
  return `<span class="badge ${p.role}">${p.role}</span>`;
}

// ------------------------------------------------------------------ kaart tekenen
function drawMap() {
  const v = Game.view;
  const a = v.settings.area;
  Game.areaLayer.clearLayers();
  if (a) {
    const c = L.circle([a.center.lat, a.center.lng], { radius: a.radius, color: '#16a34a', weight: 3, fillOpacity: 0.06, interactive: false }).addTo(Game.areaLayer);
    if (!Game.fitted) { Game.map.fitBounds(c.getBounds(), { padding: [10, 10] }); Game.fitted = true; }
  }
  Game.layers.clearLayers();
  const now = Date.now();
  for (const p of v.players) {
    if (!p.pings || !p.pings.length) continue;
    const isOnline = p.onlineUntil != null;
    const color = p.id === v.me.id ? '#2563eb' : '#7c3aed';
    const pts = p.pings.map((x) => [x.lat, x.lng]);
    if (pts.length > 1) L.polyline(pts, { color, weight: 2, dashArray: '4 6', opacity: 0.6, interactive: false }).addTo(Game.layers);
    p.pings.forEach((pg, i) => {
      const last = i === p.pings.length - 1;
      const m = L.circleMarker([pg.lat, pg.lng], {
        radius: last ? 10 : 6, color: 'white', weight: 2, fillColor: isOnline && last ? '#dc2626' : color, fillOpacity: last ? 1 : 0.5,
      }).addTo(Game.layers);
      if (pg.acc && last && pg.acc > 15) L.circle([pg.lat, pg.lng], { radius: pg.acc, color, weight: 1, fillOpacity: 0.05, interactive: false }).addTo(Game.layers);
      const ago = fmtAgo(now - Game.localTime(pg.t));
      m.bindTooltip(`<div class="lbl ${last ? '' : 'oud'} ${isOnline && last ? 'online' : ''}">${esc(p.name)}${p.caught ? ' (gepakt)' : ''} · <span data-t="${pg.t}">${ago}</span></div>`,
        { permanent: last, direction: 'top', offset: [0, -8], className: 'lbltip' });
    });
  }
  if (v.spot && !v.spot.done && v.me.role === 'boef' && !v.me.caught) {
    L.marker([v.spot.lat, v.spot.lng], { icon: L.divIcon({ className: 'spot-icon', html: '⭐', iconSize: [30, 30], iconAnchor: [15, 15] }) })
      .bindTooltip('<div class="lbl">Ga naar de plek!</div>', { permanent: true, direction: 'top', offset: [0, -14], className: 'lbltip' })
      .addTo(Game.layers);
  }
}

// ------------------------------------------------------------------ waarschuwingen bovenaan
function updateBanners() {
  const v = Game.view;
  const el = $('#banners');
  if (!v || !el) return;
  const b = [];
  const pos = Geo.pos;
  const a = v.settings.area;
  const playing = v.status === 'running';
  if (Geo.error) b.push(['rood', Geo.error.code === 1 ? '📍 Locatie staat uit! Zet locatie aan voor deze website.' : '📍 Je locatie kan nu niet worden bepaald.']);
  if (v.status === 'paused') b.push(['grijs', '⏸️ PAUZE: alle klokken staan stil']);
  if (playing && pos && a) {
    const outside = distance(pos, a.center) > a.radius;
    if (outside) b.push(['rood', `⚠️ Je bent BUITEN het zoekgebied! Ga terug (${fmtDist(distance(pos, a.center) - a.radius)}).`]);
    if (outside && !Game.wasOutside) buzz([500, 200, 500, 200, 500]);
    Game.wasOutside = outside;
  }
  if (playing && v.me.role === 'boef' && !v.me.caught) {
    if (v.me.offlineUntil) b.push(['blauw', `📴 Je bent offline: niemand ziet je nog ${fmtDuration(v.me.offlineUntil - Game.gameNow())}`]);
    if (v.me.onlineUntil) b.push(['oranje', `📡 Je deelt LIVE je locatie nog ${fmtDuration(v.me.onlineUntil - Game.gameNow())}`]);
  }
  if (playing && v.me.caught) b.push(['rood', v.me.releaseAt != null ? `🚔 Gepakt! Terug in het spel over ${fmtDuration(v.me.releaseAt - Game.gameNow())}` : '🚔 Je bent gepakt.']);
  if (playing && !Wake.lock) b.push(['grijs', '💡 Houd je scherm aan, anders wordt je locatie niet gedeeld.']);
  el.innerHTML = b.map(([c, t]) => `<div class="banner ${c}">${esc(t)}</div>`).join('');
}

// ------------------------------------------------------------------ onderpaneel
function renderPanel() {
  const v = Game.view;
  const el = $('#panel');
  if (v.status === 'lobby') return renderLobby(el, v);
  if (v.status === 'finished') return renderFinished(el, v);
  renderPlaying(el, v);
}

function playerRow(v, p, extra = '') {
  return `<li><span class="name">${esc(p.name)}${p.id === v.me.id ? ' (jij)' : ''}</span>
    ${p.host ? '<span class="badge host">leider</span>' : ''}${roleBadge(p)}${extra}</li>`;
}

function renderLobby(el, v) {
  el.className = 'panel groot';
  const host = v.me.host;
  const s = v.settings;
  const link = `${location.origin}/?code=${v.code}`;
  el.innerHTML = `
    <p class="center muted" style="margin:0">Spelcode</p>
    <div class="bigcode">${esc(v.code)}</div>
    <p class="center muted">Laat anderen meedoen met deze code. Ze moeten binnen 50 m van ${host ? 'jou' : 'de spelleider'} staan.</p>
    ${navigator.share ? `<button class="btn grijs klein" id="share" style="display:block;margin:0 auto .5rem">Link delen</button>` : ''}
    <h3>Spelers (${v.players.length})</h3>
    <ul class="players">${v.players.map((p) => playerRow(v, p, host && s.roleMode === 'manual'
      ? ` <button class="btn klein ${p.role === 'jager' ? 'oranje' : 'grijs'}" data-role="jager" data-id="${p.id}">J</button>
          <button class="btn klein ${p.role === 'boef' ? '' : 'grijs'}" data-role="boef" data-id="${p.id}" style="${p.role === 'boef' ? 'background:var(--paars)' : ''}">B</button>`
      : '') + (host && p.id !== v.me.id ? '' : '')).join('')}</ul>
    <p class="muted">${esc(summary(s))}</p>
    ${host ? `
      ${s.roleMode === 'random' ? `<button class="btn oranje" id="shuffle" style="margin-bottom:.6rem">🎲 Rollen verdelen (${s.hunterCount} jager${s.hunterCount > 1 ? 's' : ''})</button>` : ''}
      <div class="btns">
        <button class="btn grijs" id="settings">Instellingen</button>
        <button class="btn" id="start">Start!</button>
      </div>` : '<p class="center"><b>Wachten tot de spelleider start…</b></p>'}`;
  if ($('#share')) $('#share').onclick = () => navigator.share({ title: 'Jachtseizoen', text: `Doe mee met Jachtseizoen! Code: ${v.code}`, url: link }).catch(() => {});
  if (!host) return;
  el.querySelectorAll('[data-role]').forEach((b) => (b.onclick = () =>
    api('POST', `/${v.code}/roles`, { playerId: b.dataset.id, role: b.dataset.role }).catch((e) => toast(e.message))));
  if ($('#shuffle')) $('#shuffle').onclick = () => api('POST', `/${v.code}/roles`, { random: true }).catch((e) => toast(e.message));
  $('#settings').onclick = () => editSettings(v);
  $('#start').onclick = async () => {
    const ok = await modal('<h2>Spel starten?</h2><p>Iedereen ziet nu de eigen rol. Boeven: rennen!</p>',
      [{ label: 'Start', value: true }, { label: 'Nog niet', cls: 'grijs', value: false }]);
    if (ok) api('POST', `/${v.code}/start`).catch((e) => toast(e.message, 4000));
  };
}

function summary(s) {
  const mode = s.mode === 'time'
    ? `Vaste tijd: ${s.durationMin} min, gepakt = ${s.returnMin} min wachten`
    : `Tot ${s.catchTarget ? s.catchTarget : 'alle'} boef/boeven gepakt`;
  const spot = s.spot.enabled ? `Plek elke ${s.spot.everyMin} min (${s.spot.durationMin} min offline/online)` : 'Geen offline/online-plek';
  return `${mode} · Locatie elke ${s.intervalMin} min · Gebied ${s.area ? s.area.radius + ' m' : 'niet ingesteld'} · ${spot}${s.boevenZienElkaar ? ' · Boeven zien elkaar' : ''}`;
}

function editSettings(v) {
  const m = $('#modal');
  m.innerHTML = `<div class="box" style="max-width:640px">${settingsForm(v.settings)}
    <div id="serr"></div>
    <div class="btns"><button class="btn grijs" id="scancel">Annuleren</button><button class="btn" id="ssave">Opslaan</button></div></div>`;
  m.classList.remove('hidden');
  const read = bindSettings(v.settings);
  $('#scancel').onclick = closeModal;
  $('#ssave').onclick = async () => {
    try { await api('PUT', `/${v.code}/settings`, read()); closeModal(); }
    catch (e) { $('#serr').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
}

function renderPlaying(el, v) {
  el.className = 'panel';
  const s = v.settings;
  const boeven = v.players.filter((p) => p.role === 'boef');
  const caught = boeven.filter((p) => p.caught).length;
  const stats = [];
  if (s.mode === 'time') stats.push(['<span id="st-left"></span>', 'Tijd over']);
  else stats.push([`${caught} / ${s.catchTarget ? Math.min(s.catchTarget, boeven.length) : boeven.length}`, 'Gepakt']);
  if (v.me.role === 'boef' && !v.me.caught) stats.push(['<span id="st-ping"></span>', 'Locatie gedeeld over']);
  else stats.push([`${boeven.length - caught}`, 'Boeven vrij']);
  if (v.me.role === 'boef' && v.spot && !v.spot.done && !v.me.caught) stats.push(['<span id="st-spot"></span>', 'Naar de ⭐']);
  else if (s.spot.enabled && v.spotNextAt != null) stats.push(['<span id="st-spotnext"></span>', 'Nieuwe plek']);

  let list = '';
  if (v.me.role === 'jager') {
    list = `<h3>Boeven</h3><ul class="players">${boeven.map((p) => {
      const last = p.pings && p.pings[p.pings.length - 1];
      const status = p.caught ? '' : p.offlineUntil ? ' · 📴 offline' : p.onlineUntil ? ' · 📡 live' : '';
      return `<li><span class="name">${esc(p.name)}<br><span class="small">${last ? `gezien <span data-t="${last.t}"></span>` : 'nog niet gezien'}${status}</span></span>
        ${p.caught ? '<span class="badge caught">gepakt</span>' : p.pendingCatch ? '<span class="badge none">wacht op boef…</span>'
          : `<button class="btn klein rood" data-catch="${p.id}" ${v.status !== 'running' ? 'disabled' : ''}>Gepakt!</button>`}</li>`;
    }).join('')}</ul>`;
  } else {
    list = `<details><summary class="muted">Spelers (${v.players.length})</summary><ul class="players">${v.players.map((p) => playerRow(v, p)).join('')}</ul></details>`;
  }
  const hostBtns = v.me.host ? `<div class="btns" style="margin-top:.6rem">
      ${v.status === 'paused' ? '<button class="btn" id="resume">▶️ Verder</button>' : '<button class="btn grijs" id="pause">⏸️ Pauze</button>'}
      <button class="btn rood" id="stop">Stoppen</button></div>` : '';

  el.innerHTML = `<div class="stats">${stats.map(([val, l]) => `<div class="stat"><div class="v">${val}</div><div class="l">${l}</div></div>`).join('')}</div>
    ${list}${hostBtns}`;

  el.querySelectorAll('[data-catch]').forEach((b) => (b.onclick = async () => {
    const p = v.players.find((x) => x.id === b.dataset.catch);
    const ok = await modal(`<h2>${esc(p.name)} gepakt?</h2><p>${esc(p.name)} moet het daarna op de eigen telefoon bevestigen.</p>`,
      [{ label: 'Ja, gepakt!', cls: 'rood', value: true }, { label: 'Nee', cls: 'grijs', value: false }]);
    if (ok) api('POST', `/${v.code}/catch`, { playerId: p.id }).then(() => toast(`Wachten tot ${p.name} bevestigt…`)).catch((e) => toast(e.message));
  }));
  if ($('#pause')) $('#pause').onclick = () => api('POST', `/${v.code}/pause`).catch((e) => toast(e.message));
  if ($('#resume')) $('#resume').onclick = () => api('POST', `/${v.code}/resume`).catch((e) => toast(e.message));
  if ($('#stop')) $('#stop').onclick = async () => {
    const ok = await modal('<h2>Spel stoppen?</h2><p>Het spel is dan voor iedereen afgelopen.</p>',
      [{ label: 'Stoppen', cls: 'rood', value: true }, { label: 'Doorspelen', cls: 'grijs', value: false }]);
    if (ok) api('POST', `/${v.code}/stop`).catch((e) => toast(e.message));
  };
  tickUI();
}

function renderFinished(el, v) {
  el.className = 'panel groot';
  const rows = v.players.slice().sort((a, b) => (b.catches - a.catches) || (a.timesCaught - b.timesCaught));
  el.innerHTML = `
    <h2>🏆 Afgelopen!</h2>
    <p><b>${esc(v.endReason ? v.endReason.charAt(0).toUpperCase() + v.endReason.slice(1) : '')}</b></p>
    <ul class="players">${rows.map((p) => `<li><span class="name">${esc(p.name)}</span>${roleBadge({ ...p, caught: false })}
      <span class="small">${p.role === 'jager' ? `${p.catches} gepakt` : p.timesCaught ? `${p.timesCaught}× gepakt` : 'nooit gepakt!'}</span></li>`).join('')}</ul>
    <p class="muted">Dit spel en alle locaties worden om ${fmtTime(Game.localTime(v.deleteAt))} automatisch gewist.</p>
    <div class="btns"><button class="btn grijs" id="showlog">Logboek</button><button class="btn" id="home">Klaar</button></div>`;
  $('#showlog').onclick = showLog;
  $('#home').onclick = () => { Session.clear(); go('home'); };
}

// Werkt elke seconde de klokjes bij zonder alles opnieuw te tekenen.
function tickUI() {
  const v = Game.view;
  if (!v) return;
  const gt = Game.gameNow();
  const set = (id, t) => { const e = document.getElementById(id); if (e) e.textContent = t; };
  set('st-left', fmtDuration(v.settings.durationMin * MIN - gt));
  set('st-ping', v.me.offlineUntil ? 'offline' : v.me.onlineUntil ? 'LIVE' : fmtDuration(v.me.nextPingAt - gt));
  set('st-spotnext', fmtDuration(v.spotNextAt - gt));
  if (v.spot && Geo.pos) set('st-spot', fmtDist(distance(Geo.pos, v.spot)));
  document.querySelectorAll('[data-t]').forEach((e) => (e.textContent = fmtAgo(Date.now() - Game.localTime(+e.dataset.t))));
  updateBanners();
}

// ------------------------------------------------------------------ logboek en menu
function fillLog() {
  const v = Game.view;
  $('#logbox').innerHTML = v.log.slice().reverse().map((l) =>
    `<li class="${esc(l.kind)}"><time>${fmtTime(Game.localTime(l.t))}</time><span>${esc(l.text)}</span></li>`).join('') || '<li>Nog niets gebeurd.</li>';
}
function showLog() {
  const m = $('#modal');
  m.innerHTML = '<div class="box"><h2>Logboek</h2><ul class="log" id="logbox"></ul><button class="btn grijs" id="lclose" style="margin-top:1rem">Sluiten</button></div>';
  m.classList.remove('hidden');
  fillLog();
  $('#lclose').onclick = closeModal;
}
async function showMenu() {
  const v = Game.view;
  const choice = await modal(`<h2>Menu</h2><p class="muted">${v ? esc(summary(v.settings)) : ''}</p>`, [
    { label: 'Kaart: naar gebied', cls: 'grijs', value: 'fit' },
    { label: 'Kaart: naar mij', cls: 'grijs', value: 'me' },
    { label: 'Spel verlaten', cls: 'rood', value: 'leave' },
    { label: 'Sluiten', value: null },
  ]);
  if (choice === 'fit' && v && v.settings.area) Game.map.fitBounds(L.latLng(v.settings.area.center.lat, v.settings.area.center.lng).toBounds(v.settings.area.radius * 2));
  if (choice === 'me' && Geo.pos) Game.map.setView([Geo.pos.lat, Geo.pos.lng], 17);
  if (choice === 'leave') {
    const sure = await modal('<h2>Weet je het zeker?</h2><p>Je kunt daarna niet meer terug in dit spel.</p>',
      [{ label: 'Verlaten', cls: 'rood', value: true }, { label: 'Blijven', cls: 'grijs', value: false }]);
    if (sure) {
      try { await api('POST', `/${v.code}/leave`); } catch {}
      Session.clear(); go('home');
    }
  }
}

// ------------------------------------------------------------------ start
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
if (new URLSearchParams(location.search).get('code')) go('join');
else if (Session.get()) go('game');
else go('home');
