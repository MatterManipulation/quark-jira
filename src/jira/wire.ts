// Jira's JSON read into the quark's own shapes (`model.ts`), as Jira Cloud's
// REST API v3 documents it: whatever doesn't fit is refused here, at the
// edge, and nothing past this file reads Jira's raw fields.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type AdfNode, adfOf, mentions, plainText } from "../adf/adf.ts";
import { JiraUnreadable } from "../failures.ts";

/** The most of a comment's words a Needs you line keeps. */
const WORDS = 140;

import type { Activity, Connection, Issue, Move, Person, Sprint, Team } from "../model.ts";

/** Jira's status categories by key; a status with none ("undefined", rare)
 * is counted as To do, where Jira's own boards put it. */
const Category = Schema.Literals(["new", "indeterminate", "done", "undefined"]);
const categoryOf = (key: typeof Category.Type) => (key === "undefined" ? "new" : key);
const StatusWire = Schema.Struct({
  name: Schema.String,
  statusCategory: Schema.Struct({ key: Category }),
});
const UserWire = Schema.Struct({ accountId: Schema.String, displayName: Schema.String });
const Named = Schema.Struct({ name: Schema.String });

const FieldsWire = Schema.StructWithRest(
  Schema.Struct({
    summary: Schema.String,
    status: StatusWire,
    issuetype: Named,
    project: Schema.Struct({ key: Schema.String }),
    priority: Schema.optional(Schema.NullOr(Named)),
    parent: Schema.optional(
      Schema.Struct({ key: Schema.String, fields: Schema.Struct({ summary: Schema.String }) }),
    ),
    assignee: Schema.optional(Schema.NullOr(UserWire)),
    reporter: Schema.optional(Schema.NullOr(Schema.Struct({ accountId: Schema.String }))),
    created: Schema.String,
    updated: Schema.String,
    statuscategorychangedate: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const MoveWire = Schema.Struct({ id: Schema.String, name: Schema.String, to: StatusWire });

const IssueWire = Schema.Struct({
  key: Schema.String,
  fields: FieldsWire,
  transitions: Schema.optional(Schema.Array(MoveWire)),
});

const SprintWire = Schema.Struct({ id: Schema.Finite, name: Schema.String, state: Schema.String });
const TeamWire = Schema.Struct({ id: Schema.String, name: Schema.String });

const decode = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => {
  const read = Schema.decodeUnknownOption(schema);
  return (value: unknown): S["Type"] | null => Option.getOrNull(read(value));
};

/** Decodes an answer from Jira, turning a mismatch into `JiraUnreadable`. */
export const decodeJira = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  raw: unknown,
  what: string,
): Effect.Effect<S["Type"], JiraUnreadable> =>
  Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.tapError((failed) =>
      Effect.logWarning(`Jira's answer about ${what} didn't match: ${failed.message}`),
    ),
    Effect.mapError(() => new JiraUnreadable({ what })),
  );

const issueWire = decode(IssueWire);
const sprintsWire = decode(Schema.Array(SprintWire));
const teamWire = decode(TeamWire);

/** Jira's times, as `2026-11-14T10:22:31.000+0000`, in epoch ms. */
export const timeOf = (text: string): number => {
  const at = Date.parse(text.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  return Number.isFinite(at) ? at : 0;
};

const moveOf = (move: typeof MoveWire.Type): Move => ({
  id: move.id,
  name: move.name,
  to: { name: move.to.name, category: categoryOf(move.to.statusCategory.key) },
});

/** The sprint an issue is counted in: the running one, else its latest. */
export const sprintOf = (value: unknown): Sprint | null => {
  const sprints = sprintsWire(value) ?? [];
  const chosen = sprints.find((each) => each.state === "active") ?? sprints.at(-1);
  return chosen === undefined
    ? null
    : { id: chosen.id, name: chosen.name, active: chosen.state === "active" };
};

export const teamOf = (value: unknown): Team | null => {
  const team = teamWire(value);
  return team === null ? null : { id: team.id, name: team.name };
};

/** The field ids `connection.fields` names, which every read asks for. */
export const customFields = (fields: Connection["fields"]): readonly string[] =>
  [fields.sprint, fields.team, fields.rank].filter((id): id is string => id !== null);

/** The fields the list reads of every issue. */
export const LIST_FIELDS = [
  "summary",
  "status",
  "issuetype",
  "project",
  "priority",
  "parent",
  "assignee",
  "reporter",
  "created",
  "updated",
  "statuscategorychangedate",
] as const;

const toIssue = (wire: typeof IssueWire.Type, fields: Connection["fields"]): Issue => {
  const f = wire.fields;
  const custom = (id: string | null): unknown => (id === null ? undefined : f[id]);
  const rank = custom(fields.rank);
  return {
    key: wire.key,
    title: f.summary,
    status: { name: f.status.name, category: categoryOf(f.status.statusCategory.key) },
    type: f.issuetype.name,
    project: f.project.key,
    priority: f.priority?.name ?? null,
    parent: f.parent === undefined ? null : { key: f.parent.key, title: f.parent.fields.summary },
    assignee:
      f.assignee == null ? null : { accountId: f.assignee.accountId, name: f.assignee.displayName },
    reporter: f.reporter?.accountId ?? null,
    created: timeOf(f.created),
    updated: timeOf(f.updated),
    categoryChanged: f.statuscategorychangedate ? timeOf(f.statuscategorychangedate) : null,
    sprint: sprintOf(custom(fields.sprint)),
    team: teamOf(custom(fields.team)),
    rank: typeof rank === "string" ? rank : null,
    moves: (wire.transitions ?? []).map(moveOf),
  };
};

/** An issue as Jira sent it, with its moves (`expand=transitions`), or
 * null where it isn't one. */
export const issueOf = (raw: unknown, fields: Connection["fields"]): Issue | null => {
  const wire = issueWire(raw);
  return wire === null ? null : toIssue(wire, fields);
};

/** Decodes an issue from Jira, logging what didn't fit on mismatch. */
export const decodeIssue = (raw: unknown, fields: Connection["fields"], what: string) =>
  Effect.map(decodeJira(IssueWire, raw, what), (wire) => toIssue(wire, fields));

const PageWire = Schema.Struct({
  issues: Schema.Array(Schema.Unknown),
  nextPageToken: Schema.optional(Schema.NullOr(Schema.String)),
});
export const pageOf = decode(PageWire);

/** Decodes a search page from Jira, logging what didn't fit on mismatch. */
export const decodePage = (raw: unknown, what: string) => decodeJira(PageWire, raw, what);

export const personOf = (raw: unknown): Person | null => {
  const user = decode(UserWire)(raw);
  return user === null ? null : { accountId: user.accountId, name: user.displayName };
};

/** Decodes an account from Jira, logging what didn't fit on mismatch. */
export const decodePerson = (raw: unknown, what: string) =>
  Effect.map(decodeJira(UserWire, raw, what), (user) => ({
    accountId: user.accountId,
    name: user.displayName,
  }));

const FieldWire = Schema.Struct({
  id: Schema.String,
  schema: Schema.optional(Schema.Struct({ custom: Schema.optional(Schema.String) })),
});

/** Atlassian's own types of the fields this quark reads, by which a site's
 * field is found whatever it is called there. */
const FIELD_TYPES = {
  sprint: "com.pyxis.greenhopper.jira:gh-sprint",
  team: "com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team",
  rank: "com.pyxis.greenhopper.jira:gh-lexo-rank",
} as const;

const toFields = (all: readonly (typeof FieldWire.Type)[]): Connection["fields"] => {
  const find = (type: string) => all.find((field) => field.schema?.custom === type)?.id ?? null;
  return {
    sprint: find(FIELD_TYPES.sprint),
    team: find(FIELD_TYPES.team),
    rank: find(FIELD_TYPES.rank),
  };
};

/** The site's sprint, team and rank fields, from its list of fields. */
export const fieldsOf = (raw: unknown): Connection["fields"] | null => {
  const all = decode(Schema.Array(FieldWire))(raw);
  return all === null ? null : toFields(all);
};

/** Decodes the site's field list, logging what didn't fit on mismatch. */
export const decodeFields = (raw: unknown, what: string) =>
  Effect.map(decodeJira(Schema.Array(FieldWire), raw, what), toFields);

/** A comment as the page draws it and an agent reads it. */
export interface Comment {
  readonly id: string;
  readonly author: Person | null;
  readonly created: number;
  readonly body: AdfNode | null;
}

const CommentWire = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(Schema.NullOr(UserWire)),
  created: Schema.String,
  body: Schema.optional(Schema.Unknown),
});
const commentWire = decode(CommentWire);

