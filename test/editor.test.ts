import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { missingInternals } from "../src/editor.ts";
import { host, KEY, paste, PNG, strip, type } from "./helpers.ts";

let dir: string;
let shot: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-rich-composer-ed-"));
  shot = join(dir, "shot.png");
  writeFileSync(shot, PNG);
});
after(() => rmSync(dir, { recursive: true, force: true }));

const CHIP = /\[Image #\d+\]/;

describe("pi-tui internals canary", () => {
  it("every private the composer relies on still exists in this pi", () => {
    const e = new CustomEditor({ requestRender() {} } as any, { borderColor: (s: string) => s, selectList: {} } as any, { matches: () => false } as any);
    assert.deepEqual(missingInternals(e), []);
  });

  it("disables itself instead of installing a broken editor", () => {
    assert.ok(missingInternals({}).includes("segment"));
  });
});

describe("image chips", () => {
  it("a pasted image path becomes a chip, padded from the text around it", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "hi");
    paste(e, shot);
    assert.match(e.getText(), /^hi \[Image #\d+\] $/);
  });

  it("a pasted command that mentions an image stays text", async () => {
    const h = await host();
    const e = h.editor();
    paste(e, `cp ${shot} ./public/`);
    assert.equal(e.getText(), `cp ${shot} ./public/`);
  });

  it("one Backspace deletes the whole chip and one undo brings it back", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "hi");
    paste(e, shot);
    const withChip = e.getText();
    e.handleInput(KEY.BS); // trailing space
    e.handleInput(KEY.BS); // the chip
    assert.equal(e.getText(), "hi ");
    e.handleInput(KEY.UNDO);
    assert.equal(e.getText().trimEnd(), withChip.trimEnd());
  });

  it("arrows jump over the chip", async () => {
    const h = await host();
    const e = h.editor();
    paste(e, shot);
    e.handleInput(KEY.BS); // trailing space
    e.handleInput(KEY.LEFT);
    assert.equal(e.getCursor().col, 0);
    e.handleInput(KEY.RIGHT);
    assert.equal(e.getCursor().col, e.getText().length);
  });

  it("Ctrl+W deletes only the chip, not the word before it", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "foo bar");
    paste(e, shot);
    e.handleInput(KEY.CTRL_W);
    assert.equal(e.getText(), "foo bar ");
    e.handleInput(KEY.CTRL_W);
    assert.equal(e.getText(), "foo ");
  });

  it("submitting sends the image and retires the chip", async () => {
    const h = await host();
    const e = h.editor();
    paste(e, shot);
    const text = e.getText();
    const first = await h.input(text);
    assert.equal(first.action, "transform");
    assert.equal(first.text.trim(), `[Image #1: ${shot}]`);
    assert.equal(first.images.length, 1);
    const later = await h.input(`as in ${text}`);
    assert.equal(later.action, "continue", "an old marker never re-attaches");
  });

  it("sending one message keeps chips of others alive (queued messages, a new draft)", async () => {
    const h = await host();
    const a = h.editor();
    paste(a, shot);
    const first = a.getText();
    const b = h.editor();
    paste(b, shot);
    const second = b.getText();
    assert.equal((await h.input(first)).action, "transform");
    const out = await h.input(second);
    assert.equal(out.action, "transform");
    assert.equal(out.images.length, 1);
  });

  it("images: false leaves paths as text", async () => {
    const h = await host({ images: false });
    const e = h.editor();
    paste(e, shot);
    assert.equal(e.getText(), shot);
  });

  it("an unbracketed multi-character drop of only paths becomes a chip; IME text does not", async () => {
    const h = await host();
    const e = h.editor();
    e.handleInput(shot);
    assert.match(e.getText(), CHIP);
    const e2 = h.editor();
    e2.handleInput("日本語");
    assert.equal(e2.getText(), "日本語");
  });

  it("a malformed file:// paste is just text", async () => {
    const h = await host();
    const e = h.editor();
    paste(e, "file:///tmp/%zz.png");
    type(e, "!");
    assert.equal(e.getText(), "file:///tmp/%zz.png!");
  });
});

