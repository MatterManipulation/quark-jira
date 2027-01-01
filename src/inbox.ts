// Your issues as an inbox, worked out without a window: which group each is
// in, in what order, why one needs you, its next move and the snooze
// choices. The list, the gluons and the tools read the same answers.
import type { Activity, Issue, Move } from "./model.ts";

/** How long a done issue stays in Done recently. */
export const DONE_SHOWN_MS = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** What the person keeps of an issue in the quark: when they last looked,
 * when it sleeps until, when they pulled it up into Up next. */
export interface Kept {
  readonly seen: Readonly<Record<string, number>>;
  readonly snoozed: Readonly<Record<string, { readonly until: number; readonly at: number }>>;
  readonly pulled: Readonly<Record<string, number>>;
  /** When the site was connected: what happened before asks for nobody. */
  readonly since: number;
}

export interface Groups {
  /** Yours, and something asks for you since you last looked: newest first. */
  readonly needsYou: readonly Issue[];
  /** The active sprint's first, in its order; then the rest, last changed first. */
  readonly inProgress: readonly Issue[];
  /** To do and current: the active sprint's, in its order; then those you
   * pulled up, the first pulled first. */
  readonly upNext: readonly Issue[];
  /** Every other open issue of yours, last changed first. */
  readonly backlog: readonly Issue[];
  /** Asleep until their time, the soonest to wake first. */
  readonly snoozed: readonly Issue[];
  /** Done in the last day, the latest first. */
  readonly doneRecently: readonly Issue[];
  /** Issues you watch or reported that aren't yours, last changed first. */
  readonly watching: readonly Issue[];
}

/** Each group by the name the window gives it. */
export const GROUP_NAMES: Readonly<Record<keyof Groups, string>> = {
  needsYou: "Needs you",
  inProgress: "In progress",
  upNext: "Up next",
  backlog: "Backlog",
  snoozed: "Snoozed",
  doneRecently: "Done recently",
  watching: "Watching",
};

/** The name of the group each issue is in, by its key. */
export const groupNames = (groups: Groups): ReadonlyMap<string, string> =>
  new Map(
    (Object.keys(GROUP_NAMES) as (keyof Groups)[]).flatMap((group) =>
      groups[group].map((issue): [string, string] => [issue.key, GROUP_NAMES[group]]),
    ),
  );

/** The sprint's name Up next's head shows: the active sprint its issues are in. */
export const sprintOfGroup = (issues: readonly Issue[]): string | null =>
  issues.find((issue) => issue.sprint?.active)?.sprint?.name ?? null;

/** Whether a To do issue is current, so in Up next, or waits in Backlog:
 * it is in a sprint that runs now, or the person pulled it up. Without
 * sprints on the site, the person's own pull alone decides. */
export const currentness = (issue: Issue, kept: Kept): "current" | "backlog" =>
  issue.sprint?.active === true || kept.pulled[issue.key] !== undefined ? "current" : "backlog";

/** When the person last looked at the issue: nothing before it asks for them. */
export const seenAt = (key: string, kept: Kept): number => kept.seen[key] ?? kept.since;

/** What asks for the person on `issue` since they last looked, the newest. */
export const askingOf = (
  issue: Issue,
  activity: readonly Activity[] | undefined,
  kept: Kept,
): Activity | null => {
  if (issue.status.category === "done") return null;
  const seen = seenAt(issue.key, kept);
  return activity?.find((each) => each.at > seen) ?? null;
};

/** Whether `issue` is asleep at `now`: until its time, unless something
 * asked for the person after it was snoozed. */
export const asleep = (issue: Issue, asking: Activity | null, kept: Kept, now: number): boolean => {
  const snooze = kept.snoozed[issue.key];
  return snooze !== undefined && now < snooze.until && (asking === null || asking.at <= snooze.at);
};

const byUpdated = (a: Issue, b: Issue) => b.updated - a.updated;
/** Jira's rank sorts as text; an unranked issue goes after the ranked. */
const byRank = (a: Issue, b: Issue) =>
  a.rank === b.rank ? 0 : a.rank === null ? 1 : b.rank === null ? -1 : a.rank < b.rank ? -1 : 1;
const inSprint = (issue: Issue) => issue.sprint?.active === true;

