import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { chipsFor, clearImages, configureImages, isLiveImage, normalizePath, parseImagePaste, releaseImages, resolveChips, setDraftTextProvider } from "../src/images.ts";
import { PNG } from "./helpers.ts";

let dir: string;
let shot: string;
let spaced: string;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-rich-composer-"));
  shot = join(dir, "shot.png");
  spaced = join(dir, "with space.png");
  writeFileSync(shot, PNG);
  writeFileSync(spaced, PNG);
  writeFileSync(join(dir, "notes.txt"), "hi");
  writeFileSync(join(dir, "fake.png"), "not an image");
  writeFileSync(join(dir, "pic.tiff"), PNG);
});
after(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  clearImages();
  configureImages({ maxImageMB: 20 });
});

describe("parseImagePaste", () => {
  it("accepts text made only of image paths: bare, quoted, escaped, unescaped spaces, file://", () => {
    const text = `${shot} "${spaced}" ${spaced.replace(/ /g, "\\ ")}\n${spaced} file://${shot}`;
    assert.deepEqual(parseImagePaste(text, dir), [shot, spaced, spaced, spaced, shot]);
  });

  it("resolves relative paths against cwd", () => {
    assert.deepEqual(parseImagePaste("./shot.png", dir), [shot]);
  });

  it("rejects text that is not only image paths", () => {
    assert.equal(parseImagePaste(`cp ${shot} ./public/`, dir), null);
    assert.equal(parseImagePaste(`${shot} please`, dir), null);
    assert.equal(parseImagePaste(`look at ${shot}`, dir), null);
    assert.equal(parseImagePaste("hello", dir), null);
    assert.equal(parseImagePaste("", dir), null);
  });

  it("rejects missing files, non-images and formats pi can't send", () => {
    assert.equal(parseImagePaste(join(dir, "nope.png"), dir), null);
    assert.equal(parseImagePaste(join(dir, "notes.txt"), dir), null);
    assert.equal(parseImagePaste(join(dir, "pic.tiff"), dir), null);
  });

  it("does not throw on malformed file:// URLs", () => {
    assert.equal(parseImagePaste("file:///tmp/%zz.png", dir), null);
  });

  it("stays fast on long pastes full of path-like tokens", () => {
    const text = Array.from({ length: 800 }, (_, i) => `/a${i}.png`).join(" ");
    const t0 = performance.now();
    assert.equal(parseImagePaste(text, dir), null);
    assert.ok(performance.now() - t0 < 100, "under 100 ms");
  });
});

describe("eviction", () => {
  it("holds at most 40 images, dropping the oldest that are not in the draft", () => {
    const first = chipsFor([shot]);
    setDraftTextProvider(() => `keep ${first}`);
    const chips = Array.from({ length: 45 }, () => chipsFor([shot]));
    const live = (c: string) => isLiveImage(Number(/#(\d+)/.exec(c)![1]));
    assert.equal(live(first), true, "a chip in the draft is never evicted");
    assert.equal(live(chips[0]!), false);
    assert.equal(live(chips[44]!), true);
    assert.equal([first, ...chips].filter(live).length, 40);
    setDraftTextProvider(() => "");
  });
});

describe("normalizePath on Windows", () => {
  it("keeps backslashes and understands drive letters", () => {
    assert.equal(normalizePath("C:\\Users\\me\\shot.png", "C:\\work", "win32"), "C:\\Users\\me\\shot.png");
    assert.equal(normalizePath(".\\shot.png", "C:\\work", "win32"), "C:\\work\\shot.png");
    assert.equal(normalizePath("file:///C:/Users/me/a%20b.png", "C:\\work", "win32"), "C:\\Users\\me\\a b.png");
  });
});

describe("resolveChips", () => {
  it("renumbers chips in order of appearance, adds paths and collects images", async () => {
    const a = chipsFor([shot]);
    const b = chipsFor([spaced]);
    const out = await resolveChips(`second ${b} first ${a}`, 0, true);
    assert.equal(out?.text, `second [Image #1: ${spaced}] first [Image #2: ${shot}]`);
    assert.equal(out?.images.length, 2);
    assert.equal(out?.images[0]!.mimeType, "image/png");
  });

  it("numbers after images pi already attached, and can leave paths out", async () => {
    const a = chipsFor([shot]);
    const out = await resolveChips(`see ${a}`, 2, false);
    assert.equal(out?.text, "see [Image #3]");
  });

  it("explains images that could not be read instead of sending a dangling chip", async () => {
    configureImages({ maxImageMB: 40 / 1024 / 1024 }); // 40 bytes: the PNG is larger, fake.png is not
    const a = chipsFor([shot]);
    const fake = chipsFor([join(dir, "fake.png")]);
    const out = await resolveChips(`${a} ${fake}`, 0, true);
    assert.match(out!.text, /^\[image unavailable: shot\.png: too large .*\] \[image unavailable: fake\.png: not a PNG, JPEG, GIF or WebP image\]$/);
    assert.equal(out?.images.length, 0);
  });

  it("ignores markers that are not live chips", async () => {
    assert.equal(await resolveChips("[Image #9999] typed by hand", 0, true), null);
  });

  it("retires sent chips, so old markers never re-attach", async () => {
    const a = chipsFor([shot]);
    const other = chipsFor([shot]);
    const id = Number(/#(\d+)/.exec(a)![1]);
    assert.equal(isLiveImage(id), true);
    releaseImages(`sent ${a}`);
    assert.equal(isLiveImage(Number(/#(\d+)/.exec(other)![1])), true, "unsent chips stay");
    assert.equal(isLiveImage(id), false);
    assert.equal(await resolveChips(`as in ${a}`, 0, true), null);
    assert.notEqual(chipsFor([shot]), a, "ids are never reused");
  });
});
