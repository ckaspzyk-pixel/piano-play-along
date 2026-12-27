/* Ear: decides from microphone audio whether the notes the score expects have been struck.
   It does not try to transcribe everything. It looks at the spectrum for the partials of each
   expected note, and asks four things before it believes a key was pressed:
     1. Does the sound stand clear of the room?  (the steady noise in every band is learned)
     2. Did it start suddenly, like a hammer on a string?
     3. Is what just started mostly the expected notes, and not a voice or a bang with other pitches in it?
     4. Do the partials sit where this piano's partials sit, at the strength they should have?
   A calibrated piano (see Calibrator) makes 4 much stricter. */
(function (G) {
  'use strict';
  const PA = G.PA = G.PA || {};

  const FLOOR = 0.0005;   // quietest partial worth trusting (1 = full scale)
  const TOP = 5200;       // highest frequency looked at, Hz
  const H = 8;            // partials compared with a calibrated piano
  const CLEAR = 7;        // a partial must be this many times louder than the learned room noise
  const NONE = [];
  const dB = x => 20 * Math.log10(x + 1e-9), cents = (a, b) => 1200 * Math.log2(a / b);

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
    this.peaks = []; this.amax = 0;
    this.tune = 0; this.tx = 0; this.ty = 0; this.tw = 0;   // how far the piano sits from A = 440, in cents
    this.room = new Float32Array(size >> 1); this.age = 0; this.last = null;   // steady noise in each band
    this.past = []; this.ringing = NONE;
    this.piano = null; this.table = null;
    this.touch = 0; this.heardN = 0;       // how hard the player plays: dB beside the calibration, or plain dB without one
  }

  /* Use a calibrated piano (what Calibrator.result gives), or null for any piano. */
  Ear.prototype.setPiano = function (p) {
    this.piano = p && p.notes && p.notes.length ? p : null;
    this.table = null; this.touch = 0; this.heardN = 0;
    if (!this.piano) return;
    const ns = this.piano.notes, mix = (a, b, t) => a + (b - a) * t;
    this.table = [];
    for (let m = 21; m <= 108; m++) {      // between two calibrated keys, blend them; beyond the last one, use it
      let i = 0;
      while (i < ns.length - 1 && ns[i + 1].m < m) i++;
      const a = ns[i], b = ns[Math.min(ns.length - 1, i + 1)], t = b.m === a.m ? 0 : Math.max(0, Math.min(1, (m - a.m) / (b.m - a.m)));
      this.table[m] = {
        c: mix(a.c, b.c, t), B: Math.exp(mix(Math.log(a.B), Math.log(b.B), t)), lv: mix(a.lv, b.lv, t),
        p: a.p.map((v, h) => mix(v, b.p[h], t))
      };
    }
  };

  /* Take the latest `N` samples: learn the room, find the spectral peaks. */
  Ear.prototype.analyze = function (x, now) {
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
    // Keep the last spectra, so a new sound can be compared with what was there before it.
    const k0 = this.kmin, k1 = this.kmax, norm = 4 / N;
    if (now === undefined) now = this.last === null ? 0 : this.last + 16;
    const first = this.last === null, dt = first ? 0 : Math.max(0, Math.min(0.1, (now - this.last) / 1000));
    if (!first) {
      const old = this.past.length > 24 || (this.past.length && now - this.past[0].t > 400) ? this.past.shift().mag : new Float32Array(N >> 1);
      this.past.push({ t: this.last, mag: this.mag }); this.mag = old;
    }
    this.last = now;
    const mag = this.mag, room = this.room;
    let amax = 0;
    for (let k = k0 - 1; k <= k1 + 1; k++) { const v = Math.hypot(re[k], im[k]) * norm; mag[k] = v; if (v > amax) amax = v; }
    this.amax = amax;

    // The room: in each band, a level that drops quickly and climbs slowly, so it settles on the steady
    // part (a fan, a fridge, traffic) and is not pulled up by notes. Quick for the first moments.
    // Bands where a played note is still ringing do not climb at all.
    this.age += dt;
    const fast = this.age < 0.6, up = Math.pow(10, (fast ? 80 : 6) * dt / 20), down = Math.pow(10, -(fast ? 200 : 40) * dt / 20);
    for (const m of this.ringing) for (let h = 1; h <= 12; h++) {
      const k = Math.round(this.partial(m, h) / this.binHz);
      if (k > k1) break;
      for (let j = Math.max(k0, k - 2); j <= k + 2; j++) if (mag[j] > room[j]) mag[j] = -mag[j];     // marked: do not climb
    }
    for (let k = k0 - 1; k <= k1 + 1; k++) {
      const v = mag[k];
      if (v < 0) { mag[k] = -v; continue; }
      room[k] = first ? v : v > room[k] ? Math.min(v, Math.max(1e-7, room[k]) * up) : Math.max(v, room[k] * down);
    }

    const least = Math.max(FLOOR, 0.02 * amax), peaks = this.peaks = [];
    for (let k = k0; k <= k1; k++) {
      const v = mag[k];
      if (v < least || v <= mag[k - 1] || v < mag[k + 1] || v < CLEAR * (room[k - 1] + room[k] + room[k + 1]) / 3) continue;
      const l = Math.log(mag[k - 1] + 1e-12), m = Math.log(v), r = Math.log(mag[k + 1] + 1e-12);
      const den = l - 2 * m + r, d = den < 0 ? 0.5 * (l - r) / den : 0;
      peaks.push({ f: (k + d) * this.binHz, a: Math.exp(m - 0.25 * (l - r) * d), k });
    }

    // Tuning, when no piano is calibrated: strong partials all sit the same distance from the nearest
    // semitone on a piano that is flat or sharp as a whole. Average that distance on a circle and follow it slowly.
    if (!this.piano && amax > 6 * FLOOR) {
      this.tx *= 0.995; this.ty *= 0.995; this.tw *= 0.995;
      for (const p of peaks) {
        if (p.a < 0.3 * amax || p.f < 180 || p.f > 2200) continue;
        const c = cents(p.f, 440), ang = (c - 100 * Math.round(c / 100)) * Math.PI / 50, w = p.a / amax;
        this.tx += w * Math.cos(ang); this.ty += w * Math.sin(ang); this.tw += w;
      }
      const r = Math.hypot(this.tx, this.ty);
      if (this.tw > 5 && r > 0.6 * this.tw) this.tune = Math.atan2(this.ty, this.tx) * 50 / Math.PI;
    }
  };

  Ear.prototype.freq = function (m) { return 440 * Math.pow(2, (m - 69) / 12 + (this.table && this.table[m] ? this.table[m].c : this.tune) / 1200); };

  /* Where partial h of note m sits. Piano strings are stiff, so upper partials run a little sharp. */
  const stiff = m => 1.1e-4 * Math.exp((m > 48 ? 0.0876 : 0.035) * (m - 48));     // a typical piano
  Ear.prototype.partial = function (m, h) {
    const B = this.table && this.table[m] ? this.table[m].B : stiff(m);
    return this.freq(m) * h * Math.sqrt((1 + B * h * h) / (1 + B));
  };
  /* How far off (cents) a partial at f may be: tight on a calibrated piano; low down, the spectrum itself is coarse. */
  Ear.prototype.slack = function (f, h) {
    return (this.table ? 13 + 1.2 * h : 27 + 2.5 * h) + 1200 * Math.log2(1 + 0.1 * this.binHz / f);
  };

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
  Ear.prototype.peak = function (m, h) {
    const f = this.partial(m, h);
    if (f > TOP) return null;
    const s = this.slack(f, h);
    return this.near(f, -s, s);
  };
  Ear.prototype.amp = function (m, h) { const p = this.peak(m, h); return p ? p.a : 0; };

  /* How loud note m is right now, read straight from its bands (used to tell whether a struck note is
     still held, where a louder neighbour must not hide it). */
  Ear.prototype.level = function (m) {
    const n = this.freq(m) < 165 ? 5 : 3;
    let best = 0;
    for (let h = 1; h <= n; h++) {
      const k = Math.round(this.partial(m, h) / this.binHz);
      if (k > this.kmax || k < this.kmin) continue;
      const v = Math.max(this.mag[k - 1], this.mag[k], this.mag[k + 1]);
      if (v > 3 * this.room[k] && v > best) best = v;
    }
    return best;
  };

  Ear.prototype.explained = function (f, notes) {
    for (let i = 0; i < notes.length; i++) {
      const f1 = this.freq(notes[i]);
      for (let h = Math.max(1, Math.round(f / f1) - 1), e = h + 2; h <= e && h <= 16; h++) {
        const c = cents(f, this.partial(notes[i], h));
        if (Math.abs(c) <= this.slack(f, Math.min(h, H)) + 4) return true;
      }
    }
    return false;
  };

  /* What has started sounding since a moment ago?
     share: how much of all the new sound belongs to `notes`, 0 to 1.
     fresh: how much of note m itself is new, 0 to 1. A note that is only shimmering or still ringing scores low.
     size:  how big the new part of m is beside everything that is sounding.
     below: the new sound nobody expected sits where the octave below m has its partials: that key was played instead. */
  Ear.prototype.news = function (m, notes, since) {
    let was = null;
    for (const s of this.past) if (s.t <= since) was = s.mag;
    if (!was && this.past.length) was = this.past[0].mag;
    const one = [m], octave = [m - 12];
    let low = 0, own = 0, all = 0, mine = 0, sum = 0;
    for (const p of this.peaks) {
      const before = was ? Math.max(was[p.k - 1], was[p.k], was[p.k + 1]) : 0, d = Math.max(0, p.a - before), is = this.explained(p.f, one);
      if (is) { mine += d * d; sum += p.a * p.a; }
      if (d < 0.2 * p.a) continue;
      all += d * d;
      if (is || this.explained(p.f, notes)) own += d * d;
      else if (this.explained(p.f, octave)) low += d * d;
    }
    return { below: low > 0.06 * all && low > 0.65 * (all - own), share: all ? own / all : 0, fresh: sum ? Math.sqrt(mine / sum) : 0, size: Math.sqrt(mine) / (this.amax + 1e-9) };
  };

  /* Does note m sound like a played note right now?  `others` are notes we already expect to hear
     (the rest of the chord, notes still ringing); their partials are not held against m. */
  Ear.prototype.check = function (m, others, kTop) {
    const f0 = this.freq(m), t = this.table && this.table[m], amps = [];
    others = others || NONE;
    let level = 0, top = 0;
    for (let h = 1; h <= H; h++) { const a = this.amp(m, h); amps.push(a); if (h <= (f0 < 165 ? 6 : 4) && a > level) { level = a; top = h; } }
    const no = why => ({ ok: false, level, why });
    if (!level || level < Math.max(FLOOR * 1.2, 0.03 * this.amax)) return no('faint');

    // Only every second partial: that is the key an octave up.
    if (!amps[0] && !amps[2] && !amps[4]) return no('upper');
    if (t) {
      // Far quieter than this piano ever is: something else, or a sound from another room.
      if (dB(level) < t.lv + this.touch - 24) return no('quiet');
      // Every partial that ought to be loud enough to hear should be there.
      let want = 0, got = 0;
      const lift = dB(level) - Math.max.apply(null, t.p.slice(0, f0 < 165 ? 6 : 4));
      for (let h = 1; h <= 6; h++) {
        const f = this.partial(m, h);
        if (f > TOP) break;
        const k = Math.round(f / this.binHz), need = dB(Math.max(FLOOR, 0.02 * this.amax, CLEAR * this.room[k])), w = t.p[h - 1] + lift - need;
        if (w < 8) continue;
        want += Math.min(w, 24); if (amps[h - 1]) got += Math.min(w, 24);
      }
      if (want && got < 0.6 * want) return no('partials');
    } else if (this.heardN >= 3 && dB(level) < this.touch - 28) return no('quiet');
    else if (f0 >= 165) {
      const loud = level > 14 * Math.max(FLOOR, 0.02 * this.amax);
      if (!amps[0] && !(amps[1] && amps[2])) return no('partials');
      if (f0 < 700 && loud && !amps[1] && !amps[2]) return no('partials');
    } else {
      // Low notes: small microphones barely pick up the fundamental, so lean on the overtones.
      let n = 0;
      for (let h = 0; h < 6; h++) if (amps[h] >= 0.04 * level) n++;
      if (n < 3) return no('partials');
    }

    // A note one or more octaves (or a twelfth...) lower also has a partial exactly here.
    // If its other partials are present and nothing we expect explains them, m is not what was played.
    for (let k = 2; k <= (kTop || 6); k++) {
      const g = f0 / k;
      if (g < 26) break;
      let extra = 0, slots = 0, root = false;
      for (let j = 1; j <= 2 * k + 1; j++) {
        if (j % k === 0) continue;
        const ft = g * j;
        if (ft > TOP) break;
        slots++;
        const p = this.near(ft, -38, 38 + Math.min(22, 4 * (j - 1)));
        if (!p || p.a < 0.2 * level || this.explained(p.f, others)) continue;
        extra++;
        if (j === 1) root = true;
      }
      if (slots && extra >= Math.min(2, slots) && (g < 110 || root)) return no('lower');
    }
    return { ok: true, level, top };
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
      const f = this.partial(m, h0 + b);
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
      // How many partials jump together here? A hammer moves them all at once; the shimmer of a ringing note, one.
      this.jumps = 0;
      for (let b = 0; b < bands; b++) {
        const e = E[b], base = Math.min(e[k - 1], e[k - 2], e[k - 3], e[k - 4]), top = Math.max(e[k], e[Math.min(K - 1, k + 1)], e[Math.min(K - 1, k + 2)], e[Math.min(K - 1, k + 3)]);
        if (top >= 1.5 * FLOOR && top >= 1.4 * base) this.jumps++;
      }
      return now - (K - 1 - k) * 10;
    }
    return -Infinity;
  };

  /* A strike was accepted at this level: follow how hard the player plays, so the quiet limit moves with them. */
  Ear.prototype.learnTouch = function (m, level) {
    const t = this.table && this.table[m], x = dB(level) - (t ? t.lv : 0);
    this.touch = this.heardN++ || t ? this.touch + 0.15 * (x - this.touch) : x;
    if (t) this.touch = Math.max(-18, Math.min(18, this.touch));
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
  function MicTracker(ear) { this.ear = ear; this.st = new Map(); this.trace = null; }

  const SURE = 3;          // frames in a row that must agree before a strike counts
  MicTracker.prototype.frame = function (now, interest, others) {
    const ear = this.ear, ringing = [];
    for (const m of interest) {
      let s = this.st.get(m);
      if (!s) { s = { hit: -Infinity, cand: -Infinity, sure: 0, jumps: 0, f: 0, on: -Infinity, down: false, peak: 0, seen: -Infinity, used: -Infinity }; this.st.set(m, s); }
      if (s.used === now) continue;
      s.used = now;
      const rest = [];
      for (const o of interest) if (o !== m) rest.push(o);
      for (const o of others) if (o !== m) rest.push(o);
      const lv = ear.level(m);

      // A sudden start opens a short time in which the strike must prove itself.
      const at = lv > FLOOR ? ear.attack(m, now) : -Infinity;
      if (at > s.hit + 100 && at > s.cand + 110) { s.cand = at; s.sure = 0; s.jumps = 0; }
      if (at > -Infinity && Math.abs(at - s.cand) <= 40) s.jumps = Math.max(s.jumps, ear.jumps);
      if (now - s.cand <= 260) {
        const res = ear.check(m, rest), nw = res.ok ? ear.news(m, interest, s.cand - 25) : null;
        const pk = nw ? ear.peak(m, res.top) : null, still = pk && s.top === res.top && Math.abs(cents(pk.f, s.f)) < 9;
        if (this.trace) this.trace({ m, now, at: s.cand, res, nw, jumps: s.jumps, share: nw ? nw.share : 0, still });
        if (pk) { s.f = pk.f; s.top = res.top; }
        s.sure = nw && !nw.below && nw.share >= 0.55 && nw.size >= 0.12 && (nw.fresh >= 0.4 || (nw.fresh >= 0.15 && s.jumps >= 2)) ? (still || !s.sure ? s.sure + 1 : 1) : 0;
        if (s.sure >= SURE) {
          s.on = now; s.hit = s.cand; s.cand = -Infinity; s.sure = 0; s.peak = lv; s.down = true; s.seen = now;
          ear.learnTouch(m, res.level);
        }
      }
      if (s.down) {
        if (lv > s.peak) s.peak = lv;
        if (lv >= Math.max(FLOOR, 0.03 * s.peak)) s.seen = now;
        if (now - s.seen > 180) s.down = false;
        else ringing.push(m);
      }
    }
    this.st.forEach((s, m) => { if (now - s.on < 3000 && !ringing.includes(m)) ringing.push(m); });
    ear.ringing = ringing;
    if (this.st.size > 40) this.st.forEach((s, m) => { if (now - s.used > 4000) this.st.delete(m); });
  };
  MicTracker.prototype.isDown = function (m) { const s = this.st.get(m); return !!(s && s.down); };
  MicTracker.prototype.onTime = function (m) { const s = this.st.get(m); return s ? s.on : -Infinity; };

  /* Getting to know one piano. Listens to the quiet room, then to a few keys one at a time, and keeps for
     each key: its exact pitch, how stiff its strings are, how strong each partial is and how loud it comes in.
     Call frame() after every ear.analyze(). `want()` is the key to play now, `note` says what went wrong. */
  const KEYS = [60, 48, 72, 36, 84, 55, 67, 43, 79];     // middle C first, to find your place; the order does not change the result
  const ROOM = 3000, FROM = 190, TO = 750;               // ms: quiet time, and the part of each note that is measured
  function Calibrator(ear, keys) {
    this.ear = ear; this.keys = keys || KEYS; this.i = 0; this.got = []; this.t0 = null; this.phase = 'room';
    this.hist = []; this.roomPeak = 0; this.hit = null; this.frames = []; this.note = null; this.done = false;
  }
  Calibrator.prototype.want = function () { return this.phase === 'key' ? this.keys[this.i] : null; };
  Calibrator.prototype.progress = function (now) {
    if (this.phase === 'room') return this.t0 === null ? 0 : Math.min(1, (now - this.t0) / ROOM);
    return this.hit === null ? 0 : Math.min(1, (now - this.hit) / TO);
  };
  Calibrator.prototype.next = function () {
    this.hit = null; this.frames = [];
    if (++this.i >= this.keys.length) { this.phase = 'done'; this.done = true; }
  };
  Calibrator.prototype.skip = function () { if (this.phase === 'key') { this.note = null; this.next(); } };
  Calibrator.prototype.enough = function () { return this.got.length >= 4; };
  Calibrator.prototype.result = function () {
    return this.enough() ? { notes: this.got.slice().sort((a, b) => a.m - b.m), room: Math.round(dB(this.roomPeak)) } : null;
  };

  Calibrator.prototype.frame = function (now) {
    const ear = this.ear, a = ear.amax;
    if (this.t0 === null) this.t0 = now;
    if (this.phase === 'room') {
      if (now - this.t0 > 400) this.roomPeak = Math.max(this.roomPeak * 0.995, a);
      if (now - this.t0 >= ROOM) this.phase = 'key';
      return;
    }
    if (this.phase !== 'key') return;
    if (this.hit === null) {
      let was = null;                       // the level a moment ago: without one, a key still dying away looks like a new one
      for (const h of this.hist) if (now - h.t >= 90) was = h.a;
      this.hist.push({ t: now, a });
      while (this.hist.length && now - this.hist[0].t > 160) this.hist.shift();
      if (was !== null && a > Math.max(6 * FLOOR, 2.5 * was, 2 * this.roomPeak)) { this.hit = now - 30; this.hist = []; this.frames = []; }
      return;
    }
    if (now - this.hit >= FROM && now - this.hit <= TO) this.frames.push(ear.peaks);
    if (now - this.hit < TO) return;
    const m = this.keys[this.i], r = measure(ear, m, this.frames);
    if (r.ok) { this.got.push(r.key); this.note = { ok: true, m }; this.next(); return; }
    const h = ear.heard(1)[0];
    this.note = { ok: false, m, why: r.why, heard: r.why === 'other' && h !== undefined && h !== m ? h : null };
    this.hit = null; this.frames = []; this.hist = [];
  };

  const mid = v => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

  /* Fit one key to what was heard while it rang. */
  function measure(ear, m, frames) {
    const f0 = 440 * Math.pow(2, (m - 69) / 12), B0 = stiff(m), low = f0 < 165 ? 6 : 4, fs = [], as = [];
    for (let h = 1; h <= 10; h++) {
      const f = [], a = [], at = f0 * h * Math.sqrt((1 + B0 * h * h) / (1 + B0));
      if (at < TOP) for (const peaks of frames) {
        let best = null;
        for (const p of peaks) if (Math.abs(cents(p.f, at)) < 55 && (!best || p.a > best.a)) best = p;
        if (best) { f.push(best.f); a.push(best.a); }
      }
      const seen = f.length >= 0.6 * frames.length && f.length > 5;
      fs.push(seen ? mid(f) : 0); as.push(seen ? mid(a) : 0);
    }
    const loud = Math.max.apply(null, as.slice(0, low));
    if (!(loud > 0)) return { ok: false, why: frames.some(p => p.length) ? 'other' : 'faint' };

    // (f/h)^2 = F^2 (1 + B h^2): a straight line in h^2, fitted with the louder partials counting more.
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    fs.forEach((f, i) => {
      if (!f || as[i] < 0.01 * loud) return;
      const h = i + 1, x = h * h, y = Math.pow(f / h / f0, 2), w = Math.sqrt(as[i] / loud) * h;
      sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y; n++;
    });
    let B = B0, F2 = sy / sw / (1 + B0 * sx / sw);
    if (n >= 4) {
      const slope = (sw * sxy - sx * sy) / (sw * sxx - sx * sx), at0 = (sy - slope * sx) / sw, b = slope / at0;
      if (b > B0 / 5 && b < B0 * 5) { B = b; F2 = at0; }
    }
    const c = 600 * Math.log2(F2 * (1 + B));

    // It must be this key and nothing else: its partials hold nearly all the sound, and not only every
    // second one (that would be the key an octave up).
    let own = 0, all = 0;
    const where = h => f0 * Math.pow(2, c / 1200) * h * Math.sqrt((1 + B * h * h) / (1 + B));
    for (const peaks of frames) for (const p of peaks) {
      const e = p.a * p.a, h = Math.max(1, Math.round(p.f / where(1)));
      all += e;
      for (let j = Math.max(1, h - 1); j <= h + 1; j++) if (Math.abs(cents(p.f, where(j))) < 25) { own += e; break; }
    }
    const odd = Math.max(as[0], as[2], f0 < 165 ? as[4] : 0);
    if (own < 0.8 * all || odd < 0.04 * loud) return { ok: false, why: 'other' };
    return { ok: true, key: { m, c: +c.toFixed(1), B: +B.toPrecision(3), lv: +dB(loud).toFixed(1), p: as.slice(0, H).map(a => Math.round(a ? dB(a) : dB(loud) - 60)) } };
  }

  PA.Ear = Ear;
  PA.MicTracker = MicTracker;
  PA.Calibrator = Calibrator;
})(typeof window !== 'undefined' ? window : globalThis);
