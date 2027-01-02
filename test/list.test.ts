import { expect, it } from "@effect/vitest";
import { startQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { groupsOf, type Kept } from "../src/inbox.ts";
import { Http } from "../src/jira/http.ts";
import type { Issue } from "../src/model.ts";
import { issuesService, UNDO_MS } from "../src/service.ts";
import { MOST, WATCHING_JQL, YOURS_JQL } from "../src/snapshot.ts";
import { CLOUD, doc, EMAIL, FakeJira, json, ME, SAM, SITE, siteAt } from "./fake-jira.ts";
import { advance, attaching, connected, recording, START, typesToken } from "./support.ts";

const MINUTE = 60 * 1000;

/** The groups the window draws, as their keys. */
const groupsNow = (run: Effect.Success<ReturnType<typeof connected>>["quark"]) =>
  Effect.gen(function* () {
    const issues = (yield* run.read(issuesService.issues)) as readonly Issue[];
    const groups = groupsOf(
      issues,
      ME.accountId,
      (yield* run.read(issuesService.activity)) as never,
      (yield* run.read(issuesService.kept)) as Kept,
      START,
    );
    return Object.fromEntries(
      Object.entries(groups).map(([name, each]) => [
        name,
        (each as readonly Issue[]).map((issue) => issue.key),
      ]),
    );
  });

const statusOf = (run: Effect.Success<ReturnType<typeof connected>>["quark"], key: string) =>
  Effect.map(
    run.read(issuesService.issues),
    (issues) => issues.find((each) => each.key === key)?.status.name,
  );

it.effect(
  "the list reads yours and those you watch in a search each, and what asked only for those that changed",
  () =>
    Effect.gen(function* () {
      const { quark: run, site } = yield* connected();
      expect(yield* groupsNow(run)).toEqual({
        needsYou: ["WEB-214"],
        inProgress: ["WEB-221", "WEB-200"],
        upNext: ["WEB-230", "WEB-231"],
        backlog: ["WEB-240", "WEB-180"],
        snoozed: [],
        doneRecently: ["WEB-199"],
        watching: ["OPS-12", "WEB-250"],
      });
      // Then one read of what asked, for the open ones of yours changed
      // in the day before the site was connected.
      const searches = site.jiraRequests.filter((each) => each.path === "/rest/api/3/search/jql");
      expect(searches.map((each) => (each.body as { jql: string }).jql)).toEqual([
        YOURS_JQL,
        WATCHING_JQL,
        "key in (WEB-214,WEB-221)",
      ]);
    }),
);

/** Copies of an issue, each changed a minute before the last. */
const copies = (site: FakeJira, of: string, count: number, from: number) =>
  Array.from({ length: count }, (_, n) => ({
    ...site.issue(of),
    key: `${of}${n}`,
    updated: from - n * MINUTE,
  }));

it.effect("however many you watch, none of yours is left out for them", () =>
  Effect.gen(function* () {
    const site = new FakeJira(siteAt(START), START);
    site.issues.push(...copies(site, "WEB-250", MOST + 1, START));
    const { quark: run, recorded } = yield* connected({ site, permissions: { read: true } });
    expect((yield* groupsNow(run)).backlog).toEqual(["WEB-240", "WEB-180"]);
    expect(recorded.palette.map(({ id }) => id)).toContain("WEB-180");
    expect(yield* run.read(issuesService.cut)).toEqual({ yours: false, watching: true });
    // Your own list is whole; a search of both isn't, and says so.
    const yours = yield* run.agent.call(issuesService.findIssues, {});
    expect(yours.note).toBeUndefined();
    const found = yield* run.agent.call(issuesService.findIssues, { words: "old cart" });
    expect(found.issues.map(({ key }) => key)).toEqual(["WEB-180"]);
    expect(found.note).toBe(
      "Only the 400 changed last of the issues the person watches were looked through; find others with jql.",
    );
  }),
);

it.effect("more of yours than the list holds is said where an agent's pages of it end", () =>
  Effect.gen(function* () {
    const site = new FakeJira(siteAt(START), START);
    site.issues.push(...copies(site, "WEB-221", MOST, START - 400 * 60 * MINUTE));
    const { quark: run } = yield* connected({ site, permissions: { read: true } });
    expect(yield* run.read(issuesService.cut)).toEqual({ yours: true, watching: false });
    const first = yield* run.agent.call(issuesService.findIssues, {});
    expect(first.note).toBeUndefined();
    const last = yield* run.agent.call(issuesService.findIssues, { next: String(MOST - 10) });
    expect(last.next).toBeUndefined();
    expect(last.note).toBe(
      "Only the 400 changed last of the person's issues were looked through; find others with jql.",
    );
  }),
);

it.effect("what a site's list was cut by goes with its connection", () =>
  Effect.gen(function* () {
    const site = new FakeJira(siteAt(START), START);
    site.issues.push(...copies(site, "WEB-221", MOST, START));
    site.issues.push(...copies(site, "WEB-250", MOST + 1, START));
    const { quark: run } = yield* connected({ site, permissions: { read: true } });
    const both = { yours: true, watching: true };
    expect(yield* run.read(issuesService.cut)).toEqual(both);
    const found = yield* run.agent.call(issuesService.findIssues, { words: "old cart" });
    expect(found.note).toContain("the person's issues and of the issues the person watches were");
    const gate = yield* Deferred.make<void>();
    site.before = (request) =>
      request.url.endsWith("/search/jql") ? Deferred.await(gate) : Effect.void;
    yield* run.call(issuesService.connect, { site: SITE, email: EMAIL });
    expect(yield* run.read(issuesService.cut)).toEqual({ yours: false, watching: false });
    yield* Deferred.succeed(gate, undefined);
    yield* run.until(issuesService.cut, (each) => each.yours);
    yield* run.call(issuesService.disconnect);
    expect(yield* run.read(issuesService.cut)).toEqual({ yours: false, watching: false });
  }),
);

for (const [to, first] of [
  [ME, WATCHING_JQL],
  [SAM, YOURS_JQL],
] as const)
  it.effect(`an issue that becomes ${to.displayName}'s between the two searches is theirs`, () =>
    Effect.gen(function* () {
      const key = to === ME ? "WEB-250" : "WEB-230";
      const site = new FakeJira(siteAt(START), START);
      site.issue(key).watchers = [ME.accountId];
      const { quark: run } = yield* connected({ site });
      yield* advance(site, MINUTE);
      const answered = yield* Deferred.make<void>();
      const asks = (request: { body?: string }, jql: string) =>
        request.body?.includes(JSON.stringify(jql)) === true;
      site.before = (request) =>
        asks(request, first === YOURS_JQL ? WATCHING_JQL : YOURS_JQL)
          ? Deferred.await(answered)
          : Effect.void;
      site.override = (request) => {
        if (!asks(request, first)) return undefined;
        const answer = site.answer(request);
        Object.assign(site.issue(key), { assignee: to.accountId, updated: site.time });
        Deferred.doneUnsafe(answered, Effect.void);
        return answer;
      };
      yield* run.call(issuesService.refresh);
      const issues = yield* run.read(issuesService.issues);
      expect(issues.find((each) => each.key === key)?.assignee?.name).toBe(to.displayName);
    }),
  );

/** Whether a request reads what asked for the person. */
const readsActivity = (request: { body?: string }) => request.body?.includes('"key in (') === true;

/** Someone comments on the issue, now by the site's clock. */
const comments = (site: FakeJira, key: string, words: string) => {
  const issue = site.issue(key);
  issue.comments.push({
    id: `${key}-${site.time}`,
    author: SAM.accountId,
    created: site.time,
    body: doc(words),
  });
  issue.updated = site.time;
};

it.effect("the list shows before what asks for you is read, which an agent's find waits for", () =>
  Effect.gen(function* () {
    const site = new FakeJira(siteAt(START), START);
    const gate = yield* Deferred.make<void>();
    site.before = (request) => (readsActivity(request) ? Deferred.await(gate) : Effect.void);
    const { quark: run } = yield* connected({ site, permissions: { read: true } });
    expect(yield* groupsNow(run)).toMatchObject({
      needsYou: [],
      inProgress: ["WEB-214", "WEB-221", "WEB-200"],
    });
    const finding = yield* Effect.forkChild(run.agent.call(issuesService.findIssues, {}));
    yield* advance(site, 1000);
    expect(finding.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(gate, undefined);
    const found = yield* Fiber.join(finding);
    expect(found.issues[0]?.key).toBe("WEB-214");
    expect((yield* groupsNow(run)).needsYou).toEqual(["WEB-214"]);
  }),
);

it.effect(
  "a page of what asks for you that fails is asked again, and the pages that came stay",
  () =>
    Effect.gen(function* () {
      const site = new FakeJira(siteAt(START), START);
      const [like] = site.issues.filter(({ key }) => key === "WEB-240");
      if (like === undefined) throw new Error("An issue to copy");
      for (let n = 0; n < 60; n++) {
        site.issues.push({ ...like, key: `NEW-${n}`, comments: [] });
        site.time = START - (n + 1) * MINUTE;
        comments(site, `NEW-${n}`, "Can you look?");
      }
      site.time = START;
      let pages = 0;
      site.override = (request) =>
        readsActivity(request) && ++pages === 2 ? json(429, {}) : undefined;
      const { quark: run } = yield* connected({ site, permissions: { read: true } });
      yield* run.until(issuesService.failure, (each) => each !== null);
      expect((yield* groupsNow(run)).needsYou).toHaveLength(50);
      // An agent isn't answered without what is missing: its find asks again.
      site.asked = [];
      const found = yield* run.agent.call(issuesService.findIssues, { words: "release" });
      expect(found.issues).toHaveLength(25);
      expect((yield* groupsNow(run)).needsYou).toHaveLength(61);
      const again = site.jiraRequests.map((each) => (each.body as { jql: string }).jql);
      expect(again).toHaveLength(3);
      expect(again[2]?.split(",")).toHaveLength(12);
      expect(yield* run.read(issuesService.failure)).toBeNull();
    }),
);

it.effect("what asks for you is read to its end where Jira's page is shorter than asked", () =>
  Effect.gen(function* () {
    const site = new FakeJira(siteAt(START), START);
    site.time = START - 2 * 60 * MINUTE;
    comments(site, "WEB-221", "Can you look?");
    site.time = START;
    site.override = (request) =>
      readsActivity(request)
        ? site.answer({
            ...request,
            body: JSON.stringify({ ...JSON.parse(request.body ?? ""), maxResults: 1 }),
          })
        : undefined;
    const { quark: run } = yield* connected({ site });
    yield* run.call(issuesService.refresh);
    expect((yield* groupsNow(run)).needsYou).toEqual(["WEB-214", "WEB-221"]);
  }),
);

it.effect("a comment needs you even where an agent read its issue before the check", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected({ permissions: { read: true } });
    yield* advance(site, MINUTE);
    comments(site, "WEB-230", "Can you look?");
    comments(site, "WEB-231", "And at this?");
    yield* run.agent.call(issuesService.readIssue, { key: "WEB-230" });
    yield* run.agent.call(issuesService.findIssues, { jql: "project = WEB" });
    yield* run.call(issuesService.refresh);
    expect((yield* groupsNow(run)).needsYou).toEqual(["WEB-230", "WEB-231", "WEB-214"]);
  }),
);

