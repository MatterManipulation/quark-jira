// Changes on their way while other things happen: a site disconnected,
// Undo pressed early, a call cut off, a poll that started before, a fresh
// read. Each holds a request mid-flight.
import { expect, it } from "@effect/vitest";
import { startQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { HttpRequest } from "../src/jira/http.ts";
import { Http } from "../src/jira/http.ts";
import type { Issue } from "../src/model.ts";
import { issuesService } from "../src/service.ts";
import { newer } from "../src/snapshot.ts";
import { EMAIL, FakeJira, SITE, siteAt } from "./fake-jira.ts";
import { advance, attaching, recording, START, typesToken } from "./support.ts";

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
  }),
);
