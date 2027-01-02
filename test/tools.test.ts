import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { IssueGluon } from "../src/index.ts";
import type { HttpAnswer } from "../src/jira/http.ts";
import { issuesService } from "../src/service.ts";
import { doc, json, ME, SAM, SITE } from "./fake-jira.ts";
import { advance, connected } from "./support.ts";

const both = { read: true, change: true };
const gluon = (key: string) => ({ gluon: { kind: "issue", id: key } });

it.effect("an agent reads an issue as its page shows it, in Markdown, with its card attached", () =>
  Effect.gen(function* () {
    const { quark, recorded } = yield* connected({ permissions: both });
    const text = yield* quark.agent.call(issuesService.readIssue, { key: "WEB-214" });
    expect(text).toContain("# WEB-214: Payment page shows the wrong total after a coupon");
    for (const line of [
      "- Status: In Review",
      "- Type: Bug",
      `- Assignee: ${ME.displayName}`,
      "- Priority: High",
      "- Parent: WEB-200 Checkout redesign",
      "- Sprint: Sprint 31 (active)",
      "- Team: Web Platform",
      "- Moves: Done, In Progress",
      `- Address: https://${SITE}/browse/WEB-214`,
    ])
      expect(text).toContain(line);
    expect(text).toContain(`**${SAM.displayName}**`);
    expect(text).toContain("The total is still off by the coupon's tax.");
    expect(recorded.attached).toEqual([gluon("WEB-214")]);
  }),
);

it.effect("an issue, its children and its comments are asked for together", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    // None is answered until all three are asked.
    const all = yield* Deferred.make<void>();
    let asked = 0;
    site.before = () =>
      Effect.suspend(() => {
        asked += 1;
        return asked === 3 ? Deferred.succeed(all, undefined) : Deferred.await(all);
      });
    const text = yield* quark.agent.call(issuesService.readIssue, { key: "WEB-214" });
    expect(text).toContain("The total is still off by the coupon's tax.");
    expect(asked).toBe(3);
  }),
);

it.effect("a missing issue is said missing, whatever Jira says first of its children", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    // Jira refuses a search for the children of an issue it doesn't have.
    site.override = (request) =>
      request.url.endsWith("/search/jql")
        ? json(400, { errorMessages: ["No WEB-9999."] })
        : undefined;
    const refused = yield* Deferred.make<void>();
    site.before = (request) =>
      request.url.endsWith("/search/jql")
        ? Effect.asVoid(
            Effect.forkDetach(
              Effect.andThen(Effect.yieldNow, Deferred.succeed(refused, undefined)),
            ),
          )
        : Deferred.await(refused);
    const agents = yield* Effect.flip(
      quark.agent.call(issuesService.readIssue, { key: "WEB-9999" }),
    );
    const windows = yield* Effect.flip(quark.call(issuesService.read, { key: "WEB-9999" }));
    expect([agents._tag, windows._tag]).toEqual(["NO_SUCH_ISSUE", "NO_SUCH_ISSUE"]);
  }),
);

it.effect("a page read before a change carries the time of what it read, not the list's", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    const was = site.issue("WEB-221").updated;
    // The page's answer is the one from before the move, arriving after it.
    const before = site.answer.bind(site);
    let held: HttpAnswer | undefined;
    site.override = (request) => {
      if (!request.url.includes("/issue/WEB-221?fields=*all")) return undefined;
      held ??= before(request);
      return held;
    };
    yield* quark.call(issuesService.read, { key: "WEB-221" });
    yield* quark.agent.call(issuesService.moveIssue, { keys: ["WEB-221"], to: "In Review" });
    const page = yield* quark.call(issuesService.read, { key: "WEB-221" });
    expect(page.issue.status.name).toBe("In Review");
    expect(page.issue.updated).toBe(was);
  }),
);

