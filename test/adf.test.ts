import { describe, expect, it } from "@effect/vitest";
import { markdownToAdf } from "marklassian";
import { adfOf, attachedImages, mentions, plainText } from "../src/adf/adf.ts";
import { beyondMarkdown, beyondMarkdownLine } from "../src/adf/markdownable.ts";
import { toMarkdown } from "../src/adf/to-markdown.ts";
import EVERY_NODE from "./fixtures/every-node.json" with { type: "json" };

describe("a Jira document as Markdown", () => {
  it("writes every node kind Atlassian documents, keeping what Markdown has no form for", () => {
    const doc = adfOf(EVERY_NODE);
    if (doc === null) throw new Error("The fixture is a document");
    expect(toMarkdown(doc)).toBe(
      [
        "# Coupon totals",
        "Paid **twice** with _a_ `code` ~~bug~~ and a [link](https://example.com).  \nNext line, Sam Carter 👍 <https://acme.atlassian.net/browse/WEB-1> 2026-11-16 [IN REVIEW]",
        "- one\n- two\n  1. nested",
        "3. three\n4. four",
        "```ts\nconst total = 1;\n```",
        "> quoted",
        "> **Warning:** Check the tax.",
        "---",
        "| Name | Total |\n| --- | --- |\n| Coupon | 10 \\| 12 |",
        "**Details**\n\nHidden words",
        "[image: screen.png]\n![diagram](https://example.com/d.png)",
        "<https://example.com/card>",
        "- [x] Fix it\n- [ ] Ship it",
        "- Decision: Ship on Monday",
        "Inside a layout",
      ].join("\n\n"),
    );
  });

  it("reads the people, images and words a document holds", () => {
    const doc = adfOf(EVERY_NODE);
    if (doc === null) throw new Error("The fixture is a document");
    expect(mentions(doc, "5b10ac8d82e05b22cc7d4ef5")).toBe(true);
    expect(mentions(doc, "someone-else")).toBe(false);
    expect(attachedImages(doc)).toEqual(["screen.png"]);
    expect(plainText(doc)).toContain("Paid twice");
  });

  it("reads plain text as paragraphs, and an empty document as none", () => {
    expect(toMarkdown(adfOf("First\n\nSecond") ?? adfOf({}) ?? (null as never))).toBe(
      "First\n\nSecond",
    );
    expect(adfOf({ type: "doc", version: 1, content: [] })).toBeNull();
    expect(adfOf(null)).toBeNull();
    expect(adfOf({ type: "paragraph", content: [] })).toBeNull();
  });
});

describe("a description edited as Markdown", () => {
  it("comes back as it was: text that looks like Markdown stays text", () => {
    const words =
      "Use *literal* markers, [not links] and_snake_case; 2. is no list\n# nor a heading";
    const doc = adfOf({
      type: "doc",
      version: 1,
      content: words.split("\n").map((line) => ({
        type: "paragraph",
        content: [{ type: "text", text: line }],
      })),
    });
    if (doc === null) throw new Error("A document");
    const again = adfOf(markdownToAdf(toMarkdown(doc)));
    if (again === null) throw new Error("A document");
    expect(again.content.map(plainText)).toEqual(words.split("\n"));
    expect(JSON.stringify(again)).not.toContain('"em"');
  });
});

describe("a comment written in Markdown", () => {
  it("goes to Jira as its document format, and reads back as the Markdown written", () => {
    const written =
      "Checked the **rounding**:\n\n- `round(total)`\n- [the fix](https://example.com)";
    const sent = markdownToAdf(written);
    expect(sent).toMatchObject({ type: "doc", version: 1 });
    const back = adfOf(sent);
    if (back === null) throw new Error("A document");
    expect(toMarkdown(back)).toBe(written);
  });
});

describe("what Markdown can't carry", () => {
  it("names each kind a description holds beyond Markdown once, in the order it comes", () => {
    const every = adfOf(EVERY_NODE);
    if (every === null) throw new Error("The fixture is a document");
    expect(beyondMarkdown(every)).toEqual([
      "underlined text",
      "coloured text",
      "a mention",
      "an emoji",
      "a link card",
      "a date",
      "a status",
      "a panel",
      "a table",
      "an expand",
      "an attachment",
      "a checklist",
      "a decision",
      "columns",
    ]);
    const plain = adfOf(
      markdownToAdf(
        "# Plan\n\nSort by **last used**, then [name](https://example.com).\n\n- one\n- two",
      ),
    );
    if (plain === null) throw new Error("A document");
    expect(beyondMarkdown(plain)).toEqual([]);
    expect(beyondMarkdownLine("WEB-1", ["a mention", "a table", "coloured text"])).toBe(
      "WEB-1's description holds a mention, a table and coloured text, which Markdown can't carry.",
    );
  });
});
