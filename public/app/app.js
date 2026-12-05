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
// Zoekgebied: cirkel { center, radius } of getekend { points, center } (zelfde logica als lib/geo.js).
const isPoly = (a) => !!a && Array.isArray(a.points);
function inPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}
function edgeDistance(p, pts) {
  const R = 6371000, rad = (d) => (d * Math.PI) / 180, k = Math.cos(rad(p.lat));
  const xy = (q) => ({ x: rad(q.lng - p.lng) * R * k, y: rad(q.lat - p.lat) * R });
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = xy(pts[i]), b = xy(pts[(i + 1) % pts.length]);
    const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * dx, a.y + t * dy));
  }
  return best;
}
// Hoeveel meter buiten het gebied (0 = binnen).
function outsideBy(p, a) {
  if (isPoly(a)) return inPolygon(p, a.points) ? 0 : edgeDistance(p, a.points);
  return Math.max(0, distance(p, a.center) - a.radius);
}
function polyAreaM2(pts) {
  const R = 6371000, rad = (d) => (d * Math.PI) / 180, k = Math.cos(rad(pts[0].lat));
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += rad(a.lng - pts[0].lng) * k * rad(b.lat - pts[0].lat) - rad(b.lng - pts[0].lng) * k * rad(a.lat - pts[0].lat);
  }
  return (Math.abs(s) / 2) * R * R;
}
function areaLabel(a) {
  if (!isPoly(a)) return `${a.radius} m`;
  const m2 = polyAreaM2(a.points);
  return m2 >= 100000 ? `${(m2 / 1e6).toFixed(2).replace('.', ',')} km²` : `${Math.round(m2 / 100) * 100} m²`;
}
// Leaflet-laag voor het gebied.
function areaShape(a, opts) {
  return isPoly(a) ? L.polygon(a.points.map((q) => [q.lat, q.lng]), opts) : L.circle([a.center.lat, a.center.lng], { radius: a.radius, ...opts });
}
// Douglas-Peucker op schermpixels: maakt een vrij getekende lijn netjes en klein.
function simplifyPx(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const a = pts[i], b = pts[j], dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    let max = 0, idx = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs(dy * pts[k].x - dx * pts[k].y + b.x * a.y - b.y * a.x) / len;
      if (d > max) { max = d; idx = k; }
    }
    if (max > tol) { keep[idx] = 1; stack.push([i, idx], [idx, j]); }
  }
  return pts.filter((_, k) => keep[k]);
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

// Pictogrammen zoals in de UI-mockups (tekens, geen afbeeldingen)
// Pictogrammen als inline SVG (kleur via currentColor). 'f' = gevuld, 's' = lijn.
const ico = (kind, d, extra = '') => `<svg class="i ${kind} ${extra}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const MASK_D = '<path fill-rule="evenodd" d="M1.5 9.3C1.5 7.5 2.9 6 4.7 6c2.1 0 3.6 1.1 7.3 1.1S17.2 6 19.3 6c1.8 0 3.2 1.5 3.2 3.3 0 4.3-2.6 7.5-5.8 7.5-2.1 0-3.1-1.7-4.7-1.7s-2.6 1.7-4.7 1.7c-3.2 0-5.8-3.2-5.8-7.5zm4.2 1.9c0 1 1 1.8 2.3 1.8s2.3-.8 2.3-1.8-1-1.7-2.3-1.7-2.3.7-2.3 1.7zm8.3 0c0 1 1 1.8 2.3 1.8s2.3-.8 2.3-1.8-1-1.7-2.3-1.7-2.3.7-2.3 1.7z"/>';
const STAR_D = '<path d="M12 2.2l3 6.1 6.7 1-4.9 4.7 1.2 6.7L12 17.5l-6 3.2 1.2-6.7-4.9-4.7 6.7-1z"/>';
const I = {
  chev: ico('s', '<path d="M9 5l7 7-7 7"/>', 'chev'),
  back: ico('s', '<path d="M19 12H5M11 5l-7 7 7 7"/>'),
  more: ico('f', '<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>'),
  close: ico('s', '<path d="M6 6l12 12M18 6L6 18"/>'),
  pin: ico('f', '<path fill-rule="evenodd" d="M12 22.5s-7.5-6.6-7.5-12.6a7.5 7.5 0 0 1 15 0c0 6-7.5 12.6-7.5 12.6zm0-9.6a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/>'),
  target: ico('s', '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M12 1.5v5M12 17.5v5M1.5 12h5M17.5 12h5"/>'),
  star: ico('f', STAR_D),
  mask: ico('f', MASK_D),
  clock: ico('s', '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.6 2M3.8 6.2L7 3.3M20.2 6.2L17 3.3M6.5 20.5l-1.3 1.6M17.5 20.5l1.3 1.6"/>'),
  hourglass: ico('s', '<path d="M6 2.5h12M6 21.5h12M7.5 2.5v3.3c0 2.2 4.5 4.4 4.5 6.2s-4.5 4-4.5 6.2v3.3M16.5 2.5v3.3c0 2.2-4.5 4.4-4.5 6.2s4.5 4 4.5 6.2v3.3"/>'),
  warn: ico('f', '<path fill-rule="evenodd" d="M12 2.5L23 21.5H1zm-1.1 6.3h2.2l-.3 6.6h-1.6zm1.1 8.3a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z"/>'),
  log: ico('s', '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'),
  menu: ico('s', '<path d="M4 7h16M4 12h16M4 17h16"/>'),
  pause: ico('f', '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'),
  live: ico('f', '<circle cx="12" cy="12" r="6"/>'),
  user: ico('f', '<circle cx="12" cy="7.5" r="4.5"/><path d="M3 21.5c0-5 4-8 9-8s9 3 9 8z"/>'),
  shield: ico('f', '<path fill-rule="evenodd" d="M12 1.8l8.8 3.3v6.6c0 5.6-3.8 9.6-8.8 10.9-5-1.3-8.8-5.3-8.8-10.9V5.1zm0 4.9l1.5 3.1 3.4.5-2.5 2.4.6 3.4-3-1.6-3 1.6.6-3.4-2.5-2.4 3.4-.5z"/>'),
};
// Trofee met lauwerkrans voor het eindscherm
const TROPHY = `<svg class="trophy" viewBox="0 0 120 104" aria-hidden="true">
  <defs><linearGradient id="goud" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe58a"/><stop offset=".5" stop-color="#ffc21a"/><stop offset="1" stop-color="#c98000"/></linearGradient></defs>
  <g fill="#ffc21a">${[[24, 91, -62], [15, 78, -38], [11, 64, -16], [11, 50, 4], [15, 36, 24]].map(([xl, y, rot]) =>
    `<ellipse cx="${xl}" cy="${y}" rx="3.8" ry="7.5" transform="rotate(${rot} ${xl} ${y})"/><ellipse cx="${120 - xl}" cy="${y}" rx="3.8" ry="7.5" transform="rotate(${-rot} ${120 - xl} ${y})"/>`).join('')}</g>
  <path d="M33 97c9 4 18 6 27 6s18-2 27-6" fill="none" stroke="#ffc21a" stroke-width="2.5"/>
  <path d="M41 14h38v20c0 13-8.5 23-19 23S41 47 41 34z" fill="url(#goud)"/>
  <path d="M41 19H31c0 11 5 17.5 11.5 18.5M79 19h10c0 11-5 17.5-11.5 18.5" fill="none" stroke="#ffc21a" stroke-width="4.5"/>
  <rect x="55.5" y="56" width="9" height="12" fill="#c98000"/><rect x="45" y="68" width="30" height="8" rx="2" fill="url(#goud)"/><rect x="40" y="76" width="40" height="9" rx="2.5" fill="#ffc21a"/>
  <path d="M60 22l3.2 6.4 7 1-5.1 5 1.2 7L60 38.1l-6.3 3.3 1.2-7-5.1-5 7-1z" fill="#fff3c4"/>
