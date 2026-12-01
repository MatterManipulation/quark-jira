import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
import { FindInput, FindResult } from "../src/find.ts";

/** Jira's one window: your issues at the left, the one you opened at the
 * right (`key`), and Watching in place of yours (`list`). An issue held in
 * a conversation is that place, and a search an agent ran is its card. */
export const views = defineViews({
  inbox: {
    title: "Issues",
    params: Schema.Struct({
      key: Schema.optionalKey(Schema.String),
      list: Schema.optionalKey(Schema.Literals(["watching"])),
    }),
    oneWindow: true,
  },
  issue: { title: "Issue", gluon: { place: "inbox", param: "key" } },
  found: { title: "Issues found", card: { input: FindInput, result: FindResult } },
});