it.effect("a parent's read lists its children", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    const text = yield* quark.agent.call(issuesService.readIssue, { key: "WEB-200" });
    expect(text).toContain(
      "## Children\n\n- WEB-214 Payment page shows the wrong total after a coupon (In Review)\n- WEB-221 Cache the price breakdown (In Progress)\n- WEB-230 Move the coupon field above the total (To Do)",
    );
  }),
);

it.effect(
  "an agent finds your issues by words in their title, parent or team, a page at a time",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* connected({ permissions: both });
      const byParent = yield* quark.agent.call(issuesService.findIssues, {
        words: "checkout redesign",
      });
      expect(byParent.issues.map((each) => each.key)).toEqual([
        "WEB-214",
        "WEB-221",
        "WEB-230",
        "WEB-200",
      ]);
      expect(byParent.issues[0]).toEqual({
        key: "WEB-214",
        title: "Payment page shows the wrong total after a coupon",
        status: "In Review",
        priority: "High",
        group: "Needs you",
        asks: "Sam Carter commented 2026-11-16 09:00: The total is still off by the coupon's tax. Can you check the rounding?",
        parent: "WEB-200 Checkout redesign",
        team: "Web Platform",
      });
      expect(byParent.issues.map((each) => each.group)).toEqual([
        "Needs you",
        "In progress",
        "Up next",
        "In progress",
      ]);
      expect(byParent.total).toBe(4);
      // Whose an issue is shows only where it isn't the person's.
      const watched = yield* quark.agent.call(issuesService.findIssues, { words: "analytics" });
      expect(watched.issues[0]).toMatchObject({
        key: "WEB-250",
        assignee: "Sam Carter",
        group: "Watching",
      });
      const byTeam = yield* quark.agent.call(issuesService.findIssues, { words: "operations" });
      expect(byTeam.issues.map((each) => each.key)).toEqual(["OPS-12"]);
      const yours = yield* quark.agent.call(issuesService.findIssues, {});
      expect(yours.issues.map((each) => each.key)).toEqual([
        "WEB-214",
        "WEB-221",
        "WEB-200",
        "WEB-230",
        "WEB-231",
        "WEB-240",
        "WEB-180",
      ]);
      expect(yours.next).toBeUndefined();
    }),
);

it.effect("JQL runs on the site as written, a page of 25 at a time", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    for (let at = 0; at < 30; at++)
      site.issues.push({
        ...site.issue("WEB-180"),
        key: `OLD-${at + 1}`,
        summary: `Old coupon ${at}`,
      });
    const first = yield* quark.agent.call(issuesService.findIssues, { jql: 'text ~ "old coupon"' });
    expect(first.issues).toHaveLength(25);
    expect(first).toMatchObject({ total: 30, next: "25" });
    const second = yield* quark.agent.call(issuesService.findIssues, {
      jql: 'text ~ "old coupon"',
      next: "25",
    });
    expect(second.issues).toHaveLength(5);
    expect(second.next).toBeUndefined();
    // One the person's list holds says where, whatever found it.
    const held = yield* quark.agent.call(issuesService.findIssues, {
      jql: 'text ~ "payment page"',
    });
    expect(held).toMatchObject({ total: 1, issues: [{ key: "WEB-214", group: "Needs you" }] });
    // It waits for its own search alone: where the list wasn't read lately (the
    // next check waits longer after one Jira refused), it says what it leaves out.
    site.failNext = [503];
    yield* advance(site, 2 * 60_000);
    yield* quark.until(issuesService.failure, (failure) => failure !== null);
    const before = site.jiraRequests.length;
    const alone = yield* quark.agent.call(issuesService.findIssues, {
      jql: 'text ~ "payment page"',
    });
    expect(site.jiraRequests.length - before).toBe(1);
    expect(alone.issues[0]).toMatchObject({ key: "WEB-214", status: "In Review" });
    expect(alone.issues[0]).not.toHaveProperty("group");
    expect(alone.issues[0]).not.toHaveProperty("asks");
    expect(alone.leftOut).toContain("a find without jql says");
    // A find without jql reads the list, and the next by JQL says it again.
    yield* advance(site, 2.5 * 60_000);
    yield* quark.agent.call(issuesService.findIssues, {});
    const again = yield* quark.agent.call(issuesService.findIssues, {
      jql: 'text ~ "payment page"',
    });
    expect(again.issues[0]).toMatchObject({ group: "Needs you" });
    expect(again.leftOut).toBeUndefined();
    // A site that won't count still answers what it found.
    site.override = (request) =>
      request.url.endsWith("/search/approximate-count") ? json(400, {}) : undefined;
    const uncounted = yield* quark.agent.call(issuesService.findIssues, {
      jql: 'text ~ "old coupon"',
    });
    expect(uncounted.issues).toHaveLength(25);
    expect(uncounted.total).toBeUndefined();
  }),
);

