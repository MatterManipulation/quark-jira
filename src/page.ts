// An issue's page: what a person reads and an agent reads of one issue, in
// three requests (the issue with every field, its children, its latest
// comments), and the same as Markdown for an agent.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { adfOf, plainText } from "./adf/adf.ts";
import { toMarkdown } from "./adf/to-markdown.ts";
import { requests } from "./jira/api.ts";
import {
  type Comment,
  commentOf,
  customFields,
  decodeIssue,
  decodeJira,
  decodePage,
  issueOf,
} from "./jira/wire.ts";
import { type Issue, issueUrl } from "./model.ts";
import type { IssuePage } from "./service.ts";
import type { Session } from "./session.ts";
import type { Snapshot } from "./snapshot.ts";

/** Comments a page or a read shows at first, the latest. */
export const COMMENTS_SHOWN = 50;
/** Children a page lists. */
const CHILDREN = 50;

/** Fields the page shows in its own places, or that are no one's to read. */
const SHOWN = new Set([
  "summary",
  "description",
  "status",
  "issuetype",
  "project",
  "priority",
  "parent",
  "assignee",
  "comment",
  "attachment",
  "subtasks",
  "issuelinks",
  "worklog",
  "watches",
  "votes",
  "lastViewed",
  "thumbnail",
  "statuscategorychangedate",
  "statusCategory",
  "timetracking",
  "aggregateprogress",
  "progress",
  "workratio",
  "issuerestriction",
]);

const NamedValue = Schema.Union([
  Schema.Struct({ displayName: Schema.NonEmptyString }),
  Schema.Struct({ name: Schema.NonEmptyString }),
  Schema.Struct({ value: Schema.NonEmptyString }),
  Schema.Struct({ key: Schema.NonEmptyString }),
]);
const namedValueOf = Schema.decodeUnknownOption(NamedValue);

/** A field's value as words, or null where it has none worth reading. */
export const wordsOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const words = value.flatMap((each) => wordsOf(each) ?? []);
    return words.length === 0 ? null : words.join(", ");
  }
  if (typeof value === "object") {
    const doc = adfOf(value);
    if (doc !== null) return plainText(doc);
    const named = Option.getOrUndefined(namedValueOf(value));
    if (named !== undefined) {
      if ("displayName" in named) return named.displayName;
      if ("name" in named) return named.name;
      if ("value" in named) return named.value;
      return named.key;
    }
  }
  return null;
};

const Link = Schema.Struct({
  type: Schema.Struct({ inward: Schema.String, outward: Schema.String }),
  inwardIssue: Schema.optional(
    Schema.Struct({
      key: Schema.String,
      fields: Schema.Struct({
        summary: Schema.String,
        status: Schema.Struct({ name: Schema.String }),
      }),
    }),
  ),
  outwardIssue: Schema.optional(
    Schema.Struct({
      key: Schema.String,
      fields: Schema.Struct({
        summary: Schema.String,
        status: Schema.Struct({ name: Schema.String }),
      }),
    }),
  ),
});
const linksOf = (value: unknown) =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.Array(Link))(value), () => []).flatMap(
    (link) => {
      const other = link.outwardIssue ?? link.inwardIssue;
      if (other === undefined) return [];
      return [
        {
          relation: link.outwardIssue === undefined ? link.type.inward : link.type.outward,
          key: other.key,
          title: other.fields.summary,
          status: other.fields.status.name,
        },
      ];
    },
  );

const Attachment = Schema.Struct({
  // Jira's own example sends it as a number.
  id: Schema.Union([Schema.String, Schema.Finite]),
  filename: Schema.String,
  mimeType: Schema.String,
});

export interface Read {
  readonly page: IssuePage;
}

const PageIssueAnswer = Schema.Struct({
  fields: Schema.Record(Schema.String, Schema.Unknown),
  names: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
});

const CommentsAnswer = Schema.Struct({
  comments: Schema.Array(Schema.Unknown),
  total: Schema.optional(Schema.Finite),
});