export const commentOf = (raw: unknown): Comment | null => {
  const wire = commentWire(raw);
  return wire === null
    ? null
    : {
        id: wire.id,
        author:
          wire.author == null
            ? null
            : { accountId: wire.author.accountId, name: wire.author.displayName },
        created: timeOf(wire.created),
        body: adfOf(wire.body),
      };
};

const HistoryWire = Schema.Struct({
  author: Schema.optional(Schema.NullOr(UserWire)),
  created: Schema.String,
  items: Schema.Array(
    Schema.Struct({ field: Schema.String, to: Schema.optional(Schema.NullOr(Schema.String)) }),
  ),
});
const ActivityWire = Schema.Struct({
  key: Schema.String,
  fields: Schema.Struct({
    comment: Schema.optional(Schema.Struct({ comments: Schema.Array(Schema.Unknown) })),
    reporter: Schema.optional(Schema.NullOr(UserWire)),
    created: Schema.String,
    updated: Schema.String,
  }),
  changelog: Schema.optional(Schema.Struct({ histories: Schema.Array(HistoryWire) })),
});
const activityWire = decode(ActivityWire);

/** What on an issue may ask for `me`, from its comments and history
 * (`fields=comment&expand=changelog`): each comment by someone else, each
 * assignment to `me` by someone else, and its making when it was made
 * assigned to `me` by someone else. Newest first, with the issue's `updated`
 * as of this read. */
