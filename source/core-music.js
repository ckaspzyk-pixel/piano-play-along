/* Music: note names, the typed-notes format, MIDI and MusicXML readers.
   Every reader returns the same song shape:
   { title, bpm, ts:[beats, beatType], bars:[beat...], end, notes:[{ m, s, d, h, sp? }] }
   m = MIDI note number, s = start in quarter-note beats, d = length in beats,
   h = hand (0 right, 1 left), sp = spelling to show ("D♯") when it is not the default. */
(function (G) {
  'use strict';
  const PA = G.PA = G.PA || {};

  const COMMON = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const pc = m => ((m % 12) + 12) % 12;
  const snap = x => Math.round(x * 960) / 960;

  PA.midiToFreq = m => 440 * Math.pow(2, (m - 69) / 12);
  PA.isBlack = m => { const p = pc(m); return p === 1 || p === 3 || p === 6 || p === 8 || p === 10; };
  PA.pitchName = (m, sp) => sp || COMMON[pc(m)];
  PA.octaveOf = m => Math.floor(m / 12) - 1;

  /* Clean a song up after any reader: drop junk, sort, find the end, make bar lines. */
  PA.finishSong = function (song) {
    const seen = new Map();
    let out = [];
    for (const n of song.notes || []) {
      if (!(n.d > 0) || !isFinite(n.s) || !(n.m >= 21 && n.m <= 108)) continue;
      const k = { m: Math.round(n.m), s: Math.max(0, snap(n.s)), d: snap(n.d), h: n.h ? 1 : 0 };
      if (n.sp) k.sp = String(n.sp).slice(0, 4);
      if (k.d <= 0) continue;
      const key = k.m + '@' + k.s.toFixed(4);
      const prev = seen.get(key);
      if (prev) { if (k.d > prev.d) prev.d = k.d; continue; }
      seen.set(key, k);
      out.push(k);
    }
    out.sort((a, b) => a.s - b.s || a.m - b.m);
    if (!out.length) throw new Error('No notes were found in this music.');

    const ts = song.ts && song.ts[0] > 0 && song.ts[1] > 0 ? [song.ts[0], song.ts[1]] : [4, 4];
    const barLen = ts[0] * 4 / ts[1];
    let bars = Array.isArray(song.bars) ? song.bars.map(snap).filter(isFinite) : [];

    // Skip whole empty bars before the first note.
    const first = out[0].s;
    let lead = 0;
    if (bars.length > 1) { for (const b of bars) if (b <= first + 1e-6) lead = b; }
    else lead = Math.floor((first + 1e-6) / barLen) * barLen;
    if (lead > 0) {
      out = out.map(n => Object.assign(n, { s: snap(n.s - lead) }));
      bars = bars.filter(b => b >= lead - 1e-6).map(b => snap(b - lead));
    }

    const end = out.reduce((e, n) => Math.max(e, n.s + n.d), 0);
    if (bars.length < 2) { bars = []; for (let b = 0; b < end - 1e-6; b += barLen) bars.push(snap(b)); }
    bars = bars.filter(b => b < end - 1e-6);

    return {
      title: (String(song.title || '').replace(/\s+/g, ' ').trim().slice(0, 80)) || 'Untitled',
      bpm: Math.max(20, Math.min(300, Math.round(song.bpm || 100))),
      ts, bars, end, notes: out
    };
  };

  /* ---------- Typed notes ---------- */

  const DUR_LETTER = { w: 1, h: 2, q: 4, e: 8, s: 16 };

  function readLength(suffix) {
    const m = /^(?:\/?(\d+|[whqes]))?(\.*)(t?)(~?)$/i.exec(suffix || '');
    if (!m) return null;
    let den = 4;
    if (m[1]) den = /\d/.test(m[1]) ? parseInt(m[1], 10) : DUR_LETTER[m[1].toLowerCase()];
    if (![1, 2, 4, 8, 16, 32, 64].includes(den)) return null;
    let beats = 4 / den;
    if (m[2]) beats *= 2 - Math.pow(0.5, m[2].length);
    if (m[3]) beats *= 2 / 3;
    return { beats, tie: !!m[4] };
  }

  function readPitch(text, voice) {
    const m = /^([A-Ga-g])([#♯b♭x]*)(-?\d)?$/.exec(text);
    if (!m) return null;
    let alter = 0;
    for (const ch of m[2]) alter += ch === 'x' ? 2 : (ch === '#' || ch === '♯') ? 1 : -1;
    if (m[3] !== undefined) voice.oct = parseInt(m[3], 10);
    const letter = m[1].toUpperCase();
    const note = { m: 12 * (voice.oct + 1) + STEP[letter] + alter };
    if (alter) note.sp = letter + (alter > 0 ? '♯'.repeat(alter) : '♭'.repeat(-alter));
    return note;
  }

  PA.parseText = function (text) {
    const song = { title: '', bpm: 0, ts: null, notes: [], bars: null };
    const voices = new Map();
    const skipped = [];
    const voiceFor = label => {
      if (!voices.has(label)) voices.set(label, { hand: label[0] === 'L' ? 1 : 0, measures: [], ev: [], t: 0, oct: 4 });
      return voices.get(label);
    };
    const closeBar = v => { if (v.ev.length || v.t > 0) v.measures.push({ ev: v.ev, len: v.t }); v.ev = []; v.t = 0; };

    for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
      let line = raw.trim();
      if (!line || line[0] === '#' || line.startsWith('//') || line.startsWith('```')) continue;
      let label = 'R1';
      const head = /^([A-Za-z][A-Za-z ]*?\d*)\s*:\s*(.*)$/.exec(line);
      if (head) {
        const key = head[1].toLowerCase().replace(/\s+/g, ''), value = head[2].trim();
        const hand = /^(rh|lh|r|l|right|left|righthand|lefthand)(\d*)$/.exec(key);
        if (hand) { label = (hand[1][0] === 'l' ? 'L' : 'R') + (hand[2] || '1'); line = value; }
        else {
          if (key === 'title' || key === 'name') song.title = value;
          else if (key === 'tempo' || key === 'bpm') { const v = parseFloat(value.replace(/[^\d.]/g, '')); if (v > 0) song.bpm = v; }
          else if (key === 'time' || key === 'meter' || key === 'timesignature') { const t = /(\d+)\s*\/\s*(\d+)/.exec(value); if (t) song.ts = [+t[1], +t[2]]; }
          continue;
        }
      }
      const v = voiceFor(label);
      const tokens = line.match(/\[[^\]]*\][^\s|]*|\||[^\s|\[\]]+/g) || [];
      for (const tok of tokens) {
        if (tok === '|') { closeBar(v); continue; }
        let names = [], suffix = '';
        if (tok[0] === '[') {
          const close = tok.indexOf(']');
          names = tok.slice(1, close).split(/[\s,]+/).filter(Boolean).map(s => s.replace(/[\/.].*$/, ''));
          suffix = tok.slice(close + 1);
        } else {
          const rest = /^(rest|r|z|-)((?:[\/.].*)?)$/i.exec(tok);
          if (rest) suffix = rest[2];
          else { const p = /^([A-Ga-g][#♯b♭x]*-?\d?)(.*)$/.exec(tok); if (!p) { skipped.push(tok); continue; } names = [p[1]]; suffix = p[2]; }
        }
        const len = readLength(suffix);
        const pitches = names.map(nm => readPitch(nm, v));
        if (!len || pitches.includes(null)) { skipped.push(tok); continue; }
        v.ev.push({ off: v.t, d: len.beats, tie: len.tie, pitches });
        v.t += len.beats;
      }
      closeBar(v);
    }

    let count = 0;
    voices.forEach(v => { count = Math.max(count, v.measures.length); });
    if (!count) throw new Error('No notes were found. Write notes like C4/4 D4/4 E4/2.');
    const starts = [];
    let acc = 0;
    for (let i = 0; i < count; i++) {
      starts.push(acc);
      let len = 0;
      voices.forEach(v => { if (v.measures[i]) len = Math.max(len, v.measures[i].len); });
      acc += len;
    }
    voices.forEach(v => {
      const open = new Map();
      v.measures.forEach((bar, i) => {
        for (const ev of bar.ev) {
          const s = starts[i] + ev.off;
          for (const p of ev.pitches) {
            const tied = open.get(p.m);
            if (tied && Math.abs(tied.s + tied.d - s) < 1e-6) { tied.d += ev.d; if (!ev.tie) open.delete(p.m); continue; }
            const n = { m: p.m, s, d: ev.d, h: v.hand, sp: p.sp };
            song.notes.push(n);
            if (ev.tie) open.set(p.m, n); else open.delete(p.m);
          }
        }
      });
    });
    if (count > 1) song.bars = starts;
    const done = PA.finishSong(song);
    if (skipped.length) done.skipped = skipped.slice(0, 8);
    return done;
  };

  /* ---------- MIDI files ---------- */

  PA.parseMidi = function (buffer) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const tag = p => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
    if (u8.length < 14 || tag(0) !== 'MThd') throw new Error('This is not a MIDI file.');
    const div = dv.getUint16(12);
    if (div & 0x8000 || !div) throw new Error('This MIDI file uses a timing format that is not supported.');
    let p = 8 + dv.getUint32(4), tempo = 0, ts = null, title = '';
    const tracks = [];
    while (p + 8 <= u8.length) {
      const id = tag(p), end = Math.min(u8.length, p + 8 + dv.getUint32(p + 4));
      p += 8;
      if (id !== 'MTrk') { p = end; continue; }
      let tick = 0, status = 0;
      const open = new Map(), notes = [];
      const vlq = () => { let v = 0, b; do { b = u8[p++]; v = (v << 7) | (b & 0x7f); } while ((b & 0x80) && p < end); return v; };
      while (p < end) {
        tick += vlq();
        let st = u8[p];
        if (st & 0x80) { p++; if (st < 0xf0) status = st; } else st = status;
        if (!(st & 0x80)) break;
        if (st === 0xff) {
          const type = u8[p++], len = vlq();
          if (type === 0x51 && len === 3 && !tempo) tempo = 60000000 / ((u8[p] << 16) | (u8[p + 1] << 8) | u8[p + 2]);
          else if (type === 0x58 && len >= 2 && !ts) ts = [u8[p], 1 << u8[p + 1]];
          else if (type === 0x03 && !title && len) title = new TextDecoder().decode(u8.subarray(p, p + len));
          p += len;
        } else if (st === 0xf0 || st === 0xf7) { p += vlq(); }
        else if (st >= 0xf0) { /* system real-time: no data */ }
        else {
          const kind = st & 0xf0, ch = st & 0x0f, d1 = u8[p++];
          const d2 = (kind === 0xc0 || kind === 0xd0) ? 0 : u8[p++];
          const key = ch * 128 + d1;
          if (kind === 0x90 && d2 > 0) { if (!open.has(key)) open.set(key, []); open.get(key).push(tick); }
          else if (kind === 0x80 || kind === 0x90) {
            const q = open.get(key);
            if (q && q.length) { const s = q.shift(); if (ch !== 9) notes.push({ m: d1, s, e: tick, ch }); }
          }
        }
      }
      open.forEach((q, key) => q.forEach(s => { if ((key >> 7) !== 9) notes.push({ m: key & 127, s, e: Math.max(tick, s + div / 4), ch: key >> 7 }); }));
      p = end;
      if (notes.length) tracks.push(notes);
    }
    if (!tracks.length) throw new Error('No notes were found in this MIDI file.');

    let parts = tracks;
    if (parts.length === 1) {
      const byChannel = new Map();
      for (const n of parts[0]) { if (!byChannel.has(n.ch)) byChannel.set(n.ch, []); byChannel.get(n.ch).push(n); }
      if (byChannel.size === 2) parts = [...byChannel.values()];
    }
    const mean = a => a.reduce((s, n) => s + n.m, 0) / a.length;
    const notes = [];
    const add = (n, h) => notes.push({ m: n.m, s: n.s / div, d: Math.max(n.e - n.s, 1) / div, h });
    if (parts.length === 2) { const top = mean(parts[0]) >= mean(parts[1]) ? 0 : 1; parts.forEach((a, i) => a.forEach(n => add(n, i === top ? 0 : 1))); }
    else if (parts.length === 1) parts[0].forEach(n => add(n, n.m < 60 ? 1 : 0));
    else parts.forEach(a => { const h = mean(a) < 60 ? 1 : 0; a.forEach(n => add(n, h)); });
    return PA.finishSong({ title, bpm: tempo || 100, ts, notes });
  };

  /* ---------- MusicXML ---------- */

  function kids(node, name) {
    const out = [];
    for (let c = node.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.nodeName === name)) out.push(c);
    return out;
  }
  function kid(node, name) { for (let c = node.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && c.nodeName === name) return c; return null; }
  function val(node, name) { const c = kid(node, name); return c ? (c.textContent || '').trim() : ''; }
  const UNIT = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 };

  PA.parseMusicXML = function (xml, Parser) {
    const DP = Parser || G.DOMParser;
    let doc;
    try { doc = new DP().parseFromString(String(xml), 'application/xml'); } catch (e) { doc = null; }
    const root = doc && doc.documentElement;
    if (!root || root.nodeName === 'parsererror' || doc.getElementsByTagName('parsererror').length) throw new Error('This file is not valid MusicXML.');
    if (root.nodeName === 'score-timewise') throw new Error('This MusicXML file is laid out "timewise", which is not supported. Export it again as a standard (partwise) file.');
    if (root.nodeName !== 'score-partwise') throw new Error('No score was found in this file.');

    let title = '';
    const work = kid(root, 'work');
    if (work) title = val(work, 'work-title');
    if (!title) title = val(root, 'movement-title');
    if (!title) { const cr = doc.getElementsByTagName('credit-words'); if (cr.length) title = (cr[0].textContent || '').trim(); }

    let tempo = 0, ts = null;
    const parts = [];
    for (const partEl of kids(root, 'part')) {
      let div = 1, transpose = 0, staves = 1;
      const clef = {}, measures = [];
      for (const mEl of kids(partEl, 'measure')) {
        const M = { notes: [], len: 0, repStart: false, repEnd: 0, endStart: null, endStop: false };
        let t = 0, last = 0, maxT = 0;
        for (const c of kids(mEl)) {
          const tagName = c.nodeName;
          if (tagName === 'attributes') {
            const d = parseFloat(val(c, 'divisions')); if (d > 0) div = d;
            const tm = kid(c, 'time');
            if (tm && !ts) { const b = parseInt(val(tm, 'beats'), 10), bt = parseInt(val(tm, 'beat-type'), 10); if (b > 0 && bt > 0) ts = [b, bt]; }
            const sv = parseInt(val(c, 'staves'), 10); if (sv > staves) staves = sv;
            for (const cl of kids(c, 'clef')) { const no = parseInt(cl.getAttribute('number') || '1', 10); if (!clef[no]) clef[no] = val(cl, 'sign'); }
            const tr = kid(c, 'transpose');
            if (tr) transpose = (parseInt(val(tr, 'chromatic'), 10) || 0) + 12 * (parseInt(val(tr, 'octave-change'), 10) || 0);
          } else if (tagName === 'direction' || tagName === 'sound') {
            const sounds = tagName === 'sound' ? [c] : Array.from(c.getElementsByTagName('sound'));
            for (const s of sounds) { const bpm = parseFloat(s.getAttribute('tempo')); if (bpm > 0 && !tempo) tempo = bpm; }
            if (!tempo && tagName === 'direction') {
              const met = c.getElementsByTagName('metronome')[0];
              if (met) { const per = parseFloat(val(met, 'per-minute')), unit = UNIT[val(met, 'beat-unit')] || 1; if (per > 0) tempo = per * unit * (kid(met, 'beat-unit-dot') ? 1.5 : 1); }
            }
          } else if (tagName === 'note') {
            if (kid(c, 'grace') || kid(c, 'cue')) continue;
            const dur = (parseFloat(val(c, 'duration')) || 0) / div;
            const chord = !!kid(c, 'chord'), start = chord ? last : t;
            const pe = kid(c, 'pitch');
            if (pe && !kid(c, 'rest')) {
              const step = val(pe, 'step'), alter = Math.round(parseFloat(val(pe, 'alter')) || 0), oct = parseInt(val(pe, 'octave'), 10);
              if (STEP[step] !== undefined && isFinite(oct)) {
                const n = { m: 12 * (oct + 1) + STEP[step] + alter + transpose, off: start, d: dur, staff: parseInt(val(c, 'staff'), 10) || 1, tieS: false, tieE: false };
                if (alter && !transpose) n.sp = step + (alter > 0 ? '♯'.repeat(alter) : '♭'.repeat(-alter));
                for (const ti of kids(c, 'tie')) { if (ti.getAttribute('type') === 'start') n.tieS = true; else n.tieE = true; }
                if (n.staff > staves) staves = n.staff;
                M.notes.push(n);
              }
            }
            if (!chord) { last = t; t += dur; if (t > maxT) maxT = t; }
          } else if (tagName === 'backup') { t = Math.max(0, t - (parseFloat(val(c, 'duration')) || 0) / div); }
          else if (tagName === 'forward') { t += (parseFloat(val(c, 'duration')) || 0) / div; if (t > maxT) maxT = t; }
          else if (tagName === 'barline') {
            const rep = kid(c, 'repeat');
            if (rep) { if (rep.getAttribute('direction') === 'forward') M.repStart = true; else M.repEnd = Math.max(2, parseInt(rep.getAttribute('times') || '2', 10) || 2); }
            const en = kid(c, 'ending');
            if (en) {
              if (en.getAttribute('type') === 'start') M.endStart = (en.getAttribute('number') || '1').split(/[\s,]+/).map(Number).filter(x => x > 0);
              else M.endStop = true;
            }
          }
        }
        M.len = maxT;
        measures.push(M);
      }
      if (measures.length) parts.push({ measures, staves, clef });
    }
    if (!parts.length) throw new Error('No music was found in this file.');

    // Play order: follow repeat signs and first/second endings.
    const count = Math.min.apply(null, parts.map(p => p.measures.length));
    const flags = [];
    let ending = null;
    for (let i = 0; i < count; i++) {
      const f = { repStart: false, repEnd: 0, ends: null };
      let stop = false;
      for (const p of parts) {
        const M = p.measures[i];
        if (M.repStart) f.repStart = true;
        if (M.repEnd) f.repEnd = Math.max(f.repEnd, M.repEnd);
        if (M.endStart) ending = M.endStart;
        if (M.endStop) stop = true;
      }
      f.ends = ending;
      if (stop) ending = null;
      flags.push(f);
    }
    const order = [];
    let i = 0, from = 0, pass = 1, lastEnding = false, guard = 0;
    while (i < count && guard++ < 20000) {
      const f = flags[i];
      if (lastEnding && !f.ends) { from = i; pass = 1; lastEnding = false; }
      if (f.repStart && from !== i) { from = i; pass = 1; }
      if (f.ends && !f.ends.includes(pass)) { i++; continue; }
      if (f.ends && pass > 1) lastEnding = true;
      order.push(i);
      if (f.repEnd && pass < f.repEnd) { pass++; i = from; continue; }
      if (f.repEnd) { from = i + 1; pass = 1; }
      i++;
    }

    const starts = [];
    let acc = 0;
    for (const j of order) { starts.push(acc); acc += Math.max.apply(null, parts.map(p => p.measures[j].len)); }

    const grand = parts.filter(p => p.staves >= 2);
    const use = grand.length ? grand : parts;
    const notes = [];
    use.forEach((p, pi) => {
      const mine = [];
      order.forEach((j, k) => {
        for (const n of p.measures[j].notes) {
          let h;
          if (p.staves >= 2) h = n.staff >= 2 ? 1 : 0;
          else if (use.length === 2) h = pi;
          else h = p.clef[1] === 'F' ? 1 : 0;
          mine.push({ m: n.m, s: starts[k] + n.off, d: n.d, h, sp: n.sp, tieS: n.tieS, tieE: n.tieE });
        }
      });
      // Join tied notes into one long note.
      mine.sort((a, b) => a.m - b.m || a.s - b.s);
      let prev = null;
      for (const n of mine) {
        if (prev && prev.m === n.m && prev.tieS && n.tieE && Math.abs(prev.s + prev.d - n.s) < 0.01) { prev.d = n.s + n.d - prev.s; prev.tieS = n.tieS; continue; }
        notes.push(n);
        prev = n;
      }
    });
    return PA.finishSong({ title, bpm: tempo || 100, ts, notes, bars: starts });
  };

  /* ---------- Compressed MusicXML (.mxl is a zip) ---------- */

  PA.decodeText = function (u8) {
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
    return new TextDecoder('utf-8').decode(u8);
  };

  PA.readMxl = async function (buffer) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let k = u8.length - 22; k >= Math.max(0, u8.length - 65600); k--) if (dv.getUint32(k, true) === 0x06054b50) { eocd = k; break; }
    if (eocd < 0) throw new Error('This file could not be opened.');
    const files = [];
    let p = dv.getUint32(eocd + 16, true);
    for (let k = dv.getUint16(eocd + 10, true); k > 0 && dv.getUint32(p, true) === 0x02014b50; k--) {
      const nameLen = dv.getUint16(p + 28, true);
      files.push({
        name: new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen)),
        method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), at: dv.getUint32(p + 42, true)
      });
      p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    const read = async f => {
      const from = f.at + 30 + dv.getUint16(f.at + 26, true) + dv.getUint16(f.at + 28, true);
      const data = u8.subarray(from, from + f.size);
      if (f.method === 0) return data;
      if (f.method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('This compressed file could not be opened here. Export it as uncompressed .musicxml instead.');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    };
    let target = null;
    const container = files.find(f => f.name === 'META-INF/container.xml');
    if (container) {
      const m = /full-path\s*=\s*["']([^"']+)["']/.exec(PA.decodeText(await read(container)));
      if (m) target = files.find(f => f.name === m[1]);
    }
    if (!target) target = files.find(f => /\.(musicxml|xml)$/i.test(f.name) && !f.name.startsWith('META-INF/'));
    if (!target) throw new Error('No score was found inside this file.');
    return PA.decodeText(await read(target));
  };

  /* ---------- Example pieces (all long out of copyright) ---------- */

  PA.DEMOS = [
    {
      id: 'ode', name: 'Ode to Joy', by: 'Beethoven', text: [
        'title: Ode to Joy', 'tempo: 96', 'time: 4/4',
        'RH: E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | E4/4. D4/8 D4/2',
        'LH: C3/1 | G2/1 | C3/1 | C3/2 G2/2',
        'RH: E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4/4. C4/8 C4/2',
        'LH: C3/1 | G2/1 | C3/1 | G2/2 C3/2',
        'RH: D4 D4 E4 C4 | D4 E4/8 F4/8 E4 C4 | D4 E4/8 F4/8 E4 D4 | C4 D4 G3/2',
        'LH: G2/1 | G2/2 C3/2 | G2/2 C3/4 G2/4 | C3/4 D3/4 G2/2',
        'RH: E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4/4. C4/8 C4/2',
        'LH: C3/1 | G2/1 | C3/1 | G2/2 C3/2'
      ].join('\n')
    },
    {
      id: 'twinkle', name: 'Twinkle, Twinkle', by: 'right hand only', text: [
        'title: Twinkle, Twinkle, Little Star', 'tempo: 90', 'time: 4/4',
        'RH: C4 C4 G4 G4 | A4 A4 G4/2 | F4 F4 E4 E4 | D4 D4 C4/2',
        'RH: G4 G4 F4 F4 | E4 E4 D4/2 | G4 G4 F4 F4 | E4 E4 D4/2',
        'RH: C4 C4 G4 G4 | A4 A4 G4/2 | F4 F4 E4 E4 | D4 D4 C4/2'
      ].join('\n')
    },
    {
      id: 'elise', name: 'Für Elise (opening)', by: 'Beethoven', text: [
        'title: Für Elise (opening)', 'tempo: 60', 'time: 3/8',
        'RH: E5/16 D#5/16 | E5/16 D#5/16 E5/16 B4/16 D5/16 C5/16 | A4/8 r/16 C4/16 E4/16 A4/16 | B4/8 r/16 E4/16 G#4/16 B4/16 | C5/8 r/16 E4/16 E5/16 D#5/16',
        'LH: r/8 | r/4. | A2/16 E3/16 A3/16 r/16 r/8 | E2/16 E3/16 G#3/16 r/16 r/8 | A2/16 E3/16 A3/16 r/16 r/8',
        'RH: E5/16 D#5/16 E5/16 B4/16 D5/16 C5/16 | A4/8 r/16 C4/16 E4/16 A4/16 | B4/8 r/16 E4/16 C5/16 B4/16 | A4/4 r/8',
        'LH: r/4. | A2/16 E3/16 A3/16 r/16 r/8 | E2/16 E3/16 G#3/16 r/16 r/8 | A2/16 E3/16 A3/16 r/16 r/8'
      ].join('\n')
    }
  ];
})(typeof window !== 'undefined' ? window : globalThis);
