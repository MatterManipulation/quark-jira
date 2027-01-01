// One snapshot of your issues, which the list, the gluons and the tools all
// read: refreshed by one search on the quark's pace while something of it
// is on screen (or when an agent asks and it is older than the pace), and
// an issue at a time after a change to it. What asks for you on an issue
// (comments, mentions, assignments) is read only for issues that changed.
import type { StateWriteFailed } from "@matter/sdk";
import type { GluonChanges, Palette } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { NotConnected } from "./failures.ts";
import { type Kept, seenAt } from "./inbox.ts";
import { type Ask, requests } from "./jira/api.ts";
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
/** The most issues the snapshot holds, and a page of them. */
export const MOST = 400;
const PAGE = 100;
/** The most issues one read of what asked for you covers. */
const ACTIVITY_PAGE = 50;

/** Yours (open, or done in the last day), and those you watch or reported
 * that are still open, the last changed first. */
export const SNAPSHOT_JQL =
  "(assignee = currentUser() AND (statusCategory != Done OR statusCategoryChangedDate >= -1d)) OR ((watcher = currentUser() OR reporter = currentUser()) AND statusCategory != Done) ORDER BY updated DESC";

/** What a publish tells: Matter's search and the held issues. */
export type Told = Palette | GluonChanges;

