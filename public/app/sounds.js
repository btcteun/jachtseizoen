/* Jachtseizoen - geluiden. Alles wordt live gemaakt met de Web Audio API:
   geen geluidsbestanden, dus niets te downloaden en geen licenties.
   Telefoons laten pas geluid toe na een tik op het scherm; daarom wordt het
   geluid "ontgrendeld" bij de eerste tik. Let op: op een iPhone met de
   stil-schakelaar aan hoor je niets. */
'use strict';

const Sound = {
  ctx: null,
  get enabled() { return localStorage.getItem('js-sound') !== 'off'; },
  set enabled(on) { localStorage.setItem('js-sound', on ? 'on' : 'off'); },

  // Maakt de AudioContext aan (mag pas na een tik) en zet hem aan.
  unlock() {
    try {
      if (!Sound.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        Sound.ctx = new AC();
      }
      if (Sound.ctx.state !== 'running') Sound.ctx.resume().catch(() => {});
      // Een heel kort stil geluidje: nodig voor oudere iPhones.
      const b = Sound.ctx.createBuffer(1, 1, 22050);
      const src = Sound.ctx.createBufferSource();
      src.buffer = b; src.connect(Sound.ctx.destination); src.start(0);
    } catch {}
  },

  // Eén toon. f = frequentie (Hz) of [van, naar] voor een glijtoon.
  tone(t, dur, f, { type = 'square', vol = 0.25, vibrato = 0, filter = 0 } = {}) {
    const c = Sound.ctx;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    const [f1, f2] = Array.isArray(f) ? f : [f, f];
    o.frequency.setValueAtTime(f1, t);
    if (f2 !== f1) o.frequency.linearRampToValueAtTime(f2, t + dur);
    if (vibrato) {
      const lfo = c.createOscillator(); const lg = c.createGain();
      lfo.frequency.value = 6; lg.gain.value = vibrato;
      lfo.connect(lg).connect(o.frequency);
      lfo.start(t); lfo.stop(t + dur);
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
    g.gain.setValueAtTime(vol, t + Math.max(0.03, dur - 0.08));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let out = o.connect(g);
    if (filter) { const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = filter; out = out.connect(lp); }
    out.connect(c.destination);
    o.start(t); o.stop(t + dur + 0.02);
  },

  play(name) {
    if (!Sound.enabled || !Sound.ctx) return;
    if (Sound.ctx.state !== 'running') Sound.ctx.resume().catch(() => {});
    const fn = Sound.sounds[name];
    if (fn) try { fn(Sound.ctx.currentTime + 0.05); } catch {}
  },

  sounds: {
    // Sirene (hoog-laag) als je buiten het zoekgebied komt.
    gebied(t) {
      for (let i = 0; i < 4; i++) {
        Sound.tone(t + i * 0.5, 0.25, 960, { type: 'square', vol: 0.2 });
        Sound.tone(t + i * 0.5 + 0.25, 0.25, 700, { type: 'square', vol: 0.2 });
      }
    },
    // whop whop whop whooooooonp (gepakt, of verloren).
    verloren(t) {
      const o = { type: 'sawtooth', vol: 0.3, filter: 1400 };
      Sound.tone(t, 0.38, [311, 300], o);
      Sound.tone(t + 0.45, 0.38, [294, 283], o);
      Sound.tone(t + 0.9, 0.38, [277, 266], o);
      Sound.tone(t + 1.35, 1.6, [262, 220], { ...o, vibrato: 7 });
    },
    // Vrolijk deuntje voor de winnaars.
    gewonnen(t) {
      const notes = [[523, 0.12], [659, 0.12], [784, 0.12], [1047, 0.24], [784, 0.12], [1047, 0.6]];
      let at = t;
      for (const [f, d] of notes) {
        Sound.tone(at, d, f, { type: 'triangle', vol: 0.35 });
        Sound.tone(at, d, f / 2, { type: 'square', vol: 0.08 });
        at += d + 0.03;
      }
    },
    // Alarm: er is zojuist een locatie gedeeld.
    locatie(t) {
      for (let i = 0; i < 3; i++) Sound.tone(t + i * 0.22, 0.15, [1250, 1500], { type: 'square', vol: 0.2 });
    },
  },
};

['pointerdown', 'touchend', 'keydown'].forEach((ev) => document.addEventListener(ev, Sound.unlock, { capture: true, passive: true }));
// Na terugkomen in de app staat het geluid soms weer uit.
document.addEventListener('visibilitychange', () => { if (!document.hidden && Sound.ctx) Sound.ctx.resume().catch(() => {}); });
