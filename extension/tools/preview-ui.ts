// Walk every user journey in a browser, step by step, no Live needed.
// Dialogs are rendered by the real code; Live's own UI (menus, progress) is mocked.
// Buttons do nothing here: they post to Live's webview bridge.
//
//   npm run preview:ui

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";

import type { KeyContext } from "../src/analysis/keyContext.js";
import { describeKey, detectKey, keyChoices, weightsFromNotes } from "../src/analysis/keyContext.js";
import { MENU, summarize } from "../src/commands/extract.js";
import { whatsThisChordInKeys } from "../src/commands/whatsThisChord.js";
import { DEFAULT_EXTRACT_OPTIONS } from "../src/settingsStore.js";
import { fmtBarBeat, renderDialogHtml, type ChordListDialog } from "../src/ui/dialogs.js";
import { SETTINGS } from "../src/settings.js";
import { renderOptionsHtml } from "../src/ui/optionsDialog.js";
import { Panel } from "../src/ui/panelServer.js";

const key: KeyContext = { rootPc: 0, scaleName: "Major", intervals: [0, 2, 4, 5, 7, 9, 11], scaleMode: true };
const where = `Piano · ${describeKey(key)} · bars 1.1–9.1`;

const seg = (start: number, end: number, label: string, confidence = 1) => ({ start, end, label, confidence });
const progression = [seg(0, 4, "C:maj"), seg(4, 8, "A:min7"), seg(8, 10, "F:maj7"), seg(10, 12, "G:7"), seg(12, 16, "C:maj")];
const extractMidi = summarize(`${progression.length} chords → ${SETTINGS.masterTrackName}`, where, progression, key);
const extractAudio = summarize(
  `${progression.length} chords → ${SETTINGS.newTrackPrefix}Mix.wav`,
  `Mix.wav · ${describeKey(key)} · bars 1.1–9.1`,
  progression.map((s, i) => ({ ...s, confidence: [0.94, 0.72, 0.58, 0.81, 1][i]! })),
  key,
);
const extractEmpty: ChordListDialog = { ...summarize(`0 chords → ${SETTINGS.masterTrackName}`, where, [], key), note: "No chords were detected in that range, so nothing was written." };

const n = (pitch: number, startTime: number, duration = 1, selected = true) => ({ pitch, startTime, duration, selected });
const wtcOne = whatsThisChordInKeys(key, "detect", "Piano", [n(48, 0), n(64, 0), n(67, 0), n(71, 0)], fmtBarBeat);
const wtcMany = whatsThisChordInKeys(key, "detect", "Piano", [48, 52, 55, 55, 59, 62, 53, 57, 60, 64].map((p, i) => n(p, i < 3 ? 0 : i < 6 ? 1 : 2, 1, false)), fmtBarBeat);

// shortcut: error strings copied from src/commands/*.ts; update them here if those change.
const errorMsg = (title: string, message: string) => renderDialogHtml({ title, message });

type Page = { file: string; html: string; w: number; h: number };
type Step = { title: string; desc: string; issue?: string; page?: Page; mock?: string; url?: { href: string; w: number; h: number } };
type Journey = { title: string; entry: string; steps: Step[] };

const menu = (...items: string[]) => `<div class="menu">${items.map((i) => `<div>${i}</div>`).join("")}</div>`;
const live = (text: string) => `<div class="live">${text}</div>`;
const progress = (stage: string, pct: number) =>
  `<div class="progress"><b>Extracting chords…</b><span>${stage}</span><div class="bar"><i style="width:${pct}%"></i></div><button>Cancel</button></div>`;

const panel = new Panel(46322); // not 46321, so it can run beside the real extension
const panelUrl = await panel.start();
panel.publish(wtcMany);

