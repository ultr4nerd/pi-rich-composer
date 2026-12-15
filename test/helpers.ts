/**
 * Test host: pi's real keybindings and a real ComposerEditor (through the extension's own
 * session_start wiring), with a fake TUI. Exercises the actual pi-tui editor underneath.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setKeybindings } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import richComposer from "../src/index.ts";

export const kb = KeybindingsManager.create(mkdtempSync(join(tmpdir(), "pi-rich-composer-agent-")));
setKeybindings(kb as any);

// 1x1 PNG
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

export const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[@-~]|\x1b_[^\x07]*\x07/g, "");
export const KEY = { BS: "\x7f", UNDO: "\x1f", ENTER: "\r", SHIFT_ENTER: "\n", TAB: "\t", ESC: "\x1b", LEFT: "\x1b[D", RIGHT: "\x1b[C", CTRL_W: "\x17" };

type Handler = (event: any, ctx: any) => unknown;

export async function host(settings: Record<string, unknown> = {}, opts: { previousEditor?: unknown } = {}) {
  const handlers = new Map<string, Handler[]>();
  const notes: { message: string; level: string }[] = [];
  let factory: any;
  const pi = {
    on: (e: string, h: Handler) => handlers.set(e, [...(handlers.get(e) ?? []), h]),
    registerCommand() {},
    getSettings: () => ({ richComposer: settings }),
    events: { emit() {}, on() {} },
  } as unknown as ExtensionAPI;
  richComposer(pi);
  const ctx: any = {
    mode: "tui",
    hasUI: true,
    cwd: tmpdir(),
    isIdle: () => true,
    model: { id: "test", input: ["text", "image"] },
    ui: {
      theme: { getFgAnsi: () => "\x1b[38;5;2m" },
      getEditorComponent: () => opts.previousEditor,
      setEditorComponent: (f: any) => (factory = f),
      notify: (message: string, level: string) => notes.push({ message, level }),
    },
  };
  for (const h of handlers.get("session_start") ?? []) await h({}, ctx);

  const tui: any = { terminal: { rows: 40, columns: 60 }, requestRender() {} };
  const theme: any = {
    borderColor: (s: string) => s,
    selectList: { selectedPrefix: (s: string) => s, selectedText: (s: string) => s, description: (s: string) => s, scrollInfo: (s: string) => s, noMatch: (s: string) => s },
  };
  const editor = () => {
    const e = factory(tui, theme, kb);
    e.focused = true;
    const submitted: string[] = [];
    e.onSubmit = (t: string) => submitted.push(t);
    return Object.assign(e, { submitted });
  };
  const input = async (text: string) => {
    let out: any = { action: "continue" };
    for (const h of handlers.get("input") ?? []) out = await h({ text, source: "interactive", images: [] }, ctx);
    return out;
  };
  return { factory: () => factory, editor, input, notes };
}

export const type = (e: any, text: string) => {
  for (const ch of text) e.handleInput(ch);
};
export const paste = (e: any, text: string) => e.handleInput(`\x1b[200~${text}\x1b[201~`);
