import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { chipsFor, IMAGE_MARKER_RE, isLiveImage, parseImagePaste, setDraftTextProvider } from "./images.ts";
import { fenceAt, isInsideFence, listInfo, markdownStyles, paintRow, type LineStyles } from "./markdown.ts";
import type { ComposerSettings } from "./settings.ts";

const DOUBLE_ESC_MS = 500;
const LIST_INDENT = "  ";

/** Marks our factory so a /reload doesn't mistake it for another extension's editor. */
const FACTORY_TAG = Symbol.for("pi-rich-composer.factory");

/**
 * pi-tui internals the composer relies on (private in its typings). If a pi update renames any of
 * them, the composer is not installed instead of crashing pi.
 */
const REQUIRED_METHODS = [
  "handleInput",
  "handlePaste",
  "addNewLine",
  "insertTextAtCursor",
  "insertTextAtCursorInternal",
  "pushUndoSnapshot",
  "setCursorCol",
  "segment",
  "isShowingAutocomplete",
  "getLines",
  "getCursor",
  "setText",
] as const;
const REQUIRED_FIELDS = ["state", "lastWidth", "paddingX", "scrollOffset", "renderedVisibleLineCount"] as const;

type VisualRow = { logicalLine: number; startCol: number; length: number };

/** The wrapped rows of the text: `getVisualLayout` since pi 1.11, `buildVisualLineMap` before. */
function visualRows(editor: any): VisualRow[] {
  return typeof editor.getVisualLayout === "function"
    ? editor.getVisualLayout(editor.lastWidth).rows
    : editor.buildVisualLineMap(editor.lastWidth);
}

export function missingInternals(editor: object): string[] {
  const missing: string[] = REQUIRED_METHODS.filter((m) => typeof (editor as any)[m] !== "function");
  if (typeof (editor as any).getVisualLayout !== "function" && typeof (editor as any).buildVisualLineMap !== "function") {
    missing.push("getVisualLayout");
  }
  for (const f of REQUIRED_FIELDS) if (!(f in editor)) missing.push(f);
  const state = (editor as any).state;
  if (!state || !Array.isArray(state.lines) || typeof state.cursorLine !== "number" || typeof state.cursorCol !== "number") {
    if (!missing.includes("state")) missing.push("state");
  }
  return missing;
}

type EditorDeps = {
  cwd: string;
  settings: ComposerSettings;
  isIdle: () => boolean;
  /** Three-level Ctrl+O via pi-tool-ledger; false when it is not loaded (pi handles Ctrl+O). */
  cycleTools: () => boolean;
  theme: () => { getFgAnsi(color: string): string };
  /** Reports an internal error once; the editor keeps working with pi's default behaviour. */
  onError: (error: unknown) => void;
};

type Segment = { segment: string; index: number; input: string };

/**
 * The composer:
 * - Image paths dropped / pasted / inserted by Ctrl+V become `[Image #N]` chips that cursor
 *   movement, deletion, undo and wrapping treat as one unit (same mechanism as pi's `[paste #N]`).
 * - Double Escape with text in the composer clears it.
 * - Markdown: live highlighting, list/quote continuation on Shift+Enter, Tab/Backspace indent
 *   empty list items, Enter inside a closed ``` block adds a line, Enter after ``` closes the block.
 */
// @ts-expect-error -- overrides pi-tui methods that are private in its typings (segment, handlePaste, addNewLine)
export class ComposerEditor extends CustomEditor {
  private readonly kb: any;
  private readonly deps: EditorDeps;
  private lastEsc = 0;
  /** The last edit was a paste: Enter after a pasted opening fence sends instead of closing it. */
  private lastWasPaste = false;
  private styleCacheKey: string | null = null;
  private styleCache: LineStyles[] = [];

  constructor(tui: any, theme: any, kb: any, deps: EditorDeps) {
    super(tui, theme, kb);
    this.kb = kb;
    this.deps = deps;
  }

