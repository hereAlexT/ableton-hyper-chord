import dialogHtml from "./dialog.html";

import type { Ctx } from "../chordTrack/liveTypes.js";
import { sanitize } from "../settingsStore.js";

export interface ChordRow {
  start: string;
  end: string;
  chord: string;
  roman?: string | null;
  notes?: string;
  confidence?: string;
}

export interface ChordListDialog {
  title: string;
  subtitle?: string;
  rows?: ChordRow[];
  /** Header labels, parallel to `keys`. */
  columns?: string[];
  /** Which ChordRow fields to render, in order. Default: start, end, chord, roman, notes. */
  keys?: string[];
  note?: string;
  message?: string;
  /** A Key dropdown in the header; each option carries the dialog in that key. */
  keyMenu?: { selected: string; options: { value: string; label: string; view: Pick<ChordListDialog, "title" | "subtitle" | "rows"> }[] };
}

export function renderDialogHtml(data: ChordListDialog): string {
  // `</script>` inside JSON would end the inline script early.
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const token = "/*__HYPERCHORD_DATA__*/ null";
  if (!dialogHtml.includes(token)) throw new Error("dialog.html is missing the data placeholder");
  return dialogHtml.replace(token, json);
}

/** Resolves with the dialog's result JSON, or "" if it failed or was closed without one. */
export async function showChordListDialog(context: Ctx, data: ChordListDialog, width = 620, height = 460): Promise<string> {
  const url = `data:text/html,${encodeURIComponent(renderDialogHtml(data))}`;
  try {
    return await context.ui.showModalDialog(url, width, height);
  } catch (error) {
    console.error("hyper-chord: dialog failed:", error);
    return "";
  }
}

/** Attach a Key dropdown: `build` renders the dialog in one key choice; the dropdown's views share `subtitle`. */
export function withKeyMenu(
  choices: { value: string; label: string }[],
  selected: string,
  subtitle: string,
  build: (choice: string) => ChordListDialog,
): ChordListDialog {
  const options = choices.map(({ value, label }) => {
    const r = build(value);
    return { value, label, view: { title: r.title, subtitle, rows: r.rows } };
  });
  const sel = options.some((o) => o.value === selected) ? selected : "detect";
  return { ...build(sel), keyMenu: { selected: sel, options } };
}

/** The key choice a dialog closed with, if it is a valid one. */
export function chosenKey(raw: string): string | null {
  let key: unknown;
  try {
    key = (JSON.parse(raw) as { key?: unknown }).key;
  } catch {
    return null;
  }
  return typeof key === "string" && sanitize({ key }).key === key ? key : null;
}

export async function showMessage(context: Ctx, title: string, message: string, note?: string): Promise<void> {
  await showChordListDialog(context, { title, message, note }, 480, 220);
}

export function fmtBeat(beat: number): string {
  return (Math.round(beat * 1000) / 1000).toString();
}

/** Bar.beat for a 4/4 grid, 1-based like Live's ruler. */
export function fmtBarBeat(beat: number, beatsPerBar = 4): string {
  const bar = Math.floor(beat / beatsPerBar) + 1;
  const b = beat - (bar - 1) * beatsPerBar;
  const whole = Math.floor(b) + 1;
  const frac = b - Math.floor(b);
  return frac > 1e-6 ? `${bar}.${whole}.${Math.round(frac * 4 + 1)}` : `${bar}.${whole}`;
}
