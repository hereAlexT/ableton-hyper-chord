// F1 / F2: extract chords from an audio or MIDI track (whole track or an
// arrangement selection) into the master chord track or a fresh one.

import { AudioTrack, DataModelObject, MidiTrack, type ArrangementSelection, type Handle } from "@ableton-extensions/sdk";

import type { CremaClient } from "../analysis/crema/cremaClient.js";
import type { CremaStage } from "../analysis/crema/pipeline.js";
import { describeKey, detectKey, keyChoices, resolveKey, spellingForKey, weightsFromChords, weightsFromNotes, type KeyContext } from "../analysis/keyContext.js";
import { detectChordsFromNotes } from "../analysis/midiChords.js";
import type { ChordSegment } from "../analysis/types.js";
import { readKey } from "../chordTrack/keyFromSong.js";
import type { BeatRange, Ctx, LiveAudioTrack, LiveMidiTrack, LiveTrack } from "../chordTrack/liveTypes.js";
import { createChordTrack, findMasterChordTrack, getOrCreateMasterChordTrack } from "../chordTrack/masterTrack.js";
import { collectTrackNotes, wholeTrackRange } from "../chordTrack/trackRange.js";
import { chordText, prepareSegments, renameChords, writeChordClips, writeCuePoints } from "../chordTrack/writeChords.js";
import { SETTINGS } from "../settings.js";
import { loadExtractOptions, saveExtractOptions } from "../settingsStore.js";
import { chosenKey, fmtBarBeat, showChordListDialog, showMessage, withKeyMenu, type ChordListDialog } from "../ui/dialogs.js";
import { askExtractOptions } from "../ui/optionsDialog.js";
import type { Panel } from "../ui/panelServer.js";

export interface ExtractDeps {
  crema: CremaClient;
  panel: Panel;
}

type Target = "master" | "new";

export const MENU: Record<Target, string> = {
  master: "Extract Chords → Chord Track",
  new: "Extract Chords → New Track",
};

export function registerExtractCommands(context: Ctx, deps: ExtractDeps): void {
  const { commands, ui } = context;

  const trackCommand = (target: Target) => (arg: unknown) => {
    void run(context, deps, () => {
      const track = context.getObjectFromHandle(arg as Handle, DataModelObject);
      if (!(track instanceof AudioTrack || track instanceof MidiTrack)) throw new Error("Right-click an audio or MIDI track, then try again.");
      const range = wholeTrackRange(track);
      if (!range) throw new Error(`"${track.name}" has no clips in the Arrangement. Add a clip, or select a time range on another track.`);
      return { track, range };
    }, target);
  };

  const selectionCommand = (target: Target) => (arg: unknown) => {
    void run(context, deps, () => {
      const sel = arg as ArrangementSelection;
      const tracks = sel.selected_lanes
        .map((h) => context.getObjectFromHandle(h, DataModelObject))
        .filter((o): o is LiveAudioTrack | LiveMidiTrack => o instanceof AudioTrack || o instanceof MidiTrack);
      const track = tracks[0];
      if (!track) throw new Error("Select a time range on an audio or MIDI track in the Arrangement, then try again.");
      const range = { start: sel.time_selection_start, end: sel.time_selection_end };
      if (range.end - range.start <= 0) throw new Error("Select a time range in the Arrangement, then try again.");
      return { track, range };
    }, target);
  };

  commands.registerCommand("hyperchord.track.toMaster", trackCommand("master"));
  commands.registerCommand("hyperchord.track.toNew", trackCommand("new"));
  commands.registerCommand("hyperchord.selection.toMaster", selectionCommand("master"));
  commands.registerCommand("hyperchord.selection.toNew", selectionCommand("new"));

  const register = (scope: Parameters<typeof ui.registerContextMenuAction>[0], title: string, id: string) =>
    ui.registerContextMenuAction(scope, title, id).catch((e) => console.error(`hyper-chord: could not register "${title}" on ${scope}:`, e));

  for (const scope of ["AudioTrack", "MidiTrack"] as const) {
    void register(scope, MENU.master, "hyperchord.track.toMaster");
    void register(scope, MENU.new, "hyperchord.track.toNew");
  }
  for (const scope of ["AudioTrack.ArrangementSelection", "MidiTrack.ArrangementSelection"] as const) {
    // The time selection already says what the range is, so the titles match the whole-track ones.
    void register(scope, MENU.master, "hyperchord.selection.toMaster");
    void register(scope, MENU.new, "hyperchord.selection.toNew");
  }
}

