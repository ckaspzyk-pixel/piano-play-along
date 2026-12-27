/* The page: drawing, keys, microphone, loading music. The rules live in PA.Engine, the hearing in PA.Ear. */
(function () {
  'use strict';
  const PA = window.PA, $ = id => document.getElementById(id);
  const main = $('main'), cv = $('stage'), g = cv.getContext('2d');
  const FELT = 6;
  const C = {}, F = { narrow: 'sans-serif' };
  const set = { hands: 'both', hold: true, names: true };
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  let song = null, eng = null, saved = [], demoId = 'ode';
  let W = 320, H = 400, dpr = 1, kbH = 120, rollH = 274, ww = 20, bw = 12, bh = 74, ppb = 60;
  let lo = 48, hi = 83, whites = [];
  const wIndex = new Map();
  const touch = new Map(), midi = new Map(), pointers = new Map();   // key -> when it went down
  const recent = [];                                                 // notes struck in the last few seconds
  let mic = null, heard = [], frameNo = 0, drag = null, lastT = performance.now(), endShown = false, started = false;

  /* Every way of pressing a key feeds the same two questions the engine asks. */
  const input = {
    guard: 0,
    isDown: m => touch.has(m) || midi.has(m) || !!(mic && mic.tr.isDown(m)),
    onTime: m => Math.max(touch.has(m) ? touch.get(m) : -Infinity, midi.has(m) ? midi.get(m) : -Infinity, mic ? mic.tr.onTime(m) : -Infinity)
  };

  /* ---------- layout ---------- */

  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    for (const k of ['paper', 'panel', 'rule', 'ink', 'muted', 'rh', 'lh', 'felt', 'ivory', 'ebony']) C[k] = cs.getPropertyValue('--' + k).trim();
    F.narrow = cs.getPropertyValue('--narrow').trim() || 'sans-serif';
  }

  function keyRange() {
    let mn = 127, mx = 0;
    for (const n of song.notes) { if (n.m < mn) mn = n.m; if (n.m > mx) mx = n.m; }
    // From the C below the lowest note to the white key at the top note: no spare keys, so each key stays as wide as it can on a phone.
    lo = Math.floor(mn / 12) * 12; hi = mx;
    while (PA.isBlack(hi)) hi++;
    while (hi - lo + 1 < 24) { if (lo >= 60) lo -= 12; else hi += 12; }
    lo = Math.max(21, lo); hi = Math.min(108, hi);
    whites = []; wIndex.clear();
    for (let m = lo; m <= hi; m++) if (!PA.isBlack(m)) { wIndex.set(m, whites.length); whites.push(m); }
  }

  const SHIFT = { 1: -0.08, 3: 0.08, 6: -0.1, 8: 0, 10: 0.1 };   // black keys do not sit dead centre on a real keyboard
  function keyRect(m) {
    if (m < lo || m > hi) return null;
    if (!PA.isBlack(m)) return { x: wIndex.get(m) * ww, w: ww, black: false };
    return { x: (wIndex.get(m - 1) + 1) * ww - bw / 2 + SHIFT[m % 12] * ww, w: bw, black: true };
  }

  function measure() {
    const r = main.getBoundingClientRect();
    W = Math.max(240, Math.round(r.width)); H = Math.max(260, Math.round(r.height));
    dpr = Math.min(2.5, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    kbH = Math.round(Math.max(92, Math.min(210, H * 0.27)));
    rollH = H - kbH - FELT;
    main.style.setProperty('--kb', (kbH + FELT) + 'px');
    if (!song) return;
    ww = W / whites.length; bw = Math.max(5, ww * 0.58); bh = Math.round(kbH * 0.62);
    // Tall enough that the shortest notes are still a visible bar.
    const d = song.notes.map(n => n.d).sort((a, b) => a - b), short = d[Math.floor(d.length * 0.1)] || 1;
    ppb = Math.max(rollH / 8, Math.min(rollH / 2.5, 20 / short));
  }

  /* ---------- drawing ---------- */

  function box(x, y, w, h, r) { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); }

  function badge(x, y, r, st, m) {
    g.fillStyle = st.h ? C.lh : C.rh;
    g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill();
    const name = PA.pitchName(m, st.sp);
    g.fillStyle = C.paper;
    g.font = '600 ' + Math.round(r * (name.length > 1 ? 1.02 : 1.3)) + 'px ' + F.narrow;
    g.fillText(name, x, y + 0.5);
  }

  function draw(now) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pos = eng.pos, top = pos + rollH / ppb, yOf = b => rollH - (b - pos) * ppb;
    const tg = play ? soundingNow() : eng.targets(), heldIx = !play && eng.held >= 0 ? eng.steps[eng.held].ix : null;

    g.fillStyle = C.paper; g.fillRect(0, 0, W, rollH);
    g.fillStyle = C.rule;
    for (const m of whites) if (m % 12 === 0 && m > lo) g.fillRect(Math.round(wIndex.get(m) * ww), 0, 1, rollH);

    g.font = '500 11px ' + F.narrow; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    const bars = song.bars;
    for (let i = 0; i < bars.length; i++) {
      if (bars[i] < pos - 0.001) continue;
      if (bars[i] > top) break;
      const y = Math.round(yOf(bars[i]));
      g.fillStyle = C.rule; g.fillRect(0, y - 1, W, 1);
      g.fillStyle = C.muted; g.fillText(String(i + 1), 6, y - 6);
    }

    // The notes. Anything below the felt has been played.
    g.save(); g.beginPath(); g.rect(0, 0, W, rollH); g.clip();
    g.textAlign = 'center';
    const notes = song.notes;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.s > top) break;
      if (n.s + n.d < pos) continue;
      const k = keyRect(n.m);
      const w = k.black ? k.w : Math.max(6, k.w * 0.72), x = k.x + (k.w - w) / 2;
      const y0 = yOf(n.s) - 1, h = Math.max(3, n.d * ppb - 2), want = eng.req[i];
      g.globalAlpha = want ? 1 : 0.24;
      g.fillStyle = n.h ? C.lh : C.rh;
      box(x, y0 - h, w, h, Math.min(5, w / 3)); g.fill();
      if (heldIx ? heldIx.includes(i) : play && n.s <= pos + 1e-6 && n.s + n.d > pos) { g.globalAlpha = 0.3; g.fillStyle = '#fff'; g.fill(); }
      if (set.names && want && h >= 18 && w >= 9) {
        const name = PA.pitchName(n.m, n.sp);
        g.globalAlpha = 1; g.fillStyle = C.paper;
        g.font = '600 ' + Math.max(9, Math.min(13, Math.round(w * (name.length > 1 ? 0.66 : 0.82)))) + 'px ' + F.narrow;
        g.fillText(name, x + w / 2, y0 - 5);
      }
    }
    g.restore(); g.globalAlpha = 1;

    g.fillStyle = C.rh; g.fillRect(0, 0, W * Math.min(1, pos / song.end), 2);

    // Felt, then the keyboard.
    const ky = rollH + FELT;
    g.fillStyle = C.felt; g.fillRect(0, rollH, W, FELT);
    g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(0, ky - 1, W, 1);

    const pulse = still.matches ? 1 : 0.5 + 0.5 * Math.sin(now / 1000 * 6.2832 * 1.15);
    const glow = st => st.kind === 'hold' ? 0.92 : st.kind === 'soon' ? 0.3 : st.kind === 'again' ? 0.35 + 0.57 * pulse : 0.62 + 0.3 * pulse;

    for (const m of whites) {
      const x = wIndex.get(m) * ww, st = tg.get(m);
      g.fillStyle = C.ivory; g.fillRect(x, ky, ww, kbH);
      if (st) { g.globalAlpha = glow(st); g.fillStyle = st.h ? C.lh : C.rh; g.fillRect(x, ky, ww, kbH); g.globalAlpha = 1; }
      else if (touch.has(m) || midi.has(m)) { g.fillStyle = 'rgba(0,0,0,.2)'; g.fillRect(x, ky, ww, kbH); }
      g.fillStyle = 'rgba(0,0,0,.24)'; g.fillRect(Math.round(x + ww) - 1, ky, 1, kbH);
    }
    g.fillStyle = 'rgba(0,0,0,.1)'; g.fillRect(0, ky, W, 3);
    for (let m = lo; m <= hi; m++) {
      if (!PA.isBlack(m)) continue;
      const k = keyRect(m), st = tg.get(m);
      g.fillStyle = C.ebony; box(k.x, ky - 1, k.w, bh + 1, [0, 0, 3, 3]); g.fill();
      if (st) { g.globalAlpha = Math.min(1, glow(st) + 0.08); g.fillStyle = st.h ? C.lh : C.rh; g.fill(); g.globalAlpha = 1; }
      else if (touch.has(m) || midi.has(m)) { g.fillStyle = 'rgba(255,255,255,.3)'; g.fill(); }
    }

    // Names on lit keys, and a small C marker for each octave.
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const rW = Math.max(7, Math.min(12, ww * 0.42)), rB = Math.max(6, Math.min(10, bw * 0.5 + 1));
    for (const m of whites) {
      const x = wIndex.get(m) * ww + ww / 2, st = tg.get(m);
      if (st && set.names) badge(x, ky + kbH - 7 - rW, rW, st, m);
      else if (m % 12 === 0 && ww >= 12 && !st) { g.fillStyle = 'rgba(0,0,0,.45)'; g.font = '500 10px ' + F.narrow; g.fillText('C' + PA.octaveOf(m), x, ky + kbH - 10); }
    }
    if (set.names) for (const [m, st] of tg) if (PA.isBlack(m)) { const k = keyRect(m); if (k) badge(k.x + k.w / 2, ky + bh - 5 - rB, rB, st, m); }

    // What the microphone thinks it hears: a dot on the key.
    if (mic) for (const m of heard) {
      const k = keyRect(m);
      if (!k || tg.has(m)) continue;
      g.fillStyle = k.black ? 'rgba(255,255,255,.8)' : 'rgba(0,0,0,.5)';
      g.beginPath(); g.arc(k.x + k.w / 2, ky + 9, 3, 0, 6.2832); g.fill();
    }
  }

  /* ---------- sound for the on-screen keys ---------- */

  const synth = {
    ctx: null, out: null, voices: new Map(),
    ensure() {
      if (!this.ctx) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          this.ctx = new AC();
          this.out = this.ctx.createGain(); this.out.gain.value = 0.45;
          const squash = this.ctx.createDynamicsCompressor();      // keeps full chords from distorting
          this.out.connect(squash); squash.connect(this.ctx.destination);
        } catch (e) { this.ctx = null; }
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    },
    /* One piano-like note starting at `when` (audio clock): two partials, a quick attack, and a decay that is shorter the higher the note. */
    voice(m, when, level) {
      const c = this.ctx, f = PA.midiToFreq(m), env = c.createGain(), o1 = c.createOscillator(), o2 = c.createOscillator(), mix = c.createGain();
      o1.type = 'triangle'; o1.frequency.value = f; o2.type = 'sine'; o2.frequency.value = f * 2; mix.gain.value = 0.22;
      env.gain.setValueAtTime(0, when); env.gain.linearRampToValueAtTime(level, when + 0.008);
      env.gain.setTargetAtTime(0.0001, when + 0.012, Math.max(0.35, 1.9 - (m - 36) * 0.022));
      o1.connect(env); o2.connect(mix); mix.connect(env); env.connect(this.out);
      o1.start(when); o2.start(when);
      return { env, o1, o2 };
    },
    /* Let a note go at `when`, like lifting the key. */
    hush(v, when) {
      try { v.env.gain.cancelScheduledValues(when); v.env.gain.setTargetAtTime(0.0001, when, 0.07); v.o1.stop(when + 0.6); v.o2.stop(when + 0.6); } catch (e) {}
    },
    on(m) {
      if (mic) return;                       // the microphone would hear it and count it
      const c = this.ensure();
      if (!c) return;
      this.off(m);
      this.voices.set(m, this.voice(m, c.currentTime, 0.5));
    },
    off(m) {
      const v = this.voices.get(m);
      if (!v) return;
      this.hush(v, this.ctx.currentTime);
      this.voices.delete(m);
    }
  };

  /* ---------- hear it: the app plays the piece from where the roll is ---------- */

  let play = null, micQuietUntil = 0;      // play = { t0, p0, bpm, back, next, voices }
  function playUi() {
    const b = $('playBtn');
    b.setAttribute('aria-pressed', play ? 'true' : 'false');
    b.setAttribute('aria-label', play ? 'Stop playing' : 'Play the piece');
    b.title = play ? 'Stop' : 'Hear the piece';
    $('hint').classList.toggle('gone', started || !!play);
  }
  function playStart() {
    const c = synth.ensure();
    if (!c) { toast('Sound could not start in this browser.'); return; }
    hideEnd();
    const from = eng.done || eng.pos > song.end - 0.5 ? 0 : eng.pos;
    let next = 0;
    while (next < song.notes.length && song.notes[next].s < from - 1e-6) next++;
    for (const m of [...synth.voices.keys()]) synth.off(m);
    eng.seek(from, performance.now());
    play = { t0: c.currentTime + 0.3, p0: from, bpm: eng.bpm, back: from, next, voices: [] };
    playUi();
  }
  /* Stop, and put the roll back where it was so the same passage is ready to play. */
  function playStop(stay) {
    if (!play) return;
    const now = synth.ctx.currentTime;
    for (const v of play.voices) if (v.end > now) synth.hush(v, now);
    const back = play.back;
    play = null;
    micQuietUntil = performance.now() + 500;     // do not let the microphone count the last notes dying away
    if (!stay) eng.seek(back, performance.now());
    playUi();
  }
  function playFrame() {
    const c = synth.ctx, now = c.currentTime;
    if (play.bpm !== eng.bpm) {                  // tempo moved mid-way: carry on from here at the new speed
      play.p0 += Math.max(0, now - play.t0) * play.bpm / 60; play.t0 = Math.max(now, play.t0); play.bpm = eng.bpm;
    }
    const bps = play.bpm / 60, pos = play.p0 + Math.max(0, now - play.t0) * bps, N = song.notes;
    // Notes are queued a fifth of a second ahead on the audio clock, so a slow frame cannot make the rhythm stumble.
    while (play.next < N.length && N[play.next].s <= pos + 0.2 * bps) {
      const i = play.next++, n = N[i];
      const when = Math.max(now, play.t0 + (n.s - play.p0) / bps), len = Math.max(0.06, n.d / bps * 0.96);
      const v = synth.voice(n.m, when, eng.req[i] ? 0.34 : 0.14);     // the hand you are not practising plays quietly
      v.env.gain.setTargetAtTime(0.0001, when + len, 0.06);
      try { v.o1.stop(when + len + 0.5); v.o2.stop(when + len + 0.5); } catch (e) {}
      v.end = when + len + 0.5;
      play.voices.push(v);
    }
    if (play.voices.length > 80) play.voices = play.voices.filter(v => v.end > now);
    eng.pos = Math.min(song.end, pos);
    if (pos > song.end + 0.6 * bps) playStop();
  }
  /* Keys lit while the app plays: whatever is sounding at the line. */
  function soundingNow() {
    const out = new Map(), p = eng.pos;
    for (const n of song.notes) { if (n.s > p + 1e-6) break; if (n.s + n.d > p + 1e-6) out.set(n.m, { h: n.h, sp: n.sp, kind: 'hold' }); }
    return out;
  }
  $('playBtn').addEventListener('click', () => { if (play) playStop(); else playStart(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') playStop(); });

  /* ---------- pointer: play keys, drag the roll to move through the piece ---------- */

  function keyAt(x, y) {
    const ky = rollH + FELT;
    if (y < ky) return null;
    if (y < ky + bh) for (let m = lo; m <= hi; m++) if (PA.isBlack(m)) { const k = keyRect(m); if (x >= k.x - 2 && x <= k.x + k.w + 2) return m; }
    return whites[Math.max(0, Math.min(whites.length - 1, Math.floor(x / ww)))];
  }
  function keyDown(m) { touch.set(m, performance.now()); synth.on(m); }
  function keyUp(m) { for (const v of pointers.values()) if (v === m) return; touch.delete(m); synth.off(m); }
  const local = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  cv.addEventListener('pointerdown', e => {
    const p = local(e), m = keyAt(p.x, p.y);
    synth.ensure();
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    if (m !== null) { pointers.set(e.pointerId, m); keyDown(m); e.preventDefault(); }
    else if (play) playStop(true);
    else if (!drag) drag = { id: e.pointerId, y: p.y, pos: eng.pos, moved: false };
  });
  cv.addEventListener('pointermove', e => {
    const p = local(e);
    if (pointers.has(e.pointerId)) {
      const was = pointers.get(e.pointerId), m = keyAt(p.x, Math.max(p.y, rollH + FELT));
      if (m !== was) { pointers.set(e.pointerId, m); keyUp(was); keyDown(m); }
    } else if (drag && drag.id === e.pointerId) {
      const dy = p.y - drag.y;
      if (Math.abs(dy) > 6) drag.moved = true;
      if (drag.moved) { hideEnd(); eng.seek(Math.max(0, Math.min(song.end, drag.pos + dy / ppb)), performance.now()); }
    }
  });
  function pointerEnd(e) {
    if (pointers.has(e.pointerId)) { const m = pointers.get(e.pointerId); pointers.delete(e.pointerId); keyUp(m); }
    if (drag && drag.id === e.pointerId) { if (drag.moved) eng.seekStep(eng.nearestStep(eng.pos), performance.now()); drag = null; }
  }
  cv.addEventListener('pointerup', pointerEnd);
  cv.addEventListener('pointercancel', pointerEnd);
  cv.addEventListener('contextmenu', e => e.preventDefault());

  document.addEventListener('keydown', e => {
    if (document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
    const bars = song.bars, now = performance.now();
    if (e.key === ' ') { if (play) playStop(); else playStart(); }
    else if (play) return;
    else if (e.key === 'Home') restart();
    else if (e.key === 'ArrowLeft') { let b = 0; for (const x of bars) if (x < eng.pos - 0.01) b = x; hideEnd(); eng.seekStep(eng.nearestStep(b), now); }
    else if (e.key === 'ArrowRight') { const b = bars.find(x => x > eng.pos + 0.01); if (b !== undefined) eng.seekStep(eng.nearestStep(b), now); }
    else return;
    e.preventDefault();
  });

  /* ---------- microphone ---------- */

  const micBtn = $('micBtn'), micLevel = $('micLevel');

  /* Nobody touches the screen while playing, so ask the device not to dim it. Not every view allows this. */
  let wake = null;
  async function stayAwake() {
    try { if (mic && navigator.wakeLock && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch (e) { wake = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (synth.ctx && synth.ctx.state === 'suspended') synth.ctx.resume().catch(() => {});
    stayAwake();
  });

  function micUi() {
    micBtn.setAttribute('aria-pressed', mic ? 'true' : 'false');
    $('micLabel').textContent = mic ? 'Listening' : 'Listen';
    input.guard = mic ? 60 : 0;
    hintText();
  }
  async function micStart() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('This view cannot use a microphone. Open the page in a web browser, or tap the keys.'); return; }
    const ctx = synth.ensure();
    let stream;
    try {
      try { localStorage.setItem('pa.mic', String(Date.now())); } catch (e) {}
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      toast(e && e.name === 'NotFoundError' ? 'No microphone was found on this device.'
        : window.claude ? 'The microphone is not on yet. If Claude asks for permission, allow it; the page reloads, then press Listen again. The Claude phone app cannot use the microphone: open this page in a web browser instead, or tap the keys.'
        : 'The microphone is blocked. Allow it for this site in your browser settings, then press Listen again.', 16000);
      return;
    }
    try { localStorage.removeItem('pa.mic'); } catch (e) {}
    if (!ctx) { stream.getTracks().forEach(t => t.stop()); toast('Sound could not start in this browser.'); return; }
    const size = ctx.sampleRate >= 32000 ? 8192 : 4096;
    const src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
    an.fftSize = size; an.smoothingTimeConstant = 0; src.connect(an);
    const ear = new PA.Ear(ctx.sampleRate, size);
    ear.setPiano(pianoNow());
    mic = { stream, src, an, ear, tr: new PA.MicTracker(ear), buf: new Float32Array(size) };
    for (const m of [...synth.voices.keys()]) synth.off(m);
    stream.getTracks().forEach(t => { t.onended = () => { if (mic && mic.stream === stream) micStop(); }; });
    micUi();
    stayAwake();
    if (!pianoNow() && !$('pianoDlg').open) toast('Listening. If it misses notes or reacts to other sounds, open Settings and press Add a piano.', 9000);
  }
  function micStop() {
    if (!mic) return;
    if (cal) { cal = null; $('pianoDlg').close(); toast('The microphone stopped, so the piano was not added.'); }
    mic.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
    try { mic.src.disconnect(); } catch (e) {}
    mic = null; heard = [];
    if (wake) { try { wake.release().catch(() => {}); } catch (e) {} wake = null; }
    micUi();
  }
  micBtn.addEventListener('click', () => { if (mic) micStop(); else micStart(); });

  function listen(now) {
    mic.an.getFloatTimeDomainData(mic.buf);
    mic.ear.analyze(mic.buf, now);
    while (recent.length && now - recent[0].t > 3000) recent.shift();
    const others = eng.sounding();
    for (const r of recent) others.push(r.m);
    mic.tr.frame(now, eng.interest(), others);
    if (frameNo % 3) return;
    heard = mic.ear.heard(4);
    const b = mic.buf;
    let s = 0;
    for (let i = b.length - 2048; i < b.length; i++) s += b[i] * b[i];
    micLevel.style.transform = 'scaleX(' + Math.max(0.04, Math.min(1, (10 * Math.log10(s / 2048 + 1e-12) + 62) / 50)).toFixed(2) + ')';
  }

  /* ---------- your pianos: play a few keys once, and the ear knows what to listen for ---------- */

  let cal = null, pianos = { list: [], use: null };      // cal = { c, ear, was, said } while a piano is being added
  try {
    const p = JSON.parse(localStorage.getItem('pa.pianos') || 'null');
    if (p && Array.isArray(p.list)) pianos = { list: p.list.filter(x => x && x.id && Array.isArray(x.notes) && x.notes.length > 3), use: p.use || null };
  } catch (e) {}
  const pianoNow = () => pianos.list.find(p => p.id === pianos.use) || null;

  function pianoUse(id) {
    pianos.use = id;
    let ok = true;
    try { localStorage.setItem('pa.pianos', JSON.stringify(pianos)); } catch (e) { ok = false; }
    if (mic) { mic.ear.setPiano(pianoNow()); mic.tr = new PA.MicTracker(mic.ear); }
    pianoUi();
    return ok;
  }
  function pianoUi() {
    const ul = $('pianoList');
    ul.textContent = '';
    ul.hidden = !pianos.list.length;
    const row = (name, id) => {
      const li = document.createElement('li'), pick = document.createElement('button'), label = document.createElement('span');
      pick.className = 'btn pick'; pick.type = 'button'; label.textContent = name; pick.append(label);
      pick.setAttribute('aria-pressed', (pianoNow() ? pianos.use : null) === id ? 'true' : 'false');
      pick.addEventListener('click', () => pianoUse(id));
      li.append(pick);
      if (id) {
        const del = document.createElement('button');
        del.className = 'btn'; del.type = 'button'; del.textContent = 'Remove'; del.setAttribute('aria-label', 'Remove ' + name);
        del.addEventListener('click', () => { pianos.list = pianos.list.filter(p => p.id !== id); pianoUse(pianos.use === id ? null : pianos.use); });
        li.append(del);
      }
      ul.append(li);
    };
    for (const p of pianos.list) row(p.name, p.id);
    if (pianos.list.length) row('Any other piano', null);
  }

  const WHERE = {
    36: 'The C two octaves below middle C.', 43: 'The second G below middle C.', 48: 'The C one octave below middle C.', 55: 'The first G below middle C.',
    60: 'Middle C, near the centre of the keyboard.', 67: 'The first G above middle C.', 72: 'The C one octave above middle C.', 79: 'The second G above middle C.', 84: 'The C two octaves above middle C.'
  };
  const keyName = m => PA.pitchName(m) + PA.octaveOf(m);
  function calShow(id) { for (const x of ['calIntro', 'calRun', 'calDone']) $(x).hidden = x !== id; }
  function calKeys(on) {
    let w = '', b = '', x = 0;
    for (let m = 36; m <= 84; m++) {
      if (PA.isBlack(m)) { b += '<rect x="' + (x - 3) + '" y="0" width="6" height="34" fill="var(--ebony)"/>'; continue; }
      w += '<rect x="' + x + '" y="0" width="9.4" height="56" fill="' + (m === on ? 'var(--rh)' : 'var(--ivory)') + '"/>';
      if (m === 60 && m !== on) w += '<circle cx="' + (x + 4.7) + '" cy="48" r="2" fill="var(--felt)"/>';
      x += 10;
    }
    $('calKeys').innerHTML = '<rect width="290" height="56" fill="var(--muted)"/>' + w + b;
  }
  $('pianoAdd').addEventListener('click', () => {
    playStop();
    $('setDlg').close();
    $('calProblem').textContent = '';
    $('calName').value = pianos.list.length ? 'Piano ' + (pianos.list.length + 1) : 'My piano';
    calShow('calIntro');
    $('pianoDlg').showModal();
  });
  $('calStart').addEventListener('click', async () => {
    const was = !!mic;
    $('calStart').disabled = true;
    if (!mic) await micStart();
    $('calStart').disabled = false;
    if (!mic) { $('calProblem').textContent = 'The microphone is not available. Allow it for this site, then press Start again.'; return; }
    if (!$('pianoDlg').open) { if (!was) micStop(); return; }      // closed while the browser was asking
    const ear = new PA.Ear(synth.ctx.sampleRate, mic.buf.length);
    cal = { ear, c: new PA.Calibrator(ear), was, said: '' };
    $('calNote').textContent = '';
    calShow('calRun');
  });
  $('calSkip').addEventListener('click', () => { if (cal) { cal.c.skip(); $('calNote').textContent = ''; } });
  $('pianoDlg').addEventListener('close', () => {
    if (!cal) return;                       // finished, or never started
    const was = cal.was;
    cal = null;
    if (!was) micStop();
    eng.seek(eng.pos, performance.now());
  });

  function calFrame(now) {
    const c = cal.c;
    mic.an.getFloatTimeDomainData(mic.buf);
    cal.ear.analyze(mic.buf, now);
    c.frame(now);
    if (c.note) {
      const n = c.note;
      c.note = null;
      $('calNote').textContent = n.ok ? 'Got ' + keyName(n.m) + '.'
        : n.why === 'faint' ? 'That was too quiet to measure. Play it a little louder.'
        : n.heard ? 'That sounded like ' + keyName(n.heard) + '. Play ' + keyName(n.m) + ' by itself.'
        : 'That was not clearly ' + keyName(n.m) + ' by itself. Play it once more and hold it.';
    }
    if (c.done) return calFinish();
    const m = c.want(), say = m === null ? 'room' : String(m);
    if (say !== cal.said) {
      cal.said = say;
      $('calCount').textContent = m === null ? 'First, the room' : 'Key ' + (c.i + 1) + ' of ' + c.keys.length;
      $('calAsk').textContent = m === null ? 'Stay quiet for a moment' : 'Play ' + keyName(m);
      $('calWhere').textContent = m === null ? 'This measures the sound of the room.' : WHERE[m] + ' Hold it until the line fills.';
      $('calSkip').hidden = m === null;
      calKeys(m);
    }
    $('calBar').style.transform = 'scaleX(' + c.progress(now).toFixed(3) + ')';
  }
  function calFinish() {
    const r = cal.c.result(), name = $('calName').value.trim() || 'My piano';
    if (!r) {
      const was = cal.was;
      cal = null;
      if (!was) micStop();
      $('calProblem').textContent = 'Too few keys were measured. At least four are needed.';
      calShow('calIntro');
      return;
    }
    const id = 'p' + Date.now().toString(36);
    cal = null;
    pianos.list.push({ id, name, room: r.room, notes: r.notes });
    const kept = pianoUse(id);
    eng.seek(eng.pos, performance.now());
    $('calDoneH').textContent = name + ' is ready';
    $('calDoneP').textContent = 'The microphone now listens for this piano. If you move this device or the piano is tuned, add it again.' + (kept ? '' : ' This browser would not save it, so it lasts until you close the page.');
    calShow('calDone');
  }
  pianoUi();

  /* ---------- MIDI keyboard (only offered where the browser and this view allow it) ---------- */

  const midiOk = !!navigator.requestMIDIAccess && !!(document.featurePolicy && document.featurePolicy.allowsFeature && document.featurePolicy.allowsFeature('midi'));
  $('midiRow').hidden = !midiOk;
  $('midiBtn').addEventListener('click', async () => {
    try {
      const access = await navigator.requestMIDIAccess();
      const hook = () => {
        const names = [];
        access.inputs.forEach(port => {
          names.push(port.name || 'keyboard');
          port.onmidimessage = e => {
            const st = e.data[0] & 0xf0, key = e.data[1];
            if (st === 0x90 && e.data[2] > 0) midi.set(key, performance.now());
            else if (st === 0x80 || st === 0x90) midi.delete(key);
          };
        });
        $('midiState').textContent = names.length ? 'Connected: ' + names.join(', ') + '.' : 'No MIDI keyboard found yet. Plug one in and it connects by itself.';
      };
      access.onstatechange = hook;
      hook();
    } catch (e) { $('midiState').textContent = 'MIDI could not be opened in this view.'; }
  });

  /* ---------- small UI pieces ---------- */

  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms || 7000);
  }
  function hintText() {
    const demo = demoId ? ' This is an example piece. Press its title to load your own music.' : '';
    $('hintMore').textContent = (mic ? 'Listening to your piano.' : 'Tap the keys here, or press Listen and play your piano.') + ' Press \u25B6 to hear it first.' + demo;
  }
  function hideEnd() { endShown = false; $('endCard').hidden = true; }
  function showEnd() {
    endShown = true;
    const secs = eng.t0 !== null && eng.finished !== null ? Math.round((eng.finished - eng.t0) / 1000) : 0;
    $('endLine').textContent = song.title + (secs ? ' · ' + Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') : '');
    $('endCard').hidden = false;
  }
  function restart() { playStop(true); hideEnd(); eng.seek(0, performance.now()); }
  $('againBtn').addEventListener('click', restart);
  $('endAgain').addEventListener('click', restart);

  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
  }
  const openMusic = () => { playStop(); status(''); listSaved(); $('musicDlg').showModal(); };
  $('songBtn').addEventListener('click', openMusic);
  $('endMusic').addEventListener('click', openMusic);
  $('setBtn').addEventListener('click', () => $('setDlg').showModal());

  /* ---------- settings ---------- */

  function tempoUi() { $('tempo').value = eng.bpm; $('tempoOut').textContent = eng.bpm + ' bpm'; $('tempoReset').hidden = eng.bpm === song.bpm; }
  function applyHands(v) {
    const at = eng.pos;
    eng.hands = v; eng.build();
    if (!eng.steps.length) {
      toast('This piece has no notes for the ' + v + ' hand, so both hands are shown.');
      v = 'both'; eng.hands = v; eng.build();
    }
    set.hands = v;
    $(v === 'both' ? 'handsBoth' : v === 'right' ? 'handsRight' : 'handsLeft').checked = true;
    eng.seek(at, performance.now());
    hideEnd();
  }
  for (const id of ['handsBoth', 'handsRight', 'handsLeft']) $(id).addEventListener('change', e => { if (e.target.checked) { applyHands(e.target.value); keep(); } });
  $('tempo').addEventListener('input', e => { eng.bpm = +e.target.value; tempoUi(); keep(); });
  $('tempoReset').addEventListener('click', () => { eng.bpm = song.bpm; tempoUi(); keep(); });
  $('holdOn').addEventListener('change', e => { set.hold = e.target.checked; eng.holdOn = set.hold; keep(); });
  $('showNames').addEventListener('change', e => { set.names = e.target.checked; keep(); });

  /* ---------- songs ---------- */

  function useSong(s, bpm) {
    playStop(true);
    song = s;
    eng = new PA.Engine(song);
    eng.input = input; eng.holdOn = set.hold;
    if (bpm >= 30 && bpm <= 200) eng.bpm = Math.round(bpm);
    eng.bpm = Math.max(30, Math.min(200, eng.bpm));
    eng.onStrike = (st, now) => { for (const i of st.ix) recent.push({ m: song.notes[i].m, t: now }); if (!started) { started = true; $('hint').classList.add('gone'); } };
    keyRange(); measure();
    applyHands(set.hands);
    eng.seek(0, performance.now());
    $('songName').textContent = song.title;
    $('holdOn').checked = set.hold; $('showNames').checked = set.names;
    tempoUi(); hintText(); hideEnd();
    started = false; $('hint').classList.remove('gone');
  }

  function keep() {
    try {
      localStorage.setItem('pa.v1', JSON.stringify({ cur: plain(song), demo: demoId, bpm: eng.bpm, set, saved }));
    } catch (e) {}
  }
  const plain = s => ({ title: s.title, bpm: s.bpm, ts: s.ts, bars: s.bars, notes: s.notes });

  function adopt(s, remember) {
    demoId = null;
    if (remember) { saved = saved.filter(x => x.title !== s.title); saved.unshift(plain(s)); saved = saved.slice(0, 12); }
    useSong(s);
    keep();
    $('musicDlg').close();
    const n = s.notes.length;
    toast('Loaded “' + s.title + '”: ' + n + ' notes.' + (s.skipped ? ' Skipped what could not be read: ' + s.skipped.join(' ') : ''));
  }

  function listSaved() {
    const ul = $('savedList');
    ul.textContent = '';
    $('savedSec').hidden = !saved.length;
    saved.forEach((s, i) => {
      const li = document.createElement('li'), pick = document.createElement('button'), name = document.createElement('span'), del = document.createElement('button');
      pick.className = 'btn pick'; pick.type = 'button'; name.textContent = s.title; pick.append(name);
      pick.addEventListener('click', () => { try { demoId = null; useSong(PA.finishSong(s)); keep(); $('musicDlg').close(); } catch (e) { status('That piece could not be opened.'); } });
      del.className = 'btn'; del.type = 'button'; del.textContent = 'Remove'; del.setAttribute('aria-label', 'Remove ' + s.title);
      del.addEventListener('click', () => { saved.splice(i, 1); keep(); listSaved(); });
      li.append(pick, del); ul.append(li);
    });
  }
  for (const d of PA.DEMOS) {
    const li = document.createElement('li'), b = document.createElement('button'), name = document.createElement('span'), by = document.createElement('small');
    b.className = 'btn pick'; b.type = 'button'; name.textContent = d.name; by.textContent = d.by; b.append(name, by);
    b.addEventListener('click', () => { demoId = d.id; useSong(PA.parseText(d.text)); keep(); $('musicDlg').close(); });
    li.append(b); $('demoList').append(li);
  }

  const status = msg => { $('readStatus').textContent = msg; };
  $('notesLoad').addEventListener('click', () => {
    try { adopt(PA.parseText($('notesText').value), true); } catch (e) { status(e.message || 'Those notes could not be read.'); }
  });

  /* ---------- files ---------- */

  $('fileIn').addEventListener('change', async e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) await takeFiles(files);
  });
  main.addEventListener('dragover', e => e.preventDefault());
  main.addEventListener('drop', e => { e.preventDefault(); const files = [...(e.dataTransfer ? e.dataTransfer.files : [])]; if (files.length) { openMusic(); takeFiles(files); } });

  async function takeFiles(files) {
    status('');
    const photos = files.filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif)$/i.test(f.name));
    if (photos.length) return readPages(await Promise.all(photos.map(toJpeg)), '');
    const f = files[0];
    try {
      const buf = new Uint8Array(await f.arrayBuffer()), head = String.fromCharCode.apply(null, buf.subarray(0, 5));
      if (head.startsWith('%PDF')) return readPdf(buf);
      let s;
      if (head.startsWith('MThd')) s = PA.parseMidi(buf);
      else if (head.startsWith('PK')) s = PA.parseMusicXML(await PA.readMxl(buf));
      else { const text = PA.decodeText(buf); s = /<score-(partwise|timewise)/.test(text) ? PA.parseMusicXML(text) : PA.parseText(text); }
      if (s.title === 'Untitled') s.title = f.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Untitled';
      adopt(s, true);
    } catch (err) { status((err && err.message) || 'This file could not be read.'); }
  }

  async function toJpeg(file) {
    try {
      const bmp = await createImageBitmap(file), k = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))) || file;
    } catch (e) { return file; }
  }

  /* ---------- photos and PDFs: Claude reads the page into the typed-notes format ---------- */

  let ask = null, imageLimits = null, reading = null;
  if (window.claude && typeof window.claude.use === 'function') {
    window.claude.use('sample').then(async fn => {
      if (!fn) return;
      const lim = await fn.limits().catch(() => null);
      if (!lim || !lim.images) return;
      ask = fn; imageLimits = lim.images;
      $('photoHelp').hidden = false;
    }).catch(() => {});
  }

  const PROMPT = [
    'The attached image(s) show printed piano sheet music, in reading order (top to bottom, page after page). Some may be horizontal strips cut from one page.',
    'Transcribe every note into the plain-text format below so a practice app can play it. Getting each pitch and each note length right matters more than anything else. Read slowly: count ledger lines, and check each note against its clef.',
    '',
    'FORMAT',
    'title: <the title printed on the page, or Untitled>',
    'tempo: <quarter-note beats per minute, judged from the tempo marking; 90 if there is none>',
    'time: <time signature, for example 4/4>',
    'RH: <measure> | <measure> | ...',
    'LH: <measure> | <measure> | ...',
    '',
    'RULES',
    '- RH is the upper staff (right hand) and LH the lower staff (left hand). For a single staff, write only RH lines.',
    '- Write one RH line and one LH line per system, in order. The two lines of a system must have the same number of measures; where a hand rests for a whole measure, write a rest of that length.',
    '- A note is PITCH/LENGTH. Pitch: letter, then # or b if any, then the octave number (middle C is C4, the A above it is A4). Length: 1 whole, 2 half, 4 quarter, 8 eighth, 16 sixteenth, 32. Add a dot for a dotted note (C4/4.). Add t for one note of a triplet (C4/8t).',
    '- Apply the key signature and accidentals yourself and always write the sounding pitch (F#4, Bb3). An accidental lasts to the end of its measure.',
    '- Chord: [C4 E4 G4]/2. Rest: r/4. A note tied into the next one: add ~ after it (C4/2~ C4/4).',
    '- If one staff has two independent voices, add a line RH2: or LH2: for the second voice, with the same measures, using rests to fill.',
    '- Follow clef changes and 8va marks: write the octave that actually sounds. Leave out grace notes, fingerings, dynamics and pedal marks.',
    '- The lengths in each measure must add up to the time signature, except a pickup measure at the very start.',
    '- Write each measure once, in the order printed. Do not expand repeat signs.',
    '',
    'Reply with the transcription only: no commentary, no code fences.'
  ].join('\n');

  const WHY = {
    cancelled: 'Stopped.',
    rate_limited: 'Claude is busy, or you have reached a usage limit. Try again later.',
    session_expired: 'Sign in to Claude again, then try once more.',
    image_rejected: 'That image could not be used. Try a JPEG or PNG photo.',
    refused: 'Claude could not read that page. Try a clearer photo.',
    empty_completion: 'Claude could not read that page. Try a clearer photo with fewer lines of music.',
    upstream_error: 'The connection dropped while reading. Try again.'
  };

  async function readPages(blobs, note) {
    if (!ask || !imageLimits) { status('Photos and PDFs can only be read when this page is open inside Claude. Load a notes text file, a MusicXML file or a MIDI file instead.'); return; }
    if (reading) return;
    const max = imageLimits.maxCount || 1;
    if (blobs.length > max) { note = 'Only the first ' + max + ' images were read. '; blobs = blobs.slice(0, max); }
    reading = new AbortController();
    $('readStop').hidden = false;
    status('Reading the music. This usually takes a minute or two.');
    const boxEl = $('notesText');
    try {
      const res = await ask(PROMPT, { images: blobs, modelTier: 'complex', signal: reading.signal, onText: u => { $('typeBox').open = true; boxEl.value = u.text; } });
      $('typeBox').open = true;
      boxEl.value = res.text.replace(/^```.*$/gm, '').trim();
      let count = 0;
      try { count = PA.parseText(boxEl.value).notes.length; } catch (e) {}
      status(count
        ? (note || '') + 'Claude read ' + count + ' notes' + (res.truncated ? ', but was cut short, so the end may be missing' : '') + '. Compare them with your page, fix anything that is off, then press Load these notes.'
        : 'The page came back in a form that could not be used. Try a clearer photo with fewer lines of music.');
    } catch (e) {
      const code = e && e.code;
      if (code === 'not_granted' || code === 'sampling_disabled' || code === 'not_declared' || code === 'images_unavailable' || code === 'capability_disabled' || code === 'capability_removed') { ask = null; $('photoHelp').hidden = true; status('Claude is not available to read pages in this view. Load a MusicXML or MIDI file, or type the notes.'); }
      else status(WHY[code] || 'Something went wrong while reading. Try again.');
    } finally { reading = null; $('readStop').hidden = true; }
  }
  $('readStop').addEventListener('click', () => { if (reading) reading.abort(); });

  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  function loadScript(src) {
    return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('load')); document.head.append(s); });
  }
  /* Find blank rows near where we would like to cut a page into strips, so no line of music is cut in two. */
  function cutRows(page, parts) {
    const w = 160, h = Math.round(page.height * w / page.width), t = document.createElement('canvas');
    t.width = w; t.height = h;
    const cx = t.getContext('2d', { willReadFrequently: true });
    cx.drawImage(page, 0, 0, w, h);
    const d = cx.getImageData(0, 0, w, h).data, blank = new Uint8Array(h);
    for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; s += 255 - (d[i] * 0.3 + d[i + 1] * 0.6 + d[i + 2] * 0.1); } blank[y] = s / w < 1 ? 1 : 0; }
    const cuts = [];
    for (let p = 1; p < parts; p++) {
      const target = h * p / parts, reach = h * 0.14;
      let best = null;
      for (let y = Math.max(1, Math.round(target - reach)); y < Math.min(h - 1, target + reach); y++) {
        if (!blank[y]) continue;
        let e = y; while (e + 1 < h && blank[e + 1]) e++;
        if (!best || e - y > best.len) best = { len: e - y, mid: (y + e) / 2 };
        y = e;
      }
      if (!best || best.len < 2) return null;
      cuts.push(best.mid / h);
    }
    return cuts;
  }
  async function readPdf(buf) {
    if (!ask || !imageLimits) { status('Photos and PDFs can only be read when this page is open inside Claude. Load a notes text file, a MusicXML file or a MIDI file instead.'); return; }
    status('Opening the PDF.');
    let pages;
    try {
      if (!window.pdfjsLib) await loadScript(PDFJS + 'pdf.min.js');
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
      const doc = await window.pdfjsLib.getDocument({ data: buf }).promise, max = imageLimits.maxCount || 1;
      const count = Math.min(doc.numPages, max), strips = Math.max(1, Math.min(3, Math.floor(max / count)));
      pages = { blobs: [], note: doc.numPages > count ? 'Only the first ' + count + ' pages were read. ' : '' };
      for (let i = 1; i <= count; i++) {
        const page = await doc.getPage(i), base = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(3, 1700 / base.width) });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const cx = c.getContext('2d');
        cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: cx, viewport: vp }).promise;
        const cuts = (strips > 1 && cutRows(c, strips)) || [], edges = [0, ...cuts, 1];
        for (let k = 0; k + 1 < edges.length; k++) {
          const y = Math.round(edges[k] * c.height), hh = Math.round(edges[k + 1] * c.height) - y, part = document.createElement('canvas');
          part.width = c.width; part.height = hh;
          part.getContext('2d').drawImage(c, 0, y, c.width, hh, 0, 0, c.width, hh);
          pages.blobs.push(await new Promise(r => part.toBlob(r, 'image/jpeg', 0.92)));
        }
      }
    } catch (e) { status('This PDF could not be opened here. Take a screenshot or photo of the page and load that instead.'); return; }
    return readPages(pages.blobs.filter(Boolean), pages.note);
  }

  /* ---------- run ---------- */

  function frame() {
    const now = performance.now(), dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now; frameNo++;
    if (play) playFrame();
    else if (cal) calFrame(now);
    else if (!$('pianoDlg').open) {
      if (mic && now >= micQuietUntil) listen(now);
      if (!(drag && drag.moved)) eng.update(now, dt);
      if (eng.done && !endShown) showEnd();
    }
    draw(now);
    requestAnimationFrame(frame);
  }

  let booted = false;
  function start(hot) {
    if (booted) return;
    booted = true;
    hot = hot || {};
    let st = null;
    try { st = JSON.parse(localStorage.getItem('pa.v1') || 'null'); } catch (e) {}
    st = st || {};
    Object.assign(set, st.set || {}, hot.set || {});
    if (!['both', 'right', 'left'].includes(set.hands)) set.hands = 'both';
    saved = Array.isArray(st.saved) ? st.saved : [];
    demoId = hot.song ? hot.demo || null : st.cur ? st.demo || null : 'ode';
    let s = null;
    try { const raw = hot.song || st.cur; if (raw) s = PA.finishSong(raw); } catch (e) { s = null; }
    if (!s) { demoId = 'ode'; s = PA.parseText(PA.DEMOS[0].text); }
    readTheme();
    useSong(s, hot.bpm || st.bpm);
    if (hot.step > 0) eng.seekStep(hot.step, performance.now());
    if (typeof hot.notes === 'string') $('notesText').value = hot.notes;

    new ResizeObserver(measure).observe(main);
    new MutationObserver(readTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readTheme);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(readTheme);

    // Allowing the microphone reloads the page; say what to do next.
    try {
      const asked = +localStorage.getItem('pa.mic');
      localStorage.removeItem('pa.mic');
      if (asked && Date.now() - asked < 180000) toast('Press Listen again to start the microphone.', 9000);
    } catch (e) {}

    requestAnimationFrame(frame);
  }

  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => song ? ({ song: plain(song), demo: demoId, bpm: eng.bpm, set, step: eng.held >= 0 ? eng.held : eng.si, notes: $('notesText').value }) : ({}));
  if (hot && hot.ready) { hot.ready(start); setTimeout(() => start({}), 2500); }
  else start((hot && hot.data) || {});
})();
