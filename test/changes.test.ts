// Changes on their way while other things happen: a site disconnected,
// Undo pressed early, a call cut off, a poll that started before, a fresh
// read. Each holds a request mid-flight. And a change to many issues: what it
// publishes, asks and says.
import { expect, it } from "@effect/vitest";
import { startQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import type { HttpRequest } from "../src/jira/http.ts";
import { Http } from "../src/jira/http.ts";
import type { Issue } from "../src/model.ts";
import { issuesService } from "../src/service.ts";
import { makeSnapshot, newer } from "../src/snapshot.ts";
import { doc, EMAIL, FakeJira, limited, ME, SAM, SITE, siteAt } from "./fake-jira.ts";
import { advance, attaching, connected, recording, START, typesToken } from "./support.ts";

const MINUTE = 60 * 1000;

/** The quark on a fake site whose requests `holds` names wait for `release`. */
const holding = (holds: (request: HttpRequest) => boolean, permissions = {}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const site = new FakeJira(siteAt(START), START);
    let gate = yield* Deferred.make<void>();
    let on = false;
    const http = Layer.succeed(Http, {
      send: (request) =>
        Effect.gen(function* () {
          if (on && holds(request)) yield* Deferred.await(gate);
          return site.answer(request);
        }),
    });
    const { recorded, layer } = recording();
    const run = yield* startQuark(attaching(recorded.attached), {
      provide: Layer.merge(http, layer),
      answer: typesToken(),
      permissions,
    });
    yield* run.call(issuesService.connect, { site: SITE, email: EMAIL });
    yield* run.until(issuesService.loaded, (loaded) => loaded);
    const release = Effect.gen(function* () {
      yield* Deferred.succeed(gate, undefined);
      gate = yield* Deferred.make<void>();
    });
    /** Lets everything through from now on. */
    const free = Effect.suspend(() => {
      on = false;
      return Deferred.succeed(gate, undefined);
    });
    return {
      run,
      site,
      hold: () => {
        on = true;
      },
      release,
      free,
    };
  });

const transitions = (request: HttpRequest) => request.url.endsWith("/transitions");
const assignee = (request: HttpRequest) => request.url.endsWith("/assignee");
const statusOf = (issues: readonly Issue[], key: string) =>
  issues.find((each) => each.key === key)?.status.name;

it.effect("a change chosen before a disconnect goes to the site it was chosen on", () =>
  Effect.gen(function* () {
    const { run, site, hold, release } = yield* holding(transitions);
    hold();
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "In Review" });
    yield* run.call(issuesService.disconnect);
    yield* release;
    yield* run.until(issuesService.issues, () => site.issue("WEB-221").status === "In Review");
    expect(site.issue("WEB-221").status).toBe("In Review");
  }),
);

it.effect("a move's Undo waits for Jira to have the move", () =>
  Effect.gen(function* () {
    const { run, hold, free } = yield* holding(transitions);
    hold();
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "In Review" });
    expect(yield* run.read(issuesService.change)).toMatchObject({ undoable: false });
    yield* free;
    yield* run.until(issuesService.change, (line) => line?._tag === "changed" && line.undoable);
  }),
);

it.effect("Undo pressed while an assignment is on its way takes it back once it lands", () =>
  Effect.gen(function* () {
    const { run, site, hold, free } = yield* holding(assignee);
    hold();
    yield* run.call(issuesService.assign, { keys: ["WEB-221"], to: "nobody" });
    const line = yield* run.read(issuesService.change);
    if (line?._tag !== "changed" || !line.undoable) throw new Error("An undoable change line");
    const undoing = yield* Effect.forkChild(run.call(issuesService.undo, { id: line.id }));
    yield* free;
    yield* Fiber.join(undoing);
    expect(site.issue("WEB-221").assignee).not.toBeNull();
    expect(yield* run.read(issuesService.change)).toBeNull();
  }),
);