it.effect("what asks for you is asked again while Jira's search is behind the issue", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    yield* advance(site, MINUTE);
    const before = structuredClone(site.issue("WEB-230"));
    comments(site, "WEB-230", "Can you look?");
    const now = site.issues;
    site.before = (request) =>
      Effect.sync(() => {
        site.issues = readsActivity(request)
          ? now.map((each) => (each.key === "WEB-230" ? before : each))
          : now;
      });
    yield* run.call(issuesService.refresh);
    expect((yield* groupsNow(run)).needsYou).toEqual(["WEB-214"]);
    site.before = () => Effect.void;
    site.issues = now;
    yield* run.call(issuesService.refresh);
    expect((yield* groupsNow(run)).needsYou).toEqual(["WEB-230", "WEB-214"]);
  }),
);

it.effect("a site disconnected while its list is read leaves nothing of it", () =>
  Effect.gen(function* () {
    const { quark: run, site, recorded } = yield* connected();
    const reached = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    site.before = () => Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(gate));
    const checking = yield* Effect.forkChild(Effect.exit(run.call(issuesService.refresh)));
    yield* Deferred.await(reached);
    yield* run.call(issuesService.disconnect);
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(checking);
    expect(yield* run.read(issuesService.issues)).toEqual([]);
    expect(recorded.palette).toEqual([]);
    expect(yield* run.read(issuesService.loaded)).toBe(false);
    expect(yield* run.read(issuesService.failure)).toBeNull();
  }),
);

