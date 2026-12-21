import { MidiTrack } from "@ableton-extensions/sdk";
import { describe, expect, it } from "vitest";

import { findMasterChordTrack, getOrCreateMasterChordTrack } from "../src/chordTrack/masterTrack.js";
import type { Ctx } from "../src/chordTrack/liveTypes.js";

const track = (name: string) => {
  const t = Object.create(MidiTrack.prototype);
  Object.defineProperty(t, "name", { value: name, writable: true });
  return t;
};
const ctx = (...names: string[]) => ({ application: { song: { tracks: names.map(track) } } }) as unknown as Ctx;

describe("chord track lookup", () => {
  it("prefers the current name over the legacy one", () => {
    expect(findMasterChordTrack(ctx("Master Chord Track", "Chord Track"))?.name).toBe("Chord Track");
  });

  it("does not match per-source chord tracks", () => {
    expect(findMasterChordTrack(ctx("Chord Track - Piano"))).toBeNull();
  });

  it("adopts and renames a legacy Master Chord Track", async () => {
    const c = ctx("Bass", "Master Chord Track");
    const t = await getOrCreateMasterChordTrack(c);
    expect(t.name).toBe("Chord Track");
  });
});