it.effect("an agent's move cut off on its way leaves no status drawn over Jira's", () =>
  Effect.gen(function* () {
    const { run, hold } = yield* holding(transitions, { read: true, change: true });
    hold();
    const moving = yield* Effect.forkChild(
      run.agent.call(issuesService.moveIssue, { keys: ["WEB-221"], to: "In Review" }),
    );
    yield* run.until(issuesService.issues, (issues) => statusOf(issues, "WEB-221") === "In Review");
    yield* Fiber.interrupt(moving);
    yield* run.until(
      issuesService.issues,
      (issues) => statusOf(issues, "WEB-221") === "In Progress",
    );
    // Nothing said it moved.
    expect(yield* run.read(issuesService.change)).toBeNull();
  }),
);

it.effect("a fresh read of an issue changed elsewhere shows what Jira says now", () =>
  Effect.gen(function* () {
    const { run, site } = yield* holding(() => false);
    site.issue("WEB-221").status = "In Review";
    site.issue("WEB-221").updated = START + MINUTE;
    yield* advance(site, MINUTE);
    const page = yield* run.call(issuesService.read, { key: "WEB-221" });
    expect(page.issue.status.name).toBe("In Review");
    expect(statusOf(yield* run.read(issuesService.issues), "WEB-221")).toBe("In Review");
  }),
);

it.effect("a read that began before a change never takes the change back", () =>
  Effect.sync(() => {
    const before = { key: "A", updated: 1, status: { name: "To Do" } } as Issue;
    const after = { key: "A", updated: 2, status: { name: "Done" } } as Issue;
    expect(newer(after, before)).toBe(after);
    expect(newer(before, after)).toBe(after);
    expect(newer(undefined, before)).toBe(before);
    // What says the same stays itself, by which a publish knows it unchanged.
    expect(newer(before, structuredClone(before))).toBe(before);
  }),
);

it.effect("a later change to an issue keeps showing while the one before it settles", () =>
  Effect.gen(function* () {
    const { run, site, hold, free } = yield* holding(assignee);
    hold();
    yield* run.call(issuesService.assign, { keys: ["WEB-221", "WEB-230"], to: "nobody" });
    yield* run.call(issuesService.assign, { keys: ["WEB-221"], to: "me" });
    const shown: (string | undefined)[] = [];
    yield* Effect.forkChild(
      run.until(issuesService.issues, (issues) => {
        shown.push(issues.find((each) => each.key === "WEB-221")?.assignee?.accountId);
        return false;
      }),
    );
    yield* Effect.yieldNow;
    yield* free;
    yield* run.until(
      issuesService.issues,
      () => asks(site, "/assignee").length === 3 && asks(site, "/bulkfetch").length === 2,
    );
    expect(site.issue("WEB-221").assignee).toBe(ME.accountId);
    // The first change settled, and the second, and neither showed nobody.
    expect(shown.length).toBeGreaterThan(1);
    expect(new Set(shown)).toEqual(new Set([ME.accountId]));
  }),
);

/** A site with `count` more issues of Mia's, MANY-1 on, all In Progress. */
const many = (count: number) => {
  const site = new FakeJira(siteAt(START), START);
  const like = site.issue("WEB-221");
  const keys = Array.from({ length: count }, (_, at) => `MANY-${at + 1}`);
  site.issues.push(...keys.map((key) => ({ ...like, key, comments: [], history: [] })));
  return { site, keys };
};
const asks = (site: FakeJira, tail: string) =>
  site.jiraRequests.filter((each) => each.path.endsWith(tail));
const offered = (run: Effect.Success<ReturnType<typeof connected>>["quark"]) =>
  run.until(issuesService.change, (line) => line?._tag === "changed" && line.undoable);

