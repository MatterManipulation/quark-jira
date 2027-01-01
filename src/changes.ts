// Changes to your issues: a move, an assignment, a snooze, Up next. Each
// shows on its issues at once and is sent to Jira after, one change at a
// time and ten of its issues together; a line says what changed for ten
// seconds, with Undo where it can go back; a refusal by Jira puts the issue
// back and says why in Jira's words. The window's acts answer once the
// change shows; an agent's wait for Jira's answer.
import type { StateWriteFailed } from "@matter/sdk";
import type { Quark } from "@matter/sdk/backend";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Semaphore from "effect/Semaphore";
import { type AskFailure, MoveNotAllowed, NoSuchIssue, NothingToUndo } from "./failures.ts";
import { moveTo } from "./inbox.ts";
import { type Ask, requests, type Signed } from "./jira/api.ts";
import type { Issue, Move, Person } from "./model.ts";
import { type ChangeLine, UNDO_MS } from "./service.ts";
import type { Session } from "./session.ts";
import type { Pending, Snapshot, Told } from "./snapshot.ts";

/** The most issues sent at once, which one request then reads again. */
const TOGETHER = 10;

/** One issue's change: what shows meanwhile, and the request that sends it. */
interface Step {
  readonly key: string;
  readonly pending: Pending;
  readonly request: Ask;
}

/** A step on its way, with what says it has settled. */
interface Begun extends Step {
  readonly done: Deferred.Deferred<void>;
}

/** Runs work past the call that started it (`Quark.background`). */
type Fork = (work: Effect.Effect<void, never, Told>) => Effect.Effect<unknown, never, Quark | Told>;

/** What taking a change back can end in. */
type UndoFailure = AskFailure | MoveNotAllowed;

/** How a change goes back: `back` takes it back, and `possible`, asked once
 * Jira has the change, says whether it can (a move back is among the moves
 * Jira then gives the issue); null where it always can. */
interface Undo {
  readonly back: Effect.Effect<void, UndoFailure, Told>;
  readonly possible: Effect.Effect<boolean, never, Told> | null;
}

/** The line showing what changed, as said. */
interface Shown {
  readonly id: number;
  readonly line: string;
  readonly at: number;
}

/** The words for a change to `keys`: the key, or how many. */
export const named = (keys: readonly string[]) =>
  keys.length === 1 ? (keys[0] ?? "") : `${keys.length} issues`;

/** The move of `issue` that `to` names: a status it can move to, or the
 * move's own name, either as written in any case. */
export const moveNamed = (issue: Issue, to: string): Move | null => {
  const wanted = to.trim().toLowerCase();
  return (
    issue.moves.find((move) => move.to.name.toLowerCase() === wanted) ??
    issue.moves.find((move) => move.name.toLowerCase() === wanted) ??
    null
  );
};

export interface ChangeStates {
  readonly change: { readonly set: (value: ChangeLine) => Effect.Effect<void, StateWriteFailed> };
  readonly look: (keys: readonly string[]) => Effect.Effect<void>;
}

/** The first expected failure a cause holds; a defect stays one. */
const firstFailure = <E>(cause: Cause.Cause<E>): E | undefined => {
  for (const reason of cause.reasons) if (reason._tag === "Fail") return reason.error;
  return undefined;
};