/** A change of yours on its way to Jira, shown on the issue meanwhile. */
export interface Pending {
  readonly status?: Status;
  readonly assignee?: Person | null;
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
 * the later read where they agree. */
export const newer = (before: Issue | undefined, after: Issue): Issue =>
  before !== undefined && before.updated > after.updated ? before : after;

export interface SnapshotStates {
  readonly issues: {
    readonly set: (value: readonly Issue[]) => Effect.Effect<void, StateWriteFailed>;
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
  /** Told after each publish: gluons, the palette. */
  published: (issues: readonly Issue[]) => Effect.Effect<void, never, Told>,
  now: Effect.Effect<number>,
) =>
  Effect.gen(function* () {
    const base = yield* Ref.make<ReadonlyMap<string, Issue>>(new Map());
    const pending = yield* Ref.make<ReadonlyMap<string, Pending>>(new Map());
    /** Issues read for a page or an agent beyond the snapshot, by key. */
    const read = yield* Ref.make<ReadonlyMap<string, Issue>>(new Map());
    /** Each issue's `updated` when what asks for you on it was last read. */
    const activityAsOf = yield* Ref.make<ReadonlyMap<string, number>>(new Map());

    const shown = Effect.gen(function* () {
      const at = yield* now;
      const changes = yield* Ref.get(pending);
      return [...(yield* Ref.get(base)).values()].map((issue) =>
        withPending(issue, changes.get(issue.key), at),
      );
    });

    const publish = Effect.gen(function* () {
      const issues = yield* shown;
      yield* states.issues.set(issues).pipe(Effect.orDie);
      yield* published(issues);
    });

    const fieldsFor = (connection: Connection) => [
      ...LIST_FIELDS,
      ...customFields(connection.fields),
    ];

    /** Jira's answer to a check that began on `connection`: nobody's, so a
     * failure, once that is gone or another. */
    const askOn = (connection: Connection, request: Ask) =>
      Effect.tap(session.ask(request), () =>
        Effect.flatMap(session.connection, ({ cloudId }) =>
          cloudId === connection.cloudId ? Effect.void : Effect.fail(new NotConnected()),
        ),
      );

    /** What asked for you on `keys`, read in pages of fifty. */
    const readActivity = (connection: Connection, keys: readonly string[]) =>
      Effect.forEach(
        Array.from({ length: Math.ceil(keys.length / ACTIVITY_PAGE) }, (_, at) =>
          keys.slice(at * ACTIVITY_PAGE, (at + 1) * ACTIVITY_PAGE),
        ),
        (some) =>
          Effect.gen(function* () {
            let next: string | undefined;
            do {
              const answer = yield* decodePage(
                yield* askOn(
                  connection,
                  requests.search({
                    jql: `key in (${some.join(",")})`,
                    fields: ["comment", "reporter", "created", "updated"],
                    expand: "changelog",
                    max: ACTIVITY_PAGE,
                    next,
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
              yield* Ref.update(
                activityAsOf,
                (was) =>
                  new Map([...was, ...found.map((each) => [each.key, each.updated] as const)]),
              );
              next = answer.nextPageToken ?? undefined;
            } while (next !== undefined);
          }),
        { discard: true },
      );

    /** A check's first half, the list: the search, a page at a time to
     * `MOST`, shown as soon as it is read. */
    const checkList = Effect.gen(function* () {
      const connection = yield* session.connection;
      const issues: Issue[] = [];
      let next: string | undefined;
      do {
        const answer = yield* decodePage(
          yield* askOn(
            connection,
            requests.search({
              jql: SNAPSHOT_JQL,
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
      // A search that began before a change reread its issue must not undo
      // what that reread kept: the newer of the two wins.
      yield* Ref.update(
        base,
        (was) => new Map(issues.map((issue) => [issue.key, newer(was.get(issue.key), issue)])),
      );
      yield* publish;
    });

    /** Its second half, what asks for you: read for your open issues changed
     * since you last looked at them, as nothing older asks, where what was
     * last read of one is older than the issue. */
    const checkActivity = (kept: Kept) =>
      Effect.gen(function* () {
        const connection = yield* session.connection;
        const asOf = yield* Ref.get(activityAsOf);
        const unread = [...(yield* Ref.get(base)).values()].filter(
          (issue) =>
            issue.assignee?.accountId === connection.me.accountId &&
            issue.status.category !== "done" &&
            issue.updated > seenAt(issue.key, kept) &&
            issue.updated > (asOf.get(issue.key) ?? 0),
        );
        if (unread.length === 0) return;
        // A held issue says whether it needs you: told again, whatever came.
        yield* readActivity(
          connection,
          unread.map(({ key }) => key),
        ).pipe(Effect.ensuring(publish));
      });

    /** Keeps a freshly read issue where the snapshot holds it (or, with
     * `add`, where it doesn't yet: one just made), unless the snapshot's is
     * newer; and as the last read of it beyond the snapshot. */
    const offer = (issue: Issue, add = false) =>
      Effect.gen(function* () {
        const was = yield* Ref.get(base);
        yield* Ref.update(read, (each) => new Map(each).set(issue.key, issue));
        if (!add && !was.has(issue.key)) return;
        const kept = newer(was.get(issue.key), issue);
        if (kept === was.get(issue.key)) return;
        yield* Ref.set(base, new Map(was).set(issue.key, kept));
        yield* publish;
      });

    /** Reads one issue again, after a change to it, into the snapshot. */
    const refreshOne = (key: string, add = false) =>
      Effect.gen(function* () {
        const connection = yield* session.connection;
        const issue = yield* decodeIssue(
          yield* session.ask(requests.issue(key, fieldsFor(connection), "transitions")),
          connection.fields,
          key,
        );
        yield* offer(issue, add);
        return issue;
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

    /** Shows `change` on the issue until `settle` takes it back. */
    const setPending = (key: string, change: Pending) =>
      Effect.andThen(
        Ref.update(pending, (was) => new Map(was).set(key, { ...was.get(key), ...change })),
        publish,
      );

    /** Takes back the fields `change` set, where a later change hasn't set
     * them again since: each change owns only its own overlay. */
    const settle = (key: string, change: Pending) =>
      Effect.andThen(
        Ref.update(pending, (was) => {
          const now = was.get(key);
          if (now === undefined) return was;
          const left: { status?: Pending["status"]; assignee?: Pending["assignee"] } = { ...now };
          if (change.status !== undefined && Object.is(now.status, change.status))
            delete left.status;
          if (change.assignee !== undefined && Object.is(now.assignee, change.assignee))
            delete left.assignee;
          const next = new Map(was);
          if (Object.keys(left).length === 0) next.delete(key);
          else next.set(key, left);
          return next;
        }),
        publish,
      );

    const remember = (issue: Issue) => offer(issue);

    const clear = Effect.gen(function* () {
      yield* Ref.set(base, new Map());
      yield* Ref.set(pending, new Map());
      yield* Ref.set(read, new Map());
      yield* Ref.set(activityAsOf, new Map());
      yield* states.activity
        .change((draft) => {
          for (const key of Object.keys(draft)) delete draft[key];
        })
        .pipe(Effect.orDie);
      yield* publish;
    });

    return {
      checkList,
      checkActivity,
      refreshOne,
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