it.effect("a change to many issues shows at once, goes ten at a time and is read as it goes", () =>
  Effect.gen(function* () {
    const { site, keys } = many(25);
    const { quark: run, recorded } = yield* connected({ site });
    let shows = 0;
    yield* Effect.forkChild(
      run.until(issuesService.issues, () => {
        shows++;
        return false;
      }),
    );
    yield* Effect.yieldNow;
    let [flying, most] = [0, 0];
    /** What the list shows of them as the first of them is sent. */
    let first: readonly (string | undefined)[] = [];
    site.before = () =>
      Effect.gen(function* () {
        most = Math.max(most, ++flying);
        const issues = yield* run.read(issuesService.issues);
        if (first.length === 0) first = keys.map((key) => statusOf(issues, key));
        yield* Effect.yieldNow;
        flying--;
      });
    const before = { asked: site.jiraRequests.length, shows, told: recorded.told };
    yield* run.call(issuesService.move, { keys, to: "In Review" });
    const line = yield* offered(run);
    expect(line).toMatchObject({ line: "Moved 25 issues to In Review" });
    expect(first).toEqual(keys.map(() => "In Review"));
    expect(most).toBe(10);
    expect(asks(site, "/transitions")).toHaveLength(25);
    expect(
      asks(site, "/bulkfetch").map(
        (each) => (each.body as { issueIdsOrKeys: string[] }).issueIdsOrKeys.length,
      ),
    ).toEqual([10, 10, 5]);
    expect(site.jiraRequests.length - before.asked).toBe(28);
    // Once to show it, once as each ten has settled.
    expect(shows - before.shows).toBe(4);
    expect(recorded.told - before.told).toBe(4);

    if (line?._tag !== "changed") throw new Error("A change line");
    yield* run.call(issuesService.undo, { id: line.id });
    expect(keys.every((key) => site.issue(key).status === "In Progress")).toBe(true);
    const issues = yield* run.read(issuesService.issues);
    expect(keys.every((key) => statusOf(issues, key) === "In Progress")).toBe(true);
  }),
);

it.effect("a change to one issue is two requests: the change, and the issue read again", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    const before = site.jiraRequests.length;
    yield* run.call(issuesService.move, { keys: ["WEB-221"], to: "In Review" });
    yield* offered(run);
    expect(site.jiraRequests.slice(before).map((each) => each.path)).toEqual([
      "/rest/api/3/issue/WEB-221/transitions",
      "/rest/api/3/issue/bulkfetch",
    ]);
  }),
);

it.effect("one issue Jira refuses goes back, and the rest of the change is made", () =>
  Effect.gen(function* () {
    const { site, keys } = many(12);
    site.issue("MANY-3").refuseMoves = "Resolution is required.";
    const { quark: run } = yield* connected({ site });
    yield* run.call(issuesService.move, { keys, to: "In Review" });
    expect(yield* run.until(issuesService.change, (line) => line?._tag === "refused")).toEqual({
      _tag: "refused",
      line: "Couldn't move 12 issues",
      message: "Resolution is required.",
    });
    const issues = yield* run.read(issuesService.issues);
    for (const key of keys) {
      const status = key === "MANY-3" ? "In Progress" : "In Review";
      expect([key, site.issue(key).status, statusOf(issues, key)]).toEqual([key, status, status]);
    }
  }),
);

it.effect("an issue Jira can't read again is as it was last read, until the next check", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected();
    site.issue("WEB-230").failsInBulk = "Try again later.";
    yield* run.call(issuesService.move, { keys: ["WEB-230", "WEB-231"], to: "In Progress" });
    const settled = yield* run.until(
      issuesService.issues,
      (issues) => statusOf(issues, "WEB-230") === "To Do",
    );
    expect(statusOf(settled, "WEB-231")).toBe("In Progress");
    yield* advance(site, 2 * MINUTE);
    yield* run.until(
      issuesService.issues,
      (issues) => statusOf(issues, "WEB-230") === "In Progress",
    );
  }),
);

