/* Ear: decides from microphone audio whether the notes the score expects are sounding.
   It does not try to transcribe everything. It looks at the spectrum for the partials of each
   expected note, and rejects the case where those partials really belong to a lower note. */
(function (G) {
  'use strict';
  const PA = G.PA = G.PA || {};

  const FLOOR = 0.0005;   // quietest partial worth trusting (1 = full scale)
  const TOL = 38;         // cents a partial may sit away from where it should be
  const TOP = 5200;       // highest frequency looked at, Hz
  const NONE = [];

  function Ear(sampleRate, size) {
    this.sr = sampleRate; this.N = size; this.binHz = sampleRate / size;
    this.win = new Float32Array(size);
    for (let i = 0; i < size; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1));
    this.re = new Float32Array(size); this.im = new Float32Array(size);
    this.mag = new Float32Array(size >> 1);
    const bits = Math.round(Math.log2(size));
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); this.rev[i] = r; }
    this.cos = new Float32Array(size >> 1); this.sin = new Float32Array(size >> 1);
    for (let i = 0; i < size >> 1; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / size); this.sin[i] = Math.sin(2 * Math.PI * i / size); }
    this.kmin = Math.max(2, Math.ceil(45 / this.binHz));
    this.kmax = Math.min((size >> 1) - 2, Math.floor(TOP / this.binHz));
    this.pick = new Float32Array(Math.ceil((this.kmax - this.kmin) / 4) + 2);
    this.peaks = []; this.amax = 0; this.noise = 0;
    this.tune = 0; this.tx = 0; this.ty = 0; this.tw = 0;   // how far the piano sits from A = 440, in cents
  }

  /* Take the latest `N` samples and find the spectral peaks. */
  Ear.prototype.analyze = function (x) {
    const N = this.N, re = this.re, im = this.im, rev = this.rev, win = this.win, cos = this.cos, sin = this.sin;
    this.x = x;
    for (let i = 0; i < N; i++) { re[rev[i]] = x[i] * win[i]; im[i] = 0; }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
    const mag = this.mag, norm = 4 / N, k0 = this.kmin, k1 = this.kmax;
    let amax = 0;
    for (let k = k0 - 1; k <= k1 + 1; k++) { const v = Math.hypot(re[k], im[k]) * norm; mag[k] = v; if (v > amax) amax = v; }
    let c = 0;
    for (let k = k0; k <= k1; k += 4) this.pick[c++] = mag[k];
    const sorted = this.pick.subarray(0, c).sort();
    this.noise = sorted[c >> 1];
    this.amax = amax;

    const thr = Math.max(FLOOR, 6 * this.noise, 0.02 * amax);
    const peaks = this.peaks = [];
    for (let k = k0; k <= k1; k++) {
      const v = mag[k];
      if (v < thr || v <= mag[k - 1] || v < mag[k + 1]) continue;
      const l = Math.log(mag[k - 1] + 1e-12), m = Math.log(v), r = Math.log(mag[k + 1] + 1e-12);
      const den = l - 2 * m + r, d = den < 0 ? 0.5 * (l - r) / den : 0;
      peaks.push({ f: (k + d) * this.binHz, a: Math.exp(m - 0.25 * (l - r) * d) });
    }

    // Tuning: strong partials all sit the same distance from the nearest semitone on a piano
    // that is flat or sharp as a whole. Average that distance on a circle and follow it slowly.
    if (amax > 6 * FLOOR) {
      this.tx *= 0.995; this.ty *= 0.995; this.tw *= 0.995;
      for (const p of peaks) {
        if (p.a < 0.3 * amax || p.f < 180 || p.f > 2200) continue;
        const cents = 1200 * Math.log2(p.f / 440), ang = (cents - 100 * Math.round(cents / 100)) * Math.PI / 50, w = p.a / amax;
        this.tx += w * Math.cos(ang); this.ty += w * Math.sin(ang); this.tw += w;
      }
      const r = Math.hypot(this.tx, this.ty);
      if (this.tw > 5 && r > 0.6 * this.tw) this.tune = Math.atan2(this.ty, this.tx) * 50 / Math.PI;
    }
  };

  Ear.prototype.freq = function (m) { return 440 * Math.pow(2, (m - 69) / 12 + this.tune / 1200); };

  /* Strongest peak between `lo` and `hi` cents around f, or null. */
  Ear.prototype.near = function (f, lo, hi) {
    const a = f * Math.pow(2, lo / 1200), b = f * Math.pow(2, hi / 1200), peaks = this.peaks;
    let best = null;
    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[i];
      if (p.f < a) continue;
      if (p.f > b) break;
      if (!best || p.a > best.a) best = p;
    }
    return best;
  };

  /* Piano strings are stiff, so upper partials run a little sharp: allow more room upward. */
  Ear.prototype.amp = function (f0, h) {
    if (f0 * h > TOP) return 0;
    const p = this.near(f0 * h, -TOL, TOL + Math.min(24, 6 * (h - 1)));
    return p ? p.a : 0;
  };

  /* How loud note m is right now (used to tell whether a struck note is still held).
     Two notes a semitone apart blur into one lump at the fundamental for a moment, so the
     second and third partials together count as well. */
  Ear.prototype.level = function (m) {
    const f0 = this.freq(m);
    if (f0 >= 165) return Math.max(this.amp(f0, 1), Math.min(this.amp(f0, 2), this.amp(f0, 3)));
    return Math.max(this.amp(f0, 1), this.amp(f0, 2), this.amp(f0, 3), this.amp(f0, 4));
  };

  Ear.prototype.explained = function (f, notes) {
    for (let i = 0; i < notes.length; i++) {
      const fe = this.freq(notes[i]), h = Math.round(f / fe);
      if (h < 1 || h > 12) continue;
      const c = 1200 * Math.log2(f / (h * fe));
      if (c >= -45 && c <= 45 + Math.min(24, 4 * (h - 1))) return true;
    }
    return false;
  };

  /* Is note m sounding as a played note?  `others` are notes we already expect to hear
     (the rest of the chord, notes still ringing); their partials are not held against m. */
  Ear.prototype.check = function (m, others, kTop) {
    const f0 = this.freq(m), thr = Math.max(FLOOR * 1.2, 0.04 * this.amax);
    const a1 = this.amp(f0, 1);
    let ok, level;
    if (f0 >= 165) {
      const a2 = this.amp(f0, 2), a3 = this.amp(f0, 3);
      ok = a1 >= thr || (a2 >= thr && a3 >= thr);
      level = Math.max(a1, Math.min(a2, a3));
    } else {
      // Low notes: small microphones barely pick up the fundamental, so lean on the overtones.
      const a2 = this.amp(f0, 2), a3 = this.amp(f0, 3), a4 = this.amp(f0, 4), a5 = this.amp(f0, 5);
      const n = (a1 >= thr) + (a2 >= thr) + (a3 >= thr) + (a4 >= thr) + (a5 >= thr);
      ok = (a1 >= thr || a3 >= thr || a5 >= thr) && n >= (a1 >= thr ? 2 : 3);
      level = Math.max(a1, a2, a3, a4);
    }
    if (!ok) return { ok: false, level, sub: false };

    // A note one or more octaves (or a twelfth...) lower also has a partial exactly here.
    // If its other partials are present and nothing we expect explains them, m is not what was played.
    others = others || NONE;
    for (let k = 2; k <= (kTop || 6); k++) {
      const g = f0 / k;
      if (g < 26) break;
      let extra = 0, slots = 0, root = false;
      for (let j = 1; j <= 2 * k + 1; j++) {
        if (j % k === 0) continue;
        const ft = g * j;
        if (ft > TOP) break;
        slots++;
        const p = this.near(ft, -TOL, TOL + Math.min(22, 4 * (j - 1)));
        if (!p || p.a < 0.2 * level || this.explained(p.f, others)) continue;
        extra++;
        if (j === 1) root = true;
      }
      if (slots && extra >= Math.min(2, slots) && (g < 110 || root)) return { ok: false, level, sub: true };
    }
    return { ok: true, level, sub: false };
  };

  /* When was this note last struck?  The spectrum above is slow (it looks at 170 ms of sound),
     so a key struck twice in a row shows up as one long note. This looks at the note's first
     few partials in 30 ms slices and returns the time (ms) of the latest sharp rise in any of
     them, or -Infinity. Upper partials die away fastest, so they jump the most on a new strike. */
  Ear.prototype.attack = function (m, now) {
    const x = this.x;
    if (!x) return -Infinity;
    const f0 = this.freq(m), h0 = Math.max(1, Math.ceil(165 / f0));
    const L = Math.round(this.sr * 0.03), hop = Math.round(this.sr * 0.01);
    const K = Math.min(14, Math.floor((this.N - L) / hop) + 1);
    if (!this.bw || this.bw.length !== L) {
      this.bw = new Float32Array(L);
      for (let i = 0; i < L; i++) this.bw[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (L - 1));
      this.env = [new Float32Array(K), new Float32Array(K), new Float32Array(K)];
    }
    const bw = this.bw;
    let bands = 0;
    for (let b = 0; b < 3; b++) {
      const f = f0 * (h0 + b);
      if (f > TOP) break;
      const env = this.env[b], coef = 2 * Math.cos(2 * Math.PI * f / this.sr);
      for (let k = 0; k < K; k++) {
        const start = this.N - (K - 1 - k) * hop - L;
        let s1 = 0, s2 = 0;
        for (let i = 0; i < L; i++) { const s0 = x[start + i] * bw[i] + coef * s1 - s2; s2 = s1; s1 = s0; }
        env[k] = Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coef * s1 * s2)) * 4 / L;
      }
      bands++;
    }
    const E = this.env;
    const up = k => {
      for (let b = 0; b < bands; b++) { const e = E[b]; if (e[k] >= 1.5 * FLOOR && e[k] >= 1.5 * Math.min(e[k - 2], e[k - 3], e[k - 4], e[k - 5])) return true; }
      return false;
    };
    for (let k = K - 1; k > 5; k--) {
      if (!up(k)) continue;
      while (k > 5 && up(k - 1)) k--;      // walk back to where the rise began
      if (k === 5) return -Infinity;       // it began before the slices we can see: too old to date
      return now - (K - 1 - k) * 10;
    }
    return -Infinity;
  };

  /* Best guess at what is sounding, with nothing expected. Only used to show the player what is heard. */
  Ear.prototype.heard = function (limit) {
    const out = [];
    if (this.amax < 4 * FLOOR) return out;
    for (let m = 21; m <= 108; m++) { const r = this.check(m, NONE, 8); if (r.ok) out.push({ m, level: r.level }); }
    out.sort((a, b) => b.level - a.level);
    return out.slice(0, limit || 4).map(o => o.m);
  };

  /* Follows the notes the player is about to play: when each was struck and whether it is still held. */
  function MicTracker(ear) { this.ear = ear; this.st = new Map(); }

  MicTracker.prototype.frame = function (now, interest, others) {
    const ear = this.ear;
    for (const m of interest) {
      let s = this.st.get(m);
      if (!s) { s = { hist: [], armed: true, ev: -Infinity, on: -Infinity, down: false, peak: 0, seen: -Infinity, up: 0, flat: 0, used: -Infinity }; this.st.set(m, s); }
      if (s.used === now) continue;
      s.used = now;
      const rest = [];
      for (const o of interest) if (o !== m) rest.push(o);
      for (const o of others) if (o !== m) rest.push(o);
      const res = ear.check(m, rest), lv = ear.level(m);

      let low = Infinity, prev = null;
      for (const h of s.hist) {
        const age = now - h.t;
        if (age >= 45 && age <= 260 && h.v < low) low = h.v;
        if (age >= 25) prev = h.v;
      }
      if (low === Infinity) low = 0;
      if (prev === null) prev = 0;
      s.hist.push({ t: now, v: lv });
      while (s.hist.length && now - s.hist[0].t > 300) s.hist.shift();

      const rising = lv > prev * 1.06 && lv > FLOOR;
      s.up = rising ? s.up + 1 : 0;
      s.flat = rising ? 0 : s.flat + 1;
      if (!s.armed && s.flat >= 3) s.armed = true;

      // Evidence of a new strike: the note grew out of (near) silence, or its band was just hit.
      if (s.armed && s.up >= 2 && lv >= 1.6 * low) s.ev = now;
      const at = ear.attack(m, now);
      if (at > s.on + 20 && now - at <= 220) s.ev = now;

      if (res.ok && now - s.ev <= 120) { s.on = now; s.ev = -Infinity; s.armed = false; s.peak = lv; s.down = true; s.seen = now; }
      if (!s.down && res.ok && s.on > -Infinity) { s.down = true; s.peak = lv; s.seen = now; }   // it is sounding again
      if (s.down) {
        if (lv > s.peak) s.peak = lv;
        if (lv >= Math.max(FLOOR, 0.03 * s.peak)) s.seen = now;
        if (now - s.seen > 180) s.down = false;
      }
    }
    if (this.st.size > 40) this.st.forEach((s, m) => { if (now - s.used > 4000) this.st.delete(m); });
  };
  MicTracker.prototype.isDown = function (m) { const s = this.st.get(m); return !!(s && s.down); };
  MicTracker.prototype.onTime = function (m) { const s = this.st.get(m); return s ? s.on : -Infinity; };

  PA.Ear = Ear;
  PA.MicTracker = MicTracker;
})(typeof window !== 'undefined' ? window : globalThis);