it.effect("an issue a JQL search finds keeps its moves, in the list and for the agent", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    yield* quark.agent.call(issuesService.findIssues, { jql: "key in (WEB-221)" });
    const listed = (yield* quark.read(issuesService.issues)).find(({ key }) => key === "WEB-221");
    expect(listed?.moves.map(({ to }) => to.name)).toEqual(["In Review", "Done", "To Do"]);
    expect(
      yield* quark.agent.call(issuesService.moveIssue, { keys: ["WEB-221"], to: "In Review" }),
    ).toBe("Moved WEB-221 to In Review.");
  }),
);

it.effect(
  "an agent's changes wait for Jira, answer in a line naming the issue, and attach it",
  () =>
    Effect.gen(function* () {
      const { quark, site, recorded } = yield* connected({ permissions: both });
      expect(
        yield* quark.agent.call(issuesService.moveIssue, { keys: ["WEB-221"], to: "in review" }),
      ).toBe("Moved WEB-221 to In Review.");
      expect(site.issue("WEB-221").status).toBe("In Review");
      expect(
        yield* quark.agent.call(issuesService.assignIssue, { keys: ["WEB-240"], to: "nobody" }),
      ).toBe("Unassigned WEB-240.");
      expect(
        yield* quark.agent.call(issuesService.commentOnIssue, {
          key: "WEB-214",
          markdown: "Looking now.",
        }),
      ).toBe("Commented on WEB-214.");
      expect(
        yield* quark.agent.call(issuesService.editIssue, {
          key: "WEB-231",
          title: "Show saved cards first, newest on top",
          description: "Sort by **last used**.",
        }),
      ).toBe("Edited WEB-231's title and description.");
      expect(site.issue("WEB-231").summary).toBe("Show saved cards first, newest on top");
      expect(yield* quark.agent.call(issuesService.createIssue, { title: "Coupon tax test" })).toBe(
        "Created WEB-109, a Task in WEB, assigned to the person.",
      );
      expect(
        yield* quark.agent.call(issuesService.snoozeIssue, {
          keys: ["WEB-240"],
          until: "2026-11-17T09:00:00Z",
        }),
      ).toBe("Snoozed WEB-240 until 2026-11-17T09:00:00.000Z.");
      expect(yield* quark.agent.call(issuesService.wakeIssue, { keys: ["WEB-240"] })).toBe(
        "Woke WEB-240.",
      );
      expect(
        yield* quark.agent.call(issuesService.setUpNext, { keys: ["WEB-180"], on: true }),
      ).toBe("Put WEB-180 up next.");
      expect(recorded.attached).toEqual(
        ["WEB-221", "WEB-240", "WEB-214", "WEB-231", "WEB-109", "WEB-240"].map(gluon),
      );
    }),
);

it.effect("a move the workflow doesn't allow fails with the moves it does", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    const failed = yield* Effect.flip(
      quark.agent.call(issuesService.moveIssue, { keys: ["WEB-230"], to: "In Review" }),
    );
    expect(failed).toMatchObject({
      _tag: "MOVE_NOT_ALLOWED",
      message: "WEB-230 can't move to In Review from where it is.",
      guidance: "Its workflow allows: In Progress, Done.",
    });
  }),
);

