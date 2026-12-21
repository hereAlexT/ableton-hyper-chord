// The Live Set's key (Song.rootNote / scaleName / scaleIntervals) decides how
// chords are written: sharps or flats, and the Roman-numeral function.

import { QUALITIES, parseHarte, pcName, pitchClassesOf, type Spelling } from "./chordLabel.js";
import type { ChordSegment, MidiNote } from "./types.js";

export interface KeyContext {
  /** 0 (C) .. 11 (B). */
  rootPc: number;
  scaleName: string;
  /** Semitone offsets from the root, e.g. [0,2,4,5,7,9,11]. */
  intervals: number[];
  /** Whether Live's Scale Mode toggle is on. Informational only. */
  scaleMode: boolean;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const NUMERALS = ["I", "II", "III", "IV", "V", "VI", "VII"];
/** Major keys conventionally written with flats: F, Bb, Eb, Ab, Db. (Gb/F# is decided by context.) */
const FLAT_MAJORS = new Set([5, 10, 3, 8, 1]);

/** Whether the scale reads as minor: has a minor third and no major third. */
export function isMinorLike(key: KeyContext): boolean {
  return key.intervals.includes(3) && !key.intervals.includes(4);
}

/** Sharps or flats, from the key's relative major on the circle of fifths. */
export function spellingForKey(key: KeyContext): Spelling {
  const minor = isMinorLike(key);
  const majorRoot = ((minor ? key.rootPc + 3 : key.rootPc) % 12 + 12) % 12;
  if (FLAT_MAJORS.has(majorRoot)) return "flat";
  if (majorRoot === 6) return minor ? "flat" : "sharp"; // Eb minor vs F# major
  return "sharp";
}

export function describeKey(key: KeyContext): string {
  return `${pcName(key.rootPc, spellingForKey(key))} ${key.scaleName || (isMinorLike(key) ? "Minor" : "Major")}`;
}

/**
 * Roman-numeral function of a Harte label in the key, e.g. `vi7`, `bVII`,
 * `V7/3`. Non-diatonic roots get a `b`/`#` prefix relative to the nearest
 * scale degree. Returns null for N/X.
 */
export function romanNumeral(label: string, key: KeyContext): string | null {
  const p = parseHarte(label);
  if (p.kind !== "chord") return null;
  const ref = key.intervals.length === 7 ? key.intervals : MAJOR;
  const degree = ((p.rootPc - key.rootPc) % 12 + 12) % 12;

  let numeral: string;
  const idx = ref.indexOf(degree);
  if (idx >= 0) numeral = NUMERALS[idx]!;
  else {
    // Chromatic root. A note that belongs to the parallel major is a raised
    // scale degree (#III, #VI, #VII in minor); the tritone is #IV; everything
    // else is a lowered upper neighbour (bII, bIII, bVI, bVII).
    const up = ref.indexOf((degree + 1) % 12);
    const down = ref.indexOf((degree + 11) % 12);
    const raised = MAJOR.includes(degree) && ref !== MAJOR;
    if (down >= 0 && (raised || up === 4)) numeral = `#${NUMERALS[down]}`;
    else if (up >= 0) numeral = `b${NUMERALS[up]}`;
    else if (down >= 0) numeral = `#${NUMERALS[down]}`;
    else numeral = `?${degree}`;
  }

  const q = QUALITIES[p.quality];
  const minorLike = q ? q.minorLike : false;
  const body = minorLike ? numeral.toLowerCase() : numeral;
  const suffix = q ? q.roman : p.quality;
  const bass = p.bassSemitones ? `/${degreeName(p.bassSemitones)}` : "";
  return `${body}${suffix}${bass}`;
}

function degreeName(semitones: number): string {
  const names = ["1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7"];
  return names[semitones] ?? String(semitones);
}

// Krumhansl–Kessler probe-tone profiles, tonic first.
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NATURAL_MINOR = [0, 2, 3, 5, 7, 8, 10];

export function keyOf(rootPc: number, minor: boolean): KeyContext {
  return { rootPc: ((rootPc % 12) + 12) % 12, scaleName: minor ? "Minor" : "Major", intervals: minor ? NATURAL_MINOR : MAJOR, scaleMode: false };
}

/** Best-correlating major or minor key for a 12-bin pitch-class weight histogram; null when it is empty. */
export function detectKey(weights: number[]): KeyContext | null {
  if (!weights.some((w) => w > 0)) return null;
  let best: KeyContext | null = null;
  let bestR = -Infinity;
  for (const minor of [false, true]) {
    const profile = minor ? KK_MINOR : KK_MAJOR;
    for (let root = 0; root < 12; root++) {
      const r = pearson(weights, weights.map((_, pc) => profile[(pc - root + 12) % 12]!));
      if (r > bestR) [bestR, best] = [r, keyOf(root, minor)];
    }
  }
  return best;
}

function pearson(a: number[], b: number[]): number {
  const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Sounding time per pitch class. */
export function weightsFromNotes(notes: MidiNote[]): number[] {
  const w = new Array<number>(12).fill(0);
  for (const n of notes) if (!n.muted) w[((n.pitch % 12) + 12) % 12]! += n.duration;
  return w;
}

/** For audio there are no notes, only chords: weight each chord tone by the chord's length. */
export function weightsFromChords(segments: ChordSegment[]): number[] {
  const w = new Array<number>(12).fill(0);
  for (const s of segments) for (const pc of pitchClassesOf(s.label)) w[pc]! += s.end - s.start;
  return w;
}

/** `detect`, `project`, or an explicit key such as `4:minor`. */
export type KeyChoice = string;

export function resolveKey(choice: KeyChoice, detected: KeyContext | null, project: KeyContext): KeyContext {
  if (choice === "project") return project;
  const m = /^(\d{1,2}):(major|minor)$/.exec(choice);
  if (m && Number(m[1]) < 12) return keyOf(Number(m[1]), m[2] === "minor");
  return detected ?? project;
}

/** Dropdown entries: detected, project, then all 24 keys. */
export function keyChoices(detected: KeyContext | null, project: KeyContext): { value: KeyChoice; label: string }[] {
  const fixed: { value: KeyChoice; label: string }[] = [];
  for (const minor of [false, true]) for (let root = 0; root < 12; root++) fixed.push({ value: `${root}:${minor ? "minor" : "major"}`, label: describeKey(keyOf(root, minor)) });
  return [
    { value: "detect", label: detected ? `Detected: ${describeKey(detected)}` : "Detect automatically" },
    { value: "project", label: `Follow project: ${describeKey(project)}` },
    ...fixed,
  ];
}
