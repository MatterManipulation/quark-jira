// An agent's change to several issues in one call: how the line the person
// approves names each of them, and what the answer says of each.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IssueKey } from "./model.ts";

/** The most issues one call changes, as many as Matter shows under it, and the
 * most their names take in the line the person approves, cut at 120. */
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

export const SeveralKeys = Schema.Array(IssueKey).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MOST_KEYS),
  Schema.makeFilter(
    (keys) =>
      namesOf(keys).length <= MOST_NAMES ||
      "More than the person's approval can name: change fewer at once.",
  ),
);

/** What a failure about one issue is; any other (Jira can't be reached, the
 * token is refused) would meet the rest too. */
const OF_ONE = new Set(["NO_SUCH_ISSUE", "MOVE_NOT_ALLOWED", "JIRA_REFUSED"]);

interface Failure {
  readonly _tag: string;
  readonly message: string;
  readonly guidance?: string;
  readonly agentGuidance?: string;
}

/** Changes `keys` one after another, and answers a line for each: what was
 * done, or that it wasn't and why, or where it stopped. Where nothing was done
 * and one reason says it all, it fails with that. */
export const changeEach = <E extends Failure, R>(
  keys: readonly string[],
  change: (key: string) => Effect.Effect<string, E, R>,
): Effect.Effect<string, E, R> =>
  Effect.gen(function* () {
    const lines: string[] = [];
    for (const [at, key] of keys.entries()) {
      const ran = yield* Effect.result(change(key));
      if (ran._tag === "Success") {
        lines.push(ran.success);
        continue;
      }
      const { failure } = ran;
      const ofOne = OF_ONE.has(failure._tag);
      if (keys.length === 1 || (lines.length === 0 && !ofOne)) return yield* Effect.fail(failure);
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