it.effect("a change Jira asks to slow down for is asked again after the wait it gives", () =>
  Effect.gen(function* () {
    const { site, keys } = many(10);
    const { quark: run } = yield* connected({ site });
    site.failNext = [429, 429, 429];
    const sent = yield* Deferred.make<void>();
    site.before = () =>
      asks(site, "/transitions").length === 9 ? Deferred.succeed(sent, undefined) : Effect.void;
    yield* run.call(issuesService.move, { keys, to: "In Review" });
    yield* Deferred.await(sent);
    yield* advance(site, 999);
    expect(asks(site, "/transitions")).toHaveLength(10);
    yield* advance(site, 1);
    yield* offered(run);
    expect(asks(site, "/transitions")).toHaveLength(13);
    expect(keys.every((key) => site.issue(key).status === "In Review")).toBe(true);
  }),
);

it.effect(
  "what Jira keeps putting off, or for long, fails as limited; a comment isn't sent again",
  () =>
    Effect.gen(function* () {
      const { quark: run, site } = yield* connected({ permissions: { read: true, change: true } });
      const move = { keys: ["WEB-221"], to: "In Review" };
      site.failNext = [429, 429, 429];
      const moving = yield* Effect.forkChild(
        Effect.flip(run.agent.call(issuesService.moveIssue, move)),
      );
      for (const sent of [1, 2]) {
        yield* run.until(issuesService.issues, () => asks(site, "/transitions").length === sent);
        yield* advance(site, 1000);
      }
      expect(yield* Fiber.join(moving)).toMatchObject({ _tag: "JIRA_LIMITED" });
      expect(asks(site, "/transitions")).toHaveLength(3);

      let asked = 0;
      site.override = () => {
        asked++;
        return limited(60);
      };
      expect(yield* Effect.flip(run.agent.call(issuesService.moveIssue, move))).toMatchObject({
        _tag: "JIRA_LIMITED",
      });
      expect(asked).toBe(1);
      site.override = () => {
        asked++;
        return limited(1);
      };
      expect(
        yield* Effect.flip(run.call(issuesService.sendComment, { key: "WEB-221", markdown: "Hi" })),
      ).toMatchObject({ _tag: "JIRA_LIMITED" });
      expect(asked).toBe(2);
    }),
);

it.effect("a held issue outside the list is told as it changes, settles and is edited", () =>
  Effect.gen(function* () {
    const key = "WEB-250";
    const site = new FakeJira(siteAt(START), START);
    site.issue(key).watchers = [];
    const { quark: run, recorded } = yield* connected({
      site,
      permissions: { read: true, change: true },
    });
    yield* run.agent.call(issuesService.readIssue, { key });
    const listed = yield* run.read(issuesService.issues);
    expect(listed.some((each) => each.key === key)).toBe(false);
    /** How often what's held was told while `act` ran. */
    const toldBy = <A, E, R>(act: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const before = recorded.told;
        yield* act;
        return recorded.told - before;
      });
    // Once as it shows, once as it settles.
    expect(
      yield* toldBy(run.agent.call(issuesService.moveIssue, { keys: [key], to: "In Progress" })),
    ).toBe(2);
    expect(
      yield* toldBy(run.agent.call(issuesService.assignIssue, { keys: [key], to: "nobody" })),
    ).toBe(2);
    expect(
      yield* toldBy(run.agent.call(issuesService.editIssue, { key, title: "Rotate the keys" })),
    ).toBe(1);
    expect(site.issue(key)).toMatchObject({ status: "In Progress", assignee: null });
  }),
);

it.effect("a later change to an issue waits for the whole of the one before it", () =>
  Effect.gen(function* () {
    const { site, keys } = many(12);
    const { quark: run } = yield* connected({ site });
    const gate = yield* Deferred.make<void>();
    site.before = () => Deferred.await(gate);
    yield* run.call(issuesService.assign, { keys, to: "nobody" });
    // MANY-12 is in the second ten of the change before.
    yield* run.call(issuesService.assign, { keys: ["MANY-12"], to: "me" });
    yield* Deferred.succeed(gate, undefined);
    yield* run.until(
      issuesService.issues,
      () => asks(site, "/assignee").length === 13 && asks(site, "/bulkfetch").length === 3,
    );
    expect(asks(site, "/assignee").at(-1)?.path).toBe("/rest/api/3/issue/MANY-12/assignee");
    expect(site.issue("MANY-12").assignee).toBe(ME.accountId);
  }),
);