/** The issues `mine` (assigned to `me`) and the rest, at `now`, each in one group. */
export const groupsOf = (
  issues: readonly Issue[],
  me: string,
  activity: Readonly<Record<string, readonly Activity[]>>,
  kept: Kept,
  now: number,
): Groups => {
  const mine = issues.filter((issue) => issue.assignee?.accountId === me);
  const asking = new Map(
    mine.map((issue) => [issue.key, askingOf(issue, activity[issue.key], kept)]),
  );
  const askOf = (issue: Issue) => asking.get(issue.key) ?? null;
  const sleeping = (issue: Issue) => asleep(issue, askOf(issue), kept, now);
  const awake = mine.filter((issue) => !sleeping(issue));
  const needsYou = awake
    .filter((issue) => askOf(issue) !== null)
    .toSorted((a, b) => (askOf(b)?.at ?? 0) - (askOf(a)?.at ?? 0));
  const rest = awake.filter((issue) => askOf(issue) === null);
  const open = (category: Issue["status"]["category"]) =>
    rest.filter((issue) => issue.status.category === category);
  const working = open("indeterminate");
  const toDo = open("new");
  const current = toDo.filter((issue) => currentness(issue, kept) === "current");
  const pulledAt = (issue: Issue) => kept.pulled[issue.key] ?? 0;
  return {
    needsYou,
    inProgress: [
      ...working.filter(inSprint).toSorted(byRank),
      ...working.filter((issue) => !inSprint(issue)).toSorted(byUpdated),
    ],
    upNext: [
      ...current.filter(inSprint).toSorted(byRank),
      ...current.filter((issue) => !inSprint(issue)).toSorted((a, b) => pulledAt(a) - pulledAt(b)),
    ],
    backlog: toDo.filter((issue) => currentness(issue, kept) === "backlog").toSorted(byUpdated),
    snoozed: mine
      .filter(sleeping)
      .toSorted((a, b) => (kept.snoozed[a.key]?.until ?? 0) - (kept.snoozed[b.key]?.until ?? 0)),
    doneRecently: open("done")
      .filter((issue) => now - (issue.categoryChanged ?? issue.updated) < DONE_SHOWN_MS)
      .toSorted((a, b) => (b.categoryChanged ?? b.updated) - (a.categoryChanged ?? a.updated)),
    watching: issues
      .filter((issue) => issue.assignee?.accountId !== me && issue.status.category !== "done")
      .toSorted(byUpdated),
  };
};

/** Why an issue needs the person, in a line. */
export const askingWords = (asking: Activity): string =>
  asking.kind === "assigned"
    ? `${asking.by} assigned it to you`
    : asking.kind === "mentioned"
      ? `${asking.by} mentioned you`
      : `${asking.by} commented`;

/** The move its row offers: on from To do to under way, from under way to
 * done; none for a done issue or where the workflow has no such move. */
export const nextMove = (issue: Issue): Move | null => {
  const ahead: Issue["status"]["category"] | null =
    issue.status.category === "new"
      ? "indeterminate"
      : issue.status.category === "indeterminate"
        ? "done"
        : null;
  if (ahead === null) return null;
  return (
    issue.moves.find((move) => move.to.category === ahead) ??
    (ahead === "indeterminate"
      ? (issue.moves.find((move) => move.to.category === "done") ?? null)
      : null)
  );
};

/** The move back to where an issue was, for Undo: one whose end is that
 * status, by name. */
export const moveTo = (issue: Issue, status: string): Move | null =>
  issue.moves.find((move) => move.to.name.toLowerCase() === status.toLowerCase()) ?? null;

/** Snooze's choices from `now`: three hours, tomorrow at nine, next week's
 * Monday at nine (from a Monday, the one a week on). */
export const snoozeChoices = (now: number): readonly { label: string; until: number }[] => {
  const day = new Date(now);
  const nineOn = (daysAhead: number) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate() + daysAhead, 9).getTime();
  const toMonday = (8 - day.getDay()) % 7 || 7;
  return [
    { label: "For three hours", until: now + 3 * HOUR },
    { label: "Until tomorrow", until: nineOn(1) },
    { label: "Until next week", until: nineOn(toMonday) },
  ];
};

/** What the search finds: issues whose key, title, parent or team holds
 * every word typed, the last changed first, whoever's it is. */
export const matching = (issues: readonly Issue[], query: string): readonly Issue[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return issues;
  const found = issues.filter((issue) => {
    const text = [
      issue.key,
      issue.title,
      issue.parent?.key,
      issue.parent?.title,
      issue.team?.name,
      issue.sprint?.name,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return found.toSorted(byUpdated);
};
