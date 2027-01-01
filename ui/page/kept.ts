// What was last read of the issues opened in this window, so going back to
// one shows it at once while it is read again. In memory only, and let go
// with the connection it was read on.
import { type Read, useLive } from "@matter/sdk/window";
import { useEffect } from "react";
import { issuesService } from "../../src/service.ts";

/** How many answers are kept, the latest read: twenty issues' pages and comments. */
const MOST = 40;

const kept = new WeakMap<object, Map<string, unknown>>();

/** The read's answer, else the one before while it is read again or after that failed. */
export const answerOf = <A>(read: Read<A, unknown>): A | undefined =>
  read.kind === "ready" ? read.value : read.kind === "idle" ? undefined : read.last;

/** The read's answer, else the last one kept as `name`. */
export function useKept<A>(read: Read<A, unknown>, name: string): A | undefined {
  const { connected } = useLive(issuesService.connection);
  const answer = read.kind === "ready" ? read.value : undefined;
  useEffect(() => {
    if (answer === undefined || connected === null) return;
    const answers = kept.get(connected) ?? new Map<string, unknown>();
    kept.set(connected, answers);
    answers.delete(name);
    answers.set(name, answer);
    const [oldest] = answers.keys();
    if (answers.size > MOST && oldest !== undefined) answers.delete(oldest);
  }, [answer, connected, name]);
  return (
    answerOf(read) ??
    (connected === null ? undefined : (kept.get(connected)?.get(name) as A | undefined))
  );
}
