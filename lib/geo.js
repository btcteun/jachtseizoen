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

module.exports = { distance, randomPointInCircle };
