// One snapshot of your issues, which the list, the gluons and the tools all
// read: refreshed by one search on the quark's pace while something of it
// is on screen (or when an agent asks and it is older than the pace), and
// the issues of a change read again after it. What asks for you on an issue
// (comments, mentions, assignments) is read only for issues that changed.
import { isDeepStrictEqual } from "node:util";
import type { StateWriteFailed } from "@matter/sdk";
import type { GluonChanges, Palette } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { requests } from "./jira/api.ts";
import {
  activityOf,
  customFields,
  decodeIssue,
  decodePage,
  issueOf,
  LIST_FIELDS,
} from "./jira/wire.ts";
import type { Activity, Connection, Issue, Person, Status } from "./model.ts";
import type { Session } from "./session.ts";

/** The list's pace: a check this long after the last ended. */
export const PACE = "2 minutes";
/** The most issues the snapshot holds of yours, and the most of those you
 * watch; and a page of either. */
export const MOST = 400;
const PAGE = 100;
/** The most issues one read of what asked for you covers. */
const ACTIVITY_PAGE = 50;

/** Yours (open, or done in the last day), the last changed first. */
export const YOURS_JQL =
  "assignee = currentUser() AND (statusCategory != Done OR statusCategoryChangedDate >= -1d) ORDER BY updated DESC";
/** Those you watch or reported that aren't yours and are still open, the last
 * changed first. Asked apart, they take no place of yours. */
export const WATCHING_JQL =
  "(watcher = currentUser() OR reporter = currentUser()) AND (assignee != currentUser() OR assignee is EMPTY) AND statusCategory != Done ORDER BY updated DESC";

/** What a publish tells: Matter's search and the held issues. */
export type Told = Palette | GluonChanges;

/** A change of yours on its way to Jira, shown on the issue meanwhile. */
export interface Pending {
  readonly status?: Status;
  readonly assignee?: Person | null;
}

/** A change of yours to one issue. */
export interface Changing {
  readonly key: string;
  readonly pending: Pending;
}

/** An issue as published: as Jira last said it, the change on its way, and
 * the two drawn together. */
interface Drawn {
  readonly issue: Issue;
  readonly change: Pending | undefined;
  readonly shown: Issue;
}

/** The issue with its pending change drawn on it. */
export const withPending = (issue: Issue, pending: Pending | undefined, now: number): Issue => {
  if (pending === undefined) return issue;
  const status = pending.status ?? issue.status;
  return {
    ...issue,
    status,
    // Its moves from the new status are Jira's to say, once it has it.
    moves: pending.status === undefined ? issue.moves : [],
    categoryChanged: status.category === issue.status.category ? issue.categoryChanged : now,
    assignee: pending.assignee === undefined ? issue.assignee : pending.assignee,
  };
};

/** The newer of two reads of one issue, by when Jira says it last changed;
 * the later read where they agree, and the earlier itself where both say the
 * same. */
export const newer = (before: Issue | undefined, after: Issue): Issue =>
  before !== undefined && (before.updated > after.updated || isDeepStrictEqual(before, after))
    ? before
    : after;

/** The keys of `next` that are new or changed since `before`. */
export const changedKeys = (before: ReadonlyMap<string, Issue>, next: readonly Issue[]) =>
  next.filter((issue) => before.get(issue.key)?.updated !== issue.updated).map(({ key }) => key);

export interface SnapshotStates {
  readonly issues: {
    readonly set: (value: readonly Issue[]) => Effect.Effect<void, StateWriteFailed>;
    readonly change: (draft: (value: Issue[]) => void) => Effect.Effect<void, StateWriteFailed>;
  };
  readonly activity: {
    readonly change: (
      draft: (value: Record<string, Activity[]>) => void,
    ) => Effect.Effect<void, StateWriteFailed>;
  };
}