export const makeChanges = (
  session: Session,
  snapshot: Snapshot,
  states: ChangeStates,
  lane: Semaphore.Semaphore,
  now: Effect.Effect<number>,
) =>
  Effect.gen(function* () {
    const undos = yield* Ref.make<
      ReadonlyMap<number, { at: number; undo: Effect.Effect<void, UndoFailure, Told> }>
    >(new Map());
    const ids = yield* Ref.make(0);
    const showing = yield* Ref.make<Shown | null>(null);
    /** The changes on their way, by issue: each ends when its send has
     * settled, however it settled. Undo waits on these. */
    const onTheirWay = yield* Ref.make<ReadonlyMap<string, readonly Deferred.Deferred<void>[]>>(
      new Map(),
    );
    const begin = (key: string) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        yield* Ref.update(onTheirWay, (was) =>
          new Map(was).set(key, [...(was.get(key) ?? []), done]),
        );
        return done;
      });
    const end = (key: string, done: Deferred.Deferred<void>) =>
      Effect.andThen(
        Deferred.succeed(done, undefined),
        Ref.update(onTheirWay, (was) => {
          const left = (was.get(key) ?? []).filter((each) => each !== done);
          const next = new Map(was);
          if (left.length === 0) next.delete(key);
          else next.set(key, left);
          return next;
        }),
      );

    const issueOf = (key: string) =>
      Effect.flatMap(snapshot.known(key), (issue) =>
        issue === undefined ? Effect.fail(new NoSuchIssue({ key })) : Effect.succeed(issue),
      );
    /** The issue as Jira last said it: what Undo goes back to. */
    const settledOf = (key: string) =>
      Effect.flatMap(snapshot.settled(key), (issue) =>
        issue === undefined ? Effect.fail(new NoSuchIssue({ key })) : Effect.succeed(issue),
      );

    /** Takes `steps` off their issues and off the way. */
    const ended = (steps: readonly Begun[]) =>
      Effect.andThen(
        snapshot.settle(steps),
        Effect.forEach(steps, (step) => end(step.key, step.done), { discard: true }),
      );

    /** Sends `some` of a change on `as`, together, and reads them again;
     * answers the first refusal. */
    const sendTogether = (as: Signed, some: readonly Begun[]) =>
      Effect.gen(function* () {
        const sent = yield* Effect.forEach(
          some,
          (step) => Effect.exit(session.askAs(as, step.request)),
          { concurrency: TOGETHER },
        );
        let refused: AskFailure | undefined;
        for (const each of sent) if (each._tag === "Failure") refused ??= firstFailure(each.cause);
        const taken = some.flatMap(({ key }, n) => (sent[n]?._tag === "Success" ? [key] : []));
        // A site connected since has issues of its own: leave them be.
        const current = yield* Effect.option(session.signed);
        if (current._tag === "None" || current.value.cloudId !== as.cloudId) return refused;
        if (taken.length === 0) return refused;
        yield* snapshot.reread(taken).pipe(Effect.ignore);
        yield* states.look(taken);
        return refused;
      });

    /** Sends `steps` on `as`, ten at a time, and reads each ten again. It has
     * the one lane until the last of them, so a later change to any of its
     * issues is sent after it. Their overlays go when they end, however they
     * end (a refusal puts the issue back; an interrupted send leaves Jira's
     * answer to the next read). Answers the first refusal, after the rest
     * were tried. */
    const send = (as: Signed, steps: readonly Begun[]) =>
      Effect.suspend(() => {
        let left = steps;
        return Effect.gen(function* () {
          let refused: AskFailure | undefined;
          while (left.length > 0) {
            const some = left.slice(0, TOGETHER);
            left = left.slice(TOGETHER);
            const refusal = yield* sendTogether(as, some).pipe(Effect.ensuring(ended(some)));
            refused ??= refusal;
          }
          return refused;
        }).pipe(
          lane.withPermit,
          // Steps not reached when interrupted show nothing either.
          Effect.ensuring(Effect.suspend(() => ended(left))),
        );
      });

    /** Says `line`, with Undo (`undo`) where it is given; answers the line's id. */
    const said = (line: string, undo: Effect.Effect<void, UndoFailure, Told> | null) =>
      Effect.gen(function* () {
        const id = yield* Ref.updateAndGet(ids, (n) => n + 1);
        const at = yield* now;
        yield* Ref.set(undos, undo === null ? new Map() : new Map([[id, { at, undo }]]));
        yield* Ref.set(showing, { id, line, at });
        yield* states.change
          .set({ _tag: "changed", id, line, at, undoable: undo !== null })
          .pipe(Effect.orDie);
        return id;
      });

    /** Gives the line `id` its Undo, if it still shows. */
    const offer = (id: number, back: Effect.Effect<void, UndoFailure, Told>) =>
      Effect.gen(function* () {
        const shown = yield* Ref.get(showing);
        if (shown?.id !== id || (yield* now) - shown.at > UNDO_MS) return;
        yield* Ref.set(undos, new Map([[id, { at: shown.at, undo: back }]]));
        yield* states.change
          .set({ _tag: "changed", id, line: shown.line, at: shown.at, undoable: true })
          .pipe(Effect.orDie);
      });

    /** Whether `undo` can go back now: asked once its change has settled. */
    const canUndo = (undo: Undo | null) =>
      undo === null ? Effect.succeed(false) : (undo.possible ?? Effect.succeed(true));

    const refusedLine = (line: string, refusal: UndoFailure | undefined) =>
      Effect.andThen(
        Ref.set(showing, null),
        states.change
          .set({
            _tag: "refused",
            line,
            // A defect has no words of Jira's; it still says it stopped.
            message: refusal?.message ?? "Something unexpected stopped it.",
          })
          .pipe(Effect.orDie),
      );

    /** Shows `steps` and sends them. The window's (`wait` false) is said at
     * once and sent in the background, the showing and the handing over one
     * step nothing cuts; an Undo that waits on Jira's answer joins its line
     * once Jira has it. An agent's waits, is said once Jira took it, and
     * fails with the refusal. */
    const run = (
      as: Signed,
      steps: readonly Step[],
      line: string,
      failed: string,
      undo: Undo | null,
      wait: boolean,
      fork: Fork,
    ) =>
      Effect.gen(function* () {
        const sending = (begun: readonly Begun[]) =>
          Effect.flatMap(send(as, begun), (refusal) =>
            refusal === undefined
              ? Effect.succeed(undefined)
              : Effect.as(refusedLine(failed, refusal), refusal),
          );
        const show = shown(steps);
        if (!wait) {
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const begun = yield* show;
              const id = yield* said(
                line,
                undo !== null && undo.possible === null ? undo.back : null,
              );
              const later = (refusal: UndoFailure | undefined) =>
                refusal !== undefined || undo === null || undo.possible === null
                  ? Effect.void
                  : Effect.flatMap(undo.possible, (can) =>
                      can ? offer(id, undo.back) : Effect.void,
                    );
              yield* fork(Effect.flatMap(sending(begun), later));
            }),
          );
          return;
        }
        const refusal = yield* Effect.uninterruptibleMask((restore) =>
          Effect.flatMap(show, (begun) => restore(sending(begun))),
        );
        if (refusal !== undefined) return yield* Effect.fail(refusal);
        yield* said(line, undo !== null && (yield* canUndo(undo)) ? undo.back : null);
      });

    /** Shows the steps on their issues, together, and marks them on their way. */
    const shown = (steps: readonly Step[]) =>
      Effect.tap(
        Effect.forEach(steps, (step) => Effect.map(begin(step.key), (done) => ({ ...step, done }))),
        (begun) => snapshot.setPending(begun),
      );

    /** Undo's own sends, once every change on its way to `keys` has settled,
     * so it goes back from where Jira then says the issue is. */
    const afterSettled = <A, E, R>(keys: readonly string[], work: Effect.Effect<A, E, R>) =>
      Effect.andThen(
        Effect.flatMap(Ref.get(onTheirWay), (now) =>
          Effect.forEach(
            keys.flatMap((key) => now.get(key) ?? []),
            (done) => Deferred.await(done),
            { discard: true },
          ),
        ),
        work,
      );

    /** Moves `keys` to the status `to` names, from where each is. */
    const move = (keys: readonly string[], to: string, wait: boolean, fork: Fork) =>
      Effect.gen(function* () {
        const as = yield* session.signed;
        const issues = yield* Effect.forEach(keys, issueOf);
        const steps: Step[] = [];
        const back: { key: string; status: string }[] = [];
        for (const issue of issues) {
          const chosen = moveNamed(issue, to);
          if (chosen === null)
            return yield* new MoveNotAllowed({
              key: issue.key,
              to,
              allowed: issue.moves.map((each) => each.to.name),
            });
          back.push({ key: issue.key, status: (yield* settledOf(issue.key)).status.name });
          steps.push({
            key: issue.key,
            pending: { status: chosen.to },
            request: requests.transition(issue.key, chosen.id),
          });
        }
        const first = issues[0];
        const target = (first === undefined ? null : moveNamed(first, to))?.to.name ?? to;
        // Undo is a move back to where each was, so it is there only where
        // Jira's moves from the new status reach it: a workflow's other way
        // out (Reopen, to To Do) is no Undo, and stays in the issue's moves.
        const possible = Effect.map(
          Effect.forEach(back, ({ key, status }) =>
            Effect.map(
              Effect.option(settledOf(key)),
              (settled) => settled._tag === "Some" && moveTo(settled.value, status) !== null,
            ),
          ),
          (each) => each.every(Boolean),
        );
        const goBack = afterSettled(
          keys,
          Effect.gen(function* () {
            const backSteps: Step[] = [];
            for (const { key, status } of back) {
              const now = yield* settledOf(key);
              const chosen = moveTo(now, status);
              if (chosen === null)
                return yield* new MoveNotAllowed({
                  key,
                  to: status,
                  allowed: now.moves.map((m) => m.to.name),
                });
              backSteps.push({
                key,
                pending: { status: chosen.to },
                request: requests.transition(key, chosen.id),
              });
            }
            const refusal = yield* send(as, yield* shown(backSteps));
            if (refusal !== undefined) return yield* Effect.fail(refusal);
          }),
        );
        yield* run(
          as,
          steps,
          `Moved ${named(keys)} to ${target}`,
          `Couldn't move ${named(keys)}`,
          { back: goBack, possible },
          wait,
          fork,
        );
        return target;
      });

    /** Assigns `keys` to `to` (the person, or nobody). */
    const assign = (keys: readonly string[], to: Person | null, wait: boolean, fork: Fork) =>
      Effect.gen(function* () {
        const as = yield* session.signed;
        yield* Effect.forEach(keys, issueOf);
        // Undo goes back to whom Jira last said, not to a change on its way.
        const before = yield* Effect.forEach(keys, settledOf);
        const stepsTo = (who: (key: string) => Person | null): Step[] =>
          keys.map((key) => ({
            key,
            pending: { assignee: who(key) },
            request: requests.assign(key, who(key)?.accountId ?? null),
          }));
        const undoSteps = stepsTo(
          (key) => before.find((issue) => issue.key === key)?.assignee ?? null,
        );
        const goBack = afterSettled(
          keys,
          Effect.gen(function* () {
            const refusal = yield* send(as, yield* shown(undoSteps));
            if (refusal !== undefined) return yield* Effect.fail(refusal);
          }),
        );
        yield* run(
          as,
          stepsTo(() => to),
          to === null ? `Unassigned ${named(keys)}` : `Assigned ${named(keys)} to you`,
          to === null
            ? `Couldn't unassign ${named(keys)}`
            : `Couldn't assign ${named(keys)} to you`,
          { back: goBack, possible: null },
          wait,
          fork,
        );
      });

    /** A change kept by the quark alone (a snooze, Up next): said with Undo. */
    const local = <E>(line: string, undo: Effect.Effect<void, E>) =>
      Effect.asVoid(said(line, Effect.orDie(undo)));

    const undo = (id: number) =>
      Effect.gen(function* () {
        const entry = (yield* Ref.get(undos)).get(id);
        if (entry === undefined || (yield* now) - entry.at > UNDO_MS)
          return yield* new NothingToUndo();
        yield* Ref.set(undos, new Map());
        yield* Ref.set(showing, null);
        yield* states.change.set(null).pipe(Effect.orDie);
        const ran = yield* Effect.exit(entry.undo);
        if (ran._tag === "Failure")
          yield* refusedLine("Couldn't undo that change", firstFailure(ran.cause));
      });

    const dismiss = Effect.andThen(
      Effect.andThen(Ref.set(undos, new Map()), Ref.set(showing, null)),
      states.change.set(null).pipe(Effect.orDie),
    );

    return { move, assign, local, undo, dismiss, issueOf };
  });

export type Changes = Effect.Success<ReturnType<typeof makeChanges>>;