/** Has the fake answer as another site too, as far as its cloud's id. */
const alsoAnotherSite = (site: FakeJira) => {
  site.override = (request) =>
    request.url.endsWith("/_edge/tenant_info")
      ? json(200, { cloudId: "another-cloud" })
      : request.url.includes("/another-cloud/")
        ? site.answer({ ...request, url: request.url.replace("another-cloud", CLOUD) })
        : undefined;
};
const ANOTHER = { site: "another.atlassian.net", email: EMAIL };

for (const [half, held] of [
  ["its list", (request: { url: string }) => request.url.endsWith("/search/jql")],
  ["what asks", (request: { body?: string }) => readsActivity(request)],
] as const)
  it.effect(`another site connected while ${half} is read gets nothing of the one before`, () =>
    Effect.gen(function* () {
      const { quark: run, site, recorded } = yield* connected();
      yield* advance(site, MINUTE);
      comments(site, "WEB-230", "Can you look?");
      const reached = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      site.before = (request) =>
        held(request)
          ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(gate))
          : Effect.void;
      const checking = yield* Effect.forkChild(Effect.exit(run.call(issuesService.refresh)));
      yield* Deferred.await(reached);
      alsoAnotherSite(site);
      yield* run.call(issuesService.connect, ANOTHER);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(checking);
      expect(yield* run.read(issuesService.issues)).toEqual([]);
      expect(yield* run.read(issuesService.activity)).toEqual({});
      expect(recorded.palette).toEqual([]);
      expect(yield* run.read(issuesService.loaded)).toBe(false);
      expect(yield* run.read(issuesService.failure)).toBeNull();
    }),
  );