export const makePages = (session: Session, snapshot: Snapshot) => {
  /** The issue's page: the issue with every field and its children, asked
   * for together. The issue's own failure is the one told. */
  const read = (key: string) =>
    Effect.gen(function* () {
      const connection = yield* session.connection;
      const [raw, childrenRead] = yield* Effect.all(
        [
          session.ask(requests.issue(key, ["*all"], "names,transitions")),
          Effect.exit(
            session.ask(
              requests.search({
                jql: `parent = ${key} ORDER BY rank`,
                fields: snapshot.fieldsFor(connection),
                max: CHILDREN,
              }),
            ),
          ),
        ],
        { concurrency: 2 },
      );
      const decoded = yield* decodeJira(PageIssueAnswer, raw, key);
      const issue = yield* decodeIssue(raw, connection.fields, key);
      yield* snapshot.remember(issue);
      const { fields } = decoded;
      const names = decoded.names ?? {};
      const own = new Set([...SHOWN, ...customFields(connection.fields)]);
      const more = Object.entries(fields).flatMap(([id, value]) => {
        if (own.has(id)) return [];
        const words = wordsOf(value);
        return words === null ? [] : [{ name: names[id] ?? id, value: words }];
      });
      const images = Option.getOrElse(
        Schema.decodeUnknownOption(Schema.Array(Attachment))(fields.attachment),
        () => [],
      )
        .filter((each) => each.mimeType.startsWith("image/"))
        .map((each) => ({ id: String(each.id), name: each.filename }));
      const children = yield* decodePage(yield* childrenRead, `${key}'s children`);
      const page: IssuePage = {
        // As shown now, at the time of what was read: the list's may be newer.
        issue: { ...((yield* snapshot.known(key)) ?? issue), updated: issue.updated },
        url: issueUrl(connection.site, key),
        description: fields.description ?? null,
        children: children.issues.flatMap((each) => issueOf(each, connection.fields) ?? []),
        more: more.toSorted((a, b) => a.name.localeCompare(b.name)),
        images,
        links: linksOf(fields.issuelinks),
      };
      return { page } satisfies Read;
    });

  /** A page of the issue's comments, oldest first: the latest
   * `COMMENTS_SHOWN` before the `shown` latest the reader has already. */
  const comments = (key: string, shown = 0) =>
    Effect.gen(function* () {
      const raw = yield* session.ask(requests.comments(key, shown, COMMENTS_SHOWN));
      const page = yield* decodeJira(CommentsAnswer, raw, `${key}'s comments`);
      const got = page.comments.flatMap((each) => commentOf(each) ?? []);
      const total = page.total ?? shown + got.length;
      return { comments: got.toReversed(), earlier: Math.max(0, total - shown - got.length) };
    });

  return { read, comments };
};

/** An issue's one line of fields, as an agent reads them. */
const fieldLines = (issue: Issue, url: string): string[] =>
  [
    `# ${issue.key}: ${issue.title}`,
    "",
    `- Status: ${issue.status.name}`,
    `- Type: ${issue.type}`,
    `- Assignee: ${issue.assignee?.name ?? "Unassigned"}`,
    issue.priority === null ? "" : `- Priority: ${issue.priority}`,
    issue.parent === null ? "" : `- Parent: ${issue.parent.key} ${issue.parent.title}`,
    issue.sprint === null
      ? ""
      : `- Sprint: ${issue.sprint.name}${issue.sprint.active ? " (active)" : ""}`,
    issue.team === null ? "" : `- Team: ${issue.team.name}`,
    `- Moves: ${issue.moves.length === 0 ? "none from here" : issue.moves.map((move) => move.to.name).join(", ")}`,
    `- Address: ${url}`,
  ].filter((line, at) => at < 2 || line !== "");

const commentLines = (comment: Comment): string =>
  `**${comment.author?.name ?? "Someone"}**, ${new Date(comment.created).toISOString().slice(0, 16).replace("T", " ")} UTC:\n\n${
    comment.body === null ? "" : toMarkdown(comment.body)
  }`;

/** The page as Markdown, for an agent: what a person reads, in order. */
export const pageMarkdown = (
  read: Read,
  comments: { comments: readonly Comment[]; earlier: number },
): string => {
  const { page } = read;
  const { links } = page;
  const description = adfOf(page.description);
  const sections = [
    fieldLines(page.issue, page.url).join("\n"),
    description === null ? "" : `## Description\n\n${toMarkdown(description)}`,
    page.children.length === 0
      ? ""
      : `## Children\n\n${page.children.map((child) => `- ${child.key} ${child.title} (${child.status.name})`).join("\n")}`,
    links.length === 0
      ? ""
      : `## Linked issues\n\n${links.map((link) => `- ${link.relation} ${link.key} ${link.title} (${link.status})`).join("\n")}`,
    page.more.length === 0
      ? ""
      : `## More fields\n\n${page.more.map((field) => `- ${field.name}: ${field.value.replaceAll("\n", " ")}`).join("\n")}`,
    comments.comments.length === 0
      ? ""
      : `## Comments${comments.earlier > 0 ? ` (the latest ${comments.comments.length}; ${comments.earlier} earlier are on the site)` : ""}\n\n${comments.comments.map(commentLines).join("\n\n---\n\n")}`,
  ];
  return sections.filter(Boolean).join("\n\n");
};
