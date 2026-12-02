// Geaggregeerde statistieken: alleen tellers, geen namen, tokens of coördinaten.
// Staat in een eigen bestand dat niet met de spellen wordt gewist.
'use strict';
const fs = require('fs');
const path = require('path');

const UNKNOWN = 'Onbekend / buitenland';
const OFF = 'Onbekend';
const MAX_AFSTAND_M = 1500;

// Gemeente opzoeken via de PDOK Locatieserver (gratis, geen account).
// We sturen het middelpunt afgerond op 2 decimalen (ca. 1 km) mee, niet exacter.
async function pdokLookup(lat, lon) {
  const url = `https://api.pdok.nl/bzk/locatieserver/search/v3_1/reverse?lat=${lat}&lon=${lon}&type=gemeente&rows=1&fl=gemeentenaam,afstand`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`PDOK ${res.status}`);
  const data = await res.json();
  const doc = data && data.response && data.response.docs && data.response.docs[0];
  if (!doc || typeof doc.gemeentenaam !== 'string') return null;
  // PDOK geeft altijd de dichtstbijzijnde gemeente, ook voor een punt in het buitenland.
  // Binnen een gemeente is de afstand 0; door het afronden kan een punt net over de grens vallen.
  if (Number(doc.afstand) > MAX_AFSTAND_M) return null;
  return doc.gemeentenaam;
}

const round2 = (x) => Math.round(Number(x) * 100) / 100;
const empty = () => ({ created: 0, started: 0, finished: 0, players: 0, minutes: 0, modes: { time: 0, catch: 0 }, months: {}, regions: {} });

function createStats({ file, region = true, lookup = pdokLookup, now = () => new Date() }) {
  let data = empty();
  try { data = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* nog geen statistieken */ }

  let timer = null;
  const write = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  };
  const save = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; try { write(); } catch (e) { console.error('stats opslaan mislukt', e.message); } }, 1000);
    if (timer.unref) timer.unref();
  };
  const bump = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };

  return {
    onCreate() { data.created++; save(); },

    // Niet blokkerend: geeft een promise terug (handig voor tests), maar de server wacht er niet op.
    onStart(g) {
      data.started++;
      data.players += Object.keys(g.players).length;
      bump(data.modes, g.settings.mode === 'catch' ? 'catch' : 'time');
      bump(data.months, now().toISOString().slice(0, 7));
      save();
      const c = g.settings.area && g.settings.area.center;
      if (!region || !c) { bump(data.regions, OFF); save(); return Promise.resolve(OFF); }
      return Promise.resolve()
        .then(() => lookup(round2(c.lat), round2(c.lng)))
        .then((name) => name || UNKNOWN, () => UNKNOWN)
        .then((name) => { bump(data.regions, String(name).slice(0, 80)); save(); return name; });
    },

    onFinish(g, gameMs) {
      if (!g.startedAt) return; // alleen spellen die echt gespeeld zijn
      data.finished++;
      data.minutes += Math.round(Math.max(0, gameMs) / 60000);
      save();
    },

    snapshot() {
      const months = Object.entries(data.months).sort(([a], [b]) => a.localeCompare(b)).slice(-12).map(([month, count]) => ({ month, count }));
      const regions = Object.entries(data.regions).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }));
      return {
        created: data.created, started: data.started, finished: data.finished,
        players: data.players, minutes: data.minutes,
        avgPlayers: data.started ? Math.round((data.players / data.started) * 10) / 10 : 0,
        avgMinutes: data.finished ? Math.round(data.minutes / data.finished) : 0,
        modes: { ...data.modes }, months, regions,
      };
    },

    setLookup(fn) { lookup = fn; },
    flush() { clearTimeout(timer); timer = null; write(); },
  };
}

module.exports = { createStats, pdokLookup, UNKNOWN, OFF };