const journeys: Journey[] = [
  {
    title: "流程一：提取和弦（MIDI）",
    entry: "右键 MIDI 轨道，或在 MIDI 轨上做时间选区后右键",
    steps: [
      { title: "右键菜单", desc: "整轨和时间选区用同样的两项，选区本身说明了范围。", mock: menu(MENU.master, MENU.new, "Open HyperChord Panel…") },
      {
        title: "出错时",
        desc: "标题说明哪个操作失败，正文说明下一步。其他可能：“…has no clips in the Arrangement. Add a clip, or select a time range on another track.” / “That is the Chord Track itself. Right-click the track you want to analyse.”",
        page: { file: "extract-error.html", html: errorMsg("Can’t Extract Chords", "Select a time range in the Arrangement, then try again."), w: 480, h: 220 },
      },
      {
        title: "选项",
        desc: "Key 默认从音符检测，也可选 Follow project 或指定调。预填上次的设置。回车 = Extract，Esc = Cancel；取消后安静结束，不弹框。",
        page: { file: "extract-options-midi.html", html: renderOptionsHtml({ title: MENU.master, subtitle: "Piano · bars 1.1–9.1", source: "midi", values: DEFAULT_EXTRACT_OPTIONS, keyOptions: keyChoices(detectKey(weightsFromNotes([48, 52, 55, 57, 60, 64].map((p) => n(p, 0)))), key) }), w: 560, h: 510 },
      },
      { title: "写入 Live", desc: "MIDI 瞬间完成，没有进度框。", issue: "SDK 不能选中或跳到轨道，所以没有 “Show Track”；靠结果标题说明写到了哪里。", mock: live("Chord Track 上出现和弦片段：<br><b>C · Am7 · Fmaj7 · G7 · C</b><br>同时写入 cue point") },
      { title: "结果", desc: "MIDI 检测是确定的，所以没有 Confidence 列。回车或 Esc = Done。", page: { file: "extract-result-midi.html", html: renderDialogHtml(extractMidi), w: 620, h: 460 } },
      { title: "结果（没检测到）", desc: "范围内没有和弦时。", page: { file: "extract-result-empty.html", html: renderDialogHtml(extractEmpty), w: 620, h: 460 } },
    ],
  },
  {
    title: "流程一 b：提取和弦（音频）",
    entry: "右键音频轨道，或在音频轨上做时间选区后右键",
    steps: [
      { title: "右键菜单", desc: "同 MIDI。", mock: menu(MENU.master, MENU.new, "Open HyperChord Panel…") },
      {
        title: "选项",
        desc: "音频只有较少的选项。Key 在分析完后按和弦检测。",
        page: { file: "extract-options-audio.html", html: renderOptionsHtml({ title: MENU.new, subtitle: "Mix.wav · bars 1.1–9.1", source: "audio", values: DEFAULT_EXTRACT_OPTIONS, keyOptions: keyChoices(null, key) }), w: 560, h: 390 },
      },
      { title: "进度（Live 原生）", desc: "依次：Rendering → Preparing audio → Computing harmonic CQT → Running chord model → Decoding chord sequence。点 Cancel：安静结束，不弹框。", mock: progress("Computing harmonic CQT… 42%", 46) },
      { title: "写入 Live", desc: "新建 “Chord Track - Mix.wav” 轨，写入和弦片段。", mock: live("新轨道 <b>Chord Track - Mix.wav</b><br>C · Am7 · Fmaj7 · G7 · C") },
      { title: "结果", desc: "Confidence 列显示模型置信度。", page: { file: "extract-result-audio.html", html: renderDialogHtml(extractAudio), w: 620, h: 460 } },
    ],
  },
  {
    title: "流程二：What's This Chord?",
    entry: "右键 MIDI clip；或在 MIDI 轨上做时间选区后右键",
    steps: [
      { title: "右键菜单", desc: "clip 上一项；时间选区上是 (Selection) 版本。", mock: menu("What's This Chord?", "What's This Chord? (Selection)", "Open HyperChord Panel…") },
      { title: "出错时", desc: "其他可能：“Select a time range on a MIDI track in the Arrangement, then try again.”", page: { file: "wtc-error.html", html: errorMsg("Can’t Name Chord", "Right-click a MIDI clip, then try again."), w: 480, h: 220 } },
      { title: "结果：一个和弦", desc: "选中了音符。标题就是和弦名，时间是歌曲里的 小节.拍，音符带八度（Live 记法 C3 = 60）。Key 下拉：默认检测，可切到 Follow project 或任意调，级数即时更新。", page: { file: "wtc-one.html", html: renderDialogHtml(wtcOne), w: 560, h: 380 } },
      { title: "结果：多个和弦", desc: "没选音符，分析整个 clip。", page: { file: "wtc-many.html", html: renderDialogHtml(wtcMany), w: 560, h: 380 } },
    ],
  },
  {
    title: "流程三：面板",
    entry: "右键 MIDI / 音频 clip，或 MIDI / 音频轨 → Open HyperChord Panel…",
    steps: [
      { title: "右键菜单", desc: "clip 和轨道上都有。", mock: menu("Open HyperChord Panel…") },
      { title: "浏览器面板", desc: "直接在浏览器打开，Live 里不再弹提示框。之后每个结果实时推送到这里。", url: { href: panelUrl, w: 620, h: 460 } },
    ],
  },
];