it.effect("an agent's find waits for the list of a site just connected", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected({ permissions: { read: true } });
    yield* run.call(issuesService.refresh);
    site.failNext = [503];
    yield* Effect.exit(run.call(issuesService.refresh));
    const gate = yield* Deferred.make<void>();
    site.before = (request) =>
      request.url.endsWith("/search/jql") ? Deferred.await(gate) : Effect.void;
    alsoAnotherSite(site);
    yield* run.call(issuesService.connect, ANOTHER);
    // Nor does it start with the failure of the site before.
    expect(yield* run.read(issuesService.failure)).toBeNull();
    const finding = yield* Effect.forkChild(run.agent.call(issuesService.findIssues, {}));
    yield* advance(site, 1000);
    yield* Deferred.succeed(gate, undefined);
    expect((yield* Fiber.join(finding)).issues[0]?.key).toBe("WEB-214");
  }),
);

it.effect("a refresh that fails or is cut short leaves a fresh list fresh", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected({ permissions: { read: true } });
    yield* run.call(issuesService.refresh);
    site.failNext = [503];
    yield* Effect.exit(run.call(issuesService.refresh));
    const reached = yield* Deferred.make<void>();
    site.before = () => Effect.andThen(Deferred.succeed(reached, undefined), Effect.never);
    const refreshing = yield* Effect.forkChild(run.call(issuesService.refresh));
    yield* Deferred.await(reached);
    yield* Fiber.interrupt(refreshing);
    site.before = () => Effect.void;
    site.asked = [];
    const found = yield* run.agent.call(issuesService.findIssues, {});
    expect(found.issues[0]?.key).toBe("WEB-214");
    expect(site.jiraRequests).toEqual([]);
  }),
);

it.effect("a quiet hour on screen is two searches every two minutes and nothing more", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    const before = site.jiraRequests.length;
    for (let gap = 0; gap < 30; gap++) {
      yield* advance(site, 2 * MINUTE);
      const expected = before + 2 * (gap + 1);
      yield* run.until(issuesService.loaded, () => site.jiraRequests.length >= expected);
    }
    yield* advance(site, MINUTE);
    const asked = site.jiraRequests.slice(before);
    expect(asked).toHaveLength(60);
    expect(new Set(asked.map((each) => (each.body as { jql?: string }).jql))).toEqual(
      new Set([YOURS_JQL, WATCHING_JQL]),
    );
  }),
);

it.effect("a refused read says why where the list is, and the next check waits longer", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    site.failNext = [503];
    yield* advance(site, 2 * MINUTE);
    const failure = yield* run.until(issuesService.failure, (each) => each !== null);
    expect(failure).toEqual({ message: "Jira is down for maintenance." });
    const after = site.jiraRequests.length;
    // Two minutes on, the backed-off check hasn't run yet.
    yield* advance(site, 2 * MINUTE);
    expect(site.jiraRequests.length).toBe(after);
  }),
);