it.effect("a change to several issues says of each what was done, or why it wasn't", () =>
  Effect.gen(function* () {
    const { quark, site, recorded } = yield* connected({ permissions: both });
    site.issue("WEB-200").refuseMoves = "Close its children first.";
    expect(
      yield* quark.agent.call(issuesService.moveIssue, {
        keys: ["WEB-221", "WEB-230", "WEB-200", "WEB-9999"],
        to: "In Review",
      }),
    ).toBe(
      [
        "Moved WEB-221 to In Review.",
        "Not done, WEB-230: WEB-230 can't move to In Review from where it is. Its workflow allows: In Progress, Done.",
        "Not done, WEB-200: Close its children first.",
        "Not done, WEB-9999: There's no issue WEB-9999 you can see. Find it first with find_issues.",
      ].join("\n"),
    );
    expect(site.issue("WEB-221").status).toBe("In Review");
    expect(site.issue("WEB-230").status).toBe("To Do");
    expect(recorded.attached).toEqual([gluon("WEB-221")]);
    // Kept by the quark alone: one it doesn't know changes none.
    const unknown = yield* Effect.flip(
      quark.agent.call(issuesService.snoozeIssue, {
        keys: ["WEB-240", "WEB-9999"],
        until: "2026-11-17T09:00:00Z",
      }),
    );
    expect(unknown).toMatchObject({ _tag: "NO_SUCH_ISSUE" });
    expect((yield* quark.read(issuesService.kept)).snoozed).toEqual({});
    expect(
      yield* quark.agent.call(issuesService.snoozeIssue, {
        keys: ["WEB-240", "WEB-180"],
        until: "2026-11-17T09:00:00Z",
      }),
    ).toBe("Snoozed WEB-240, WEB-180 until 2026-11-17T09:00:00.000Z.");
    expect(Object.keys((yield* quark.read(issuesService.kept)).snoozed)).toEqual([
      "WEB-240",
      "WEB-180",
    ]);
  }),
);

it.effect("a change Jira stops taking says which were done and which it never tried", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    let taken = 0;
    site.override = (request) =>
      request.url.endsWith("/assignee") && ++taken > 1 ? json(429, {}) : undefined;
    expect(
      yield* quark.agent.call(issuesService.assignIssue, {
        keys: ["WEB-221", "WEB-230", "WEB-231", "WEB-240"],
        to: "nobody",
      }),
    ).toMatch(
      /^Unassigned WEB-221\.\nStopped at WEB-230: Jira asked to slow down\..*\nNot tried: WEB-231, WEB-240\.$/,
    );
    expect(site.issue("WEB-221").assignee).toBeNull();
    expect(site.issue("WEB-231").assignee).toBe(ME.accountId);
    // Where nothing was done, the call fails with the reason.
    const failed = yield* Effect.flip(
      quark.agent.call(issuesService.assignIssue, { keys: ["WEB-230", "WEB-231"], to: "nobody" }),
    );
    expect(failed).toMatchObject({ _tag: "JIRA_LIMITED" });
  }),
);

it.effect("the same issue twice is refused before anything changes", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    const twice = yield* Effect.exit(
      quark.agent.call(issuesService.assignIssue, { keys: ["WEB-240", "WEB-240"], to: "nobody" }),
    );
    expect(twice._tag).toBe("Failure");
    expect(JSON.stringify(twice)).toContain("Name each issue once.");
    expect(site.issue("WEB-240").assignee).toBe(ME.accountId);
  }),
);

