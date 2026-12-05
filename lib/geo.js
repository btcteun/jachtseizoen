'use strict';
// Kleine geo-hulpfuncties, gedeeld door server en (als kopie) de app.
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

function distance(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Willekeurig punt, gelijkmatig verdeeld binnen een cirkel.
function randomPointInCircle(center, radius, rnd = Math.random) {
  const r = radius * Math.sqrt(rnd());
  const t = 2 * Math.PI * rnd();
  const dLat = (r * Math.cos(t)) / R;
  const dLng = (r * Math.sin(t)) / (R * Math.cos(rad(center.lat)));
  return { lat: center.lat + (dLat * 180) / Math.PI, lng: center.lng + (dLng * 180) / Math.PI };
}

// ---- Vrij getekend gebied (polygoon) ----
// Een gebied is een cirkel { center, radius } of een polygoon { points: [{lat,lng}, ...], center }.
const isPolygon = (area) => !!area && Array.isArray(area.points);

// Platte projectie in meters rond ref; nauwkeurig genoeg voor een speelgebied van een paar km.
function toXY(p, ref) {
  return { x: rad(p.lng - ref.lng) * R * Math.cos(rad(ref.lat)), y: rad(p.lat - ref.lat) * R };
}

// Ray casting: ligt p binnen de polygoon?
function pointInPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}

// Afstand in meters van p tot de dichtstbijzijnde rand van de polygoon.
function distanceToEdge(p, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = toXY(pts[i], p), b = toXY(pts[(i + 1) % pts.length], p);
    const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * dx, a.y + t * dy));
  }
  return best;
}

// Oppervlakte in m2 (schoenveterformule).
function polygonArea(pts) {
  let s = 0;
  const xy = pts.map((q) => toXY(q, pts[0]));
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i], b = xy[(i + 1) % xy.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

function bounds(pts) {
  const lats = pts.map((q) => q.lat), lngs = pts.map((q) => q.lng);
  return { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lngs), east: Math.max(...lngs) };
}

// Hoeveel meter ligt p buiten het gebied? 0 = binnen.
function outsideBy(p, area) {
  if (isPolygon(area)) return pointInPolygon(p, area.points) ? 0 : distanceToEdge(p, area.points);
  return Math.max(0, distance(p, area.center) - area.radius);
}

// Willekeurig punt in het gebied, liefst niet vlak tegen de rand.
function randomPointInArea(area, rnd = Math.random) {
  if (!isPolygon(area)) return randomPointInCircle(area.center, area.radius * 0.85, rnd);
  const b = bounds(area.points);
  let fallback = null;
  for (let i = 0; i < 1000; i++) {
    const pt = { lat: b.south + rnd() * (b.north - b.south), lng: b.west + rnd() * (b.east - b.west) };
    if (!pointInPolygon(pt, area.points)) continue;
    if (distanceToEdge(pt, area.points) >= 20) return pt;
    fallback = fallback || pt;
  }
  return fallback || area.center;
}

module.exports = { distance, randomPointInCircle, isPolygon, pointInPolygon, distanceToEdge, polygonArea, bounds, outsideBy, randomPointInArea };