/** The change line once Undo has joined it, or the window's ten seconds ended. */
const offered = (run: Effect.Success<ReturnType<typeof connected>>["quark"], line: string) =>
  run.until(
    issuesService.change,
    (each) => each?._tag === "changed" && each.line === line && each.undoable,
  );

it.effect("a move shows at once and Undo joins it once Jira has it, if a move goes back", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "In Review" });
    expect(yield* run.read(issuesService.change)).toMatchObject({
      _tag: "changed",
      line: "Moved WEB-221 to In Review",
      undoable: false,
    });
    const line = yield* offered(run, "Moved WEB-221 to In Review");
    expect(site.issue("WEB-221").status).toBe("In Review");
    if (line?._tag !== "changed") throw new Error("A change line");
    yield* run.call(issuesService.undo, { id: line.id });
    expect(site.issue("WEB-221").status).toBe("In Progress");
    expect(yield* statusOf(run, "WEB-221")).toBe("In Progress");
  }),
);

it.effect("a move with no way back says what changed and offers no Undo", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    // Done's one move, Reopen, goes to To Do: no way back to In Progress.
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "Done" });
    yield* run.until(
      issuesService.issues,
      (issues) => issues.find((each) => each.key === "WEB-221")?.moves[0]?.name === "Reopen",
    );
    expect(site.issue("WEB-221").status).toBe("Done");
    expect(yield* run.read(issuesService.change)).toMatchObject({
      _tag: "changed",
      line: "Moved WEB-221 to Done",
      undoable: false,
    });
    const line = yield* run.read(issuesService.change);
    if (line?._tag !== "changed") throw new Error("A change line");
    const failed = yield* Effect.flip(run.call(issuesService.undo, { id: line.id }));
    expect(failed).toMatchObject({ _tag: "NOTHING_TO_UNDO" });
    expect(site.issue("WEB-221").status).toBe("Done");

    // From To Do, Reopen is the way back, and Undo takes it.
    yield* run.call(issuesService.move, { keys: ["WEB-230"], to: "Done" });
    const done = yield* offered(run, "Moved WEB-230 to Done");
    if (done?._tag !== "changed") throw new Error("A change line");
    yield* run.call(issuesService.undo, { id: done.id });
    expect(site.issue("WEB-230").status).toBe("To Do");
  }),
);

it.effect("an Undo Jira refuses says why in Jira's words", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "In Review" });
    const line = yield* offered(run, "Moved WEB-221 to In Review");
    if (line?._tag !== "changed") throw new Error("A change line");
    site.issue("WEB-221").refuseMoves = "Resolution is required.";
    yield* run.call(issuesService.undo, { id: line.id });
    expect(yield* run.read(issuesService.change)).toEqual({
      _tag: "refused",
      line: "Couldn't undo that change",
      message: "Resolution is required.",
    });
    expect(yield* statusOf(run, "WEB-221")).toBe("In Review");
  }),
);

it.effect("a move Jira refuses puts the issue back and says why in Jira's words", () =>
  Effect.gen(function* () {
    const site = new FakeJira(siteAt(START), START);
    site.issue("WEB-221").refuseMoves = "Resolution is required.";
    const { quark: run } = yield* connected({ site });
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "Done" });
    const line = yield* run.until(issuesService.change, (each) => each?._tag === "refused");
    expect(line).toEqual({
      _tag: "refused",
      line: "Couldn't move WEB-221",
      message: "Resolution is required.",
    });
    expect(yield* statusOf(run, "WEB-221")).toBe("In Progress");
  }),
);

