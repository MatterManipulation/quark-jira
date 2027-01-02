// An agent's change to several issues in one call: how the line the person
// approves names each of them, and what the answer says of each.
import { QUARK_LIMITS } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IssueKey } from "./model.ts";

/** The most issues one call changes, as many as Matter shows under it, and the
 * most their names take in the line the person approves. */
const MOST_KEYS = 10;
const MOST_NAMES = 80;

/** Each key by name, a project said once: `WEB-214, 221, OPS-12`. */
export const namesOf = (keys: readonly string[]): string =>
  keys
    .map((key, at) => {
      const project = key.slice(0, key.lastIndexOf("-") + 1);
      return keys[at - 1]?.startsWith(project) === true ? key.slice(project.length) : key;
    })
    .join(", ");

/** A move's `to` in the line the person approves, cut short where the line has
 * no room for it beside every key. */
export const toBeside = (keys: readonly string[], to: string): string => {
  const room = QUARK_LIMITS.describedMax - "Move  to ".length - namesOf(keys).length;
  const chars = [...to];
  return chars.length <= room ? to : `${chars.slice(0, room - 1).join("")}…`;
};

export const SeveralKeys = Schema.Array(IssueKey).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MOST_KEYS),
  Schema.makeFilter((keys) => new Set(keys).size === keys.length || "Name each issue once."),
  Schema.makeFilter(
    (keys) =>
      namesOf(keys).length <= MOST_NAMES ||
      "More than the person's approval can name: change fewer at once.",
  ),
);

interface Failure {
  readonly _tag: string;
  readonly status?: number;
  readonly message: string;
  readonly guidance?: string;
  readonly agentGuidance?: string;
}

/** Whether a failure is about its one issue; any other (Jira can't be reached
 * or is down, the person may not) would meet the rest too. */
const isOfOne = ({ _tag, status }: Failure) =>
  _tag === "NO_SUCH_ISSUE" ||
  _tag === "MOVE_NOT_ALLOWED" ||
  (_tag === "JIRA_REFUSED" && (status === 400 || status === 404));

/** Changes `keys` one after another, and answers a line for each: what was
 * done, or that it wasn't and why, or where it stopped. Stopped with nothing
 * done, it fails with the reason. */
export const changeEach = <E extends Failure, R>(
  keys: readonly string[],
  change: (key: string) => Effect.Effect<string, E, R>,
): Effect.Effect<string, E, R> =>
  Effect.gen(function* () {
    const lines: string[] = [];
    let isAnyDone = false;
    for (const [at, key] of keys.entries()) {
      const ran = yield* Effect.result(change(key));
      if (ran._tag === "Success") {
        lines.push(ran.success);
        isAnyDone = true;
        continue;
      }
      const { failure } = ran;
      const ofOne = isOfOne(failure);
      if (keys.length === 1 || (!isAnyDone && !ofOne)) return yield* Effect.fail(failure);
      const next = failure.agentGuidance ?? failure.guidance;
      const why = `${key}: ${failure.message}${next === undefined ? "" : ` ${next}`}`;
      // Cut off on its way, a change may have reached Jira.
      lines.push(`${ofOne ? "Not done," : "Stopped at"} ${why}`);
      if (ofOne) continue;
      const rest = keys.slice(at + 1);
      if (rest.length > 0) lines.push(`Not tried: ${rest.join(", ")}.`);
      break;
    }
    return lines.join("\n");
  });