/** Has the site put off each request `slows` names twice, for `seconds`, and
 * moves the clock on by that each time it has: nothing else does, so what the
 * quark writes to disk meanwhile takes no time. Answers how often each was
 * asked. */
const slowing = (site: FakeJira, slows: RegExp, seconds: number) =>
  Effect.gen(function* () {
    const asked = new Map<string, number>();
    const putOff = yield* Queue.unbounded<void>();
    site.override = ({ url }) => {
      if (!slows.test(url)) return undefined;
      const times = (asked.get(url) ?? 0) + 1;
      asked.set(url, times);
      if (times % 3 === 0) return undefined;
      Queue.offerUnsafe(putOff, undefined);
      return limited(seconds);
    };
    yield* Effect.forkChild(
      Effect.forever(
        Effect.gen(function* () {
          yield* Queue.take(putOff);
          // The quark takes the answer, and waits.
          for (let turn = 0; turn < 50; turn++) yield* Effect.yieldNow;
          yield* advance(site, seconds * 1000);
        }),
      ),
    );
    return asked;
  });

it.effect("Undo of many takes all of them back though Jira slows each ten down", () =>
  Effect.gen(function* () {
    const { site, keys } = many(40);
    const { quark: run } = yield* connected({ site });
    yield* run.call(issuesService.assign, { keys, to: "nobody" });
    yield* run.until(issuesService.issues, () => asks(site, "/bulkfetch").length === 4);
    const line = yield* run.read(issuesService.change);
    if (line?._tag !== "changed") throw new Error("A change line");
    // The first of each ten, and each read again: 48 seconds of waits.
    yield* slowing(site, /MANY-\d*1\/assignee$|bulkfetch$/, 3);
    yield* run.call(issuesService.undo, { id: line.id });
    expect(keys.filter((key) => site.issue(key).assignee !== ME.accountId)).toEqual([]);
    expect(yield* run.read(issuesService.change)).toBeNull();
  }),
);

it.effect("an agent's call of three requests, each put off as long as may be, ends in time", () =>
  Effect.gen(function* () {
    const { quark: run, site } = yield* connected({ permissions: { read: true, change: true } });
    const asked = yield* slowing(site, /./, 3);
    expect(yield* run.agent.call(issuesService.readIssue, { key: "WEB-221" })).toContain("WEB-221");
    expect([...asked.values()]).toEqual([3, 3, 3]);
    // Longer than that, or no wait at all, is not waited for.
    for (const wait of ["4", "", "-1"]) {
      let sent = 0;
      site.override = () => {
        sent++;
        return { ...limited(0), headers: { "retry-after": wait } };
      };
      const refused = yield* Effect.forkChild(
        Effect.flip(run.call(issuesService.retitle, { key: "WEB-221", title: "Cache the prices" })),
      );
      for (let at = 0; at < 3; at++) {
        for (let turn = 0; turn < 50; turn++) yield* Effect.yieldNow;
        yield* advance(site, 4000);
      }
      expect(yield* Fiber.join(refused)).toMatchObject({ _tag: "JIRA_LIMITED" });
      expect([wait, sent]).toEqual([wait, 1]);
    }
  }),
);

it.effect(
  "a disconnect halfway sends the rest to the site they were chosen on, and reads nothing",
  () =>
    Effect.gen(function* () {
      const { run, site, hold, free } = yield* holding(transitions);
      hold();
      yield* run.call(issuesService.move, { keys: ["WEB-230", "WEB-231"], to: "In Progress" });
      yield* run.call(issuesService.disconnect);
      yield* free;
      yield* run.until(issuesService.change, () => site.issue("WEB-231").status === "In Progress");
      expect(asks(site, "/bulkfetch")).toEqual([]);
      expect(yield* run.read(issuesService.issues)).toEqual([]);
    }),
);