it.effect("the window's move shows before Jira has answered", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const site = new FakeJira(siteAt(START), START);
    const gate = yield* Deferred.make<void>();
    let holding = false;
    const http = Layer.succeed(Http, {
      send: (request) =>
        Effect.gen(function* () {
          if (holding && request.url.endsWith("/transitions")) yield* Deferred.await(gate);
          return site.answer(request);
        }),
    });
    const { recorded, layer } = recording();
    const run = yield* startQuark(attaching(recorded.attached), {
      provide: Layer.merge(http, layer),
      answer: typesToken(),
    });
    yield* run.call(issuesService.connect, { site: SITE, email: EMAIL });
    yield* run.until(issuesService.loaded, (loaded) => loaded);
    holding = true;
    yield* run.call(issuesService.move, { keys: ["WEB-230", "WEB-231"], to: "In Progress" });
    expect(yield* statusOf(run, "WEB-230")).toBe("In Progress");
    expect(yield* statusOf(run, "WEB-231")).toBe("In Progress");
    expect(site.issue("WEB-230").status).toBe("To Do");
    expect(yield* run.read(issuesService.change)).toMatchObject({
      line: "Moved 2 issues to In Progress",
    });
    yield* Deferred.succeed(gate, undefined);
    yield* run.until(issuesService.issues, () => site.issue("WEB-231").status === "In Progress");
  }),
);

it.effect("assigning, snoozing and putting up next each say what changed and can be undone", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    yield* run.call(issuesService.assign, { keys: ["WEB-240"], to: "nobody" });
    yield* run.until(issuesService.issues, () => site.issue("WEB-240").assignee === null);
    expect(yield* run.read(issuesService.change)).toMatchObject({ line: "Unassigned WEB-240" });

    yield* run.call(issuesService.snooze, { keys: ["WEB-231"], until: START + 3 * 60 * MINUTE });
    expect((yield* groupsNow(run)).snoozed).toEqual(["WEB-231"]);
    const snoozed = yield* run.read(issuesService.change);
    if (snoozed?._tag !== "changed") throw new Error("A change line");
    expect(snoozed.line).toBe("Snoozed WEB-231");
    yield* run.call(issuesService.undo, { id: snoozed.id });
    expect((yield* groupsNow(run)).snoozed).toEqual([]);

    yield* run.call(issuesService.upNext, { keys: ["WEB-180"], on: true });
    expect((yield* groupsNow(run)).upNext).toEqual(["WEB-230", "WEB-231", "WEB-180"]);
    expect(yield* run.read(issuesService.change)).toMatchObject({ line: "Put WEB-180 up next" });
  }),
);

it.effect("Undo is offered for ten seconds", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    yield* run.call(issuesService.upNext, { keys: ["WEB-180"], on: true });
    const line = yield* run.read(issuesService.change);
    if (line?._tag !== "changed") throw new Error("A change line");
    yield* advance(site, UNDO_MS + 1);
    const failed = yield* Effect.flip(run.call(issuesService.undo, { id: line.id }));
    expect(failed).toMatchObject({ _tag: "NOTHING_TO_UNDO" });
  }),
);

it.effect("answering what needs you takes it out of Needs you", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    yield* run.call(issuesService.sendComment, {
      key: "WEB-214",
      markdown: "Fixed the **rounding**.",
    });
    const sent = site.issue("WEB-214").comments.at(-1);
    expect(sent?.body).toMatchObject({ type: "doc", version: 1 });
    expect(JSON.stringify(sent?.body)).toContain('"strong"');
    expect((yield* groupsNow(run)).needsYou).toEqual([]);
    // Someone answers back: it needs you again at the next check.
    site.issue("WEB-214").comments.push({
      id: "999",
      author: SAM.accountId,
      created: START + MINUTE,
      body: doc("Thanks!"),
    });
    site.issue("WEB-214").updated = START + MINUTE;
    yield* advance(site, 2 * MINUTE);
    yield* run.until(
      issuesService.activity,
      (activity) => (activity["WEB-214"]?.[0]?.at ?? 0) === START + MINUTE,
    );
    expect((yield* groupsNow(run)).needsYou).toEqual(["WEB-214"]);
  }),
);

it.effect("a new issue is made in the project and type used last, assigned to you", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    const first = yield* run.call(issuesService.create, { title: "Add a coupon test" });
    expect(first.key).toBe("WEB-109");
    expect(site.issue(first.key)).toMatchObject({ type: "Task", assignee: ME.accountId });
    expect(yield* run.read(issuesService.made)).toEqual({ project: "WEB", type: "Task" });
    yield* run.call(issuesService.create, { title: "Page is slow", project: "OPS", type: "Bug" });
    const third = yield* run.call(issuesService.create, { title: "Again" });
    expect(site.issue(third.key)).toMatchObject({ type: "Bug" });
    expect(third.key.startsWith("OPS-")).toBe(true);
    expect((yield* run.read(issuesService.issues)).some((each) => each.key === third.key)).toBe(
      true,
    );
  }),
);