  /** pi-tui internals (private in typings, plain fields at runtime). */
  private get ed(): any {
    return this as any;
  }

  private get settings(): ComposerSettings {
    return this.deps.settings;
  }

  /** Runs a custom behaviour; on an internal error reports it and lets pi handle the key instead. */
  private guard(fn: () => boolean): boolean {
    try {
      return fn();
    } catch (error) {
      this.deps.onError(error);
      return false;
    }
  }

  // --- Image chips -------------------------------------------------------------

  /** Merge live `[Image #N]` chips into single segments, like pi-tui does for `[paste #N]`. */
  // @ts-ignore — private in pi-tui's typings
  protected override segment(text: string, mode?: "grapheme" | "word"): Iterable<Segment> {
    // @ts-ignore
    const base: Iterable<Segment> = super.segment(text, mode);
    if (!this.settings.images || !text.includes("[Image #")) return base;
    const spans: { start: number; end: number }[] = [];
    for (const m of text.matchAll(IMAGE_MARKER_RE)) {
      if (isLiveImage(Number(m[1]))) spans.push({ start: m.index!, end: m.index! + m[0].length });
    }
    if (spans.length === 0) return base;
    const out: Segment[] = [];
    let k = 0;
    for (const seg of base) {
      while (k < spans.length && spans[k]!.end <= seg.index) k++;
      const span = spans[k];
      if (span && seg.index >= span.start && seg.index < span.end) {
        if (seg.index === span.start) out.push({ segment: text.slice(span.start, span.end), index: span.start, input: text });
        continue;
      }
      // A word segment that straddles a chip boundary: keep it (rare; chips are padded with spaces).
      out.push(seg);
    }
    return out;
  }

  /** The whole text must be image paths; returns chips padded so they never stick to neighbours. */
  private replaceWithChips(text: string): string | null {
    if (!this.settings.images) return null;
    let paths: string[] | null;
    try {
      paths = parseImagePaste(text, this.deps.cwd);
    } catch (error) {
      this.deps.onError(error);
      return null; // never let a paste take pi down
    }
    if (!paths) return null;
    const chips = chipsFor(paths);
    const { before, after } = this.textAroundCursor();
    const lead = before && !/\s$/.test(before) ? " " : "";
    const trail = !/^\s/.test(after) ? " " : "";
    return lead + chips + trail;
  }

  private textAroundCursor(): { before: string; after: string } {
    const { line, col } = this.getCursor();
    const current = this.getLines()[line] ?? "";
    return { before: current.slice(0, col), after: current.slice(col) };
  }

  // Bracketed paste and terminal drag & drop (pi-tui buffers the whole paste first).
  // Overriding `handlePaste` keeps undo + large-paste collapsing.
  // @ts-ignore — private in pi-tui's typings
  protected override handlePaste(pasted: string): void {
    this.lastWasPaste = true;
    const replaced = this.replaceWithChips(pasted);
    // @ts-ignore
    super.handlePaste(replaced ?? pasted);
  }

  // Ctrl+V: pi inserts the copied file path or a temp file for clipboard images.
  override insertTextAtCursor(text: string): void {
    this.lastWasPaste = true;
    super.insertTextAtCursor(this.replaceWithChips(text) ?? text);
  }

  // --- Markdown: editing ---------------------------------------------------------

  private replaceCurrentLine(text: string, col: number): void {
    const ed = this.ed;
    ed.pushUndoSnapshot();
    ed.state.lines[ed.state.cursorLine] = text;
    ed.setCursorCol(col);
    ed.lastAction = null;
    ed.onChange?.(this.getText());
    this.tui.requestRender();
  }

