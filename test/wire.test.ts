// Answers from Jira that don't fit the schema turn into JIRA_UNREADABLE
// with words a person can act on and a warning in the log, never a defect
// or a silent empty answer.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import { activityOf, commentOf, decodeIssue, decodePage, issueOf } from "../src/jira/wire.ts";
import { issuesService } from "../src/service.ts";
import { FIELDS, json, ME, SAM } from "./fake-jira.ts";
import { connected } from "./support.ts";

const both = { read: true, change: true };
const UNREADABLE_GUIDANCE = "The quark's log says what didn't fit. Open it in Jira meanwhile.";

describe("unreadable answers from Jira", () => {
  it.effect("projects and issue types fail with JIRA_UNREADABLE on malformed JSON", () =>
    Effect.gen(function* () {
      const { quark, site } = yield* connected({ permissions: both });

      site.override = (req) =>
        req.url.includes("/project/search") ? json(200, { values: "bad" }) : undefined;
      const badProjects = yield* Effect.flip(quark.call(issuesService.projects));
      expect(badProjects).toMatchObject({
        _tag: "JIRA_UNREADABLE",
        message: "Jira's answer about the projects you can make issues in couldn't be read.",
        guidance: UNREADABLE_GUIDANCE,
      });

      site.override = (req) => (req.url.includes("/createmeta/") ? json(200, {}) : undefined);
      const badTypes = yield* Effect.flip(quark.call(issuesService.types, { project: "WEB" }));
      expect(badTypes).toMatchObject({
        _tag: "JIRA_UNREADABLE",
        message: "Jira's answer about the issue types in WEB couldn't be read.",
        guidance: UNREADABLE_GUIDANCE,
      });
    }),
  );

  it.effect("create fails with JIRA_UNREADABLE when Jira returns no issue key", () =>
    Effect.gen(function* () {
      const { quark, site } = yield* connected({ permissions: both });
      site.override = (req) =>
        req.method === "POST" && req.url.endsWith("/rest/api/3/issue")
          ? json(201, { key: "" })
          : undefined;
      const failed = yield* Effect.flip(
        quark.call(issuesService.create, { title: "Check total", project: "WEB", type: "Task" }),
      );
      expect(failed).toMatchObject({
        _tag: "JIRA_UNREADABLE",
        message: "Jira's answer about the new issue couldn't be read.",
        guidance: UNREADABLE_GUIDANCE,
      });
    }),
  );

  it.effect(
    "editing a description fails with JIRA_UNREADABLE and sends no PUT when the read is malformed",
    () =>
      Effect.gen(function* () {
        const { quark, site } = yield* connected({ permissions: both });
        site.override = (req) =>
          req.method === "GET" && req.url.includes("/issue/WEB-231?fields=description")
            ? json(200, {})
            : undefined;
        const failed = yield* Effect.flip(
          quark.call(issuesService.setDescription, { key: "WEB-231", markdown: "New text." }),
        );
        expect(failed).toMatchObject({
          _tag: "JIRA_UNREADABLE",
          message: "Jira's answer about WEB-231 couldn't be read.",
        });
        expect(site.asked.some((each) => each.method === "PUT")).toBe(false);
      }),
  );

  it.effect("reading a page or its comments fails with JIRA_UNREADABLE on malformed JSON", () =>
    Effect.gen(function* () {
      const { quark, site } = yield* connected({ permissions: both });

      site.override = (req) => {
        if (req.method === "GET" && req.url.includes("/issue/WEB-214?fields=")) {
          const valid = JSON.parse(new TextDecoder().decode(site.answer(req).body)) as Record<
            string,
            unknown
          >;
          return json(200, { ...valid, names: "not-a-map" });
        }
        return undefined;
      };
      const badNames = yield* Effect.flip(quark.call(issuesService.read, { key: "WEB-214" }));
      expect(badNames).toMatchObject({
        _tag: "JIRA_UNREADABLE",
        message: "Jira's answer about WEB-214 couldn't be read.",
      });

      site.override = (req) =>
        req.method === "POST" && req.url.endsWith("/search/jql")
          ? json(200, { wrong: true })
          : undefined;
      const badChildren = yield* Effect.flip(quark.call(issuesService.read, { key: "WEB-214" }));
      expect(badChildren).toMatchObject({
        _tag: "JIRA_UNREADABLE",
        message: "Jira's answer about WEB-214's children couldn't be read.",
      });

      site.override = (req) =>
        req.method === "GET" && req.url.includes("/issue/WEB-214/comment")
          ? json(200, { comments: [], total: "many" })
          : undefined;
      const badComments = yield* Effect.flip(
        quark.call(issuesService.comments, { key: "WEB-214" }),
      );
      expect(badComments).toMatchObject({
        _tag: "JIRA_UNREADABLE",
        message: "Jira's answer about WEB-214's comments couldn't be read.",
      });
    }),
  );

  it.effect(
    "decodeIssue and decodePage log what didn't fit when failing with JIRA_UNREADABLE",
    () =>
      Effect.gen(function* () {
        const logged: string[] = [];
        const capture = Logger.layer([
          Logger.make(({ message }) => {
            logged.push(String(message));
          }),
        ]);

        const badIssue = yield* Effect.flip(
          decodeIssue({ fields: {} }, FIELDS, "WEB-7").pipe(Effect.provide(capture)),
        );
        expect(badIssue).toMatchObject({ _tag: "JIRA_UNREADABLE", guidance: UNREADABLE_GUIDANCE });

        const badPage = yield* Effect.flip(
          decodePage({ wrong: true }, "WEB-7's children").pipe(Effect.provide(capture)),
        );
        expect(badPage).toMatchObject({ _tag: "JIRA_UNREADABLE", guidance: UNREADABLE_GUIDANCE });

        expect(logged).toHaveLength(2);
        expect(logged[0]).toContain("WEB-7");
        expect(logged[1]).toContain("WEB-7's children");
      }),
  );
});

describe("field decoding", () => {
  it("issueOf keeps custom sprint, team and rank fields without casting raw JSON", () => {
    const decoded = issueOf(
      {
        key: "WEB-7",
        fields: {
          summary: "Check total",
          status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
          issuetype: { name: "Task" },
          project: { key: "WEB" },
          created: "2026-11-16T09:00:00.000+0000",
          updated: "2026-11-16T10:00:00.000+0000",
          [FIELDS.sprint]: [{ id: 12, name: "Sprint 12", state: "active" }],
          [FIELDS.team]: { id: "team-1", name: "Checkout" },
          [FIELDS.rank]: "0|a00000:",
        },
      },
      FIELDS,
    );
    expect(decoded).toMatchObject({
      key: "WEB-7",
      sprint: { id: 12, name: "Sprint 12", active: true },
      team: { id: "team-1", name: "Checkout" },
      rank: "0|a00000:",
    });
  });

  it("a comment or history entry whose author Jira gives as null is read as nobody's", () => {
    const created = "2026-11-16T09:00:00.000+0000";
    const nobodys = { id: "1", author: null, created };
    expect(commentOf(nobodys)).toMatchObject({ id: "1", author: null });
    const read = activityOf(
      {
        key: "WEB-7",
        fields: {
          comment: { comments: [nobodys, { ...nobodys, id: "2", author: SAM }] },
          created,
          updated: created,
        },
        changelog: {
          histories: [{ author: null, created, items: [{ field: "assignee", to: ME.accountId }] }],
        },
      },
      ME.accountId,
    );
    expect(read?.activity.map(({ kind, by }) => `${by} ${kind}`)).toEqual(["Sam Carter commented"]);
  });
});