it.effect("a refusal about the site or the person stops there; one about an issue doesn't", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    const keys = ["WEB-221", "WEB-230", "WEB-231"];
    for (const status of [503, 403]) {
      let asked = 0;
      site.override = (request) =>
        request.url.endsWith("/assignee") && ++asked > 1 ? json(status, {}) : undefined;
      expect(yield* quark.agent.call(issuesService.assignIssue, { keys, to: "nobody" })).toBe(
        `Unassigned WEB-221.\nStopped at WEB-230: Jira refused this (${status}).\nNot tried: WEB-231.`,
      );
      expect(asked).toBe(2);
      // With nothing done, the call fails, whatever was refused before it.
      asked = 0;
      site.override = (request) =>
        request.url.endsWith("/assignee") ? json(++asked === 1 ? 400 : status, {}) : undefined;
      const failed = yield* Effect.flip(
        quark.agent.call(issuesService.assignIssue, { keys, to: "nobody" }),
      );
      expect(failed).toMatchObject({ _tag: "JIRA_REFUSED", status });
      expect(asked).toBe(2);
    }
  }),
);

it.effect("only an issue that needs the person asks something of them, on one line", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    site.issue("WEB-221").comments.push({
      id: "901",
      author: SAM.accountId,
      created: site.time,
      body: doc("Is the cache\nper   basket?"),
    });
    site.issue("WEB-221").updated = site.time + 1000;
    yield* quark.call(issuesService.refresh);
    const row = (words: string) =>
      Effect.map(quark.agent.call(issuesService.findIssues, { words }), ({ issues }) => issues[0]);
    expect((yield* row("price breakdown"))?.asks).toBe(
      "Sam Carter commented 2026-11-16 10:00: Is the cache per basket?",
    );
    yield* quark.agent.call(issuesService.snoozeIssue, {
      keys: ["WEB-214"],
      until: "2026-11-17T09:00:00Z",
    });
    const snoozed = yield* row("payment page");
    expect(snoozed).toMatchObject({ key: "WEB-214", group: "Snoozed" });
    expect(snoozed).not.toHaveProperty("asks");
    yield* quark.agent.call(issuesService.wakeIssue, { keys: ["WEB-214"] });
    site.issue("WEB-214").assignee = SAM.accountId;
    site.issue("WEB-214").updated = site.time + 1000;
    yield* quark.call(issuesService.refresh);
    const theirs = yield* row("payment page");
    expect(theirs).toMatchObject({ key: "WEB-214", group: "Watching" });
    expect(theirs).not.toHaveProperty("asks");
  }),
);

it.effect("an issue nobody can see says to find it first", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    const failed = yield* Effect.flip(
      quark.agent.call(issuesService.readIssue, { key: "WEB-9999" }),
    );
    expect(failed).toMatchObject({
      _tag: "NO_SUCH_ISSUE",
      message: "There's no issue WEB-9999 you can see.",
    });
    const raw = yield* quark.agent.mcp("matter_quark_read_issue", { key: "WEB-9999" });
    expect(JSON.stringify(raw)).toContain("find_issues");
  }),
);

it.effect("each change says itself in a line before the person approves it", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    const said = {
      move: yield* quark.agent.describe(issuesService.moveIssue, { keys: ["WEB-214"], to: "Done" }),
      comment: yield* quark.agent.describe(issuesService.commentOnIssue, {
        key: "WEB-214",
        markdown: "The rounding is fixed in the branch.",
      }),
      create: yield* quark.agent.describe(issuesService.createIssue, {
        title: "Coupon tax test",
        project: "WEB",
        type: "Task",
      }),
      assign: yield* quark.agent.describe(issuesService.assignIssue, {
        keys: ["WEB-214"],
        to: "me",
      }),
      edit: yield* quark.agent.describe(issuesService.editIssue, {
        key: "WEB-214",
        title: "Coupon total",
      }),
    };
    expect(said).toEqual({
      move: "Move WEB-214 to Done",
      comment: "Comment on WEB-214: The rounding is fixed in the branch.",
      create: "Create Task in WEB: Coupon tax test",
      assign: "Assign WEB-214 to you",
      edit: "Rename WEB-214 to Coupon total",
    });
    // Every issue of several, a project said once.
    const ten = Array.from({ length: 9 }, (_, at) => `WEB-${1001 + at}`);
    expect(
      yield* quark.agent.describe(issuesService.moveIssue, {
        keys: [...ten, "OPS-12"],
        to: "In Progress",
      }),
    ).toBe("Move WEB-1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, OPS-12 to In Progress");
    // A long status gives way, never a key.
    const long = Array.from({ length: 9 }, (_, at) => `PLATFORM-${1001 + at}`);
    const line = yield* quark.agent.describe(issuesService.moveIssue, {
      keys: [...long, "BILLING-2001"],
      to: "Waiting for Customer Confirmation (QA)",
    });
    expect(line).toMatch(/^Move PLATFORM-1001, 1002, .*, 1009, BILLING-2001 to Waiting for .+…$/);
    expect(line).toHaveLength(120);
  }),
);

