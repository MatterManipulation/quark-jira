import { describe, expect, it } from "@effect/vitest";
import {
  askingOf,
  currentness,
  groupsOf,
  type Kept,
  matching,
  nextMove,
  snoozeChoices,
  sprintOfGroup,
} from "../src/inbox.ts";
import type { Activity, Issue } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 16, 10);
const HOUR = 60 * 60 * 1000;
const ME = "me";
const SPRINT = { id: 31, name: "Sprint 31", active: true };

const issue = (key: string, rest: Partial<Issue> = {}): Issue => ({
  key,
  title: `Title of ${key}`,
  status: { name: "To Do", category: "new" },
  type: "Task",
  project: "WEB",
  priority: null,
  parent: null,
  assignee: { accountId: ME, name: "Mia" },
  reporter: ME,
  created: NOW - 100 * HOUR,
  updated: NOW - 10 * HOUR,
  categoryChanged: null,
  sprint: null,
  team: null,
  rank: null,
  moves: [],
  ...rest,
});
const working = { name: "In Progress", category: "indeterminate" } as const;
const done = { name: "Done", category: "done" } as const;
const kept = (rest: Partial<Kept> = {}): Kept => ({
  seen: {},
  snoozed: {},
  pulled: {},
  since: NOW - 24 * HOUR,
  ...rest,
});
const keys = (issues: readonly Issue[]) => issues.map(({ key }) => key);

describe("the list's groups", () => {
  it("puts each of your issues in one group, and others' you watch in Watching", () => {
    const issues = [
      issue("ASK", { updated: NOW - HOUR }),
      issue("WORK", { status: working }),
      issue("NEXT", { sprint: SPRINT }),
      issue("LATER"),
      issue("SLEEP"),
      issue("DONE", { status: done, categoryChanged: NOW - 2 * HOUR }),
      issue("OLD-DONE", { status: done, categoryChanged: NOW - 30 * HOUR }),
      issue("THEIRS", { assignee: { accountId: "sam", name: "Sam" } }),
    ];
    const activity: Record<string, Activity[]> = {
      ASK: [{ kind: "commented", at: NOW - HOUR, by: "Sam" }],
    };
    const groups = groupsOf(
      issues,
      ME,
      activity,
      kept({ snoozed: { SLEEP: { until: NOW + HOUR, at: NOW - HOUR } } }),
      NOW,
    );
    expect({
      needsYou: keys(groups.needsYou),
      inProgress: keys(groups.inProgress),
      upNext: keys(groups.upNext),
      backlog: keys(groups.backlog),
      snoozed: keys(groups.snoozed),
      doneRecently: keys(groups.doneRecently),
      watching: keys(groups.watching),
    }).toEqual({
      needsYou: ["ASK"],
      inProgress: ["WORK"],
      upNext: ["NEXT"],
      backlog: ["LATER"],
      snoozed: ["SLEEP"],
      doneRecently: ["DONE"],
      watching: ["THEIRS"],
    });
  });

  it("puts the active sprint's issues first, in the sprint's order, then the ones you pulled up", () => {
    const issues = [
      issue("PULLED-SECOND"),
      issue("SPRINT-B", { sprint: SPRINT, rank: "0|b:" }),
      issue("PULLED-FIRST"),
      issue("SPRINT-A", { sprint: SPRINT, rank: "0|a:" }),
      issue("WORK-OTHER", { status: working, updated: NOW - HOUR }),
      issue("WORK-SPRINT", {
        status: working,
        sprint: SPRINT,
        rank: "0|z:",
        updated: NOW - 9 * HOUR,
      }),
    ];
    const groups = groupsOf(
      issues,
      ME,
      {},
      kept({ pulled: { "PULLED-FIRST": NOW - 2 * HOUR, "PULLED-SECOND": NOW - HOUR } }),
      NOW,
    );
    expect(keys(groups.upNext)).toEqual(["SPRINT-A", "SPRINT-B", "PULLED-FIRST", "PULLED-SECOND"]);
    expect(keys(groups.inProgress)).toEqual(["WORK-SPRINT", "WORK-OTHER"]);
    expect(sprintOfGroup(groups.upNext)).toBe("Sprint 31");
  });

  it("without sprints, only what you pulled up is up next, and the rest waits in Backlog", () => {
    const issues = [issue("A"), issue("B"), issue("C", { sprint: { ...SPRINT, active: false } })];
    const groups = groupsOf(issues, ME, {}, kept({ pulled: { B: NOW } }), NOW);
    expect(keys(groups.upNext)).toEqual(["B"]);
    expect(keys(groups.backlog).toSorted()).toEqual(["A", "C"]);
    expect(sprintOfGroup(groups.upNext)).toBeNull();
    expect(currentness(issue("A"), kept())).toBe("backlog");
    expect(currentness(issue("A", { sprint: SPRINT }), kept())).toBe("current");
    expect(currentness(issue("A"), kept({ pulled: { A: NOW } }))).toBe("current");
  });
});

