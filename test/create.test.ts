// Issue creation: explicit project and type choices are used verbatim without
// substitution, and missing project/type lists fail with coded errors rather
// than fabricating a fallback.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { issuesService } from "../src/service.ts";
import { FakeJira, json } from "./fake-jira.ts";
import { connected, START } from "./support.ts";

const both = { read: true, change: true };

describe("issue creation choices and defaults", () => {
  it.effect(
    "uses a chosen project and type verbatim, and a wrong one is refused with the ones there are",
    () =>
      Effect.gen(function* () {
        const { quark, site } = yield* connected({ permissions: both });
        const sent: unknown[] = [];
        site.override = (req) => {
          if (req.method === "POST" && req.url.endsWith("/rest/api/3/issue")) {
            sent.push(req.body === undefined ? undefined : JSON.parse(req.body));
            return json(400, {
              errorMessages: [],
              errors: { issuetype: "Specify a valid issue type." },
            });
          }
          return undefined;
        };

        const failed = yield* Effect.flip(
          quark.agent.call(issuesService.createIssue, {
            title: "Check coupon",
            project: "NOPE",
            type: "MissingType",
          }),
        );
        expect(failed).toMatchObject({
          _tag: "NO_SUCH_ISSUE_TYPE",
          message: "NOPE has no issue type MissingType you can create.",
          guidance: "It has: Bug, Task, Story.",
        });
        expect(sent).toEqual([
          {
            fields: expect.objectContaining({
              project: { key: "NOPE" },
              issuetype: { name: "MissingType" },
            }),
          },
        ]);
        expect(yield* quark.read(issuesService.made)).toBeNull();
        // A project with no types to read isn't there, or isn't the person's.
        const refusing = site.override;
        site.override = (req) =>
          req.url.includes("/createmeta/") ? json(404, { errorMessages: ["No."] }) : refusing(req);
        const elsewhere = yield* Effect.flip(
          quark.agent.call(issuesService.createIssue, {
            title: "Check",
            project: "NOPE",
            type: "Bug",
          }),
        );
        expect(elsewhere).toMatchObject({
          _tag: "NO_SUCH_PROJECT",
          guidance: "Those last worked in: WEB (Web), OPS (Operations).",
        });
        // The same with no type given, which its types are read for first.
        const untyped = yield* Effect.flip(
          quark.agent.call(issuesService.createIssue, { title: "Check", project: "NOPE" }),
        );
        expect(untyped).toMatchObject({ _tag: "NO_SUCH_PROJECT" });
        const refusal = (project: string, type: string) =>
          Effect.flip(
            quark.agent.call(issuesService.createIssue, { title: "Check", project, type }),
          );
        const own = { _tag: "JIRA_REFUSED", message: "Specify a valid issue type." };
        // Where both are there, whatever their case, Jira's own words say why.
        site.override = refusing;
        for (const type of ["Bug", "bug", "Sub-task"])
          expect(yield* refusal("WEB", type)).toMatchObject(own);
        // Types that couldn't be read for another reason explain nothing.
        site.override = (req) => (req.url.includes("/createmeta/") ? json(503, {}) : refusing(req));
        expect(yield* refusal("OLD", "Task")).toMatchObject(own);
        // Nor is a refusal that isn't a 400 about the project or the type.
        site.override = (req) =>
          req.method === "POST" && req.url.endsWith("/rest/api/3/issue")
            ? json(503, {})
            : undefined;
        expect(yield* refusal("WEB", "MissingType")).toMatchObject({
          _tag: "JIRA_REFUSED",
          status: 503,
        });
      }),
  );

  it.effect(
    "fails with NO_ISSUE_TYPES rather than fabricating Task when a project has no creatable types",
    () =>
      Effect.gen(function* () {
        const { quark, site } = yield* connected({ permissions: both });
        site.override = (req) =>
          req.url.includes("/createmeta/EMPTY/issuetypes")
            ? json(200, { issueTypes: [{ id: "4", name: "Sub-task", subtask: true }] })
            : undefined;

        const failed = yield* Effect.flip(
          quark.call(issuesService.create, { title: "Check coupon", project: "EMPTY" }),
        );
        expect(failed).toMatchObject({
          _tag: "NO_ISSUE_TYPES",
          message: "EMPTY has no issue types you can create.",
        });
        expect(
          site.asked.some((each) => each.method === "POST" && each.path === "/rest/api/3/issue"),
        ).toBe(false);
      }),
  );

  it.effect("fails with NO_PROJECTS when no project was chosen and the site offers none", () =>
    Effect.gen(function* () {
      const { quark, site } = yield* connected({
        site: new FakeJira([], START),
        permissions: both,
      });
      site.override = (req) =>
        req.url.includes("/project/search") ? json(200, { values: [] }) : undefined;

      const failed = yield* Effect.flip(
        quark.agent.call(issuesService.createIssue, { title: "First issue" }),
      );
      expect(failed).toMatchObject({
        _tag: "NO_PROJECTS",
        message: "There are no projects you can create issues in.",
      });
    }),
  );

  it.effect(
    "picks the first project and first creatable type when no choice was made and Task is absent",
    () =>
      Effect.gen(function* () {
        const { quark, site } = yield* connected({
          site: new FakeJira([], START),
          permissions: both,
        });
        site.override = (req) =>
          req.url.includes("/createmeta/WEB/issuetypes")
            ? json(200, {
                issueTypes: [
                  { id: "4", name: "Sub-task", subtask: true },
                  { id: "1", name: "Bug", subtask: false },
                  { id: "3", name: "Story", subtask: false },
                ],
              })
            : undefined;

        const created = yield* quark.call(issuesService.create, { title: "First issue" });
        expect(created.key).toBe("WEB-100");
        expect(site.issue(created.key)).toMatchObject({ type: "Bug" });
      }),
  );
});