it.effect("tools wait for the person's allowed actions, which start off", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected();
    const read = yield* Effect.flip(quark.agent.call(issuesService.readIssue, { key: "WEB-214" }));
    expect(read).toMatchObject({ code: "PERMISSION_OFF" });
    yield* quark.permit("read", true);
    yield* quark.agent.call(issuesService.readIssue, { key: "WEB-214" });
    const move = yield* Effect.flip(
      quark.agent.call(issuesService.moveIssue, { keys: ["WEB-221"], to: "Done" }),
    );
    expect(move).toMatchObject({ code: "PERMISSION_OFF" });
  }),
);

it.effect("an issue held elsewhere is its title, its key and state, and whether it needs you", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    expect(yield* quark.call(IssueGluon.describe, { id: "WEB-214" })).toEqual({
      title: "Payment page shows the wrong total after a coupon",
      status: "WEB-214 · In Review",
      needsYou: true,
    });
    expect(yield* quark.call(IssueGluon.describe, { id: "WEB-221" })).toEqual({
      title: "Cache the price breakdown",
      status: "WEB-221 · In Progress",
    });
    const found = yield* quark.call(IssueGluon.find, { query: "coupon", limit: 2 });
    expect(found).toEqual({
      items: [
        { id: "WEB-214", title: "Payment page shows the wrong total after a coupon" },
        { id: "WEB-230", title: "Move the coupon field above the total" },
      ],
      more: false,
    });
    const unknown = yield* Effect.flip(quark.call(IssueGluon.describe, { id: "OPS-1" }));
    expect(unknown).toMatchObject({ _tag: "ISSUE_NOT_LOADED" });
  }),
);

it.effect("an agent opens the window at an issue", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    yield* quark.agent.call(issuesService.openIssue, { key: "WEB-214" });
    expect(quark.opened).toContainEqual({ view: "inbox", props: { key: "WEB-214" } });
  }),
);

it.effect("not connected, every tool says the person connects the site in Jira's window", () =>
  Effect.gen(function* () {
    const { quark } = yield* connected({ permissions: both });
    yield* quark.call(issuesService.disconnect);
    const failed = yield* Effect.flip(quark.agent.call(issuesService.findIssues, {}));
    expect(failed).toMatchObject({
      _tag: "NOT_CONNECTED",
      message: "Jira isn't connected.",
      guidance: "Connect your site in Jira's window.",
    });
    void doc;
  }),
);

