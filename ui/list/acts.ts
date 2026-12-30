// What the list does to issues, which its rows, its menus and its keys share:
// each act hands the issues it acts on to the list's one call for it, which
// outlasts the rows it moves between groups.
import { useCall } from "@matter/sdk/window";
import { snoozeChoices } from "../../src/inbox.ts";
import { type Issue, issueUrl } from "../../src/model.ts";
import { issuesService } from "../../src/service.ts";

/** The group a row is drawn in, which decides its quick buttons. */
export type Group =
  | "needsYou"
  | "inProgress"
  | "upNext"
  | "backlog"
  | "snoozed"
  | "doneRecently"
  | "watching"
  | "found";

export interface Acts {
  readonly move: (keys: readonly string[], to: string) => void;
  readonly assign: (keys: readonly string[], to: "me" | "nobody") => void;
  /** Snoozes them by the choice at `index` of `snoozeChoices`, taken as it is chosen. */
  readonly snooze: (keys: readonly string[], index: number) => void;
  readonly wake: (keys: readonly string[]) => void;
  readonly upNext: (keys: readonly string[], on: boolean) => void;
  readonly open: (key: string) => void;
  readonly openInJira: (key: string) => void;
}

/** The calls behind the acts, held by the list, which outlasts its rows, and
 * in the hand by an issue's page. What Jira refuses says itself (`ChangeLine`). */
export function useActs(
  site: string,
  open: (key: string) => void,
  openSite: (url: string) => void,
): Acts {
  const move = useCall(issuesService.move);
  const assign = useCall(issuesService.assign);
  const snooze = useCall(issuesService.snooze);
  const wake = useCall(issuesService.wake);
  const upNext = useCall(issuesService.upNext);
  return {
    move: (keys, to) => void move.run({ keys: [...keys], to }),
    assign: (keys, to) => void assign.run({ keys: [...keys], to }),
    // The time is taken as it is chosen, not as the menu was drawn.
    snooze: (keys, index) => {
      const until = snoozeChoices(Date.now())[index]?.until;
      if (until !== undefined) void snooze.run({ keys: [...keys], until });
    },
    wake: (keys) => void wake.run({ keys: [...keys] }),
    upNext: (keys, on) => void upNext.run({ keys: [...keys], on }),
    open,
    openInJira: (key) => openSite(issueUrl(site, key)),
  };
}

/** The statuses every one of `issues` can move to now, in the first's order. */
export const sharedMoves = (issues: readonly Issue[]): readonly string[] => {
  const [first, ...rest] = issues;
  if (first === undefined) return [];
  return first.moves
    .map((move) => move.to.name)
    .filter(
      (name, at, all) =>
        all.indexOf(name) === at &&
        name !== first.status.name &&
        rest.every((issue) => issue.moves.some((move) => move.to.name === name)),
    );
};

/** Whether the person may pull `issue` up, or put it back: one of theirs, To
 * do, and no active sprint's (the sprint decides those). */
export const pullable = (issue: Issue, me: string) =>
  issue.assignee?.accountId === me &&
  issue.status.category === "new" &&
  issue.sprint?.active !== true;

/** What lands on the clipboard; the page owns no failure of it. */
export const copy = (text: string) => void navigator.clipboard.writeText(text);