describe("code fences", () => {
  it("Enter after an opening fence closes the block and puts the cursor inside", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "```ts");
    e.handleInput(KEY.ENTER);
    assert.equal(e.getText(), "```ts\n\n```");
    assert.deepEqual(e.getCursor(), { line: 1, col: 0 });
    type(e, "a");
    e.handleInput(KEY.ENTER);
    type(e, "b");
    assert.equal(e.getText(), "```ts\na\nb\n```");
    assert.equal(e.submitted.length, 0);
  });

  it("Enter on the closing fence sends", async () => {
    const h = await host();
    const e = h.editor();
    e.setText("```\ncode\n```");
    e.handleInput(KEY.ENTER);
    assert.equal(e.submitted.length, 1);
  });

  it("an unclosed fence (e.g. pasted) does not trap Enter", async () => {
    const h = await host();
    const e = h.editor();
    paste(e, "why?\n```\nerr: x");
    e.handleInput(KEY.ENTER);
    assert.equal(e.submitted.length, 1);
  });

  it("a paste ending in an opening fence is sent by Enter, not auto-closed", async () => {
    const h = await host();
    const e = h.editor();
    paste(e, "look:\n```");
    e.handleInput(KEY.ENTER);
    assert.equal(e.submitted.length, 1);
  });

  it("Enter sends a message recalled from history even if it starts with a code block", async () => {
    const h = await host();
    const e = h.editor();
    e.addToHistory("```\ncode\n```\nwhy?");
    e.handleInput("\x1b[A");
    assert.equal(e.getText(), "```\ncode\n```\nwhy?");
    e.handleInput(KEY.ENTER);
    assert.equal(e.submitted.length, 1);
  });

  it("fenceEnter: false sends from inside a block", async () => {
    const h = await host({ fenceEnter: false });
    const e = h.editor();
    e.setText("```\ncode\n```");
    e.handleInput("\x1b[A"); // up into the block
    e.handleInput(KEY.ENTER);
    assert.equal(e.submitted.length, 1);
  });
});

describe("lists", () => {
  it("Shift+Enter continues numbered lists and ends them on an empty item", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "1. one");
    e.handleInput(KEY.SHIFT_ENTER);
    assert.equal(e.getText(), "1. one\n2. ");
    e.handleInput(KEY.SHIFT_ENTER);
    assert.equal(e.getText(), "1. one\n");
  });

  it("a year at the start of a line is not a list", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "2024. was good");
    e.handleInput(KEY.SHIFT_ENTER);
    assert.equal(e.getText(), "2024. was good\n");
  });

  it("Tab and Backspace indent and outdent an empty item", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "- ");
    e.handleInput(KEY.TAB);
    assert.equal(e.getText(), "  - ");
    e.handleInput(KEY.BS);
    assert.equal(e.getText(), "- ");
  });

  it("markdown: false keeps pi's plain new lines", async () => {
    const h = await host({ markdown: false });
    const e = h.editor();
    type(e, "- a");
    e.handleInput(KEY.SHIFT_ENTER);
    assert.equal(e.getText(), "- a\n");
  });
});

describe("rendering", () => {
  it("highlighting never changes the visible text or width", async () => {
    const h = await host();
    const e = h.editor();
    const plain = (await host({ markdown: false })).editor();
    const text = "# 标题 **粗体** `code` 😀 a long line that wraps\n- [x] done 👨‍👩‍👧 *it* https://example.com/a_b\n```\n**no**\n```";
    e.setText(text);
    plain.setText(text);
    for (const w of [12, 33, 60]) {
      const rows = e.render(w);
      const base = plain.render(w);
      assert.deepEqual(rows.map(strip), base.map(strip));
      assert.deepEqual(rows.map(visibleWidth), base.map(visibleWidth));
    }
  });
});

describe("double Esc", () => {
  it("clears the composer, unless disabled", async () => {
    const h = await host();
    const e = h.editor();
    type(e, "draft");
    e.handleInput(KEY.ESC);
    e.handleInput(KEY.ESC);
    assert.equal(e.getText(), "");
    const off = (await host({ doubleEscClear: false })).editor();
    type(off, "draft");
    off.handleInput(KEY.ESC);
    off.handleInput(KEY.ESC);
    assert.equal(off.getText(), "draft");
  });
});

describe("other editors", () => {
  it("warns when it replaces another extension's editor", async () => {
    const h = await host({}, { previousEditor: () => ({}) });
    assert.ok(h.notes.some((n) => /replaced the editor/.test(n.message)));
  });

  it("does not warn about its own editor after /reload", async () => {
    const first = await host();
    const h = await host({}, { previousEditor: first.factory() });
    assert.deepEqual(h.notes, []);
  });
});
