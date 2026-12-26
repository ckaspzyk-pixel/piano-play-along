/* Engine: the play-along rules.
   The roll stops at each note and waits until the player strikes it, then moves at tempo only
   while the note is held. Between notes (rests) it moves by itself.
   `input` answers two questions: isDown(midi) and onTime(midi) = when that key was last struck.
   input.guard (ms) ignores strikes that land within a moment of the previous one being accepted:
   the microphone can mistake the ring of one strike for a second. */
(function (G) {
  'use strict';
  const PA = G.PA = G.PA || {};
  const EPS = 1e-6;

  function Engine(song) {
    this.song = song; this.notes = song.notes; this.end = song.end;
    this.hands = 'both'; this.bpm = song.bpm; this.holdOn = true;
    this.input = { isDown: () => false, onTime: () => -Infinity };
    this.onStrike = null;
    this.build();
    this.seek(0, 0);
    this.fresh = -Infinity;
  }

  /* Group the notes the player must play into steps: notes that start together are one step. */
  Engine.prototype.build = function () {
    const want = n => this.hands === 'both' || (this.hands === 'left') === (n.h === 1);
    this.req = this.notes.map(want);
    const steps = [];
    let cur = null;
    this.notes.forEach((n, i) => {
      if (!this.req[i]) return;
      if (cur && n.s - cur.t <= 0.04) cur.ix.push(i);
      else { cur = { t: n.s, ix: [i] }; steps.push(cur); }
    });
    this.steps = steps;
  };

  /* A note must be held for most of its length: the last quarter (at most a quarter beat) is
     slack, so lifting a finger to reach the next key does not stop the roll. */
  Engine.prototype.holdEnd = function (si, i) {
    const S = this.steps, st = S[si], n = this.notes[i];
    const nextT = si + 1 < S.length ? S[si + 1].t : this.end;
    const span = Math.max(0.02, Math.min(n.d, nextT - st.t));
    return st.t + span - Math.min(0.25 * span, 0.25);
  };

  Engine.prototype.seek = function (beat, now) {
    const S = this.steps;
    let k = 0;
    while (k < S.length && S[k].t < beat - EPS) k++;
    this.si = k; this.held = -1; this.paused = false; this.rate = 0;
    this.pos = Math.max(0, Math.min(beat, this.end));
    this.fresh = now; this.done = false; this.t0 = null; this.finished = null;
  };

  Engine.prototype.seekStep = function (k, now) {
    const S = this.steps;
    if (!S.length) return;
    k = Math.max(0, Math.min(S.length - 1, k));
    this.seek(S[k].t, now);
  };

  Engine.prototype.nearestStep = function (beat) {
    const S = this.steps;
    let best = 0;
    for (let k = 1; k < S.length; k++) if (Math.abs(S[k].t - beat) < Math.abs(S[best].t - beat)) best = k;
    return best;
  };

  Engine.prototype.update = function (now, dt) {
    const S = this.steps;
    if (this.done || !S.length) return;
    const inp = this.input, bps = this.bpm / 60;
    const nextT = this.si < S.length ? S[this.si].t : this.end;

    if (this.held >= 0) {
      let need = false, missing = false;
      if (this.holdOn) {
        for (const i of S[this.held].ix) {
          if (this.pos < this.holdEnd(this.held, i) - EPS) { need = true; if (!inp.isDown(this.notes[i].m)) missing = true; }
        }
      }
      if (!need) { this.held = -1; this.paused = false; }
      else if (missing) { this.paused = true; return; }
      else this.paused = false;
    }

    // Has the next step already been struck (since the last strike)?
    let struck = this.held < 0 && this.si < S.length;
    if (struck) for (const i of S[this.si].ix) {
      const m = this.notes[i].m;
      if (!(inp.isDown(m) && inp.onTime(m) > this.fresh + (inp.guard || 0))) { struck = false; break; }
    }
    // If it has, and the roll is still catching up through the slack or a rest, hurry there.
    if (struck && this.pos < nextT - EPS) this.rate = Math.max(this.rate, bps, (nextT - this.pos) / 0.05);

    this.pos = Math.min(nextT, this.pos + dt * (this.rate || bps));
    if (this.pos < nextT - EPS) return;

    if (this.si >= S.length) { if (this.held < 0) { this.done = true; this.finished = now; } return; }
    if (!struck) return;
    const st = S[this.si];
    this.held = this.si; this.si++; this.paused = false; this.fresh = now;
    if (this.t0 === null) this.t0 = now;
    const after = this.si < S.length ? S[this.si].t : this.end;
    this.rate = this.holdOn ? 0 : Math.max(bps, (after - st.t) / 0.12);   // without holding, glide straight to the next note
    if (this.onStrike) this.onStrike(st, now);
  };

  /* Which keys to light: Map midi -> { h, kind }.
     press = waiting for this key, soon = on its way, hold = being held, again = let go too early. */
  Engine.prototype.targets = function () {
    const out = new Map(), S = this.steps;
    if (this.done) return out;
    if (this.held >= 0) {
      for (const i of S[this.held].ix) {
        const n = this.notes[i];
        if (this.pos < this.holdEnd(this.held, i) - EPS) out.set(n.m, { h: n.h, sp: n.sp, kind: this.paused ? 'again' : 'hold' });
      }
      if (out.size || this.holdOn) return out;
    }
    if (this.si < S.length) {
      const waiting = this.pos >= S[this.si].t - EPS;
      for (const i of S[this.si].ix) { const n = this.notes[i]; out.set(n.m, { h: n.h, sp: n.sp, kind: waiting ? 'press' : 'soon' }); }
    }
    return out;
  };

  /* Notes the microphone should follow right now. */
  Engine.prototype.interest = function () {
    const out = [], S = this.steps;
    const add = k => { if (k >= 0 && k < S.length) for (const i of S[k].ix) { const m = this.notes[i].m; if (!out.includes(m)) out.push(m); } };
    add(this.held); add(this.si);
    return out;
  };

  /* Notes the score says are sounding (or only just ended) at the cursor, either hand. */
  Engine.prototype.sounding = function () {
    const out = [], p = this.pos;
    for (const n of this.notes) { if (n.s > p + 0.01) break; if (n.s + n.d > p - 0.5) out.push(n.m); }
    return out;
  };

  PA.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