  /** Prefix for the line after the cursor: list/quote continuation or code indentation. "" = none. */
  private continuationPrefix(): string | null {
    const ed = this.ed;
    const lines: string[] = ed.state.lines;
    const lineIdx: number = ed.state.cursorLine;
    const col: number = ed.state.cursorCol;
    const current = lines[lineIdx] ?? "";
    const before = current.slice(0, col);

    if (isInsideFence(lines, lineIdx)) {
      // Inside a code block: keep the current indentation (not on the opening ``` line).
      return /^\s{0,3}(```|~~~)/.test(current) ? "" : /^[ \t]*/.exec(before)![0];
    }
    if (!this.settings.markdown) return "";
    const info = listInfo(current);
    if (!info || col < info.prefix.length) return "";
    if (current.trim() === info.prefix.trim() && current.length === col) {
      // Empty item: end the list (or outdent one level) instead of adding another bullet.
      const outdented = info.isList && info.indent.length > 0;
      const at = info.quote.length;
      const text = outdented ? current.slice(0, at) + current.slice(at + Math.min(LIST_INDENT.length, info.indent.length)) : "";
      this.replaceCurrentLine(text, text.length);
      return null; // handled
    }
    return info.next;
  }

  /** Shift+Enter (and `\` + Enter): continue lists / quotes, keep code indentation. */
  // @ts-ignore — private in pi-tui's typings
  protected override addNewLine(): void {
    let prefix: string | null = "";
    try {
      prefix = this.continuationPrefix();
    } catch (error) {
      this.deps.onError(error);
      prefix = "";
    }
    if (prefix === null) return;
    // @ts-ignore
    super.addNewLine();
    if (!prefix) return;
    const ed = this.ed;
    const nextIdx: number = ed.state.cursorLine;
    ed.state.lines[nextIdx] = prefix + (ed.state.lines[nextIdx] ?? "");
    ed.setCursorCol(prefix.length);
    ed.onChange?.(this.getText());
  }

  /**
   * Enter in a code block:
   * - on an opening ``` with no closing fence after it: close the block and put the cursor inside;
   * - inside a closed block: add a line;
   * - inside an unclosed block (e.g. pasted text): send, as usual.
   */
  private handleFenceEnter(afterPaste: boolean): boolean {
    const ed = this.ed;
    const lines: string[] = ed.state.lines;
    const lineIdx: number = ed.state.cursorLine;
    const col: number = ed.state.cursorCol;
    if (ed.historyIndex >= 0) return false; // a recalled message: Enter sends it
    const fence = fenceAt(lines, lineIdx);
    if (!fence.inside) return false;
    if (fence.closed) {
      this.addNewLine();
      return true;
    }
    const current = lines[lineIdx] ?? "";
    if (!fence.opening || col !== current.length || afterPaste) return false;
    const m = /^(\s{0,3})(`{3,}|~{3,})/.exec(current)!;
    ed.pushUndoSnapshot();
    lines.splice(lineIdx + 1, 0, m[1]!, m[1]! + m[2]!);
    ed.state.cursorLine = lineIdx + 1;
    ed.setCursorCol(m[1]!.length);
    ed.lastAction = null;
    ed.onChange?.(this.getText());
    this.tui.requestRender();
    return true;
  }

  /**
   * Word motions treat a chip as one word. pi-tui sees the space inside `[Image #N]` as whitespace,
   * so Ctrl+W would otherwise take the chip and the word before it.
   */
  private handleChipWord(data: string): boolean {
    if (!this.settings.images) return false;
    const kb = this.kb;
    const back = kb.matches(data, "tui.editor.deleteWordBackward") || kb.matches(data, "tui.editor.cursorWordLeft");
    const fwd = kb.matches(data, "tui.editor.deleteWordForward") || kb.matches(data, "tui.editor.cursorWordRight");
    if (!back && !fwd) return false;
    const del = kb.matches(data, "tui.editor.deleteWordBackward") || kb.matches(data, "tui.editor.deleteWordForward");
    const { before, after } = this.textAroundCursor();
    const m = back ? /\[Image #(\d+)\][ \t]*$/.exec(before) : /^[ \t]*\[Image #(\d+)\]/.exec(after);
    if (!m || !isLiveImage(Number(m[1]))) return false;
    const ed = this.ed;
    const col: number = ed.state.cursorCol;
    const line: string = ed.state.lines[ed.state.cursorLine] ?? "";
    if (!del) {
      ed.lastAction = null;
      ed.setCursorCol(back ? col - m[0].length : col + m[0].length);
      this.tui.requestRender();
      return true;
    }
    const text = back ? line.slice(0, col - m[0].length) + line.slice(col) : line.slice(0, col) + line.slice(col + m[0].length);
    this.replaceCurrentLine(text, back ? col - m[0].length : col);
    return true;
  }

  /** Tab / Backspace right after an empty list marker indent / outdent the item. */
  private handleListIndent(data: string): boolean {
    if (!this.settings.markdown) return false;
    const kb = this.kb;
    const tab = kb.matches(data, "tui.input.tab");
    const backspace = kb.matches(data, "tui.editor.deleteCharBackward");
    if (!tab && !backspace) return false;

    const { line, col } = this.getCursor();
    const lines = this.getLines();
    const current = lines[line] ?? "";
    if (isInsideFence(lines, line)) return false;
    const info = listInfo(current);
    if (!info?.isList || col !== info.prefix.length) return false;
    // Only when the cursor sits right after the marker of an empty item.
    if (current.slice(col).trim().length > 0) return false;

    const at = info.quote.length; // where the indentation of the item starts
    if (tab) {
      this.replaceCurrentLine(current.slice(0, at) + LIST_INDENT + current.slice(at), col + LIST_INDENT.length);
      return true;
    }
    if (info.indent.length === 0) return false;
    const cut = Math.min(LIST_INDENT.length, info.indent.length);
    this.replaceCurrentLine(current.slice(0, at) + current.slice(at + cut), col - cut);
    return true;
  }

  // --- Markdown: highlighting --------------------------------------------------------

  override render(width: number): string[] {
    const rows = super.render(width);
    if (!this.settings.markdown) return rows;
    try {
      return this.highlight(rows, width);
    } catch (error) {
      this.deps.onError(error);
      return rows;
    }
  }

  private highlight(rows: string[], width: number): string[] {
    const ed = this.ed;
    const lines: string[] = ed.state.lines;
    const text = lines.join("\n");
    if (!/[`*_~#>\[|\-+]|\d[.)]|https?:/.test(text)) return rows;

    if (text !== this.styleCacheKey) {
      this.styleCache = markdownStyles(lines);
      if (this.settings.images) this.styleChips(lines);
      this.styleCacheKey = text;
    }
    const theme = this.deps.theme();
    const visual = visualRows(ed);
    const lead = Math.min(ed.paddingX ?? 0, Math.max(0, Math.floor((width - 1) / 2)));
    const count: number = ed.renderedVisibleLineCount ?? 0;
    const offset: number = ed.scrollOffset ?? 0;

    for (let r = 0; r < count; r++) {
      const vl = visual[offset + r];
      const rowIdx = r + 1; // row 0 is the top border
      if (!vl || rows[rowIdx] === undefined) continue;
      const styles = this.styleCache[vl.logicalLine];
      if (!styles || styles.length === 0) continue;
      rows[rowIdx] = paintRow(rows[rowIdx]!, lead, styles, vl.startCol, vl.length, theme);
    }
    return rows;
  }

  /** Live chips get the accent color so they read as attachments, not text. */
  private styleChips(lines: string[]): void {
    lines.forEach((line, i) => {
      if (!line.includes("[Image #")) return;
      const styles = this.styleCache[i]!;
      for (const m of line.matchAll(IMAGE_MARKER_RE)) {
        if (!isLiveImage(Number(m[1]))) continue;
        for (let k = m.index!; k < m.index! + m[0].length; k++) styles[k] = { fg: "accent" };
      }
    });
  }

  // --- Keys ----------------------------------------------------------------------

  override handleInput(data: string): void {
    const kb = this.kb;
    const ed = this.ed;
    // Mid-paste chunks belong to pi-tui's bracketed paste buffer.
    if (ed.isInPaste || data.includes("\x1b[200~")) {
      super.handleInput(data);
      return;
    }
    const afterPaste = this.lastWasPaste;
    this.lastWasPaste = false;

    // --- Ctrl+O cycles tool detail: collapsed → preview → full ---------------
    if (kb.matches(data, "app.tools.expand") && this.guard(() => this.deps.cycleTools())) return;

    // --- double Escape clears the composer ---------------------------------
    if (kb.matches(data, "app.interrupt")) {
      if (this.settings.doubleEscClear && this.deps.isIdle() && !this.isShowingAutocomplete() && this.getText().trim().length > 0) {
        const now = Date.now();
        if (now - this.lastEsc < DOUBLE_ESC_MS) {
          this.lastEsc = 0;
          this.setText("");
          this.tui.requestRender();
          return;
        }
        this.lastEsc = now;
      } else {
        this.lastEsc = 0;
      }
      super.handleInput(data);
      return;
    }

    if (!this.isShowingAutocomplete()) {
      // --- Markdown: Enter in code blocks ---------------------------------------
      if (
        this.settings.fenceEnter &&
        kb.matches(data, "tui.input.submit") &&
        !kb.matches(data, "tui.input.newLine") &&
        this.guard(() => this.handleFenceEnter(afterPaste))
      ) {
        return;
      }
      if (this.guard(() => this.handleListIndent(data))) return;
      if (this.guard(() => this.handleChipWord(data))) return;
    }

    // --- Drops from terminals without bracketed paste -----------------------
    // A multi-character chunk without escape sequences is a paste/drop, not typing.
    if (data.length > 1 && !data.includes("\x1b")) {
      const replaced = this.replaceWithChips(data);
      if (replaced) {
        super.insertTextAtCursor(replaced);
        this.lastWasPaste = true;
        return;
      }
    }

    super.handleInput(data);
  }
}

export function registerEditor(pi: ExtensionAPI, getSettings: () => ComposerSettings): void {
  let reported = false;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const settings = getSettings();
    reported = false;
    const onError = (error: unknown) => {
      if (reported) return;
      reported = true;
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`pi-rich-composer: internal error (${message}); falling back to pi's behaviour for that key`, "warning");
    };

    const previous = ctx.ui.getEditorComponent?.();
    if (previous && !(previous as any)[FACTORY_TAG]) {
      ctx.ui.notify("pi-rich-composer replaced the editor set by another extension; disable one of them to keep the other", "warning");
    }

    const factory = (tui: any, theme: any, keybindings: any) => {
      const editor = new ComposerEditor(tui, theme, keybindings, {
        cwd: ctx.cwd,
        settings,
        isIdle: () => ctx.isIdle(),
        cycleTools: () => {
          const req = { handled: false };
          pi.events.emit("tool-ledger:cycle", req); // pi-tool-ledger answers synchronously
          return req.handled;
        },
        theme: () => ctx.ui.theme,
        onError,
      });
      setDraftTextProvider(() => editor.getText());
      return editor;
    };
    (factory as any)[FACTORY_TAG] = true;

    // Probe the pi-tui internals once; if anything is missing keep pi's own editor.
    try {
      const probe = factory({ requestRender() {}, terminal: { rows: 24, columns: 80 } }, { borderColor: (s: string) => s, selectList: {} }, { matches: () => false, getKeys: () => [] });
      const missing = missingInternals(probe);
      if (missing.length > 0) {
        ctx.ui.notify(`pi-rich-composer is disabled: this pi version changed editor internals (${missing.join(", ")})`, "warning");
        return;
      }
    } catch (error) {
      ctx.ui.notify(`pi-rich-composer is disabled: ${error instanceof Error ? error.message : String(error)}`, "warning");
      return;
    }

    ctx.ui.setEditorComponent(factory);
  });
}
