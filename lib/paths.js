// Openbare wegen en paden in het zoekgebied, zodat de geheime plek niet in een
// tuin of huis terechtkomt. Bron: OpenStreetMap via de Overpass API (gratis,
// geen account). Er gaat alleen het rechthoekige kader om het zoekgebied mee.
'use strict';
const G = require('./geo');

// Straten en paden waar je als voetganger mag komen. Geen drukke doorgaande
// wegen (primary en hoger) en geen 'service' (vaak opritten en parkeerterreinen).
const HIGHWAYS = 'footway|path|pedestrian|living_street|residential|cycleway|track|unclassified|tertiary|bridleway';
const MIN_SEGMENTS = 5; // minder dan dit: te weinig om uit te kiezen, terugvallen op een willekeurig punt
const EDGE_MARGIN_M = 20;
const OVERPASS_URL = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';

async function overpassLookup(b) {
  const bbox = [b.south, b.west, b.north, b.east].map((x) => x.toFixed(6)).join(',');
  const q = `[out:json][timeout:50][maxsize:16000000];
way[highway~"^(${HIGHWAYS})$"][access!~"^(private|no|customers|delivery)$"][foot!~"^(private|no)$"](${bbox});
out skel geom qt;`;
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'jachtseizoen-server' },
    body: 'data=' + encodeURIComponent(q),
    signal: AbortSignal.timeout(60000), // de openbare server is soms traag; de eerste plek komt pas na minuten
  });
  if (!res.ok) throw new Error(`Overpass ${res.status}`);
  const data = await res.json();
  return (data.elements || [])
    .filter((e) => e.type === 'way' && Array.isArray(e.geometry))
    .map((e) => e.geometry.map((p) => ({ lat: p.lat, lng: p.lon })));
}

function areaBounds(area) {
  if (G.isPolygon(area)) return G.bounds(area.points);
  const dLat = (area.radius / 6371000) * (180 / Math.PI);
  const dLng = dLat / Math.cos((area.center.lat * Math.PI) / 180);
  return { south: area.center.lat - dLat, north: area.center.lat + dLat, west: area.center.lng - dLng, east: area.center.lng + dLng };
}

// Ligt p ruim binnen het gebied?
function wellInside(p, area) {
  if (G.isPolygon(area)) return G.pointInPolygon(p, area.points) && G.distanceToEdge(p, area.points) >= EDGE_MARGIN_M;
  return G.distance(p, area.center) <= area.radius * 0.85;
}

// Lijnen (ways) omzetten naar losse stukjes met hun lengte; alleen stukjes
// waarvan het midden ruim binnen het gebied ligt.
function toSegments(lines, area) {
  const segs = [];
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const len = G.distance(a, b);
      if (len < 1) continue;
      if (!wellInside({ lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 }, area)) continue;
      segs.push({ a, b, len });
    }
  }
  return segs;
}

// Willekeurig punt op de paden, naar verhouding van de lengte (lange straten vaker).
function randomPointOnSegments(segs, area, rnd = Math.random) {
  const total = segs.reduce((s, x) => s + x.len, 0);
  for (let tries = 0; tries < 50; tries++) {
    let r = rnd() * total;
    let seg = segs[segs.length - 1];
    for (const x of segs) { if ((r -= x.len) <= 0) { seg = x; break; } }
    const t = rnd();
    const pt = { lat: seg.a.lat + t * (seg.b.lat - seg.a.lat), lng: seg.a.lng + t * (seg.b.lng - seg.a.lng) };
    if (wellInside(pt, area)) return pt;
  }
  return null;
}

// Per spel een cache van de paden. Ophalen gebeurt één keer per spel (bij de start)
// en blokkeert niets: zolang er (nog) geen paden zijn, valt de plek terug op een willekeurig punt.
function createPaths({ enabled = true, lookup = overpassLookup } = {}) {
  const cache = new Map(); // code -> { key, segs, pending }
  const keyOf = (area) => JSON.stringify(area);

  return {
    prepare(code, area) {
      if (!enabled || !area) return Promise.resolve(null);
      const key = keyOf(area);
      const cur = cache.get(code);
      if (cur && cur.key === key) return cur.pending || Promise.resolve(cur.segs);
      const entry = { key, segs: null, pending: null };
      cache.set(code, entry);
      entry.pending = Promise.resolve()
        .then(() => lookup(areaBounds(area)))
        .catch(() => new Promise((r) => setTimeout(r, 5000)).then(() => lookup(areaBounds(area)))) // één nieuwe poging
        .then((lines) => { entry.segs = toSegments(lines || [], area); return entry.segs; })
        .catch((err) => { console.warn('Paden ophalen mislukt:', err.message); entry.segs = []; return entry.segs; })
        .finally(() => { entry.pending = null; });
      return entry.pending;
    },
    // Punt op een openbaar pad, of anders een willekeurig punt in het gebied.
    randomPoint(code, area, rnd = Math.random) {
      const cur = cache.get(code);
      if (cur && cur.key === keyOf(area) && cur.segs && cur.segs.length >= MIN_SEGMENTS) {
        const pt = randomPointOnSegments(cur.segs, area, rnd);
        if (pt) return pt;
      } else if (enabled && !(cur && cur.key === keyOf(area))) {
        this.prepare(code, area); // bijv. na een herstart van de server
      }
      return G.randomPointInArea(area, rnd);
    },
    forget(code) { cache.delete(code); },
    setLookup(fn) { lookup = fn; cache.clear(); },
  };
}

module.exports = { createPaths, overpassLookup, toSegments, randomPointOnSegments, areaBounds };