it.effect(
  "a check that finds nothing changed sends the window nothing, and tells what's held",
  () =>
    Effect.gen(function* () {
      const { quark: run, site, recorded } = yield* connected();
      let shows = 0;
      yield* Effect.forkChild(
        run.until(issuesService.issues, () => {
          shows++;
          return false;
        }),
      );
      yield* Effect.yieldNow;
      const before = { shows, told: recorded.told };
      yield* run.call(issuesService.refresh);
      yield* Effect.yieldNow;
      expect(shows).toBe(before.shows);
      expect(recorded.told).toBe(before.told + 1);
      // Its title changed, though not when Jira says it last changed.
      site.issue("WEB-221").summary = "Cache the whole price breakdown";
      yield* run.call(issuesService.refresh);
      yield* Effect.yieldNow;
      expect(shows).toBe(before.shows + 1);
      // What asks for you comes after the list, and is told then too.
      const told = recorded.told;
      const { comments } = site.issue("WEB-230");
      comments.push({ id: "1", author: SAM.accountId, created: START + 1, body: doc("You?") });
      site.issue("WEB-230").updated = START + 1;
      yield* run.call(issuesService.refresh);
      expect(recorded.told).toBe(told + 2);
    }),
);

it.effect(
  "a publish sends only the issues that changed, in their places",
  () =>
    Effect.gen(function* () {
      const sent: unknown[] = [];
      const states = {
        issues: {
          set: (value: readonly Issue[]) =>
            Effect.sync(() => void sent.push(value.map((each) => each.key))),
          change: (draft: (value: Issue[]) => void) =>
            Effect.sync(() => {
              const places: Issue[] = [];
              draft(places);
              sent.push(
                Object.fromEntries(Object.entries(places).map(([at, { key }]) => [at, key])),
              );
            }),
        },
        activity: { change: () => Effect.void },
      };
      const site = new FakeJira(siteAt(START), START);
      const person = { accountId: ME.accountId, name: ME.displayName };
      const nobody = { assignee: null };
      const snapshot = yield* makeSnapshot(
        {
          connection: Effect.succeed({
            site: SITE,
            email: EMAIL,
            cloudId: "cloud-1",
            me: person,
            fields: { sprint: null, team: null, rank: null },
          }),
          ask: (request: { method: "GET" | "POST" | "PUT"; path: string; body?: unknown }) =>
            Effect.sync(() => {
              const answer = site.answer({
                method: request.method,
                url: `https://api.atlassian.com/ex/jira/cloud-1/rest/api/3${request.path}`,
                headers: {
                  authorization: `Basic ${Buffer.from(`${EMAIL}:token-1`).toString("base64")}`,
                },
                body: JSON.stringify(request.body),
              });
              return JSON.parse(new TextDecoder().decode(answer.body));
            }),
        } as never,
        states,
        () => Effect.void,
        Effect.succeed(START),
      );
      yield* snapshot.checkList;
      const order = sent[0] as string[];
      const place = (key: string) => ({ [order.indexOf(key)]: key });
      yield* snapshot.setPending([
        { key: "WEB-221", pending: nobody },
        { key: "WEB-230", pending: nobody },
      ]);
      // The other one still on its way isn't sent again.
      yield* snapshot.settle([{ key: "WEB-221", pending: nobody }]);
      yield* snapshot.settle([{ key: "WEB-221", pending: nobody }]);
      // Its title changed, though not when Jira says it last changed.
      site.issue("WEB-231").summary = "Another title";
      yield* snapshot.checkList;
      expect(sent.slice(1)).toEqual([
        { ...place("WEB-221"), ...place("WEB-230") },
        place("WEB-221"),
        place("WEB-231"),
      ]);
      // An issue that changed moves to the list's head: its order is another.
      site.issue("WEB-180").updated = START + MINUTE;
      yield* snapshot.checkList;
      expect(sent.at(-1)).toEqual(["WEB-180", ...order.filter((key) => key !== "WEB-180")]);
    }) as Effect.Effect<void>,
);
