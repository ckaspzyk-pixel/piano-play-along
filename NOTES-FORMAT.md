# Typing music for the Piano play-along

A piece is plain text: three header lines, then one line per hand.

```
title: Ode to Joy
tempo: 96
time: 4/4
RH: E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | E4/4. D4/8 D4/2
LH: C3/1 | G2/1 | C3/1 | C3/2 G2/2
```

- `tempo` is quarter-note beats per minute.
- `RH:` is the right hand (upper staff). `LH:` is the left hand (lower staff).

---

## Notes

A note is **letter + octave + length**: `C4/4`

**Octaves.** Middle C is `C4`. The number changes at C: `A3 B3 C4 D4`.

| Staff | Lines, bottom to top | Spaces, bottom to top |
|---|---|---|
| Treble | E4 G4 B4 D5 F5 | F4 A4 C5 E5 |
| Bass | G2 B2 D3 F3 A3 | A2 C3 E3 G3 |

Middle C sits on the ledger line between the two staves.

---

## Lengths

| Write | Note | Beats |
|---|---|---|
| `/1` | whole | 4 |
| `/2` | half | 2 |
| `/4` or nothing | quarter | 1 |
| `/8` | eighth | ½ |
| `/16` | sixteenth | ¼ |
| `/32` | thirty-second | ⅛ |

Add-ons go after the number:

| Write | Meaning | Example |
|---|---|---|
| `.` | dotted | `C4/4.` lasts 1½ beats |
| `t` | one note of a triplet | `C4/8t C4/8t C4/8t` fill one beat |
| `~` | tied into the next same note | `C4/2~ C4/4` is one 3-beat note |

---

## Chords and rests

| Write | Meaning |
|---|---|
| `[C4 E4 G4]/2` | chord, held for a half note |
| `r/4` | quarter rest |
| `r/1` | whole-bar rest in 4/4 |

---

## Sharps and flats

Put them right after the letter: `F#4`, `Bb3`.

The format has **no key signature**. Write the sharp or flat on every note it applies to, in every bar.

---

## Bars and hands

- Separate bars with `|`. The end of a line also ends a bar.
- Both hands need the **same number of bars**.
- A hand that is silent for a bar still needs a rest there.
- The first bar may be a short pickup bar.
- Long pieces: write an `RH:` line and an `LH:` line for each row of music. Later lines carry on from earlier ones.
- Two independent voices in one hand: add `RH2:` or `LH2:` with the same bars, using rests to fill.
- A line starting with `#` is a comment and is ignored.

---

## Loading it

**Paste:** press the piece title, open *Type or paste notes*, paste, press *Load these notes*.

**File:** save only the notes as a `.txt` file, press the title, then *Choose a file*.

The page says how many notes it loaded and lists anything it could not read.

---

## Check before loading

- [ ] Each bar adds up to the time signature, in both hands
- [ ] Both hands have the same number of bars
- [ ] Every flat and sharp from the key signature is written on its notes
- [ ] Octave numbers change at C, not at A
