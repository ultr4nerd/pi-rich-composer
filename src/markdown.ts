/**
 * Markdown helpers for the composer:
 * - `markdownStyles` tokenizes the composer lines into per-character styles (pure, cached by caller).
 * - `applyStyles` paints already-rendered editor rows without touching cursor/escape sequences.
 * - `listContinuation` / `isInsideFence` drive the editing behaviour (lists, code fences).
 */

export type Style = { fg?: string; b?: boolean; i?: boolean; s?: boolean; u?: boolean };
export type LineStyles = (Style | undefined)[];

type ThemeLike = { getFgAnsi(color: string): string };

// ---------------------------------------------------------------------------
// Block-level regexes
// ---------------------------------------------------------------------------

const FENCE_RE = /^(\s{0,3})(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^\s{0,3}#{1,6}(?=\s|$)/;
const HR_RE = /^\s{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE_RE = /^(?:\s{0,3}>[ \t]?)+/;
const LIST_RE = /^(\s*)([-*+]|\d{1,3}[.)])([ \t]+)(\[[ xX]\](?=\s|$)[ \t]*)?/;
const TABLE_RE = /^\s*\|/;

type Fence = { char: string; len: number } | null;

/** Updates fence state for one line. Returns the new state and whether the line is a fence delimiter. */
function stepFence(line: string, fence: Fence): { fence: Fence; delimiter: boolean } {
  const m = FENCE_RE.exec(line);
  if (!m) return { fence, delimiter: false };
  const marker = m[2]!;
  if (!fence) {
    if (marker[0] === "`" && m[3]!.includes("`")) return { fence, delimiter: false };
    return { fence: { char: marker[0]!, len: marker.length }, delimiter: true };
  }
  if (marker[0] === fence.char && marker.length >= fence.len && m[3]!.trim() === "") return { fence: null, delimiter: true };
  return { fence, delimiter: false };
}

export type FenceInfo = {
  /** The line is the opening fence or inside a code block. */
  inside: boolean;
  /** The line is the opening fence itself. */
  opening: boolean;
  /** A closing fence follows. */
  closed: boolean;
};

/** Where `line` sits relative to ``` / ~~~ code blocks. */
export function fenceAt(lines: string[], line: number): FenceInfo {
  let fence: Fence = null;
  let openLine = -1;
  for (let i = 0; i <= line && i < lines.length; i++) {
    const step = stepFence(lines[i] ?? "", fence);
    if (!fence && step.fence) openLine = i;
    fence = step.fence;
  }
  if (!fence) return { inside: false, opening: false, closed: false };
  for (let i = line + 1; i < lines.length; i++) {
    const step = stepFence(lines[i] ?? "", fence);
    if (step.fence === null) return { inside: true, opening: openLine === line, closed: true };
    fence = step.fence;
  }
  return { inside: true, opening: openLine === line, closed: false };
}

/** True when the cursor line is the opening fence or inside an unclosed code block. */
export function isInsideFence(lines: string[], cursorLine: number): boolean {
  let fence: Fence = null;
  for (let i = 0; i <= cursorLine && i < lines.length; i++) fence = stepFence(lines[i] ?? "", fence).fence;
  return fence !== null;
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

function paint(styles: LineStyles, from: number, to: number, style: Style, merge = false): void {
  for (let k = from; k < to; k++) styles[k] = merge ? { ...styles[k], ...style } : style;
}

function overlaps(protectedMask: boolean[], from: number, to: number): boolean {
  for (let k = from; k < to; k++) if (protectedMask[k]) return true;
  return false;
}

const MARK: Style = { fg: "dim" };

function inline(line: string, start: number, styles: LineStyles): void {
  const prot: boolean[] = [];
  const text = line;

  const each = (re: RegExp, fn: (m: RegExpExecArray, at: number, end: number) => void) => {
    re.lastIndex = start;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const at = m.index;
      const end = at + m[0].length;
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      if (!overlaps(prot, at, end)) fn(m, at, end);
    }
  };

  // `code` spans first: nothing inside them is markdown.
  each(/(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (m, at, end) => {
    const d = m[1]!.length;
    paint(styles, at, at + d, MARK);
    paint(styles, at + d, end - d, { fg: "mdCode" });
    paint(styles, end - d, end, MARK);
    for (let k = at; k < end; k++) prot[k] = true;
  });

  // [text](url) and ![alt](url)
  each(/!?\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, at, end) => {
    const open = m[0].startsWith("!") ? 2 : 1;
    const textEnd = at + open + m[1]!.length;
    paint(styles, at, at + open, MARK);
    paint(styles, at + open, textEnd, { fg: "mdLink", u: true }, true);
    paint(styles, textEnd, textEnd + 2, MARK);
    paint(styles, textEnd + 2, end - 1, { fg: "mdLinkUrl" });
    paint(styles, end - 1, end, MARK);
    for (let k = at; k < end; k++) prot[k] = true;
  });

  // Bare URLs.
  each(/\bhttps?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"]/g, (_m, at, end) => {
    paint(styles, at, end, { fg: "mdLinkUrl", u: true });
    for (let k = at; k < end; k++) prot[k] = true;
  });

  // **bold** / __bold__
  each(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, (m, at, end) => {
    if (m[1] === "__" && (/\w/.test(text[at - 1] ?? "") || /\w/.test(text[end] ?? ""))) return;
    paint(styles, at, at + 2, MARK);
    paint(styles, at + 2, end - 2, { b: true }, true);
    paint(styles, end - 2, end, MARK);
  });

  // *italic* / _italic_
  each(/(?<![\w*])\*(?![\s*])([^*\n]*?[^\s*])?\*(?![\w*])|(?<![\w_])_(?![\s_])([^_\n]*?[^\s_])?_(?![\w_])/g, (_m, at, end) => {
    paint(styles, at, at + 1, MARK);
    paint(styles, at + 1, end - 1, { i: true }, true);
    paint(styles, end - 1, end, MARK);
  });

  // ~~strike~~
  each(/~~(?=\S)(.+?)(?<=\S)~~/g, (_m, at, end) => {
    paint(styles, at, at + 2, MARK);
    paint(styles, at + 2, end - 2, { s: true }, true);
    paint(styles, end - 2, end, MARK);
  });
}