it.effect(
  "edit_issue keeps a description Markdown can't carry, refusing as the window does and saying what it holds",
  () =>
    Effect.gen(function* () {
      const { quark, site } = yield* connected({ permissions: both });
      const held = {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Ask " },
              { type: "mention", attrs: { id: SAM.accountId, text: "@Sam Carter" } },
            ],
          },
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Coupon" }] }],
                  },
                ],
              },
            ],
          },
        ],
      };
      site.issue("WEB-231").description = held;
      const words =
        "WEB-231's description holds a mention and a table, which Markdown can't carry.";
      for (const description of ["Just text.", ""]) {
        const refused = yield* Effect.flip(
          quark.agent.call(issuesService.editIssue, { key: "WEB-231", description }),
        );
        expect(refused).toMatchObject({ code: "DESCRIPTION_BEYOND_MARKDOWN", message: words });
      }
      // The window's door is the same rule, in the same words.
      const window = yield* Effect.flip(
        quark.call(issuesService.setDescription, { key: "WEB-231", markdown: "Just text." }),
      );
      expect(window).toMatchObject({ message: words });
      expect(site.issue("WEB-231").description).toEqual(held);
      // Its title still changes.
      expect(
        yield* quark.agent.call(issuesService.editIssue, { key: "WEB-231", title: "Cards first" }),
      ).toBe("Edited WEB-231's title.");
      // A description Markdown carries whole is replaced.
      site.issue("WEB-231").description = doc("Sort by date.");
      expect(
        yield* quark.agent.call(issuesService.editIssue, {
          key: "WEB-231",
          description: "Sort by **last used**.",
        }),
      ).toBe("Edited WEB-231's description.");
      expect(site.issue("WEB-231").description).toMatchObject({ type: "doc" });
      expect(site.issue("WEB-231").description).not.toEqual(doc("Sort by date."));
    }),
);

it.effect(
  "edit_issue doesn't write a description once the person turned changing off while it read",
  () =>
    Effect.gen(function* () {
      const { quark, site } = yield* connected({ permissions: both });
      site.issue("WEB-231").description = doc("Sort by date.");
      // The person turns the allowed action off while the description is read.
      site.before = (request) =>
        request.method === "GET" && request.url.includes("/issue/WEB-231?fields=description")
          ? Effect.orDie(quark.permit("change", false))
          : Effect.void;
      const refused = yield* Effect.flip(
        quark.agent.call(issuesService.editIssue, { key: "WEB-231", description: "After." }),
      );
      expect(refused).toMatchObject({ code: "PERMISSION_OFF" });
      expect(site.issue("WEB-231").description).toEqual(doc("Sort by date."));
      expect(site.asked.some((asked) => asked.method === "PUT")).toBe(false);
    }),
);

it.effect("a description that isn't the one the person began from is kept, saying so", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    const issue = site.issue("WEB-231");
    issue.description = doc("Theirs.");
    const save = (over?: string) =>
      quark.call(issuesService.setDescription, {
        key: "WEB-231",
        markdown: "Mine.",
        ...(over === undefined ? {} : { over }),
      });
    expect(yield* Effect.flip(save("Before."))).toMatchObject({ _tag: "DESCRIPTION_CHANGED" });
    expect(issue.description).toEqual(doc("Theirs."));
    yield* save("Theirs.");
    expect(JSON.stringify(issue.description)).toContain("Mine.");
    yield* save();
  }),
);

it.effect("a new line typed on a phone is a line break in Jira; elsewhere Markdown's space", () =>
  Effect.gen(function* () {
    const { quark, site } = yield* connected({ permissions: both });
    const words = "One\n**two** `a`\nthree\n\n```\nx\ny\n```";
    const breaks = (body: unknown) => JSON.stringify(body).split('"hardBreak"').length - 1;
    const last = () => site.issue("WEB-231").comments.at(-1)?.body;
    yield* quark.call(issuesService.sendComment, {
      key: "WEB-231",
      markdown: words,
      breaks: true,
    });
    expect(last()).toMatchObject({
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "One" },
            { type: "hardBreak" },
            { type: "text", text: "two", marks: [{ type: "strong" }] },
            { type: "text", text: " " },
            { type: "text", text: "a", marks: [{ type: "code" }] },
            { type: "hardBreak" },
            { type: "text", text: "three" },
          ],
        },
        { type: "codeBlock", content: [{ type: "text", text: "x\ny" }] },
      ],
    });
    yield* quark.call(issuesService.sendComment, { key: "WEB-231", markdown: words });
    expect(breaks(last())).toBe(0);
    yield* quark.agent.call(issuesService.commentOnIssue, { key: "WEB-231", markdown: words });
    expect(breaks(last())).toBe(0);
    yield* quark.call(issuesService.setDescription, { key: "WEB-231", markdown: words });
    expect(breaks(site.issue("WEB-231").description)).toBe(0);
  }),
);
