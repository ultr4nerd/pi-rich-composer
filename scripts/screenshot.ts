/**
 * Renders the README / pi.dev gallery image: the real composer (ComposerEditor on pi-tui's editor)
 * with pi's dark theme, showing markdown highlighting and an image chip.
 *
 *   node scripts/screenshot.ts > docs/screenshot.svg
 *   rsvg-convert -z 2 docs/screenshot.svg -o docs/screenshot.png
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setKeybindings } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { initTheme, theme } from "../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import richComposer from "../src/index.ts";

initTheme("dark");
const COLS = 72;
const kb = KeybindingsManager.create(mkdtempSync(join(tmpdir(), "rc-shot-")));
setKeybindings(kb as any);

const handlers = new Map<string, ((e: any, c: any) => unknown)[]>();
const pi = {
  on: (e: string, h: any) => handlers.set(e, [...(handlers.get(e) ?? []), h]),
  registerCommand() {},
  getSettings: () => ({}),
  events: { emit() {}, on() {} },
} as unknown as ExtensionAPI;
richComposer(pi);
let factory: any;
const ctx = { mode: "tui", hasUI: true, cwd: tmpdir(), isIdle: () => true, ui: { theme, getEditorComponent: () => undefined, setEditorComponent: (f: any) => (factory = f), notify() {} } };
for (const h of handlers.get("session_start") ?? []) await h({}, ctx);

const shot = join(mkdtempSync(join(tmpdir(), "rc-img-")), "login-redirect.png");
writeFileSync(shot, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"));
const editor = factory({ requestRender() {}, terminal: { rows: 40, columns: COLS } }, { borderColor: (s: string) => theme.fg("borderMuted", s), selectList: {} }, kb);
editor.setText(["## Fix the **login** redirect", "", "Steps to reproduce, see `auth/callback.ts`:", "- [x] sign in with *Google*", "- [ ] land on https://app.example.com/home", "> it loops back to `/login`", "", "```ts", "if (!session) redirect(\"/login\");", "```", "Screenshot: "].join("\n"));
editor.handleInput(`\x1b[200~${shot}\x1b[201~`);
editor.focused = false;
const lines: string[] = editor.render(COLS);

// ---------- ANSI → SVG ----------

const FONT = 13.5;
const CW = FONT * 0.6;
const MONO = "'Geist Mono', 'JetBrains Mono', 'SF Mono', Menlo, monospace";
const DEFAULT_FG = "#dfe1e6";
type Run = { col: number; text: string; fg: string; bg?: string; bold: boolean; italic: boolean; under: boolean; strike: boolean };

function parse(line: string): Run[] {
  const runs: Run[] = [];
  let fg = DEFAULT_FG;
  let bg: string | undefined;
  let bold = false;
  let italic = false;
  let under = false;
  let strike = false;
  let col = 0;
  let buf = "";
  let start = 0;
  const flush = () => {
    if (buf) runs.push({ col: start, text: buf, fg, bg, bold, italic, under, strike });
    buf = "";
    start = col;
  };
  for (let i = 0; i < line.length; ) {
    if (line[i] === "\x1b" && line[i + 1] === "[") {
      const end = line.indexOf("m", i);
      const codes = line.slice(i + 2, end).split(";").map(Number);
      flush();
      for (let k = 0; k < codes.length; k++) {
        const c = codes[k];
        if (c === 0) [fg, bg, bold, italic, under, strike] = [DEFAULT_FG, undefined, false, false, false, false];
        else if (c === 3) italic = true;
        else if (c === 4) under = true;
        else if (c === 9) strike = true;
        else if (c === 23) italic = false;
        else if (c === 24) under = false;
        else if (c === 29) strike = false;
        else if (c === 1) bold = true;
        else if (c === 22) bold = false;
        else if (c === 39) fg = DEFAULT_FG;
        else if (c === 49) bg = undefined;
        else if ((c === 38 || c === 48) && codes[k + 1] === 2) {
          const v = `rgb(${codes[k + 2]},${codes[k + 3]},${codes[k + 4]})`;
          if (c === 38) fg = v;
          else bg = v;
          k += 4;
        }
      }
      i = end + 1;
      continue;
    }
    if (line[i] === "\x1b") {
      i = line.indexOf("\x07", i) + 1 || line.length; // OSC
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i)!);
    buf += ch;
    col++;
    i += ch.length;
  }
  flush();
  return runs;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function drawLine(line: string, x: number, y: number): string {
  let out = "";
  for (const r of parse(line)) {
    if (r.bg) out += `<rect x="${(x + r.col * CW).toFixed(1)}" y="${y - 15}" width="${(r.text.length * CW).toFixed(1)}" height="22" fill="${r.bg}"/>`;
    const deco = [r.under ? "underline" : "", r.strike ? "line-through" : ""].filter(Boolean).join(" ");
    const weight = (r.bold ? ' font-weight="700"' : "") + (r.italic ? ' font-style="italic"' : "") + (deco ? ` text-decoration="${deco}"` : "");
    let seg = "";
    let segCol = r.col;
    const flushSeg = (col: number) => {
      if (seg.trim()) out += `<text x="${(x + segCol * CW).toFixed(1)}" y="${y}" fill="${r.fg}"${weight} xml:space="preserve">${esc(seg)}</text>`;
      seg = "";
      segCol = col;
    };
    [...r.text].forEach((ch, j) => {
      const col = r.col + j;
      const cx = x + col * CW;
      if (ch === "▮" || ch === "─" || ch === "│") {
        flushSeg(col + 1);
        if (ch === "▮") out += `<rect x="${(cx + 1.4).toFixed(1)}" y="${y - 10.5}" width="${(CW - 2.8).toFixed(1)}" height="12" rx="1.6" fill="${r.fg}"/>`;
        else if (ch === "─") out += `<rect x="${cx.toFixed(1)}" y="${y - 4.5}" width="${(CW + 0.2).toFixed(1)}" height="1" fill="${r.fg}"/>`;
        else out += `<rect x="${(cx + CW / 2 - 0.5).toFixed(1)}" y="${y - 15}" width="1" height="22" fill="${r.fg}"/>`;
        return;
      }
      if (!seg) segCol = col;
      seg += ch;
    });
    flushSeg(0);
  }
  return out;
}

const LH = 22;
const PAD_X = 20;
const PAD_Y = 18;
const BG = "#101218";
const width = Math.round(PAD_X * 2 + COLS * CW);
const height = PAD_Y * 2 + lines.length * LH;
let body = "";
lines.forEach((l, i) => (body += drawLine(l, PAD_X, PAD_Y + i * LH + 15)));
process.stdout.write(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<rect width="${width}" height="${height}" rx="8" fill="${BG}"/>
<g font-family="${MONO}" font-size="${FONT}">${body}</g>
</svg>
`);
process.exit(0);
