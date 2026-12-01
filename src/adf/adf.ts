// Atlassian's document format (ADF), which Jira writes descriptions and
// comments in: a tree of typed nodes. What Jira sends is read here into
// nodes the window draws and `toMarkdown` writes, and nothing past them.

export interface AdfMark {
  readonly type: string;
  readonly attrs: Readonly<Record<string, unknown>>;
}

export interface AdfNode {
  readonly type: string;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly content: readonly AdfNode[];
  readonly text?: string;
  readonly marks: readonly AdfMark[];
}

/** The deepest a document is read: Jira's own editor nests far less. */
const DEPTH = 64;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const markOf = (value: unknown): AdfMark | null =>
  isRecord(value) && typeof value.type === "string"
    ? { type: value.type, attrs: isRecord(value.attrs) ? value.attrs : {} }
    : null;

const nodeOf = (value: unknown, depth: number): AdfNode | null => {
  if (!isRecord(value) || typeof value.type !== "string" || depth > DEPTH) return null;
  const content = Array.isArray(value.content)
    ? value.content.flatMap((child) => nodeOf(child, depth + 1) ?? [])
    : [];
  const marks = Array.isArray(value.marks) ? value.marks.flatMap((mark) => markOf(mark) ?? []) : [];
  return {
    type: value.type,
    attrs: isRecord(value.attrs) ? value.attrs : {},
    content,
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    marks,
  };
};

/** A document Jira sent, or null where there is none (an empty
 * description is `null` in Jira's JSON). Nodes that aren't nodes are left
 * out; a kind this quark doesn't know is kept, and drawn by its content. */
export const adfOf = (value: unknown): AdfNode | null => {
  // A field of plain text (API v2's, and some of Jira's own examples) reads
  // as paragraphs.
  if (typeof value === "string")
    return value.trim() === ""
      ? null
      : {
          type: "doc",
          attrs: {},
          marks: [],
          content: value.split(/\n{2,}/).map((text) => ({
            type: "paragraph",
            attrs: {},
            marks: [],
            content: [{ type: "text", attrs: {}, marks: [], content: [], text }],
          })),
        };
  const doc = nodeOf(value, 0);
  return doc !== null && doc.type === "doc" && doc.content.length > 0 ? doc : null;
};

/** A string attribute, or none. */
export const attr = (node: AdfNode | AdfMark, name: string): string | undefined => {
  const value = node.attrs[name];
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
};

/** The plain words of a node, as one line: what a search or a gluon reads. */
export const plainText = (node: AdfNode): string => {
  if (node.text !== undefined) return node.text;
  if (node.type === "mention") return attr(node, "text") ?? "";
  if (node.type === "emoji") return attr(node, "text") ?? attr(node, "shortName") ?? "";
  if (node.type === "hardBreak") return " ";
  return node.content.map(plainText).join(node.type === "doc" ? " " : "");
};

/** Whether the document mentions the account `accountId`. */
export const mentions = (node: AdfNode, accountId: string): boolean =>
  (node.type === "mention" && attr(node, "id") === accountId) ||
  node.content.some((child) => mentions(child, accountId));

/** The images the document shows from the issue's attachments, by the
 * name Jira's editor keeps on each (`alt`): what the window asks for. */
export const attachedImages = (node: AdfNode): readonly string[] => {
  const own = node.type === "media" && attr(node, "type") === "file" ? [attr(node, "alt")] : [];
  return [
    ...own.filter((name): name is string => name !== undefined),
    ...node.content.flatMap(attachedImages),
  ];
};
