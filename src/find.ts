// What finding issues takes and answers: an agent's words or JQL, a page of
// issues each in a line's worth of fields, and how to ask for the next.
// The find card draws the same answer. Only schemas: `ui/views.ts` reads it.
import * as Schema from "effect/Schema";

export const FIND_PAGE = 25;

export const FindInput = Schema.Struct({
  words: Schema.optionalKey(
    Schema.String.annotate({
      description: "Words in the issue's key, title, parent or team. Leave out with jql.",
    }).check(Schema.isMaxCodePoints(200)),
  ),
  jql: Schema.optionalKey(
    Schema.String.annotate({
      description: "A JQL query, run on the site as written. Leave out for your own issues.",
    }).check(Schema.isMaxCodePoints(2000)),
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
  parent: Schema.optionalKey(Schema.String),
  team: Schema.optionalKey(Schema.String),
  /** Whose it is, where it isn't the person's. */
  assignee: Schema.optionalKey(Schema.String),
});
export type Found = typeof Found.Type;

export const FindResult = Schema.Struct({
  issues: Schema.Array(Found),
  /** Pass as `next` for the page after; absent on the last page. */
  next: Schema.optionalKey(Schema.String),
  /** On the last page of the person's list where it holds only part of it. */
  note: Schema.optionalKey(Schema.String),
});
export type FindResult = typeof FindResult.Type;
