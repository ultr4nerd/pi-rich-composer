import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isInsideFence, listInfo, markdownStyles, paintRow } from "../src/markdown.ts";

const theme = { getFgAnsi: (color: string) => `<${color}>` };
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m|<[A-Za-z]+>/g, "");

describe("listInfo", () => {
  it("continues bullets, numbers and checkboxes", () => {
    assert.equal(listInfo("- foo")?.next, "- ");
    assert.equal(listInfo("  * bar")?.next, "  * ");
    assert.equal(listInfo("9. nine")?.next, "10. ");
    assert.equal(listInfo("1) one")?.next, "2) ");
    assert.equal(listInfo("- [x] done")?.next, "- [ ] ");
  });

  it("keeps blockquote prefixes", () => {
    const quote = listInfo("> said");
    assert.equal(quote?.next, "> ");
    assert.equal(quote?.isList, false);
    assert.equal(listInfo("> - item")?.next, "> - ");
  });

  it("ignores plain text and horizontal rules", () => {
    assert.equal(listInfo("hello"), null);
    assert.equal(listInfo("---"), null);
    assert.equal(listInfo("* * *"), null);
  });
});

describe("isInsideFence", () => {
  const lines = ["text", "```ts", "const a = 1;", "```", "after"];
  it("is true on the opening fence and inside the block", () => {
    assert.equal(isInsideFence(lines, 0), false);
    assert.equal(isInsideFence(lines, 1), true);
    assert.equal(isInsideFence(lines, 2), true);
  });
  it("is false once the block is closed", () => {
    assert.equal(isInsideFence(lines, 3), false);
    assert.equal(isInsideFence(lines, 4), false);
  });
  it("treats inline triple backticks as text", () => {
    assert.equal(isInsideFence(["```a```"], 0), false);
  });
});

describe("markdownStyles", () => {
  it("styles bold text and dims its markers", () => {
    const [s] = markdownStyles(["a **b** c"]);
    assert.equal(s![2]?.fg, "dim");
    assert.equal(s![4]?.b, true);
    assert.equal(s![0], undefined);
  });
  it("does not parse markdown inside code spans", () => {
    const [s] = markdownStyles(["`**x**`"]);
    assert.equal(s![3]?.fg, "mdCode");
    assert.equal(s![3]?.b, undefined);
  });
  it("styles code blocks and headings", () => {
    const styles = markdownStyles(["# Title", "```", "**no**", "```"]);
    assert.equal(styles[0]![2]?.fg, "mdHeading");
    assert.equal(styles[2]![2]?.fg, "mdCodeBlock");
    assert.equal(styles[2]![2]?.b, undefined);
  });
  it("strikes through checked task items", () => {
    const [s] = markdownStyles(["- [x] done"]);
    assert.equal(s![7]?.s, true);
  });
});

describe("paintRow", () => {
  it("keeps the visible text and existing escape sequences", () => {
    const row = "  a \x1b[7mb\x1b[27m c";
    const [styles] = markdownStyles(["a **b** c".replace(/\*/g, "")]);
    const out = paintRow(row, 2, styles!, 0, 5, theme);
    assert.equal(strip(out), strip(row));
    assert.ok(out.includes("\x1b[7m"));
  });
});
