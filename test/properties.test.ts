import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { listInfo, markdownStyles, paintRow, type Style } from "../src/markdown.ts";

const theme = { getFgAnsi: (_color: string) => "\x1b[38;5;1m" };
const visible = (s: string) => s.replace(/\x1b\[[0-9;]*[@-~]/g, "");

// Short markdown-ish lines: lots of markers so they collide often.
const mdChar = gen.constantFrom("*", "_", "~", "`", "#", ">", "-", "+", "[", "]", "(", ")", "|", "1", ".", " ", "x", "a", "\t");
const mdLine = gen.array(mdChar, { maxLength: 16 }).map((cs) => cs.join(""));

propTest(
  "markdownStyles returns one style slot per character and never throws",
  property(gen.array(mdLine, { maxLength: 6 }), (lines) => {
    const styles = markdownStyles(lines);
    assert.equal(styles.length, lines.length);
    styles.forEach((s, i) => assert.equal(s.length, lines[i]!.length));
  }),
);

const style = gen.option(
  gen.record({ fg: gen.constantFrom("mdCode", "dim", "mdHeading"), b: gen.bool(), i: gen.bool(), s: gen.bool(), u: gen.bool() }),
);
const escape = gen.constantFrom("\x1b[7m", "\x1b[27m", "\x1b[0m", "\x1b_pi:c\x07");
const piece = gen.oneOf(gen.constantFrom("a", "b", " ", "é"), escape);

propTest(
  "paintRow never changes the visible text or drops existing escapes",
  property(gen.array(piece, { maxLength: 12 }), gen.array(style, { maxLength: 12 }), gen.int({ min: 0, max: 3 }), (pieces, styles, lead) => {
    const row = pieces.join("");
    const out = paintRow(row, lead, styles as (Style | undefined)[], 0, styles.length, theme);
    assert.equal(visible(out).replace(/\x1b_pi:c\x07/g, ""), visible(row).replace(/\x1b_pi:c\x07/g, ""));
    for (const p of pieces) if (p.startsWith("\x1b")) assert.ok(out.includes(p), `kept ${JSON.stringify(p)}`);
  }),
);

propTest(
  "a continued list line is itself a list line",
  property(mdLine, (line) => {
    const info = listInfo(line);
    if (!info) return;
    const next = listInfo(`${info.next}item`);
    assert.ok(next, `continuation of ${JSON.stringify(line)} is recognised`);
    assert.equal(next.isList, info.isList);
  }),
);
