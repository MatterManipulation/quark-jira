// A Jira document as Markdown, for an agent reading an issue: every node
// Atlassian documents, written as the nearest Markdown says it. What
// Markdown has no form for keeps its words (a status's label, a date, a
// panel's kind), so nothing a person reads in Jira is lost to the agent.
import { type AdfMark, type AdfNode, attr } from "./adf.ts";

const fence = (code: string) => {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((run) => run[0].length));
  return "`".repeat(longest + 1);
};

/** Text as Markdown reads it back unchanged: its marks' characters escaped,
 * and a line's opening that Markdown would take for a block. */
export const escaped = (text: string): string =>
  text
    .replace(/[\\`*_[\]~<>|]/g, (char) => `\\${char}`)
    .replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/gm, "$1\\$2");

const marked = (text: string, marks: readonly AdfMark[]): string => {
  if (text === "") return text;
  const code = marks.some((mark) => mark.type === "code");
  let out = code ? text : escaped(text);
  for (const mark of marks) {
    if (mark.type === "code") {
      const ticks = text.includes("`") ? "``" : "`";
      out = `${ticks}${out}${ticks}`;
    } else if (mark.type === "strong") out = `**${out}**`;
    else if (mark.type === "em") out = `_${out}_`;
    else if (mark.type === "strike") out = `~~${out}~~`;
  }
  const link = marks.find((mark) => mark.type === "link");
  const href = link && attr(link, "href");
  return href ? `[${out}](${href})` : out;
};

const dateOf = (node: AdfNode) => {
  const at = Number(attr(node, "timestamp"));
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : "";
};

/** Inline nodes, joined: a paragraph's or a heading's words. */
const inline = (nodes: readonly AdfNode[]): string =>
  nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return marked(node.text ?? "", node.marks);
        case "hardBreak":
          return "  \n";
        case "mention":
          return attr(node, "text") ?? "@someone";
        case "emoji":
          return attr(node, "text") ?? attr(node, "shortName") ?? "";
        case "inlineCard": {
          const url = attr(node, "url");
          return url ? `<${url}>` : "";
        }
        case "date":
          return dateOf(node);
        case "status":
          return `[${attr(node, "text") ?? ""}]`;
        case "mediaInline":
          return `[attachment: ${attr(node, "alt") ?? attr(node, "id") ?? "file"}]`;
        default:
          return node.text ?? inline(node.content);
      }
    })
    .join("");

const indent = (text: string, by: string) =>
  text
    .split("\n")
    .map((line, at) => (at === 0 || line === "" ? line : `${by}${line}`))
    .join("\n");

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

const media = (node: AdfNode): string => {
  const url = attr(node, "url");
  const name = attr(node, "alt") ?? "image";
  return attr(node, "type") === "external" && url ? `![${name}](${url})` : `[image: ${name}]`;
};

// A cell's pipes are escaped with the rest of its text.
const cell = (node: AdfNode) => blocks(node.content).replaceAll("\n", " ");

const table = (node: AdfNode): string => {
  const rows = node.content.filter((row) => row.type === "tableRow");
  const [head, ...rest] = rows;
  if (head === undefined) return "";
  const width = Math.max(...rows.map((row) => row.content.length));
  const line = (row: AdfNode) =>
    `| ${Array.from({ length: width }, (_, at) => {
      const each = row.content[at];
      return each === undefined ? "" : cell(each);
    }).join(" | ")} |`;
  return [line(head), `|${" --- |".repeat(width)}`, ...rest.map(line)].join("\n");
};

const listItems = (node: AdfNode, ordered: boolean): string => {
  const start = Number(attr(node, "order") ?? 1);
  return node.content
    .map((item, at) => {
      const marker = ordered ? `${(Number.isFinite(start) ? start : 1) + at}. ` : "- ";
      // A tight list: an item's paragraph and its nested list, line after line.
      const body = item.content
        .map(block)
        .filter((text) => text !== "")
        .join("\n");
      return `${marker}${indent(body, " ".repeat(marker.length))}`;
    })
    .join("\n");
};

const block = (node: AdfNode): string => {
  switch (node.type) {
    case "paragraph":
      return inline(node.content);
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(attr(node, "level") ?? 1)));
      return `${"#".repeat(level)} ${inline(node.content)}`;
    }
    case "bulletList":
      return listItems(node, false);
    case "orderedList":
      return listItems(node, true);
    case "taskList":
      return node.content
        .map((item) =>
          item.type === "taskList"
            ? indent(block(item), "  ")
            : `- [${attr(item, "state") === "DONE" ? "x" : " "}] ${inline(item.content)}`,
        )
        .join("\n");
    case "decisionList":
      return node.content.map((item) => `- Decision: ${inline(item.content)}`).join("\n");
    case "codeBlock": {
      const code = node.content.map((each) => each.text ?? "").join("");
      const ticks = fence(code);
      return `${ticks}${attr(node, "language") ?? ""}\n${code}\n${ticks}`;
    }
    case "blockquote":
      return quoted(blocks(node.content));
    case "panel": {
      const kind = attr(node, "panelType") ?? "info";
      return quoted(`**${kind[0]?.toUpperCase()}${kind.slice(1)}:** ${blocks(node.content)}`);
    }
    case "rule":
      return "---";
    case "table":
      return table(node);
    case "expand":
    case "nestedExpand": {
      const title = attr(node, "title");
      return [title ? `**${title}**` : "", blocks(node.content)].filter(Boolean).join("\n\n");
    }
    case "mediaSingle":
    case "mediaGroup":
      return node.content.map(media).join("\n");
    case "media":
      return media(node);
    case "blockCard":
    case "embedCard": {
      const url = attr(node, "url");
      return url ? `<${url}>` : "";
    }
    default:
      // A kind Atlassian adds later, or a layout: its content, in order.
      return node.content.length > 0 ? blocks(node.content) : inline([node]);
  }
};

/** Block nodes as Markdown, a blank line between each two. */
const blocks = (nodes: readonly AdfNode[]): string =>
  nodes
    .map(block)
    .filter((text) => text !== "")
    .join("\n\n");

/** A document as Markdown. */
export const toMarkdown = (doc: AdfNode): string => blocks(doc.content);