</svg>`;
// Rennende kinderen (silhouetten) voor het startscherm
const runner = (x, sc) => `<g transform="translate(${x} ${100 - 92 * sc}) scale(${sc})">
  <circle cx="26" cy="10" r="8"/>
  <path d="M23 21l-7 27M21 28l-13 8M22 27l13 7 7-9M16 48l13 13-3 22M16 48l-9 14-14 3" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>
</g>`;
const RUNNERS = `<svg class="runners" viewBox="0 0 300 100" aria-hidden="true" fill="currentColor">${runner(22, .8)}${runner(92, 1)}${runner(168, .72)}${runner(226, .9)}</svg>`;
const STRIPE = (green) => `<div class="bottom-stripe ${green ? 'green-stripe' : ''}" aria-hidden="true"></div>`;

// Pop-upvenster. buttons: [{label, cls, value}]; opts: {close, icon, eyebrow, left}. Het kruisje geeft null terug.
function modal(html, buttons = [{ label: 'OK', value: true }], opts = {}) {
  return new Promise((resolve) => {
    const m = $('#modal');
    m.innerHTML = `<div class="dialog ${opts.left ? 'left' : ''}">
      ${opts.close ? `<button class="close" data-x aria-label="Sluiten">${I.close}</button>` : ''}
      ${opts.icon ? `<div class="target-icon">${opts.icon}</div>` : ''}
      ${opts.eyebrow ? `<p class="eyebrow">${esc(opts.eyebrow)}</p>` : ''}
      ${html}
      <div class="dialog-actions ${buttons.length === 2 ? '' : 'stack'}">${buttons
        .map((b, i) => `<button class="${b.cls || 'primary'}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div></div>`;
    m.classList.remove('hidden');
    const done = (val) => { m.classList.add('hidden'); m.innerHTML = ''; resolve(val); };
    m.querySelectorAll('[data-i]').forEach((btn) => btn.addEventListener('click', () => done(buttons[+btn.dataset.i].value)));
    const x = m.querySelector('[data-x]');
    if (x) x.addEventListener('click', () => done(null));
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
        const prev = this.pos;
        this.pos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, t: Date.now() };
        Heading.fromGps(p.coords, prev, this.pos);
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

// Kijk-/looprichting voor het pijltje bij je eigen stip. Eerst het kompas van de telefoon;
// heeft die geen kompas (of geen toestemming), dan de richting waarin je loopt volgens de GPS.
const Heading = {
  deg: null, src: null, compassAt: 0, listeners: new Set(), started: false,
  set(deg, src) {
    if (deg == null || isNaN(deg)) return;
    this.deg = ((deg % 360) + 360) % 360; this.src = src;
    this.listeners.forEach((fn) => fn(this.deg));
  },
  onOrientation(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) h = e.webkitCompassHeading; // iPhone
    else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha; // Android
    if (h == null) return;
    const scr = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    Heading.compassAt = Date.now();
    Heading.set(h + scr, 'kompas');
  },
  start() {
    if (this.started) return;
    this.started = true;
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', this.onOrientation);
    else window.addEventListener('deviceorientation', this.onOrientation);
    // iPhone vraagt toestemming voor het kompas, en dat mag alleen na een tik.
    const D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === 'function') {
      const ask = () => {
        document.removeEventListener('click', ask, true);
        D.requestPermission().catch(() => {});
      };
      document.addEventListener('click', ask, true);
    }
  },
  // Terugval: koers uit de GPS, of zelf berekend uit de laatste stap als je echt loopt.
  fromGps(c, prev, cur) {
    if (Date.now() - this.compassAt < 3000) return; // kompas werkt, dat is beter
    if (typeof c.heading === 'number' && !isNaN(c.heading) && c.speed > 0.7) return this.set(c.heading, 'gps');
    if (!prev) return;
    if (!this.lastFix) this.lastFix = prev;
    const moved = distance(this.lastFix, cur);
    if (moved < Math.max(8, (cur.accuracy || 0) * 0.8)) return;
    this.set(bearing(this.lastFix, cur), 'gps');
    this.lastFix = cur;
  },
};
function bearing(a, b) {
  const r = Math.PI / 180, y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return Math.atan2(y, x) / r;
}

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
window.addEventListener('popstate', () => { if (!Game.view) go(location.pathname === '/app/stats' ? 'stats' : 'home'); });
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
const meIcon = () => L.marker([0, 0], { icon: L.divIcon({ className: 'me-icon', html: '<i class="beam"></i><span></span>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 });

// ------------------------------------------------------------------ router
const app = $('#app');
function go(screen, arg) {
  Game.teardown();
  closeModal();
  ({ home: renderHome, create: renderCreate, join: renderJoin, game: renderGame, stats: renderStats })[screen](arg);
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ startscherm
function renderHome() {
  const s = Session.get();
  app.innerHTML = `
    <div class="screen start-screen">
      <div class="radar radar-large" aria-hidden="true"><i></i><b></b><span class="dot d1"></span><span class="dot d2"></span><span class="dot d3"></span></div>
      <div class="hero-title"><small>TACTISCH BUITENSPEL</small><div class="brackets"><h1>JACHTSEIZOEN</h1><p>VLUCHTEN. ZOEKEN. PAKKEN!</p></div></div>
      <div class="silhouettes">${RUNNERS}</div>
      <div class="actions">
        ${s ? `<button class="yes" id="resume">TERUG NAAR SPEL ${esc(s.code)}</button>` : ''}
        <button class="primary" id="join">MEEDOEN ${I.chev}</button>
        <button class="secondary" id="create">NIEUW SPEL ${I.chev}</button>
      </div>
      <div class="home-links"><a class="menu-btn" href="/spelregels">SPELREGELS ${I.chev}</a><button class="menu-btn" id="stats">STATISTIEKEN ${I.chev}</button></div>
      <div class="footline">Geen account nodig · Speel samen buiten · Alles wordt na afloop gewist</div>
      ${STRIPE()}
    </div>`;
  $('#join').onclick = () => go('join');
  $('#create').onclick = () => go('create');
  $('#stats').onclick = () => { history.pushState(null, '', '/app/stats'); go('stats'); };
  if (s) $('#resume').onclick = () => go('game');
}

const topbar = (title, back = true) => `<div class="topbar">${back ? `<button class="tbtn" id="back" aria-label="Terug">${I.back}</button>` : '<span></span>'}<b>${title}</b><span></span></div>`;

// ------------------------------------------------------------------ statistieken
async function renderStats() {
  app.innerHTML = `
    <div class="screen">
      ${topbar('Statistieken')}
      <div class="content" id="statbody"><p class="muted center">Laden…</p></div>
      ${STRIPE(true)}
    </div>`;
  $('#back').onclick = () => { history.replaceState(null, '', '/app/'); go('home'); };
  let st;
  try {
    const res = await fetch('/api/stats');
    if (!res.ok) throw new Error();
    st = await res.json();
  } catch {
    $('#statbody').innerHTML = '<div class="error">De statistieken konden niet worden geladen.</div>';
    return;
  }
  const el = $('#statbody');
  if (!el) return; // al weg genavigeerd
  const MAANDEN = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const maxM = Math.max(1, ...st.months.map((m) => m.count));
  const maxR = Math.max(1, ...st.regions.map((r) => r.count));
  const tile = (cls, ic, v, l) => `<div class="hud-tile ${cls}">${ic}<b>${v}</b><small>${l}</small></div>`;
  el.innerHTML = `
    <p class="eyebrow">Jachtseizoen in cijfers</p>
    <div class="stat-grid">
      ${tile('orange-tile', I.target, st.started, 'Spellen gespeeld')}
      ${tile('green-tile', I.star, st.finished, 'Afgerond')}
      ${tile('blue-tile', I.user, String(st.avgPlayers).replace('.', ','), 'Gem. spelers')}
      ${tile('', I.clock, `${st.avgMinutes} min`, 'Gem. speelduur')}
    </div>
    <p class="muted">${st.created} spellen aangemaakt · ${st.modes.time} met vaste tijd · ${st.modes.catch} tot gepakt · ${Math.round(st.minutes / 60)} uur gespeeld in totaal</p>

    <div class="section-head"><b>Spellen per maand</b><span>laatste 12</span></div>
    ${st.months.length ? `<div class="bars">${st.months.map((m) => {
      const [y, mo] = m.month.split('-');
      return `<div class="bar"><span class="n">${m.count}</span><i style="height:${Math.max(4, Math.round((m.count / maxM) * 100))}%"></i><small>${MAANDEN[+mo - 1]}<br>${y.slice(2)}</small></div>`;
    }).join('')}</div>` : '<p class="muted">Nog geen spellen gespeeld.</p>'}

    <div class="section-head"><b>Top gemeenten</b><span>${st.regions.length}</span></div>
    ${st.regions.length ? `<div class="regions">${st.regions.slice(0, 15).map((r, i) => `
      <div class="region"><span class="rank">${i + 1}</span><b>${esc(r.name)}</b><span class="cnt">${r.count}</span>
        <i style="width:${Math.max(3, Math.round((r.count / maxR) * 100))}%"></i></div>`).join('')}</div>` : '<p class="muted">Nog geen gegevens.</p>'}

    <div class="notice blue"><span class="notice-icon">${I.pin}</span><div><strong>Privacy</strong><p>We bewaren alleen aantallen per gemeente, geen namen of locaties.</p></div></div>
    <button class="secondary" id="tohome">${I.back}&nbsp; TERUG NAAR START</button>`;
  $('#tohome').onclick = () => { history.replaceState(null, '', '/app/'); go('home'); };
}

// ------------------------------------------------------------------ meedoen
function renderJoin(prefill) {
  const code = prefill || new URLSearchParams(location.search).get('code') || '';
  app.innerHTML = `
    <div class="screen">
      ${topbar('Meedoen')}
      <div class="content" style="padding-top:30px;gap:14px">
        <p class="eyebrow">Verbind met je team</p>
        <p class="lead">Voer de spelcode in en kies een bijnaam.</p>
        <label for="code">Spelcode</label>
        <input id="code" class="code-input" type="text" maxlength="6" autocomplete="off" autocapitalize="characters" value="${esc(code)}" placeholder="••••••">
        <label for="name">Bijnaam</label>
        <div class="field">${I.user}<input id="name" type="text" maxlength="16" autocomplete="off" value="${esc(Session.lastName)}" placeholder="Bijnaam"></div>
        <div id="err"></div>
        <button class="primary" id="go">MEEDOEN ${I.chev}</button>
        <div class="notice" style="margin-top:8px"><span class="notice-icon orange">${I.pin}</span><div><strong>Sta dichtbij de spelleider</strong><p>Je moet binnen 50 meter van de spelleider staan om mee te doen.</p></div></div>
      </div>
      ${STRIPE()}
    </div>`;
  $('#back').onclick = () => go('home');
  $('#go').onclick = async () => {
    const btn = $('#go');
    const code = $('#code').value.trim().toUpperCase();
    const name = $('#name').value.trim();
    $('#err').innerHTML = '';
    if (code.length !== 6) return ($('#err').innerHTML = '<div class="error">De code heeft 6 tekens.</div>');
    if (!name) return ($('#err').innerHTML = '<div class="error">Vul een bijnaam in.</div>');
    btn.disabled = true; btn.textContent = 'LOCATIE BEPALEN…';
    try {
      const pos = await Geo.once();
      btn.textContent = 'MEEDOEN…';
      const r = await api('POST', `/${code}/join`, { name, location: pos });
      Session.set(r); Session.lastName = name;
      history.replaceState(null, '', '/app/');
      go('game');
    } catch (e) {
      $('#err').innerHTML = `<div class="error">${esc(e.message)}</div>`;
      btn.disabled = false; btn.innerHTML = `MEEDOEN ${I.chev}`;
    }
  };
}

// ------------------------------------------------------------------ instellingen (aanmaken + wijzigen)
const DEFAULTS = {
  area: null, intervalMin: 5, mode: 'time', durationMin: 60, returnMin: 5, catchTarget: 0,
  boevenZienElkaar: false, roleMode: 'random', spot: { enabled: true, everyMin: 15, offlineMin: 5, onlineMin: 5 },
};

function settingsForm(s) {
  const num = (id, min, max, val) => `<span class="unit"><input id="${id}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${val}">min</span>`;
  const tile = (id, min, max, val, label) => `<label><span class="num"><input id="${id}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${val}">min</span><small>${label}</small></label>`;
  return `
      <label>Kies het zoekgebied</label>
      <div class="segmented" id="shape">
        <button type="button" data-v="circle" class="${isPoly(s.area) ? '' : 'selected'}">Cirkel</button>
        <button type="button" data-v="draw">Tekenen</button>
        <button type="button" data-v="points" class="${isPoly(s.area) ? 'selected' : ''}">Punten</button>
      </div>
      <div id="setmap" class="mapbox"></div>
      <div class="maphint" id="maphint"></div>
      <div id="shape-circle">
        <div class="range-row">
          <input id="radius" type="range" min="50" max="1000" step="25" value="${s.area && !isPoly(s.area) ? s.area.radius : 300}" aria-label="Straal">
          <b><span id="rval">${s.area && !isPoly(s.area) ? s.area.radius : 300}</span> m</b>
        </div>
        <button class="secondary small-btn" id="here" type="button">${I.pin} MIDDEN OP MIJN PLEK</button>
      </div>
      <div id="shape-poly" class="poly-tools hidden">
        <button class="secondary small-btn" id="polyundo" type="button">↶ PUNT WEG</button>
        <button class="secondary small-btn" id="polyclear" type="button">✕ OPNIEUW</button>
        <button class="secondary small-btn" id="polypan" type="button">✋ KAART SCHUIVEN</button>
      </div>

      <label>Spelvorm</label>
      <div class="segmented" id="mode">
        <button type="button" data-v="time" class="${s.mode === 'time' ? 'selected' : ''}">Vaste tijd</button>
        <button type="button" data-v="catch" class="${s.mode === 'catch' ? 'selected' : ''}">Tot gepakt</button>
      </div>
      <div id="mode-time" class="${s.mode === 'time' ? '' : 'hidden'}">
        <div class="setting"><label for="durationMin">Speeltijd</label>${num('durationMin', 5, 480, s.durationMin)}</div>
        <div class="setting"><label for="returnMin">Gepakt: terug na</label>${num('returnMin', 0, 120, s.returnMin)}</div>
      </div>
      <div id="mode-catch" class="${s.mode === 'catch' ? '' : 'hidden'}">
        <div class="setting"><label for="catchTarget">Stop bij gepakt</label><span class="unit"><select id="catchTarget">
          <option value="0" ${s.catchTarget === 0 ? 'selected' : ''}>Alle boeven</option>
          ${Array.from({ length: 20 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${s.catchTarget === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select></span></div>
      </div>
      <div class="setting"><label for="intervalMin">Interval locatie delen</label>${num('intervalMin', 1, 60, s.intervalMin)}</div>
      <div class="setting"><label for="bze">Boeven zien elkaar</label><span class="toggle"><input id="bze" type="checkbox" ${s.boevenZienElkaar ? 'checked' : ''}><span></span></span></div>

      <label for="roleMode">Rolverdeling</label>
      <select id="roleMode">
        <option value="random" ${s.roleMode === 'random' ? 'selected' : ''}>Willekeurig</option>
        <option value="manual" ${s.roleMode === 'manual' ? 'selected' : ''}>Zelf indelen</option>
      </select>
      <p class="explain">Willekeurig: evenveel jagers als boeven; bij een oneven aantal één jager meer.</p>

      <div class="setting" style="margin-top:6px"><label for="spotOn">Offline / online-plek</label><span class="toggle"><input id="spotOn" type="checkbox" ${s.spot.enabled ? 'checked' : ''}><span></span></span></div>
      <div class="triple">
        ${tile('spotEvery', 2, 120, s.spot.everyMin, 'NIEUWE PLEK')}${tile('spotOff', 1, 60, s.spot.offlineMin, 'OFFLINE')}${tile('spotOnl', 1, 60, s.spot.onlineMin, 'ONLINE')}
      </div>
      <p class="explain">De eerste boef bij de geheime plek gaat offline, de laatste deelt live de eigen locatie.</p>`;
}

// Koppelt het formulier aan een kaart; geeft een functie terug die de instellingen leest.
function bindSettings(s) {
  const st = structuredClone(s);
  const pos = Geo.pos;
  const center = st.area ? [st.area.center.lat, st.area.center.lng] : pos ? [pos.lat, pos.lng] : null;
  const map = makeMap($('#setmap'), center, 15);
  // Cirkel en getekend gebied worden apart onthouden, zodat wisselen niets weggooit.
  let shape = isPoly(st.area) ? 'points' : 'circle';
  let circleArea = isPoly(st.area) ? null : st.area;
  let pts = isPoly(st.area) ? st.area.points.map((q) => ({ ...q })) : [];
  let panning = false;
  const BLUE = { color: '#00aaff', weight: 2, fillColor: '#0066ff', fillOpacity: 0.2, className: 'glow-blue' };
  const layer = L.layerGroup().addTo(map);
  const vertexIcon = L.divIcon({ className: 'vertex-icon', iconSize: [18, 18], iconAnchor: [9, 9] });
  const sync = () => { st.area = shape === 'circle' ? circleArea : pts.length >= 3 ? { points: pts } : null; };
  const HINTS = {
    circle: 'TIK OP DE KAART VOOR HET MIDDEN',
    draw: 'TEKEN MET JE VINGER EEN RONDJE OM HET SPEELGEBIED',
    points: 'TIK OP DE KAART OM HOEKPUNTEN TE ZETTEN · SLEEP EEN PUNT OM HET TE VERPLAATSEN',
  };
  const draw = (fit) => {
    sync();
    layer.clearLayers();
    if (shape === 'circle') {
      if (!circleArea) return;
      const c = areaShape(circleArea, BLUE).addTo(layer);
      L.marker([circleArea.center.lat, circleArea.center.lng], { icon: L.divIcon({ className: 'pin-icon', html: I.pin, iconSize: [32, 32], iconAnchor: [16, 30] }), interactive: false }).addTo(layer);
      if (fit) map.fitBounds(c.getBounds(), { padding: [20, 20] });
      return;
    }
    if (!pts.length) return;
    const ll = pts.map((q) => [q.lat, q.lng]);
    const poly = (pts.length >= 3 ? L.polygon(ll, BLUE) : L.polyline(ll, BLUE)).addTo(layer);
    if (shape === 'points') {
      pts.forEach((q, i) => {
        const m = L.marker([q.lat, q.lng], { icon: vertexIcon, draggable: true, autoPan: true }).addTo(layer);
        m.on('drag', (e) => { pts[i] = { lat: e.latlng.lat, lng: e.latlng.lng }; poly.setLatLngs(pts.map((p) => [p.lat, p.lng])); });
        m.on('dragend', () => draw());
      });
    }
    if (fit && pts.length >= 2) map.fitBounds(poly.getBounds(), { padding: [20, 20] });
  };
  const setShape = (v) => {
    shape = v;
    $('#shape').querySelectorAll('button').forEach((x) => x.classList.toggle('selected', x.dataset.v === v));
    $('#shape-circle').classList.toggle('hidden', v !== 'circle');
    $('#shape-poly').classList.toggle('hidden', v === 'circle');
    $('#polyundo').classList.toggle('hidden', v !== 'points');
    $('#setmap').classList.toggle('big', v !== 'circle');
    $('#maphint').textContent = HINTS[v];
    setPanning(false);
    draw(true);
    setTimeout(() => map.invalidateSize(), 50);
  };
  // In tekenmodus schuift de kaart niet mee met je vinger (behalve met de schuifknop).
  const setPanning = (on) => {
    panning = on;
    const drawing = shape === 'draw' && !panning;
    if (drawing) map.dragging.disable(); else map.dragging.enable();
    $('#setmap').classList.toggle('drawing', drawing);
    $('#polypan').classList.toggle('selected', panning);
    $('#polypan').innerHTML = panning ? '✏️ TEKENEN' : '✋ KAART SCHUIVEN';
    $('#polypan').classList.toggle('hidden', shape !== 'draw');
  };
  $('#shape').querySelectorAll('button').forEach((b) => (b.onclick = () => setShape(b.dataset.v)));
  $('#polyundo').onclick = () => { pts.pop(); draw(); };
  $('#polyclear').onclick = () => { pts = []; draw(); if (shape === 'draw') setPanning(false); };
  $('#polypan').onclick = () => setPanning(!panning);

  // Vrij tekenen met vinger of muis.
  const box = $('#setmap');
  let stroke = null;
  const fingers = new Set();
  const toLL = (e) => map.mouseEventToLatLng(e);
  box.addEventListener('pointerdown', (e) => {
    fingers.add(e.pointerId);
    if (shape !== 'draw' || panning || e.target.closest('.leaflet-control')) return;
    if (fingers.size > 1) { stroke = null; draw(); return; } // twee vingers = zoomen
    stroke = [toLL(e)];
    box.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener('pointermove', (e) => {
    if (!stroke) return;
    const ll = toLL(e);
    const last = map.latLngToContainerPoint(stroke[stroke.length - 1]);
    if (last.distanceTo(map.latLngToContainerPoint(ll)) < 3) return;
    stroke.push(ll);
    layer.clearLayers();
    L.polyline(stroke, BLUE).addTo(layer);
  });
  const endStroke = (e) => {
    fingers.delete(e.pointerId);
    if (!stroke) return;
    const s = stroke; stroke = null;
    const px = s.map((ll) => map.latLngToContainerPoint(ll));
    let tol = 4, simple = simplifyPx(px, tol);
    while (simple.length > 80) simple = simplifyPx(px, (tol *= 1.5));
    if (simple.length > 2 && simple[0].distanceTo(simple[simple.length - 1]) < 8) simple.pop(); // begin = eind
    if (simple.length < 3) { toast('Teken een rondje om het speelgebied.'); draw(); return; }
    pts = simple.map((p) => { const ll = map.containerPointToLatLng(p); return { lat: ll.lat, lng: ll.lng }; });
    draw();
    setPanning(true); // klaar: kaart weer vrij; "Tekenen" om opnieuw te tekenen
    toast('Gebied getekend! Tik op Punten om hoeken te verschuiven.');
  };
  box.addEventListener('pointerup', endStroke);
  box.addEventListener('pointercancel', endStroke);

  const setCenter = (lat, lng) => { circleArea = { center: { lat, lng }, radius: +$('#radius').value }; draw(true); };
  map.on('click', (e) => {
    if (shape === 'circle') setCenter(e.latlng.lat, e.latlng.lng);
    else if (shape === 'points') { pts.push({ lat: e.latlng.lat, lng: e.latlng.lng }); draw(); }
  });
  $('#radius').oninput = () => {
    $('#rval').textContent = $('#radius').value;
    if (circleArea) { circleArea.radius = +$('#radius').value; draw(true); }
  };
  $('#here').onclick = async () => {
    try { const p = await Geo.once(); setCenter(p.lat, p.lng); } catch (e) { toast(e.message); }
  };
  if (!center) Geo.once().then((p) => map.setView([p.lat, p.lng], 15)).catch(() => {});
  setShape(shape);
  setTimeout(() => map.invalidateSize(), 100);

  const seg = (id, key, toggles) => {
    $(`#${id}`).querySelectorAll('button').forEach((b) => (b.onclick = () => {
      st[key] = b.dataset.v;
      $(`#${id}`).querySelectorAll('button').forEach((x) => x.classList.toggle('selected', x === b));
      Object.entries(toggles).forEach(([v, el]) => $(el).classList.toggle('hidden', v !== st[key]));
    }));
  };
  seg('mode', 'mode', { time: '#mode-time', catch: '#mode-catch' });

  return () => ({
    area: isPoly(st.area) ? { points: st.area.points } : st.area,
    mode: st.mode,
    roleMode: $('#roleMode').value,
    durationMin: +$('#durationMin').value,
    returnMin: +$('#returnMin').value,
    catchTarget: +$('#catchTarget').value,
    intervalMin: +$('#intervalMin').value,
    boevenZienElkaar: $('#bze').checked,
    spot: { enabled: $('#spotOn').checked, everyMin: +$('#spotEvery').value, offlineMin: +$('#spotOff').value, onlineMin: +$('#spotOnl').value },
  });
}

function renderCreate() {
  Geo.start();
  app.innerHTML = `
    <div class="screen">
      ${topbar('Nieuw spel')}
      <div class="content form-content">
        <label for="name">Bijnaam spelleider</label>
        <div class="field">${I.user}<input id="name" type="text" maxlength="16" autocomplete="off" value="${esc(Session.lastName)}" placeholder="Jij speelt zelf ook mee"></div>
        ${settingsForm(DEFAULTS)}
        <div id="err"></div>
        <button class="primary" id="go" style="margin-top:8px">SPEL AANMAKEN ${I.chev}</button>
      </div>
      ${STRIPE()}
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
    if (!settings.area) return err('Kies het zoekgebied: tik op de kaart of teken een gebied (minstens 3 punten).');
    btn.disabled = true; btn.textContent = 'LOCATIE BEPALEN…';
    try {
      const pos = await Geo.once();
      const r = await api('POST', '', { name, settings, location: pos });
      Session.set(r); Session.lastName = name;
      go('game');
    } catch (e) {
      err(e.message); btn.disabled = false; btn.innerHTML = `SPEL AANMAKEN ${I.chev}`;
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
    Heading.listeners.delete(this.onHeading);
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
    try { await api('POST', `/${this.view.code}/location`, Geo.pos); } catch (e) { if (e.status === 404) this.lost(); }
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
    <div class="game" id="game" data-role="none" data-status="lobby">
      <div class="topbar"><span class="tcode" id="tcode"></span><b id="ttitle">Lobby</b><button class="tbtn" id="tmenu" aria-label="Menu">${I.more}</button></div>
      <div class="mapwrap">
        <div class="gamemap" id="gamemap"></div>
        <div class="hud" id="hud"></div>
        <div class="banners" id="banners"></div>
      </div>
      <div class="game-panel" id="panel"><p class="center muted">Verbinden…</p></div>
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
  Game.onHeading = (deg) => {
    const el = Game.meMarker && Game.meMarker.getElement();
    if (!el) return;
    // niet de lange weg om draaien bij de overgang 359° → 0°
    const prev = Game.headingShown ?? deg;
    Game.headingShown = prev + ((((deg - prev) % 360) + 540) % 360) - 180;
    el.classList.add('has-heading');
    el.style.setProperty('--heading', `${Game.headingShown}deg`);
  };
  Heading.listeners.add(Game.onHeading);
  Heading.start();
  Game.meMarker.on('add', () => { if (Heading.deg != null) Game.onHeading(Heading.deg); });
  Game.sendTimer = setInterval(() => Game.sendLocation(false), 5000);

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
    try { await api('GET', `/${s.code}`); } catch (e) { if (e.status === 404) Game.lost(); }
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
      if (v.status === 'finished') {
        buzz([500, 100, 500]);
        if (v.winner && v.me.role) Sound.play(v.winner === v.me.role ? 'gewonnen' : 'verloren');
      }
    }
    if (prev.me.role !== v.me.role && v.me.role) toast(v.me.role === 'jager' ? 'Je bent JAGER!' : 'Je bent BOEF!', 4000);
    if (!prev.me.caught && v.me.caught) {
      buzz([400, 100, 400]); toast('Je bent gepakt!');
      if (v.status !== 'finished') Sound.play('verloren'); // bij het einde klinkt het eindgeluid al
    }
    if (prev.me.caught && !v.me.caught && v.status === 'running') { buzz(300); toast('Je bent weer in het spel!'); }
    if (!prev.me.offlineUntil && v.me.offlineUntil) { buzz([100, 50, 100]); toast('Je bent offline! Niemand ziet je.', 4000); }
    if (!prev.me.onlineUntil && v.me.onlineUntil) { buzz([400, 100, 400]); toast('Je deelt nu LIVE je locatie!', 4000); }
    if (v.spot && (!prev.spot || prev.spot.createdAt !== v.spot.createdAt) && v.me.role === 'boef') { buzz([100, 50, 100, 50, 100]); toast('Nieuwe geheime plek op de kaart!', 4000); }
  }
  // Alarm voor iedereen als er een locatie gedeeld is (logboekregel van het type 'ping').
  const lastPing = Math.max(0, ...v.log.filter((l) => l.kind === 'ping').map((l) => l.t));
  if (prev && Game.lastPingT != null && lastPing > Game.lastPingT && v.status === 'running') { buzz([200, 100, 200]); Sound.play('locatie'); }
  Game.lastPingT = lastPing;

  if (v.status === 'running' || v.status === 'paused' || v.status === 'lobby') Wake.on(); else Wake.off();

  // Vangverzoek voor mij als boef
  if (v.me.pendingCatch && !Game.shownCatch) {
    Game.shownCatch = true;
    buzz([300, 100, 300, 100, 300]);
    modal(`<h2>Gepakt?</h2><p>Ben je getikt door <b>${esc(v.me.pendingCatch.byName)}</b>?</p>`,
      [{ label: 'Ja', cls: 'yes', value: true }, { label: 'Nee', cls: 'secondary', value: false }],
      { icon: I.target, eyebrow: 'Controlemelding' })
      .then((accept) => accept !== null && api('POST', `/${v.code}/confirm-catch`, { accept }).catch((e) => toast(e.message)))
      .finally(() => { Game.shownCatch = false; });
  }
  if (!v.me.pendingCatch && Game.shownCatch) { closeModal(); Game.shownCatch = false; }

  $('#tcode').textContent = v.code;
  $('#game').dataset.role = v.me.role || 'none';
  $('#game').dataset.status = v.status;
  $('#ttitle').textContent = v.status === 'lobby' ? 'Lobby' : v.status === 'finished' ? 'Einde'
    : v.me.caught ? 'Gepakt' : v.me.role === 'jager' ? 'Jager' : v.me.role === 'boef' ? 'Boef' : 'Spel';
  renderPanel();
  // Het onderpaneel verandert van hoogte per fase: kaart opnieuw passend maken.
  if (!prev || prev.status !== v.status) { Game.map.invalidateSize(); Game.fitted = false; }
  drawMap();
  updateBanners();
  if ($('#logbox')) fillLog();
}

function roleBadge(p) {
  if (p.caught) return '<em class="role caughtpill">Gepakt</em>';
  if (!p.role) return '<em class="role nopill">Geen rol</em>';
  return p.role === 'jager' ? '<em class="role hunter">Jager</em>' : '<em class="role fugitive">Boef</em>';
}
function roleIcon(p) {
  if (p.host) return `<span class="avatar blue">${I.shield}</span>`;
  if (p.role === 'jager') return `<span class="avatar orange">${I.shield}</span>`;
  if (p.role === 'boef') return `<span class="avatar green">${I.mask}</span>`;
  return `<span class="avatar grey">${I.user}</span>`;
}

// ------------------------------------------------------------------ kaart tekenen
function drawMap() {
  const v = Game.view;
  const a = v.settings.area;
  Game.areaLayer.clearLayers();
  if (a) {
    const ac = v.me.role === 'boef' ? '#00ff66' : '#ff5500';
    const c = areaShape(a, { color: ac, weight: 2, dashArray: '8 7', fillColor: ac, fillOpacity: 0.08, interactive: false, className: v.me.role === 'boef' ? 'glow-green' : 'glow-orange' }).addTo(Game.areaLayer);
    if (!Game.fitted) { Game.map.fitBounds(c.getBounds(), { padding: [10, 10] }); Game.fitted = true; }
  }
  Game.layers.clearLayers();
  const now = Date.now();
  for (const p of v.players) {
    if (!p.pings || !p.pings.length) continue;
    const isOnline = p.onlineUntil != null;
    const mine = p.id === v.me.id;
    const hasLive = !!p.live && !mine; // medeboef: live marker hieronder is leidend
    const color = mine ? '#0066ff' : '#00ff66';
    const pts = p.pings.map((x) => [x.lat, x.lng]);
    if (pts.length > 1) L.polyline(pts, { color, weight: 2, dashArray: '4 6', opacity: 0.6, interactive: false }).addTo(Game.layers);
    p.pings.forEach((pg, i) => {
      const last = i === p.pings.length - 1;
      const m = last && !hasLive
        ? L.marker([pg.lat, pg.lng], { icon: L.divIcon({ className: `ping-icon ${mine ? 'mine' : ''} ${isOnline ? 'online' : ''}`, html: I.mask, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(Game.layers)
        : L.circleMarker([pg.lat, pg.lng], { radius: 4, color, weight: 1, fillColor: color, fillOpacity: 0.4 }).addTo(Game.layers);
      if (pg.acc && last && pg.acc > 15) L.circle([pg.lat, pg.lng], { radius: pg.acc, color, weight: 1, fillOpacity: 0.05, interactive: false }).addTo(Game.layers);
      const ago = fmtAgo(now - Game.localTime(pg.t));
      m.bindTooltip(`<div class="lbl ${last ? '' : 'oud'} ${isOnline && last ? 'online' : ''} ${mine ? 'mine' : ''}">${esc(p.name)}${p.caught ? ' (gepakt)' : ''} · <span data-t="${pg.t}">${ago}</span></div>`,
        { permanent: last && !hasLive, direction: 'top', offset: [0, last && !hasLive ? -12 : -6], className: 'lbltip' });
    });
  }
  // Boeven zien elkaar: live positie van medeboeven
  for (const p of v.players) {
    if (!p.live || p.id === v.me.id) continue;
    const m = L.marker([p.live.lat, p.live.lng], { icon: L.divIcon({ className: 'ping-icon team', html: I.mask, iconSize: [36, 36], iconAnchor: [18, 18] }), zIndexOffset: 500 }).addTo(Game.layers);
    m.bindTooltip(`<div class="lbl team">${esc(p.name)}${p.caught ? ' (gepakt)' : ''} · live</div>`,
      { permanent: true, direction: 'top', offset: [0, -12], className: 'lbltip' });
  }
  if (v.spot && !v.spot.done && v.me.role === 'boef' && !v.me.caught) {
    L.marker([v.spot.lat, v.spot.lng], { icon: L.divIcon({ className: 'spot-icon', html: I.star, iconSize: [34, 34], iconAnchor: [17, 17] }) })
      .bindTooltip('<div class="lbl star">Geheime plek</div>', { permanent: true, direction: 'top', offset: [0, -18], className: 'lbltip' })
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
  let outside = false;
  if (Geo.error) b.push(['danger', Geo.error.code === 1 ? `${I.warn} Locatie staat uit! Zet locatie aan voor deze website` : `${I.pin} Locatie niet gevonden`]);
  if (v.status === 'paused') b.push(['pause-banner', `${I.pause} Pauze: alle klokken staan stil`]);
  if (playing && pos && a) {
    const out = outsideBy(pos, a);
    outside = out > 0;
    if (outside) b.push(['danger', `${I.warn} Buiten zoekgebied! ${I.warn}<br><small>Ga ${fmtDist(out)} terug</small>`]);
    if (outside && !Game.wasOutside) buzz([500, 200, 500, 200, 500]);
    // Sirene bij het verlaten van het gebied, en elke 10 s zolang je buiten bent.
    if (outside && (!Game.wasOutside || Date.now() - (Game.outsideSoundAt || 0) > 10000)) { Sound.play('gebied'); Game.outsideSoundAt = Date.now(); }
    Game.wasOutside = outside;
  }
  $('#game').classList.toggle('outside', outside);
  if (playing && v.me.role === 'boef' && !v.me.caught) {
    if (v.me.offlineUntil) b.push(['blue-banner', `${I.pause} Offline: niemand ziet je nog ${fmtDuration(v.me.offlineUntil - Game.gameNow())}`]);
    if (v.me.onlineUntil) b.push(['live-banner', `${I.live} Live: je locatie wordt gedeeld nog ${fmtDuration(v.me.onlineUntil - Game.gameNow())}`]);
  }
  if (playing && v.me.caught) b.push(['danger', v.me.releaseAt != null ? `${I.target} Gepakt! Terug over ${fmtDuration(v.me.releaseAt - Game.gameNow())}` : `${I.target} Je bent gepakt`]);
  if (playing && !Wake.lock) b.push(['hint', 'Houd je scherm aan, anders wordt je locatie niet gedeeld']);
  // Alle teksten hierboven zijn vaste teksten of getallen; geen invoer van spelers.
  el.innerHTML = b.map(([c, t]) => `<div class="banner ${c}">${t}</div>`).join('');
}

// ------------------------------------------------------------------ onderpaneel
function renderPanel() {
  const v = Game.view;
  const el = $('#panel');
  if (v.status !== 'running' && v.status !== 'paused') $('#hud').innerHTML = '';
  if (v.status === 'lobby') return renderLobby(el, v);
  if (v.status === 'finished') return renderFinished(el, v);
  renderPlaying(el, v);
}

function playerRow(v, p, extra = '') {
  return `<div class="player">${roleIcon(p)}<b>${esc(p.name)}${p.id === v.me.id ? ' <span class="me">(jij)</span>' : ''}</b>
    ${p.host ? '<em class="role leader">Leider</em>' : ''}${roleBadge(p)}${extra}</div>`;
}

function renderLobby(el, v) {
  el.className = 'game-panel groot';
  const host = v.me.host;
  const s = v.settings;
  const link = `${location.origin}/app/?code=${v.code}`;
  const j = Math.ceil(v.players.length / 2), bo = Math.floor(v.players.length / 2);
  el.innerHTML = `
    <div class="content lobby-content">
      <p class="eyebrow center">Deel deze spelcode</p>
      <div class="game-code">${esc(v.code)}</div>
      <p class="muted center">Deel deze code met je vrienden! Ze moeten binnen 50 m van ${host ? 'jou' : 'de spelleider'} staan.</p>
      ${navigator.share ? `<button class="secondary small-btn" id="share" style="margin:0 auto">LINK DELEN</button>` : ''}
      <div class="section-head"><b>Spelers <span>(${v.players.length})</span></b><span class="live-dot">● Verbonden</span></div>
      <div>${v.players.map((p) => playerRow(v, p, host && s.roleMode === 'manual'
        ? ` <button class="${p.role === 'jager' ? 'primary' : 'secondary'} pickbtn" data-role="jager" data-id="${p.id}">J</button>
            <button class="${p.role === 'boef' ? 'yes' : 'secondary'} pickbtn" data-role="boef" data-id="${p.id}">B</button>`
        : '')).join('')}</div>
      <p class="summary">${esc(summary(s))}</p>
      ${host ? `
        ${s.roleMode === 'random' ? `<button class="secondary" id="shuffle">ROLLEN VERDELEN (${j} ${j === 1 ? 'JAGER' : 'JAGERS'}, ${bo} ${bo === 1 ? 'BOEF' : 'BOEVEN'})</button>` : ''}
        <div class="btnrow">
          <button class="secondary" id="settings">INSTELLINGEN</button>
          <button class="primary" id="start">START ${I.chev}</button>
        </div>` : '<p class="waiting">Wachten tot de spelleider start</p>'}
    </div>
    ${STRIPE(true)}`;
  if ($('#share')) $('#share').onclick = () => navigator.share({ title: 'Jachtseizoen', text: `Doe mee met Jachtseizoen! Code: ${v.code}`, url: link }).catch(() => {});
  if (!host) return;
  el.querySelectorAll('[data-role]').forEach((b) => (b.onclick = () =>
    api('POST', `/${v.code}/roles`, { playerId: b.dataset.id, role: b.dataset.role }).catch((e) => toast(e.message))));
  if ($('#shuffle')) $('#shuffle').onclick = () => api('POST', `/${v.code}/roles`, { random: true }).catch((e) => toast(e.message));
  $('#settings').onclick = () => editSettings(v);
  $('#start').onclick = async () => {
    const ok = await modal('<h2>Spel starten?</h2><p>Iedereen ziet nu de eigen rol. Boeven: rennen!</p>',
      [{ label: 'Start', value: true }, { label: 'Nog niet', cls: 'secondary', value: false }], { icon: I.target, close: true });
    if (ok) api('POST', `/${v.code}/start`).catch((e) => toast(e.message, 4000));
  };
}

function summary(s) {
  const mode = s.mode === 'time'
    ? `Vaste tijd: ${s.durationMin} min, gepakt = ${s.returnMin} min wachten`
    : `Tot ${s.catchTarget ? s.catchTarget : 'alle'} boef/boeven gepakt`;
  const spot = s.spot.enabled ? `Plek elke ${s.spot.everyMin} min (${s.spot.offlineMin} min offline, ${s.spot.onlineMin} min online)` : 'Geen offline/online-plek';
  return `${mode} · Locatie elke ${s.intervalMin} min · Gebied ${s.area ? (isPoly(s.area) ? 'getekend, ' : '') + areaLabel(s.area) : 'niet ingesteld'} · ${spot}${s.boevenZienElkaar ? ' · Boeven zien elkaar' : ''}`;
}

function editSettings(v) {
  const m = $('#modal');
  m.innerHTML = `<div class="dialog left" style="max-width:560px"><h2>Instellingen</h2><div class="form-content content" style="padding:0">${settingsForm(v.settings)}</div>
    <div id="serr"></div>
    <div class="dialog-actions"><button class="secondary" id="scancel">Annuleren</button><button class="primary" id="ssave">Opslaan</button></div></div>`;
  m.classList.remove('hidden');
  const read = bindSettings(v.settings);
  $('#scancel').onclick = closeModal;
  $('#ssave').onclick = async () => {
    try { await api('PUT', `/${v.code}/settings`, read()); closeModal(); }
    catch (e) { $('#serr').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
}

function renderPlaying(el, v) {
  el.className = 'game-panel';
  const s = v.settings;
  const boeven = v.players.filter((p) => p.role === 'boef');
  const caught = boeven.filter((p) => p.caught).length;
  const boef = v.me.role === 'boef';
  const main = boef ? 'green-tile' : 'orange-tile';
  const third = boef ? 'orange-tile' : 'green-tile';
  const stats = [];
  if (s.mode === 'time') stats.push([main, I.clock, '<span id="st-left"></span>', 'Tijd over']);
  else stats.push([main, I.target, `${caught}/${s.catchTarget ? Math.min(s.catchTarget, boeven.length) : boeven.length}`, 'Gepakt']);
  if (boef && !v.me.caught) stats.push(['blue-tile', I.hourglass, '<span id="st-ping"></span>', 'Locatie gedeeld']);
  else stats.push(['blue-tile', I.mask, `${boeven.length - caught}`, 'Boeven vrij']);
  if (boef && v.spot && !v.spot.done && !v.me.caught) stats.push([third, I.star, '<span id="st-spot"></span>', 'Naar plek']);
  else if (s.spot.enabled && v.spotNextAt != null) stats.push([third, boef ? I.star : I.pin, '<span id="st-spotnext"></span>', 'Nieuwe plek']);
  else if (s.area) stats.push([third, I.pin, areaLabel(s.area), isPoly(s.area) ? 'Gebied' : 'Zonestraal']);
  $('#hud').innerHTML = stats.map(([c, ic, val, l]) => `<div class="hud-tile ${c}">${ic}<b>${val}</b><small>${l}</small></div>`).join('');

  let body = '';
  if (v.me.role === 'jager') {
    body = `<div class="panel-head">Laatste posities boeven <span>${boeven.length - caught} vrij</span></div>
      ${boeven.map((p) => {
        const last = p.pings && p.pings[p.pings.length - 1];
        const status = p.caught ? '' : p.offlineUntil ? ' · offline' : p.onlineUntil ? ' · <b class="live">LIVE</b>' : '';
        return `<div class="loc-row"><i>${I.mask}</i><b>${esc(p.name)}</b><span class="ago">${last ? `<span data-t="${last.t}"></span>` : 'nog niet gezien'}${status}</span>
          ${p.caught ? '<em class="role caughtpill">Gepakt</em>' : p.pendingCatch ? '<em class="role nopill">Wacht…</em>'
            : `<button class="primary pickbtn" data-catch="${p.id}" ${v.status !== 'running' ? 'disabled' : ''}>GEPAKT!</button>`}</div>`;
      }).join('')}`;
  } else {
    body = `${boef ? `<div class="mode-switch">
        <span class="offline ${v.me.offlineUntil ? 'on' : ''}">${I.pause} OFFLINE</span>
        <span class="live ${v.me.onlineUntil ? 'on' : ''}">${I.live} LIVE</span>
        <span class="pause ${v.status === 'paused' ? 'on' : ''}">${I.pause} PAUZE</span>
      </div>` : ''}
      <details><summary>Spelers (${v.players.length})</summary>${v.players.map((p) => playerRow(v, p)).join('')}</details>`;
  }
  const hostBtns = v.me.host ? `<div class="btnrow">
      ${v.status === 'paused' ? '<button class="yes small-btn" id="resume">▶ VERDER</button>' : `<button class="secondary small-btn" id="pause">${I.pause} PAUZE</button>`}
      <button class="danger-btn primary small-btn" id="stop">■ STOPPEN</button></div>` : '';

  el.innerHTML = `${body}
    <div class="panel-btns">${hostBtns}
      <button class="secondary small-btn" id="plog" style="width:100%">${I.log}　LOGBOEK</button>
      <button class="menu-btn" id="pmenu">${I.menu}　MENU</button>
    </div>
    ${STRIPE(boef)}`;

  $('#plog').onclick = showLog;
  $('#pmenu').onclick = showMenu;
  el.querySelectorAll('[data-catch]').forEach((b) => (b.onclick = async () => {
    const p = v.players.find((x) => x.id === b.dataset.catch);
    const ok = await modal(`<h2>${esc(p.name)} gepakt?</h2><p>${esc(p.name)} moet het daarna op de eigen telefoon bevestigen.</p>`,
      [{ label: 'Ja, gepakt!', value: true }, { label: 'Nee', cls: 'secondary', value: false }], { icon: I.target, close: true });
    if (ok) api('POST', `/${v.code}/catch`, { playerId: p.id }).then(() => toast(`Wachten tot ${p.name} bevestigt…`)).catch((e) => toast(e.message));
  }));
  if ($('#pause')) $('#pause').onclick = () => api('POST', `/${v.code}/pause`).catch((e) => toast(e.message));
  if ($('#resume')) $('#resume').onclick = () => api('POST', `/${v.code}/resume`).catch((e) => toast(e.message));
  if ($('#stop')) $('#stop').onclick = async () => {
    const ok = await modal('<h2>Spel stoppen?</h2><p>Het spel is dan voor iedereen afgelopen.</p>',
      [{ label: 'Stoppen', cls: 'primary danger-btn', value: true }, { label: 'Doorspelen', cls: 'secondary', value: false }], { icon: I.warn, close: true });
    if (ok) api('POST', `/${v.code}/stop`).catch((e) => toast(e.message));
  };
  tickUI();
}

function renderFinished(el, v) {
  el.className = 'game-panel groot';
  const rows = v.players.slice().sort((a, b) => (b.catches - a.catches) || (a.timesCaught - b.timesCaught));
  const gepakt = v.players.filter((p) => p.role === 'jager').reduce((n, p) => n + (p.catches || 0), 0);
  const keer = v.players.filter((p) => p.role === 'boef').reduce((n, p) => n + (p.timesCaught || 0), 0);
  const detail = (p) => p.role === 'jager' ? `${p.catches} ${p.catches === 1 ? 'boef' : 'boeven'} gepakt`
    : p.role === 'boef' ? (p.timesCaught ? `${p.timesCaught} keer gepakt` : 'Niet gepakt') : (p.host ? 'Leider' : '');
  el.innerHTML = `
    <div class="content end-screen">
      ${TROPHY}
      <p class="eyebrow center">Missie voltooid</p>
      <h1>EINDE!</h1>
      <h3>${esc(v.endReason || '')}</h3>
      <div class="score-grid">
        <div class="score hunter-score"><small>JAGERS</small><b>${gepakt} gepakt</b></div>
        <div class="score fugitive-score"><small>BOEVEN</small><b>${keer} keer gepakt</b></div>
      </div>
      <div class="score-list">${rows.map((p) => `<div><b>${esc(p.name)}</b><span>${detail(p)}</span></div>`).join('')}</div>
      <div class="notice"><span class="notice-icon orange">${I.clock}</span><p>Alle spelgegevens worden na <b>3 uur</b> automatisch gewist (om ${fmtTime(Game.localTime(v.deleteAt))}).</p></div>
      <div class="panel-btns">
        <button class="secondary" id="showlog">${I.log}　LOGBOEK</button>
        <button class="primary" id="home">KLAAR ${I.chev}</button>
      </div>
    </div>
    ${STRIPE()}`;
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
  m.innerHTML = `<div class="dialog left"><button class="close" id="lx" aria-label="Sluiten">${I.close}</button><h2>${I.log} Logboek</h2><ul class="log" id="logbox"></ul>
    <div class="dialog-actions stack"><button class="secondary" id="lclose">SLUITEN</button></div></div>`;
  m.classList.remove('hidden');
  fillLog();
  $('#lclose').onclick = closeModal;
  $('#lx').onclick = closeModal;
}
async function showMenu() {
  const v = Game.view;
  const choice = await modal(`<h2>Menu</h2><p class="summary" style="text-align:left">${v ? esc(summary(v.settings)) : ''}</p>`, [
    { label: 'Logboek', cls: 'secondary', value: 'log' },
    { label: 'Kaart: naar gebied', cls: 'secondary', value: 'fit' },
    { label: 'Kaart: naar mij', cls: 'secondary', value: 'me' },
    { label: Sound.enabled ? '🔊 Geluid uitzetten' : '🔇 Geluid aanzetten', cls: 'secondary', value: 'sound' },
    { label: 'Spel verlaten', cls: 'primary danger-btn', value: 'leave' },
  ], { close: true });
  if (choice === 'log') showLog();
  if (choice === 'fit' && v && v.settings.area) Game.map.fitBounds(areaShape(v.settings.area, {}).getBounds(), { padding: [10, 10] });
  if (choice === 'me' && Geo.pos) Game.map.setView([Geo.pos.lat, Geo.pos.lng], 17);
  if (choice === 'sound') { Sound.enabled = !Sound.enabled; toast(Sound.enabled ? 'Geluid staat aan' : 'Geluid staat uit'); if (Sound.enabled) Sound.play('locatie'); }
  if (choice === 'leave') {
    const sure = await modal('<h2>Weet je het zeker?</h2><p>Je kunt daarna niet meer terug in dit spel.</p>',
      [{ label: 'Verlaten', cls: 'primary danger-btn', value: true }, { label: 'Blijven', cls: 'secondary', value: false }], { icon: I.warn });
    if (sure) {
      try { await api('POST', `/${v.code}/leave`); } catch {}
      Session.clear(); go('home');
    }
  }
}

// ------------------------------------------------------------------ start
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
if (location.pathname === '/app/stats') go('stats');
else if (new URLSearchParams(location.search).get('code')) go('join');
else if (Session.get()) go('game');
else go('home');