async function run(
  context: Ctx,
  deps: ExtractDeps,
  resolve: () => { track: LiveAudioTrack | LiveMidiTrack; range: BeatRange },
  target: Target,
): Promise<void> {
  try {
    const { track, range } = resolve();
    await extractChords(context, deps, track, range, target);
  } catch (error) {
    console.error("hyper-chord: extract failed:", error);
    await showMessage(context, "Can’t Extract Chords", error instanceof Error ? error.message : String(error));
  }
}

export async function extractChords(
  context: Ctx,
  deps: ExtractDeps,
  source: LiveAudioTrack | LiveMidiTrack,
  range: BeatRange,
  target: Target,
): Promise<void> {
  const project = readKey(context.application.song);

  const master = findMasterChordTrack(context);
  if (target === "master" && master && master.handle.id === source.handle.id) {
    throw new Error(`That is the ${master.name} itself. Right-click the track you want to analyse.`);
  }

  const isAudio = source instanceof AudioTrack;
  // MIDI notes are known up front, so the dialog can already name the detected key; audio's comes after analysis.
  const notes = source instanceof MidiTrack ? collectTrackNotes(source, range) : [];
  const storage = context.environment.storageDirectory;
  const bars = `bars ${fmtBarBeat(range.start)}–${fmtBarBeat(range.end)}`;
  const opts = await askExtractOptions(context, {
    title: MENU[target],
    subtitle: `${source.name} · ${bars}`,
    source: isAudio ? "audio" : "midi",
    values: loadExtractOptions(storage),
    keyOptions: keyChoices(isAudio ? null : detectKey(weightsFromNotes(notes)), project),
  });
  if (!opts) {
    console.log("hyper-chord: extraction cancelled");
    return;
  }
  saveExtractOptions(storage, opts);

  console.log(
    `hyper-chord: extracting from "${source.name}" (${isAudio ? "audio" : "MIDI"}) beats ${range.start}–${range.end} → ${target} · ${JSON.stringify(opts)}`,
  );
  let segments: ChordSegment[];
  if (source instanceof AudioTrack) {
    const analysed = await analyzeAudioTrack(context, deps.crema, source, range);
    // The user cancelled the progress dialog: that's their choice, not an error.
    if (!analysed) return;
    segments = analysed;
  } else {
    console.log(`hyper-chord: ${notes.length} notes collected from ${source.arrangementClips.length} clips`);
    segments = detectChordsFromNotes(notes, {
      onsetTolerance: opts.onsetTolerance,
      inversions: opts.midiInversions,
      simplifyExtensions: opts.simplifyExtensions,
    });
  }
  console.log(`hyper-chord: ${segments.length} raw segments: ${segments.map((s) => s.label).join(" ")}`);
  const detected = detectKey(isAudio ? weightsFromChords(segments) : weightsFromNotes(notes));
  const key = resolveKey(opts.key, detected, project);
  const spelling = spellingForKey(key);

  const dest = target === "master" ? await getOrCreateMasterChordTrack(context) : await createChordTrack(context, `${SETTINGS.newTrackPrefix}${source.name}`);
  const writeOpts = {
    spelling,
    key,
    clearRange: target === "master" ? range : undefined,
    snapBeats: opts.snapBeats,
    minSegmentBeats: opts.minSegmentBeats,
    romanInClipName: opts.romanInClipName,
    voicingBase: SETTINGS.voicingBase,
  };
  const clips = await writeChordClips(context, dest, segments, writeOpts);
  const cues = SETTINGS.cuePoints && clips.length > 0 ? await writeCuePoints(context, segments, writeOpts) : [];

  const title = `${clips.length} chord${clips.length === 1 ? "" : "s"} → ${dest.name}`;
  const prepared = prepareSegments(segments, opts.snapBeats, opts.minSegmentBeats);
  const inKey = (k: KeyContext, subtitle: string) => summarize(title, subtitle, prepared, k, opts.romanInClipName);
  if (clips.length === 0) {
    const empty = inKey(key, `${source.name} · ${bars}`);
    empty.note = "No chords were detected in that range, so nothing was written.";
    deps.panel.publish(empty);
    await showChordListDialog(context, empty);
    return;
  }
  // The panel gets the key in its subtitle; the dialog shows it in the Key dropdown instead.
  deps.panel.publish(inKey(key, `${source.name} · ${describeKey(key)} · ${bars}`));
  const summary = withKeyMenu(keyChoices(detected, project), opts.key, `${source.name} · ${bars}`, (c) =>
    inKey(resolveKey(c, detected, project), `${source.name} · ${bars}`),
  );
  const chosen = chosenKey(await showChordListDialog(context, summary));
  if (!chosen || chosen === opts.key) return;
  saveExtractOptions(storage, { ...opts, key: chosen });
  const newKey = resolveKey(chosen, detected, project);
  if (describeKey(newKey) === describeKey(key)) return;
  // The chords were already written in the old key: rename them, notes stay as they are.
  renameChords(context, [...clips, ...cues], { spelling: spellingForKey(newKey), key: newKey, romanInClipName: opts.romanInClipName });
  console.log(`hyper-chord: renamed ${clips.length} clips to ${describeKey(newKey)}`);
}

