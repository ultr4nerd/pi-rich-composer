import { detectSupportedImageMimeTypeFromFile, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { getNativeClipboard } from "@earendil-works/pi-tui";
import { statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { ComposerSettings } from "./settings.ts";

/**
 * Claude Code-style image attachments:
 * - Dropping image files or pasting their paths turns them into `[Image #N]` chips,
 *   but only when the pasted text is nothing but image paths (a pasted command that
 *   mentions a .png stays text).
 * - Ctrl+V with an image on the clipboard does the same (pi writes a temp file, we pick it up).
 * - Image bytes are read right away, so temp files can disappear without breaking the attachment.
 * - On submit, chips are renumbered #1..#k in order of appearance and (optionally) carry their path,
 *   so the model knows which file each image is. A sent chip's attachment is dropped, and ids are
 *   never reused, so a `[Image #N]` typed later never re-attaches an old image.
 * - Chips deleted from a draft are evicted oldest-first once too many images are held.
 */

/** Formats pi accepts as image input. Others (BMP, TIFF, HEIC) would be dropped by pi. */
const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp)$/i;
const MAX_PASTE_CHARS = 8192;
const MAX_IMAGES_PER_PASTE = 20;
/** Held attachments beyond these limits are evicted oldest-first (unless still in the draft). */
const MAX_HELD_IMAGES = 40;
const MAX_HELD_BYTES = 200 * 1024 * 1024;

export const IMAGE_MARKER_RE = /\[Image #(\d+)\]/g;

type Platform = NodeJS.Platform;
type Attachment = { label: string; path: string; image: Promise<ImageContent>; bytes: number };

const attachments = new Map<number, Attachment>();
// Never reset: an id is never reused, so stale markers (typed by hand, recalled from history) don't match.
let nextId = 1;
let notifyError: (message: string) => void = () => {};
/** Current composer text, so eviction never drops a chip that is still in the draft. */
let draftText: () => string = () => "";
let limits = { maxImageBytes: 20 * 1024 * 1024 };

export function configureImages(settings: Pick<ComposerSettings, "maxImageMB">): void {
  limits = { maxImageBytes: settings.maxImageMB * 1024 * 1024 };
}

export function clearImages(): void {
  attachments.clear();
}

export function setDraftTextProvider(fn: () => string): void {
  draftText = fn;
}

/** Drops the attachments of chips that were just sent. Chips in other drafts or queued messages stay. */
export function releaseImages(text: string): void {
  for (const m of text.matchAll(IMAGE_MARKER_RE)) attachments.delete(Number(m[1]));
}

function evict(): void {
  const total = () => [...attachments.values()].reduce((sum, a) => sum + a.bytes, 0);
  if (attachments.size <= MAX_HELD_IMAGES && total() <= MAX_HELD_BYTES) return;
  let draft = "";
  try {
    draft = draftText();
  } catch {
    /* no editor */
  }
  const keep = new Set([...draft.matchAll(IMAGE_MARKER_RE)].map((m) => Number(m[1])));
  for (const id of [...attachments.keys()].sort((a, b) => a - b)) {
    if (attachments.size <= MAX_HELD_IMAGES && total() <= MAX_HELD_BYTES) break;
    if (!keep.has(id)) attachments.delete(id);
  }
}

export function isLiveImage(id: number): boolean {
  return attachments.has(id);
}

export function setImageErrorReporter(fn: (message: string) => void): void {
  notifyError = fn;
}

// ---------------------------------------------------------------------------
// Path detection
// ---------------------------------------------------------------------------

function isScreenshotThumbnailPath(path: string): boolean {
  return path.includes("/TemporaryItems/NSIRD_screencaptureui_");
}

/** Temp files whose path means nothing to the model (clipboard images, screenshot thumbnails). */
function isTransientPath(path: string): boolean {
  return isScreenshotThumbnailPath(path) || (path.startsWith(tmpdir()) && /pi-clipboard-/.test(basename(path)));
}

const POSIX_START_RE = /^(?:@?(?:~\/|\.{1,2}\/|\/)|file:\/\/)/;
const WIN_START_RE = /^(?:@?(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/])|file:\/\/)/;

export function normalizePath(raw: string, cwd: string, platform: Platform = process.platform): string {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  let value = raw.trim();
  if (value.startsWith("@")) value = value.slice(1);
  if (value.startsWith("file://")) {
    try {
      return fileURLToPath(value, { windows });
    } catch {
      value = value.slice("file://".length);
      try {
        value = decodeURIComponent(value);
      } catch {
        /* malformed escape: keep it literal */
      }
    }
  }
  if (!windows) value = value.replace(/\\(.)/g, "$1"); // shell escapes from drag & drop
  if (value === "~") value = homedir();
  if (/^~[\\/]/.test(value)) value = path.resolve(homedir(), value.slice(2));
  return path.isAbsolute(value) ? value : path.resolve(cwd, value);
}

function isImageFile(path: string): boolean {
  if (!IMAGE_EXT_RE.test(path)) return false;
  if (isScreenshotThumbnailPath(path)) return true; // may be unreadable until Full Disk Access
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * If `text` consists only of image paths (as a drag & drop or a pasted path does), returns them;
 * otherwise null. Paths may be quoted, shell-escaped, `file://` URLs, or contain unescaped spaces
 * (some terminals don't escape them): a candidate only counts if the file exists.
 */
export function parseImagePaste(text: string, cwd: string, platform: Platform = process.platform): string[] | null {
  if (text.length > MAX_PASTE_CHARS) return null;
  const startRe = platform === "win32" ? WIN_START_RE : POSIX_START_RE;
  const paths: string[] = [];
  let i = 0;
  const n = text.length;
  const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

  while (i < n) {
    while (i < n && isSpace(text[i])) i++;
    if (i >= n) break;
    if (paths.length >= MAX_IMAGES_PER_PASTE) return null;

    const quote = text[i];
    if (quote === '"' || quote === "'") {
      const close = text.indexOf(quote, i + 1);
      if (close < 0) return null;
      const raw = text.slice(i + 1, close);
      if (raw.includes("\n") || !startRe.test(raw)) return null;
      const path = normalizePath(raw, cwd, platform);
      if (!isImageFile(path)) return null;
      paths.push(path);
      i = close + 1;
      if (i < n && !isSpace(text[i])) return null;
      continue;
    }

    if (!startRe.test(text.slice(i, i + 8))) return null;
    // Try each whitespace boundary whose prefix ends in an image extension; take the first real file.
    let found = -1;
    for (let j = i + 1; j <= n; j++) {
      const ch = text[j];
      if (ch === "\n" || ch === "\r" || j === n || isSpace(ch)) {
        if (j < n && platform !== "win32" && text[j - 1] === "\\" && ch === " ") continue; // escaped space
        const raw = text.slice(i, j);
        if (IMAGE_EXT_RE.test(raw)) {
          const path = normalizePath(raw, cwd, platform);
          if (isImageFile(path)) {
            paths.push(path);
            found = j;
            break;
          }
        }
        if (ch === "\n" || ch === "\r") break;
      }
    }
    if (found < 0) return null;
    i = found;
  }
  return paths.length > 0 ? paths : null;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function readClipboardImage(): Promise<ImageContent | null> {
  try {
    const bytes = await getNativeClipboard()?.getImage();
    if (!bytes || bytes.length === 0) return null;
    return { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: "image/png" };
  } catch {
    return null;
  }
}

function describeLoadError(path: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: string } | null)?.code ?? "";
  if (isScreenshotThumbnailPath(path) && (code === "EACCES" || code === "EPERM" || code === "ENOENT")) {
    return `${basename(path)}: macOS blocks reading the floating screenshot thumbnail. Give your terminal "Full Disk Access", or copy the screenshot and paste it with Ctrl+V.`;
  }
  return `${basename(path)}: ${message}`;
}

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

async function loadImage(path: string): Promise<ImageContent> {
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("not a file");
    if (info.size > limits.maxImageBytes) throw new Error(`too large (${mb(info.size)}, limit ${mb(limits.maxImageBytes)})`);
    const mimeType = await detectSupportedImageMimeTypeFromFile(path).catch(() => null);
    if (!mimeType) throw new Error("not a PNG, JPEG, GIF or WebP image");
    const bytes = await readFile(path);
    return { type: "image", data: bytes.toString("base64"), mimeType };
  } catch (error) {
    // Dragging the floating screenshot thumbnail usually also puts it on the clipboard.
    if (isScreenshotThumbnailPath(path)) {
      const fromClipboard = await readClipboardImage();
      if (fromClipboard) return fromClipboard;
    }
    throw new Error(describeLoadError(path, error));
  }
}

/** Register an image and return its marker. Bytes start loading immediately. */
export function attachImage(path: string): string {
  const id = nextId++;
  const image = loadImage(path);
  const attachment: Attachment = { label: basename(path), path, image, bytes: 0 };
  image.then(
    (img) => {
      attachment.bytes = img.data.length;
      evict();
    },
    (error) => notifyError(error instanceof Error ? error.message : String(error)),
  );
  attachments.set(id, attachment);
  evict();
  return `[Image #${id}]`;
}

/** Chips for every path, space separated. */
export function chipsFor(paths: string[]): string {
  return paths.map(attachImage).join(" ");
}

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------

/** Rewrites chips for sending: renumbers them, adds paths, and collects their images. */
export async function resolveChips(
  text: string,
  existingImages: number,
  includePaths: boolean,
): Promise<{ text: string; images: ImageContent[] } | null> {
  const order: number[] = [];
  for (const m of text.matchAll(IMAGE_MARKER_RE)) {
    const id = Number(m[1]);
    if (attachments.has(id) && !order.includes(id)) order.push(id);
  }
  if (order.length === 0) return null;

  const results = await Promise.allSettled(order.map((id) => attachments.get(id)!.image));
  const images: ImageContent[] = [];
  const label = new Map<number, string>();
  let n = existingImages;
  order.forEach((id, k) => {
    const attachment = attachments.get(id)!;
    const result = results[k]!;
    if (result.status === "fulfilled") {
      images.push(result.value);
      const where = includePaths && !isTransientPath(attachment.path) ? `: ${attachment.path}` : "";
      label.set(id, `[Image #${++n}${where}]`);
    } else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      label.set(id, `[image unavailable: ${reason}]`);
    }
  });
  const out = text.replace(IMAGE_MARKER_RE, (marker, idStr: string) => label.get(Number(idStr)) ?? marker);
  return { text: out, images };
}

