// What Jira's quark knows of an issue, a person and the connection: the
// shapes its state, its windows and its tools share. Jira's own JSON is
// read into these at the edge (`jira/wire.ts`), never passed on as it came.
import * as Schema from "effect/Schema";

/** An issue's key as Jira writes it: its project's key, a dash, its number. */
export const KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]{0,9}$/;

export const IssueKey = Schema.String.annotate({
  description: "An issue's key, as PROJ-123.",
}).check(Schema.isPattern(KEY_PATTERN, { message: "An issue's key, as PROJ-123." }));
export type IssueKey = typeof IssueKey.Type;

/** Whether `text`, trimmed and in capitals, is an issue's key. */
export const keyIn = (text: string): IssueKey | null => {
  const key = text.trim().toUpperCase();
  return KEY_PATTERN.test(key) ? key : null;
};

/** Where a status stands in every workflow: Jira's three categories. */
export const Category = Schema.Literals(["new", "indeterminate", "done"]);
export type Category = typeof Category.Type;

export const Status = Schema.Struct({ name: Schema.String, category: Category });
export type Status = typeof Status.Type;

/** A move the issue's workflow allows from where it is, as Jira names it. */
export const Move = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  to: Status,
});
export type Move = typeof Move.Type;

export const Person = Schema.Struct({ accountId: Schema.String, name: Schema.String });
export type Person = typeof Person.Type;

/** The issue above this one: its epic, or the issue it is a subtask of. */
export const Parent = Schema.Struct({ key: Schema.String, title: Schema.String });
export type Parent = typeof Parent.Type;

/** A sprint, as an issue's sprint field names it: read, never managed. */
export const Sprint = Schema.Struct({
  id: Schema.Finite,
  name: Schema.String,
  active: Schema.Boolean,
});
export type Sprint = typeof Sprint.Type;

/** An Atlassian team, as an issue's team field names it. */
export const Team = Schema.Struct({ id: Schema.String, name: Schema.String });
export type Team = typeof Team.Type;

/** An issue as the list knows it: what its row, its gluon and the list's
 * order read. Times are epoch milliseconds. */
export const Issue = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: Status,
  type: Schema.String,
  /** The project's key, for a new issue made beside it. */
  project: Schema.String,
  priority: Schema.NullOr(Schema.String),
  parent: Schema.NullOr(Parent),
  assignee: Schema.NullOr(Person),
  reporter: Schema.NullOr(Schema.String),
  created: Schema.Finite,
  updated: Schema.Finite,
  /** When it last changed category: how long it has been done. */
  categoryChanged: Schema.NullOr(Schema.Finite),
  /** Its sprint: the running one where it is in one, else its latest. */
  sprint: Schema.NullOr(Sprint),
  team: Schema.NullOr(Team),
  /** Its place in its board's order (Jira's rank), which sorts as text. */
  rank: Schema.NullOr(Schema.String),
  moves: Schema.Array(Move),
});
export type Issue = typeof Issue.Type;

/** What happened on an issue that may ask for the person: someone else
 * assigned it to them, mentioned them or commented. Read from the issue's
 * history and comments, only when the issue changed. */
export const Activity = Schema.Struct({
  kind: Schema.Literals(["assigned", "mentioned", "commented"]),
  at: Schema.Finite,
  by: Schema.String,
  /** A comment's first words, for the line that says why it needs you. */
  words: Schema.optionalKey(Schema.String),
});
export type Activity = typeof Activity.Type;

/** The connected site, as checked when it was connected. */
export const Connection = Schema.Struct({
  /** The site's host, as `yours.atlassian.net`. */
  site: Schema.String,
  email: Schema.String,
  /** Atlassian's id of the site, which a scoped token's requests name. */
  cloudId: Schema.String,
  me: Person,
  /** The site's own fields this quark reads, by Jira's id for each on this
   * site; none where the site hasn't the field (no sprints, no teams). */
  fields: Schema.Struct({
    sprint: Schema.NullOr(Schema.String),
    team: Schema.NullOr(Schema.String),
    rank: Schema.NullOr(Schema.String),
  }),
});
export type Connection = typeof Connection.Type;

/** The site's address for an issue, as a person opens it. */
export const issueUrl = (site: string, key: string) => `https://${site}/browse/${key}`;