/** Render pre-FX audio, run crema, and convert seconds to arrangement beats (constant tempo). */
async function analyzeAudioTrack(context: Ctx, crema: CremaClient, track: LiveAudioTrack, range: BeatRange): Promise<ChordSegment[] | null> {
  const tempo = context.application.song.tempo;
  const beatsPerSecond = tempo / 60;

  let cancelled = false;
  const result = (await context.ui.withinProgressDialog("Extracting chords…", { progress: 0 }, async (update, signal) => {
    signal.addEventListener("abort", () => (cancelled = true));
    await update(`Rendering "${track.name}"…`, 2);
    const audioPath = await context.resources.renderPreFxAudio(track, range.start, range.end);
    if (signal.aborted) return null;

    const weights: Record<CremaStage, [number, number]> = {
      resample: [10, 12],
      features: [12, 82],
      inference: [82, 92],
      decode: [92, 100],
    };
    const labels: Record<CremaStage, string> = {
      resample: "Preparing audio",
      features: "Computing harmonic CQT",
      inference: "Running chord model",
      decode: "Decoding chord sequence",
    };
    let pendingUpdate: Promise<void> = Promise.resolve();
    return crema.analyze(audioPath, {
      signal,
      onProgress: (stage, pct) => {
        const [lo, hi] = weights[stage];
        const overall = lo + ((hi - lo) * pct) / 100;
        pendingUpdate = pendingUpdate.then(() => update(`${labels[stage]}… ${pct}%`, Math.round(overall))).catch(() => {});
      },
    });
  }).catch((error: unknown) => {
    if (cancelled) return null;
    throw error;
  })) as Awaited<ReturnType<CremaClient["analyze"]>> | null;

  if (!result) return null;

  return result.segments.map((s) => ({
    start: range.start + s.start * beatsPerSecond,
    end: Math.min(range.end, range.start + s.end * beatsPerSecond),
    label: s.label,
    confidence: s.confidence,
  }));
}

export function summarize(title: string, subtitle: string, segments: ChordSegment[], key: KeyContext, roman = true): ChordListDialog {
  const spelling = spellingForKey(key);
  const nameOpts = { spelling, key, romanInClipName: roman };
  // MIDI detection is always certain, so its Confidence column would be blank.
  const showConfidence = segments.some((s) => s.confidence < 1);
  return {
    title,
    subtitle,
    columns: showConfidence ? ["Start", "End", "Chord", "Confidence"] : ["Start", "End", "Chord"],
    keys: showConfidence ? ["start", "end", "chord", "confidence"] : ["start", "end", "chord"],
    rows: segments.map((s) => ({
      start: fmtBarBeat(s.start),
      end: fmtBarBeat(s.end),
      chord: chordText(s.label, nameOpts),
      confidence: s.confidence < 1 ? `${Math.round(s.confidence * 100)}%` : "",
    })),
  };
}

export type { LiveTrack };
