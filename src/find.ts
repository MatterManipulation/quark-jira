// What finding issues takes and answers: an agent's words or JQL, a page of
// issues each in a line's worth of fields, and how to ask for the next.
// The find card draws the same answer. Only schemas: `ui/views.ts` reads it.
import * as Schema from "effect/Schema";

export const FIND_PAGE = 25;
/** The most one find answers: with every title as long as Jira takes, and its
 * parent's, still under the 64 KB Matter lets an answer and its card hold. */
export const FIND_MOST = 35;

export const FindInput = Schema.Struct({
  words: Schema.optionalKey(
    Schema.String.annotate({
      description: "Words in the issue's key, title, parent or team. Leave out with jql.",
    }).check(Schema.isMaxCodePoints(200)),
  ),
  jql: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A JQL query, run on the site as written: a status or name the site hasn't is refused. Leave out for your own issues.",
    }).check(Schema.isMaxCodePoints(2000)),
  ),
  most: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "How many to answer; 25 if left out. More only to name them all: `total` counts them.",
    }).check(Schema.isBetween({ minimum: 1, maximum: FIND_MOST })),
  ),
  next: Schema.optionalKey(
    Schema.String.annotate({ description: "The `next` of the page before, for the next page." }),
  ),
});
export type FindInput = typeof FindInput.Type;

export const Found = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.optionalKey(Schema.String),
  /** Where the person's list has it, by the name its window shows. */
  group: Schema.optionalKey(Schema.String),
  /** Who last asked what of them and when (UTC), where it needs them. */
  asks: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(Schema.String),
  team: Schema.optionalKey(Schema.String),
  /** Whose it is, where it isn't the person's. */
  assignee: Schema.optionalKey(Schema.String),
});
export type Found = typeof Found.Type;

export const FindResult = Schema.Struct({
  /** How many there are in all, on the first page; of a JQL search with
   * more pages, Jira's own estimate. */
  total: Schema.optionalKey(Schema.Finite),
  issues: Schema.Array(Found),
  /** What the rows don't say, where the person's list wasn't read lately. */
  leftOut: Schema.optionalKey(Schema.String),
  /** Pass as `next` for the page after; absent on the last page. */
  next: Schema.optionalKey(Schema.String),
});
export type FindResult = typeof FindResult.Type;