describe("what asks for you", () => {
  it("is what someone else did since you last looked, and before you connected, only the last day's", () => {
    const comment: Activity = { kind: "commented", at: NOW - HOUR, by: "Sam" };
    expect(askingOf(issue("A"), [comment], kept())).toEqual(comment);
    expect(askingOf(issue("A"), [comment], kept({ seen: { A: NOW - HOUR / 2 } }))).toBeNull();
    expect(askingOf(issue("A"), [comment], kept({ since: NOW }))).toBeNull();
    expect(askingOf(issue("A", { status: done }), [comment], kept())).toBeNull();
  });

  it("wakes a snoozed issue when it asks for you after the snooze", () => {
    const snoozed = kept({ snoozed: { A: { until: NOW + 5 * HOUR, at: NOW - 2 * HOUR } } });
    const before = groupsOf(
      [issue("A")],
      ME,
      { A: [{ kind: "commented", at: NOW - 3 * HOUR, by: "Sam" }] },
      snoozed,
      NOW,
    );
    expect(keys(before.snoozed)).toEqual(["A"]);
    const after = groupsOf(
      [issue("A")],
      ME,
      { A: [{ kind: "mentioned", at: NOW - HOUR, by: "Sam" }] },
      snoozed,
      NOW,
    );
    expect(keys(after.needsYou)).toEqual(["A"]);
    expect(keys(groupsOf([issue("A")], ME, {}, snoozed, NOW + 6 * HOUR).backlog)).toEqual(["A"]);
  });
});

describe("a row's quick move", () => {
  const move = (name: string, to: string, category: "new" | "indeterminate" | "done") => ({
    id: name,
    name,
    to: { name: to, category },
  });
  it("is on from To do to under way, and from under way to done", () => {
    const moves = [move("Done", "Done", "done"), move("Start", "In Progress", "indeterminate")];
    expect(nextMove(issue("A", { moves }))?.name).toBe("Start");
    expect(nextMove(issue("A", { status: working, moves }))?.name).toBe("Done");
    expect(
      nextMove(issue("A", { status: done, moves: [move("Reopen", "To Do", "new")] })),
    ).toBeNull();
    // A workflow that goes straight to done offers that.
    expect(nextMove(issue("A", { moves: [move("Close", "Closed", "done")] }))?.name).toBe("Close");
  });
});

describe("search and snooze", () => {
  it("finds by key, title, parent and team, every word", () => {
    const issues = [
      issue("WEB-1", { title: "Fix coupon total", parent: { key: "WEB-9", title: "Checkout" } }),
      issue("WEB-2", { title: "Other", team: { id: "t", name: "Web Platform" } }),
    ];
    expect(keys(matching(issues, "checkout coupon"))).toEqual(["WEB-1"]);
    expect(keys(matching(issues, "platform"))).toEqual(["WEB-2"]);
    expect(keys(matching(issues, "web-2"))).toEqual(["WEB-2"]);
  });

  it("finds the last changed first, whoever's it is", () => {
    const issues = [
      issue("WEB-1", { updated: 1 }),
      issue("WEB-2", { updated: 3, assignee: null }),
      issue("WEB-3", { updated: 2 }),
    ];
    expect(keys(matching(issues, "web"))).toEqual(["WEB-2", "WEB-3", "WEB-1"]);
  });

  it("offers three hours, tomorrow at nine and next Monday at nine", () => {
    const monday = new Date(2026, 10, 16, 10).getTime();
    const [hours, tomorrow, week] = snoozeChoices(monday);
    expect(hours?.until).toBe(monday + 3 * HOUR);
    expect(new Date(tomorrow?.until ?? 0)).toEqual(new Date(2026, 10, 17, 9));
    expect(new Date(week?.until ?? 0)).toEqual(new Date(2026, 10, 23, 9));
  });
});