/** Per-character styles for every logical line. */
export function markdownStyles(lines: string[]): LineStyles[] {
  const out: LineStyles[] = [];
  let fence: Fence = null;

  for (const line of lines) {
    const styles: LineStyles = new Array(line.length);
    out.push(styles);
    if (line.length === 0) {
      fence = stepFence(line, fence).fence;
      continue;
    }

    const step = stepFence(line, fence);
    const wasInside = fence !== null;
    fence = step.fence;
    if (step.delimiter) {
      paint(styles, 0, line.length, { fg: "mdCodeBlockBorder" });
      continue;
    }
    if (wasInside) {
      paint(styles, 0, line.length, { fg: "mdCodeBlock" });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      paint(styles, 0, line.length, { fg: "mdHeading", b: true });
      inline(line, heading[0].length, styles);
      continue;
    }

    if (HR_RE.test(line)) {
      paint(styles, 0, line.length, { fg: "mdHr" });
      continue;
    }

    let offset = 0;
    const quote = QUOTE_RE.exec(line);
    if (quote) {
      offset = quote[0].length;
      paint(styles, 0, offset, { fg: "mdQuoteBorder" });
      paint(styles, offset, line.length, { fg: "mdQuote", i: true });
    }

    const list = LIST_RE.exec(line.slice(offset));
    if (list) {
      const markerStart = offset + list[1]!.length;
      const markerEnd = markerStart + list[2]!.length;
      paint(styles, markerStart, markerEnd, { fg: "mdListBullet" });
      offset += list[0].length;
      const box = list[4];
      if (box) {
        const boxStart = offset - box.length;
        paint(styles, boxStart, boxStart + 3, { fg: "mdListBullet" });
        if (/x/i.test(box[1]!)) paint(styles, offset, line.length, { fg: "dim", s: true });
      }
    }

    if (TABLE_RE.test(line)) {
      for (let k = 0; k < line.length; k++) if (line[k] === "|") styles[k] = MARK;
    }

    inline(line, offset, styles);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Painting rendered rows
// ---------------------------------------------------------------------------

const RESET = "\x1b[39;22;23;24;29m";

function styleKey(s: Style | undefined): string {
  if (!s) return "";
  return `${s.fg ?? ""}|${s.b ? 1 : 0}${s.i ? 1 : 0}${s.s ? 1 : 0}${s.u ? 1 : 0}`;
}

function styleOpen(s: Style, theme: ThemeLike): string {
  let out = "";
  if (s.fg) {
    try {
      out += theme.getFgAnsi(s.fg);
    } catch {
      /* unknown token in this theme */
    }
  }
  if (s.b) out += "\x1b[1m";
  if (s.i) out += "\x1b[3m";
  if (s.u) out += "\x1b[4m";
  if (s.s) out += "\x1b[9m";
  return out;
}

/** Length of the escape sequence starting at `i` (CSI, APC/OSC/DCS), or 0. */
function escapeLength(str: string, i: number): number {
  if (str[i] !== "\x1b") return 0;
  const kind = str[i + 1];
  if (kind === "[") {
    let j = i + 2;
    while (j < str.length && !/[@-~]/.test(str[j]!)) j++;
    return j - i + 1;
  }
  if (kind === "_" || kind === "]" || kind === "P") {
    for (let j = i + 2; j < str.length; j++) {
      if (str[j] === "\x07") return j - i + 1;
      if (str[j] === "\x1b" && str[j + 1] === "\\") return j - i + 2;
    }
    return str.length - i;
  }
  return 2;
}

/**
 * Paints one rendered editor row. `lead` = number of padding columns before the text,
 * `lineStyles`/`startCol` locate the row inside its logical line, `length` = row text length.
 */
export function paintRow(row: string, lead: number, lineStyles: LineStyles, startCol: number, length: number, theme: ThemeLike): string {
  let out = "";
  let plain = 0;
  let current = "";
  for (let i = 0; i < row.length; ) {
    const esc = escapeLength(row, i);
    if (esc) {
      out += row.slice(i, i + esc);
      i += esc;
      continue;
    }
    const col = plain - lead;
    const style = col >= 0 && col < length ? lineStyles[startCol + col] : undefined;
    const key = styleKey(style);
    if (key !== current) {
      if (current) out += RESET;
      if (style && key) out += styleOpen(style, theme);
      current = key;
    }
    out += row[i];
    plain++;
    i++;
  }
  if (current) out += RESET;
  return out;
}

// ---------------------------------------------------------------------------
// Editing helpers
// ---------------------------------------------------------------------------

const CONTINUE_RE = /^((?:\s{0,3}>[ \t]?)*)(?:(\s*)([-*+]|\d{1,3}[.)])([ \t]+)(\[[ xX]\][ \t]+)?)?/;

export type ListInfo = {
  /** Full prefix as typed (indent + quote + marker + checkbox). */
  prefix: string;
  /** Prefix for the next line (incremented number, unchecked box). */
  next: string;
  /** Blockquote prefix (`> `) before the list marker, if any. */
  quote: string;
  /** Leading whitespace of the list marker (for indent/outdent). */
  indent: string;
  isList: boolean;
};

/** Detects a list item / blockquote prefix at the start of `line`. */
export function listInfo(line: string): ListInfo | null {
  const m = CONTINUE_RE.exec(line);
  if (!m) return null;
  const quote = m[1] ?? "";
  const hasQuote = quote.includes(">");
  if (!m[3] && !hasQuote) return null;
  if (!m[3]) return { prefix: quote, next: quote, quote, indent: "", isList: false };

  // `---` / `***` are rules, not list items.
  if (HR_RE.test(line.slice(quote.length))) return null;

  const indent = m[2] ?? "";
  const marker = m[3];
  const space = m[4] ?? " ";
  const box = m[5];
  let nextMarker = marker;
  const num = /^(\d+)([.)])$/.exec(marker);
  if (num) nextMarker = `${Number(num[1]) + 1}${num[2]}`;
  const nextBox = box ? `[ ]${box.slice(3)}` : "";
  return {
    prefix: m[0],
    next: `${quote}${indent}${nextMarker}${space}${nextBox}`,
    quote,
    indent,
    isList: true,
  };
}