const out = path.resolve(".dev/preview");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const frame = (src: string, w: number, h: number) => `<iframe src="${src}" width="${w}" height="${h}"></iframe><small>${w}×${h}</small>`;
let stepNo = 0;
const body = journeys
  .map((j) => {
    stepNo = 0;
    const steps = j.steps
      .map((s) => {
        if (s.page) fs.writeFileSync(path.join(out, s.page.file), s.page.html);
        const view = s.page ? frame(s.page.file, s.page.w, s.page.h) : s.url ? frame(s.url.href, s.url.w, s.url.h) : s.mock!;
        return `<article><h3><span>${++stepNo}</span>${s.title}</h3><p>${s.desc}</p>${s.issue ? `<p class="issue">⚠ ${s.issue}</p>` : ""}${view}</article>`;
      })
      .join('<div class="arrow">→</div>');
    return `<section><h2>${j.title}</h2><p class="entry">入口：${j.entry}</p><div class="steps">${steps}</div></section>`;
  })
  .join("\n");

fs.writeFileSync(
  path.join(out, "index.html"),
  `<!DOCTYPE html><meta charset="utf-8"><title>HyperChord 用户流程</title>
<style>
body{font:13px -apple-system,system-ui,sans-serif;background:#1b1b1b;color:#ccc;margin:0;padding:24px}
h1{margin:0 0 4px;color:#fff}h2{color:#fff;margin:0 0 4px}.entry{margin:0 0 14px;color:#999}
section{margin-bottom:40px;padding-bottom:24px;border-bottom:1px solid #333}
.steps{display:flex;align-items:flex-start;gap:12px;overflow-x:auto;padding-bottom:12px}
article{flex:none;max-width:640px}h3{margin:0 0 6px;color:#eee;font-size:14px}
h3 span{display:inline-block;width:20px;height:20px;border-radius:50%;background:#f7b500;color:#000;text-align:center;line-height:20px;margin-right:6px;font-size:12px}
article p{margin:0 0 6px;max-width:480px;line-height:1.45}.issue{color:#ffb347}
.arrow{flex:none;align-self:center;font-size:22px;color:#666}
iframe{display:block;border:1px solid #555;background:#2a2a2a}small{color:#777}
.menu{width:300px;background:#e8e8e8;color:#111;border-radius:6px;padding:4px 0;box-shadow:0 4px 16px #0008}
.menu div{padding:4px 14px}.menu div:first-child{background:#2f6fd6;color:#fff}
.live{width:260px;padding:16px;border:1px dashed #666;border-radius:6px;line-height:1.6;color:#aaa}
.progress{width:360px;background:#3a3a3a;border-radius:6px;padding:16px;display:flex;flex-direction:column;gap:8px}
.progress .bar{height:6px;background:#222;border-radius:3px}.progress i{display:block;height:100%;background:#f7b500;border-radius:3px}
.progress button{align-self:flex-end}
</style>
<h1>HyperChord 用户流程</h1><p class="entry">对话框由真实代码渲染；虚线框和菜单是 Live 自己的界面（示意）。⚠ = 已知限制。</p>
${body}`,
);

const index = path.join(out, "index.html");
console.log(`Journeys: ${index}\nPanel:    ${panelUrl}\nRe-run after editing src/ui/*.html. Ctrl+C to stop.`);
setInterval(() => {}, 1 << 30); // Panel unrefs its server; keep the process alive for it