// ---------------------------------------------------------------------------
// Extension wiring
// ---------------------------------------------------------------------------

export function registerImages(pi: ExtensionAPI, getSettings: () => ComposerSettings): void {
  pi.on("session_start", (_event, ctx) => {
    clearImages();
    configureImages(getSettings());
    if (ctx.hasUI) setImageErrorReporter((message) => ctx.ui.notify(message, "error"));
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return { action: "continue" };
    try {
      const resolved = await resolveChips(event.text, event.images?.length ?? 0, getSettings().imagePaths);
      if (!resolved) return { action: "continue" };
      if (resolved.images.length > 0 && ctx.hasUI && ctx.model && !ctx.model.input?.includes("image")) {
        ctx.ui.notify(`The current model (${ctx.model.id}) may not accept images`, "warning");
      }
      return { action: "transform", text: resolved.text, images: [...(event.images ?? []), ...resolved.images] };
    } finally {
      releaseImages(event.text); // sent: free the bytes and retire these ids
    }
  });

  pi.registerCommand("image", {
    description: "Attach images to the composer as [Image #N]. Usage: /image path.png [more paths]",
    handler: async (args, ctx) => {
      let paths = parseImagePaste(args, ctx.cwd);
      if (!paths && ctx.hasUI) {
        const entered = await ctx.ui.input("Image path", "Drop an image here or paste a path");
        if (entered) paths = parseImagePaste(entered.trim(), ctx.cwd);
      }
      if (!paths) {
        ctx.ui.notify("No PNG, JPEG, GIF or WebP file found at that path", "error");
        return;
      }
      const current = ctx.ui.getEditorText?.() ?? "";
      ctx.ui.setEditorText(`${current}${current && !/\s$/.test(current) ? " " : ""}${chipsFor(paths)} `);
    },
  });
}