export const makeSnapshot = (
  session: Session,
  states: SnapshotStates,
  /** Tells the gluons and the palette, from the issues as shown then. */
  tell: (shown: Effect.Effect<readonly Issue[]>) => Effect.Effect<void, never, Told>,
  now: Effect.Effect<number>,
) =>
  Effect.gen(function* () {
    const base = yield* Ref.make<ReadonlyMap<string, Issue>>(new Map());
    const pending = yield* Ref.make<ReadonlyMap<string, Pending>>(new Map());
    /** Issues read for a page or an agent beyond the snapshot, by key. */
    const read = yield* Ref.make<ReadonlyMap<string, Issue>>(new Map());

    const shown = Effect.gen(function* () {
      const at = yield* now;
      const changes = yield* Ref.get(pending);
      return [...(yield* Ref.get(base)).values()].map((issue) =>
        withPending(issue, changes.get(issue.key), at),
      );
    });

    /** The list as last published. Publishes go one at a time, each sending
     * only the issues that differ from it. */
    const last = yield* Ref.make<readonly Drawn[]>([]);
    const sending = yield* Semaphore.make(1);
    const send = sending.withPermit(
      Effect.gen(function* () {
        const was = yield* Ref.get(last);
        const at = yield* now;
        const changes = yield* Ref.get(pending);
        const before = new Map(was.map((each) => [each.issue.key, each]));
        const next = [...(yield* Ref.get(base)).values()].map((issue): Drawn => {
          const held = before.get(issue.key);
          const change = changes.get(issue.key);
          return held?.issue === issue && held.change === change
            ? held
            : { issue, change, shown: withPending(issue, change, at) };
        });
        const inPlace =
          next.length === was.length &&
          next.every((each, n) => each.issue.key === was[n]?.issue.key);
        if (inPlace && next.every((each, n) => each === was[n])) return false;
        yield* (
          inPlace
            ? states.issues.change((draft) => {
                for (const [n, each] of next.entries()) if (each !== was[n]) draft[n] = each.shown;
              })
            : states.issues.set(next.map((each) => each.shown))
        ).pipe(Effect.orDie);
        yield* Ref.set(last, next);
        return true;
      }).pipe(Effect.uninterruptible),
    );
    /** Shows the list as it is now, after changes to `keys`. Where it shows
     * nothing new nobody is told, unless one of them is beyond the list: it
     * may be held all the same. */
    const publish = (keys: readonly string[]) =>
      Effect.gen(function* () {
        const sent = yield* send;
        const listed = yield* Ref.get(base);
        if (sent || keys.some((key) => !listed.has(key))) yield* tell(shown);
      });

    const fieldsFor = (connection: Connection) => [
      ...LIST_FIELDS,
      ...customFields(connection.fields),
    ];

    /** What asked for you on `keys`, read in pages of fifty. */
    const readActivity = (connection: Connection, keys: readonly string[]) =>
      Effect.forEach(
        Array.from({ length: Math.ceil(keys.length / ACTIVITY_PAGE) }, (_, at) =>
          keys.slice(at * ACTIVITY_PAGE, (at + 1) * ACTIVITY_PAGE),
        ),
        (some) =>
          Effect.gen(function* () {
            const answer = yield* decodePage(
              yield* session.ask(
                requests.search({
                  jql: `key in (${some.join(",")})`,
                  fields: ["comment", "reporter", "created"],
                  expand: "changelog",
                  max: ACTIVITY_PAGE,
                }),
              ),
              "your issues' comments",
            );
            const found = answer.issues.flatMap(
              (raw) => activityOf(raw, connection.me.accountId) ?? [],
            );
            yield* states.activity
              .change((draft) => {
                for (const { key, activity } of found) draft[key] = activity;
              })
              .pipe(Effect.orDie);
          }),
        { discard: true },
      );

    /** What `jql` finds, a page at a time to `MOST`, and whether that cut it. */
    const search = (connection: Connection, jql: string) =>
      Effect.gen(function* () {
        const issues: Issue[] = [];
        let next: string | undefined;
        do {
          const answer = yield* decodePage(
            yield* session.ask(
              requests.search({
                jql,
                fields: fieldsFor(connection),
                expand: "transitions",
                max: PAGE,
                next,
              }),
            ),
            "your issues",
          );
          issues.push(...answer.issues.flatMap((raw) => issueOf(raw, connection.fields) ?? []));
          next = answer.nextPageToken ?? undefined;
        } while (next !== undefined && issues.length < MOST);
        return { issues, cut: next !== undefined };
      });

    /** One check: yours and those you watch, yours first. Answers which of
     * them `MOST` cut. */
    const check = Effect.gen(function* () {
      const connection = yield* session.connection;
      const [yours, watching] = yield* Effect.all(
        [search(connection, YOURS_JQL), search(connection, WATCHING_JQL)],
        { concurrency: 2 },
      );
      // One that changed hands between the two is in both: the newer wins.
      const held = new Map<string, Issue>();
      for (const issue of [...yours.issues, ...watching.issues])
        held.set(issue.key, newer(held.get(issue.key), issue));
      const issues = [...held.values()];
      const before = yield* Ref.get(base);
      const mine = issues.filter(
        (issue) =>
          issue.assignee?.accountId === connection.me.accountId && issue.status.category !== "done",
      );
      const changed = new Set(changedKeys(before, mine));
      // A search that began before a change reread its issue must not undo
      // what that reread kept: the newer of the two wins.
      yield* Ref.update(
        base,
        (was) => new Map(issues.map((issue) => [issue.key, newer(was.get(issue.key), issue)])),
      );
      yield* readActivity(
        connection,
        mine.filter((issue) => changed.has(issue.key)).map(({ key }) => key),
      );
      yield* send;
      // Told whether or not an issue changed: what needs you also changes as
      // you look at one, and as what asked for you is read.
      yield* tell(shown);
      return { yours: yours.cut, watching: watching.cut };
    });

    /** Keeps freshly read issues where the snapshot holds them (or, with
     * `add`, where it doesn't yet: one just made), unless the snapshot's is
     * newer; and as the last read of each beyond the snapshot. */
    const keep = (issues: readonly Issue[], add = false) =>
      Effect.andThen(
        Ref.update(
          read,
          (was) => new Map([...was, ...issues.map((each) => [each.key, each] as const)]),
        ),
        Ref.update(base, (was) => {
          const next = new Map(was);
          for (const issue of issues)
            if (add || was.has(issue.key)) next.set(issue.key, newer(was.get(issue.key), issue));
          return next;
        }),
      );

    /** Reads one issue again, after an edit of it, into the snapshot. */
    const refreshOne = (key: string, add = false) =>
      Effect.gen(function* () {
        const connection = yield* session.connection;
        const issue = yield* decodeIssue(
          yield* session.ask(requests.issue(key, fieldsFor(connection), "transitions")),
          connection.fields,
          key,
        );
        yield* keep([issue], add);
        yield* publish([key]);
        return issue;
      });

    /** Reads `keys` again in one request, after changes to them: the `settle`
     * that ends the changes shows what it read. */
    const reread = (keys: readonly string[]) =>
      Effect.gen(function* () {
        const connection = yield* session.connection;
        const answer = yield* decodePage(
          yield* session.ask(requests.issues(keys, fieldsFor(connection), ["transitions"])),
          "the issues changed",
        );
        yield* keep(answer.issues.flatMap((raw) => issueOf(raw, connection.fields) ?? []));
      });

    /** The issue as Jira last said it, without changes on their way. */
    const settled = (key: string) =>
      Effect.map(
        Effect.all([Ref.get(base), Ref.get(read)]),
        ([inBase, inRead]) => inBase.get(key) ?? inRead.get(key),
      );

    /** The issue as shown now: as Jira last said it, with changes on their way. */
    const known = (key: string) =>
      Effect.gen(function* () {
        const at = yield* now;
        const issue = yield* settled(key);
        return issue === undefined
          ? undefined
          : withPending(issue, (yield* Ref.get(pending)).get(key), at);
      });

    /** Shows each change on its issue until `settle` takes it back. */
    const setPending = (changes: readonly Changing[]) =>
      Effect.andThen(
        Ref.update(pending, (was) => {
          const next = new Map(was);
          for (const each of changes)
            next.set(each.key, { ...next.get(each.key), ...each.pending });
          return next;
        }),
        publish(changes.map(({ key }) => key)),
      );

    /** Takes back the fields each change set, where a later change hasn't set
     * them again since: each change owns only its own overlay. */
    const settle = (changes: readonly Changing[]) =>
      Effect.andThen(
        Ref.update(pending, (was) => {
          const next = new Map(was);
          for (const { key, pending: change } of changes) {
            const now = next.get(key);
            if (now === undefined) continue;
            const left: { status?: Pending["status"]; assignee?: Pending["assignee"] } = { ...now };
            if (change.status !== undefined && Object.is(now.status, change.status))
              delete left.status;
            if (change.assignee !== undefined && Object.is(now.assignee, change.assignee))
              delete left.assignee;
            if (Object.keys(left).length === 0) next.delete(key);
            else next.set(key, left);
          }
          return next;
        }),
        publish(changes.map(({ key }) => key)),
      );

    const remember = (issue: Issue) => Effect.andThen(keep([issue]), publish([issue.key]));

    const clear = Effect.gen(function* () {
      yield* Ref.set(base, new Map());
      yield* Ref.set(pending, new Map());
      yield* Ref.set(read, new Map());
      yield* states.activity
        .change((draft) => {
          for (const key of Object.keys(draft)) delete draft[key];
        })
        .pipe(Effect.orDie);
      yield* send;
      yield* tell(shown);
    });

    return {
      check,
      refreshOne,
      reread,
      known,
      settled,
      setPending,
      settle,
      remember,
      clear,
      fieldsFor,
      shown,
    };
  });

export type Snapshot = Effect.Success<ReturnType<typeof makeSnapshot>>;
