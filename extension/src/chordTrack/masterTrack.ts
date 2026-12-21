import { MidiTrack } from "@ableton-extensions/sdk";

import { SETTINGS } from "../settings.js";
import type { Ctx, LiveMidiTrack } from "./liveTypes.js";

/** The singleton chord track, found by name; created (and named) if missing. */
export async function getOrCreateMasterChordTrack(context: Ctx): Promise<LiveMidiTrack> {
  const existing = findMasterChordTrack(context);
  if (existing) {
    if (existing.name !== SETTINGS.masterTrackName) existing.name = SETTINGS.masterTrackName;
    return existing;
  }
  return createChordTrack(context, SETTINGS.masterTrackName);
}

export function findMasterChordTrack(context: Ctx): LiveMidiTrack | null {
  const midi = context.application.song.tracks.filter((t): t is LiveMidiTrack => t instanceof MidiTrack);
  return midi.find((t) => t.name === SETTINGS.masterTrackName) ?? midi.find((t) => t.name === SETTINGS.legacyMasterTrackName) ?? null;
}

export async function createChordTrack(context: Ctx, name: string): Promise<LiveMidiTrack> {
  const track = await context.application.song.createMidiTrack();
  track.name = name;
  return track;
}