export const activityOf = (
  raw: unknown,
  me: string,
): { key: string; updated: number; activity: Activity[] } | null => {
  const wire = activityWire(raw);
  if (wire === null) return null;
  const found: Activity[] = [];
  for (const each of wire.fields.comment?.comments ?? []) {
    const comment = commentOf(each);
    if (comment === null || comment.author === null || comment.author.accountId === me) continue;
    const words = comment.body === null ? [] : [...plainText(comment.body).trim()];
    found.push({
      kind: comment.body !== null && mentions(comment.body, me) ? "mentioned" : "commented",
      at: comment.created,
      by: comment.author.name,
      ...(words.length === 0
        ? {}
        : { words: `${words.slice(0, WORDS).join("")}${words.length > WORDS ? "…" : ""}` }),
    });
  }
  let assignedInHistory = false;
  for (const history of wire.changelog?.histories ?? []) {
    if (!history.items.some((item) => item.field === "assignee" && item.to === me)) continue;
    assignedInHistory = true;
    const by = history.author;
    if (by != null && by.accountId !== me)
      found.push({ kind: "assigned", at: timeOf(history.created), by: by.displayName });
  }
  const reporter = wire.fields.reporter;
  if (!assignedInHistory && reporter != null && reporter.accountId !== me)
    found.push({ kind: "assigned", at: timeOf(wire.fields.created), by: reporter.displayName });
  return {
    key: wire.key,
    updated: timeOf(wire.fields.updated),
    activity: found.toSorted((a, b) => b.at - a.at),
  };
};

/** Jira's words for a refusal: its error messages and each field's. */
export const refusalWords = (raw: unknown): string | null => {
  const wire = decode(
    Schema.Struct({
      errorMessages: Schema.optional(Schema.Array(Schema.String)),
      errors: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
  )(raw);
  if (wire === null) return null;
  const words = [...(wire.errorMessages ?? []), ...Object.values(wire.errors ?? {})].filter(
    (each) => each.trim() !== "",
  );
  return words.length === 0 ? null : words.join(" ");
};
