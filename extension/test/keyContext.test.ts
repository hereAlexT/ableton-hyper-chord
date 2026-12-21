import { describe, expect, it } from "vitest";

import { describeKey, detectKey, keyChoices, resolveKey, romanNumeral, spellingForKey, weightsFromChords, weightsFromNotes, type KeyContext } from "../src/analysis/keyContext.js";

const major = (rootPc: number, name = "Major"): KeyContext => ({ rootPc, scaleName: name, intervals: [0, 2, 4, 5, 7, 9, 11], scaleMode: true });
const minor = (rootPc: number): KeyContext => ({ rootPc, scaleName: "Minor", intervals: [0, 2, 3, 5, 7, 8, 10], scaleMode: true });

describe("keyContext", () => {
  it("picks flats for flat keys and sharps otherwise", () => {
    expect(spellingForKey(major(0))).toBe("sharp"); // C
    expect(spellingForKey(major(7))).toBe("sharp"); // G
    expect(spellingForKey(major(5))).toBe("flat"); // F
    expect(spellingForKey(major(10))).toBe("flat"); // Bb
    expect(spellingForKey(major(6))).toBe("sharp"); // F#
    expect(spellingForKey(minor(3))).toBe("flat"); // Eb minor
    expect(spellingForKey(minor(9))).toBe("sharp"); // A minor
    expect(spellingForKey(minor(2))).toBe("flat"); // D minor (rel. F)
  });

  it("describes keys", () => {
    expect(describeKey(major(10))).toBe("Bb Major");
    expect(describeKey(minor(6))).toBe("F# Minor");
  });

  it("gives roman numerals in a major key", () => {
    const c = major(0);
    expect(romanNumeral("C:maj", c)).toBe("I");
    expect(romanNumeral("A:min7", c)).toBe("vi7");
    expect(romanNumeral("G:7", c)).toBe("V7");
    expect(romanNumeral("B:hdim7", c)).toBe("viiø7");
    expect(romanNumeral("F:maj/3", c)).toBe("IV/3");
    expect(romanNumeral("A#:maj", c)).toBe("bVII");
    expect(romanNumeral("F#:dim", c)).toBe("#iv°");
    expect(romanNumeral("N", c)).toBeNull();
  });

  it("gives roman numerals in a minor key", () => {
    const a = minor(9);
    expect(romanNumeral("A:min", a)).toBe("i");
    expect(romanNumeral("C:maj", a)).toBe("III");
    expect(romanNumeral("E:7", a)).toBe("V7");
    expect(romanNumeral("G:maj", a)).toBe("VII");
  });
});

describe("key detection", () => {
  const notes = (pitches: number[], dur = 1) => pitches.map((pitch, i) => ({ pitch, startTime: i, duration: dur }));

  it("finds E minor from an Em–C–G–D progression weighted on Em", () => {
    // Em Em C G D: E G B / C E G / G B D / D F# A
    const w = weightsFromNotes([...notes([52, 55, 59], 2), ...notes([48, 52, 55]), ...notes([55, 59, 62]), ...notes([50, 54, 57])]);
    expect(describeKey(detectKey(w)!)).toBe("E Minor");
  });

  it("finds C major from a C major scale with a strong tonic", () => {
    expect(describeKey(detectKey(weightsFromNotes([...notes([60, 62, 64, 65, 67, 69, 71]), ...notes([60, 64, 67], 3)]))!)).toBe("C Major");
  });

  it("works from chord labels for audio", () => {
    const seg = (start: number, end: number, label: string) => ({ start, end, label, confidence: 1 });
    const w = weightsFromChords([seg(0, 8, "A:min"), seg(8, 12, "F:maj"), seg(12, 16, "G:maj"), seg(16, 20, "E:maj")]);
    expect(describeKey(detectKey(w)!)).toBe("A Minor");
  });

  it("ignores muted notes and returns null with nothing to go on", () => {
    expect(detectKey(weightsFromNotes([{ pitch: 60, startTime: 0, duration: 1, muted: true }]))).toBeNull();
  });

  it("resolves the user's choice", () => {
    const project = major(0);
    const detected = minor(4);
    expect(resolveKey("detect", detected, project)).toBe(detected);
    expect(resolveKey("detect", null, project)).toBe(project);
    expect(resolveKey("project", detected, project)).toBe(project);
    expect(describeKey(resolveKey("10:major", detected, project))).toBe("Bb Major");
    expect(resolveKey("nonsense", detected, project)).toBe(detected);
  });

  it("lists detected, project, then 24 keys", () => {
    const c = keyChoices(minor(4), major(0));
    expect(c.slice(0, 2).map((o) => o.label)).toEqual(["Detected: E Minor", "Follow project: C Major"]);
    expect(c).toHaveLength(26);
  });
});
