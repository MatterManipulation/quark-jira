// Which descriptions Markdown carries whole, both ways: the one rule the
// window's Edit description and an agent's edit_issue keep. One made only of
// these nodes and marks is edited as Markdown; any other is edited in Jira,
// since writing it back as Markdown would drop what Markdown can't hold.
import type { AdfNode } from "./adf.ts";

const MARKDOWN_NODES = new Set([
  "doc",
  "paragraph",
  "heading",
  "text",
  "hardBreak",
  "bulletList",
  "orderedList",
  "listItem",
  "codeBlock",
  "blockquote",
  "rule",
]);
const MARKDOWN_MARKS = new Set(["strong", "em", "code", "strike", "link"]);

/** What a person calls each node or mark Markdown can't carry. */
const NODE_NAMES: Readonly<Record<string, string>> = {
  mention: "a mention",
  status: "a status",
  date: "a date",
  emoji: "an emoji",
  inlineCard: "a link card",
  blockCard: "a link card",
  embedCard: "a link card",
  panel: "a panel",
  table: "a table",
  tableRow: "a table",
  tableHeader: "a table",
  tableCell: "a table",
  expand: "an expand",
  nestedExpand: "an expand",
  taskList: "a checklist",
  taskItem: "a checklist",
  decisionList: "a decision",
  decisionItem: "a decision",
  layoutSection: "columns",
  layoutColumn: "columns",
  mediaSingle: "an attachment",
  mediaGroup: "an attachment",
  mediaInline: "an attachment",
  media: "an attachment",
  extension: "a macro",
  bodiedExtension: "a macro",
  inlineExtension: "a macro",
  multiBodiedExtension: "a macro",
};
const MARK_NAMES: Readonly<Record<string, string>> = {
  textColor: "coloured text",
  backgroundColor: "highlighted text",
  underline: "underlined text",
  subsup: "subscript or superscript",
  alignment: "aligned text",
  indentation: "indented text",
  annotation: "an inline comment",
  border: "a border",
};

/** What `doc` holds that Markdown can't carry, each named once, in the order
 * it comes; none where Markdown carries all of it. */
export const beyondMarkdown = (doc: AdfNode): readonly string[] => {
  const named = new Set<string>();
  const walk = (node: AdfNode) => {
    if (!MARKDOWN_NODES.has(node.type))
      named.add(NODE_NAMES[node.type] ?? "something only Jira shows");
    for (const mark of node.marks)
      if (!MARKDOWN_MARKS.has(mark.type))
        named.add(MARK_NAMES[mark.type] ?? "formatting only Jira shows");
    node.content.forEach(walk);
  };
  walk(doc);
  return [...named];
};

const listed = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Why `key`'s description is edited in Jira: what it holds that would be lost. */
export const beyondMarkdownLine = (key: string, held: readonly string[]) =>
  `${key}'s description holds ${listed(held)}, which Markdown can't carry.`;
