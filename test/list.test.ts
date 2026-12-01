import { expect, it } from "@effect/vitest";
import { startQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { groupsOf, type Kept } from "../src/inbox.ts";
import { Http } from "../src/jira/http.ts";
import type { Issue } from "../src/model.ts";
import { issuesService, UNDO_MS } from "../src/service.ts";
import { SNAPSHOT_JQL } from "../src/snapshot.ts";
import { doc, EMAIL, FakeJira, ME, SAM, SITE, siteAt } from "./fake-jira.ts";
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
  "the list reads your issues in one search, and what asked for you only for those that changed",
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
      // One search of the list, then one read of what asked, for the open ones of yours.
      const searches = site.jiraRequests.filter((each) => each.path === "/rest/api/3/search/jql");
      expect(searches.map((each) => (each.body as { jql: string }).jql)).toEqual([
        SNAPSHOT_JQL,
        "key in (WEB-214,WEB-221,WEB-230,WEB-231,WEB-200,WEB-240,WEB-180)",
      ]);
    }),
);

it.effect("a quiet hour on screen is thirty searches and nothing more", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    const before = site.jiraRequests.length;
    for (let gap = 0; gap < 30; gap++) {
      yield* advance(site, 2 * MINUTE);
      const expected = before + gap + 1;
      yield* run.until(issuesService.loaded, () => site.jiraRequests.length >= expected);
    }
    yield* advance(site, MINUTE);
    const asked = site.jiraRequests.slice(before);
    expect(asked).toHaveLength(30);
    expect(asked.every((each) => (each.body as { jql?: string }).jql === SNAPSHOT_JQL)).toBe(true);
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
