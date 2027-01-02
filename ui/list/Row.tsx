// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/sidebar/SidebarThreadRow.tsx
// An issue's row: its key and what it belongs to on the first line, quiet;
// its title under them, and its status at the title's end where it says
// more than the heading above. Under the pointer the first line's end shows
// the quick buttons, in a room that line always keeps, so reaching for the
// row moves nothing and no button stands where a status reads. Its whole
// menu is a right click, the menu key or its "…" where nothing hovers.
import {
  ActionMenu,
  Button,
  Icon,
  type IconName,
  type MenuEntry,
  type MenuGroups,
  relativeTime,
  Tooltip,
  useActionMenu,
  useNow,
} from "@matter/ui";
import { askingWords, nextMove, snoozeChoices } from "../../src/inbox.ts";
import type { Activity, Issue, Move } from "../../src/model.ts";
import { issueUrl } from "../../src/model.ts";
import { commands } from "../../src/service.ts";
import { StatusMark } from "../StatusMark.tsx";
import { type Acts, copy, type Group, pullable, sharedMoves } from "./acts.ts";
import { type Press, pressOf } from "./selection.ts";

type Signed = { readonly icon: IconName };

interface Quick {
  readonly act: "move" | "snooze" | "wake" | "upNext" | "backlog";
  readonly name: string;
  /** What it does to the row's issue, for assistive technology. */
  readonly label: string;
  readonly icon: IconName;
  /** Its word beside the sign, where the act is the row's main one. */
  readonly word?: string;
}

/** The next move as a person presses it, a verb, never a status's name
 * alone: the workflow's own name for it where that is not just where it
 * goes ("Start", "Reopen"), else "Move to" there ("Move to Done"). */
export const moveWord = (move: Move) =>
  move.name.trim().toLowerCase() === move.to.name.trim().toLowerCase()
    ? `Move to ${move.to.name}`
    : move.name;

/** A row's quick buttons, by its group and its issue. */
export const quickOf = (issue: Issue, group: Group, me: string): readonly Quick[] => {
  const { key } = issue;
  if (group === "snoozed")
    return [{ act: "wake", name: "Wake", label: `Wake ${key}`, icon: "clock", word: "Wake" }];
  const mine = issue.assignee?.accountId === me;
  const move = nextMove(issue);
  const parts: Quick[] = [];
  if (group === "backlog")
    parts.push({
      act: "upNext",
      name: "Up next",
      label: `Put ${key} up next`,
      icon: "arrowUp",
      word: "Up next",
    });
  else if (move !== null && group !== "doneRecently") {
    const word = moveWord(move);
    // The sign says move, whichever status it goes to: a check reads as done.
    parts.push({
      act: "move",
      name: word,
      label: `Move ${key} to ${move.to.name}`,
      icon: "arrowRight",
      word,
    });
  }
  if (group === "upNext" && pullable(issue, me))
    parts.push({
      act: "backlog",
      name: "Back to backlog",
      label: `Put ${key} back in the backlog`,
      icon: "arrowDown",
    });
  if (mine && group !== "doneRecently" && group !== "watching" && group !== "found")
    parts.push({ act: "snooze", name: "Snooze", label: `Snooze ${key}`, icon: "clock" });
  return parts;
};

/** The room the quick buttons take, drawn unseen in their words and font. */
function QuickRoom({ parts }: { parts: readonly Quick[] }) {
  return (
    <span className="jira-quick-room" aria-hidden="true">
      {parts.map((part) => (
        <span key={part.act} className="jira-quick">
          <Icon name={part.icon} />
          {part.word && <span className="jira-quick-word">{part.word}</span>}
        </span>
      ))}
    </span>
  );
}

function QuickActions({
  issue,
  parts,
  acts,
}: {
  issue: Issue;
  parts: readonly Quick[];
  acts: Acts;
}) {
  const snooze = useActionMenu();
  const keys = [issue.key];
  const run = (part: Quick) => {
    if (part.act === "move") {
      const move = nextMove(issue);
      if (move !== null) acts.move(keys, move.to.name);
    } else if (part.act === "wake") acts.wake(keys);
    else if (part.act === "upNext") acts.upNext(keys, true);
    else if (part.act === "backlog") acts.upNext(keys, false);
  };
  return (
    <span className="jira-row-quick" data-open={snooze.open || undefined}>
      {parts.map((part) => {
        const button = (
          <button
            {...(part.act === "snooze" ? snooze.button : {})}
            key={part.act}
            type="button"
            className="jira-quick"
            aria-label={part.label}
            onClick={part.act === "snooze" ? snooze.button.onClick : () => run(part)}
          >
            <Icon name={part.icon} />
            {part.word && <span className="jira-quick-word">{part.word}</span>}
          </button>
        );
        // Named on hover: a sign alone, and a word the narrowest list hides.
        return (
          <Tooltip key={part.act} label={part.name}>
            {button}
          </Tooltip>
        );
      })}
      <ActionMenu
        menu={snooze}
        label={`Snooze ${issue.key}`}
        groups={[
          snoozeChoices(Date.now()).map(({ label }, index) => ({
            label,
            onSelect: () => acts.snooze(keys, index),
          })),
        ]}
      />
    </span>
  );
}

/** One issue's whole menu. `current` gives each entry its command's keys. */
export const issueMenu = ({
  issue,
  me,
  site,
  snoozed,
  current,
  acts,
}: {
  issue: Issue;
  me: string;
  site: string;
  snoozed: boolean;
  current: boolean;
  acts: Acts;
}): readonly (readonly MenuEntry<Signed>[])[] => {
  const keys = [issue.key];
  const ours = <C,>(command: C) => (current ? command : undefined);
  const mine = issue.assignee?.accountId === me;
  const next = nextMove(issue);
  const moves = sharedMoves([issue]);
  const placed: MenuEntry<Signed>[] = [];
  if (pullable(issue, me))
    placed.push(
      // Up next and Backlog are the person's own pull, which they move between.
      { label: "Up next", icon: "arrowUp", onSelect: () => acts.upNext(keys, true) },
      { label: "Back to backlog", icon: "arrowDown", onSelect: () => acts.upNext(keys, false) },
    );
  if (mine)
    placed.push(
      snoozed
        ? { label: "Wake", icon: "clock", onSelect: () => acts.wake(keys) }
        : {
            kind: "submenu",
            label: "Snooze",
            icon: "clock",
            groups: [
              snoozeChoices(Date.now()).map(({ label }, index) => ({
                label,
                onSelect: () => acts.snooze(keys, index),
              })),
            ],
          },
    );
  return [
    moves.length === 0
      ? []
      : [
          {
            kind: "submenu",
            label: "Move to",
            icon: "arrowRight",
            groups: [
              moves.map((to) => ({
                label: to,
                ...(next?.to.name === to ? { keys: ours(commands.moveOn) } : {}),
                onSelect: () => acts.move(keys, to),
              })),
            ],
          },
        ],
    [
      mine
        ? {
            label: "Unassign",
            icon: "you",
            keys: ours(commands.assignMe),
            onSelect: () => acts.assign(keys, "nobody"),
          }
        : {
            label: "Assign to me",
            icon: "you",
            keys: ours(commands.assignMe),
            onSelect: () => acts.assign(keys, "me"),
          },
    ],
    placed,
    [
      {
        kind: "submenu",
        label: "Copy",
        icon: "copy",
        groups: [
          [
            { label: "Key", keys: ours(commands.copyKey), onSelect: () => copy(issue.key) },
            { label: "Link", onSelect: () => copy(issueUrl(site, issue.key)) },
            { label: "Title", onSelect: () => copy(issue.title) },
          ],
        ],
      },
      {
        label: "Open in Jira",
        icon: "link",
        keys: ours(commands.openInJira),
        onSelect: () => acts.openInJira(issue.key),
      },
    ],
  ];
};

/** How many an entry acts on, as T3 Code's menu says it. */
const counted = (label: string, issues: readonly Issue[]) => `${label} (${issues.length})`;

/** The menu of several picked issues: only what holds for a set. */
export const setMenu = (issues: readonly Issue[], me: string, acts: Acts): MenuGroups => {
  const keys = issues.map(({ key }) => key);
  const moves = sharedMoves(issues);
  const mine = issues.filter((issue) => issue.assignee?.accountId === me);
  const others = issues.filter((issue) => issue.assignee?.accountId !== me);
  const pull = issues.filter((issue) => pullable(issue, me)).map(({ key }) => key);
  return [
    moves.length === 0
      ? []
      : [
          {
            kind: "submenu",
            label: counted("Move to", issues),
            icon: "arrowRight",
            groups: [moves.map((to) => ({ label: to, onSelect: () => acts.move(keys, to) }))],
          },
        ],
    [
      ...(others.length === 0
        ? []
        : [
            {
              label: counted("Assign to me", others),
              icon: "you" as const,
              onSelect: () =>
                acts.assign(
                  others.map(({ key }) => key),
                  "me",
                ),
            },
          ]),
      ...(mine.length === 0
        ? []
        : [
            {
              label: counted("Unassign", mine),
              icon: "you" as const,
              onSelect: () =>
                acts.assign(
                  mine.map(({ key }) => key),
                  "nobody",
                ),
            },
          ]),
    ],
    [
      ...(pull.length === 0
        ? []
        : [
            {
              label: `Up next (${pull.length})`,
              icon: "arrowUp" as const,
              onSelect: () => acts.upNext(pull, true),
            },
          ]),
      ...(mine.length === 0
        ? []
        : [
            {
              kind: "submenu" as const,
              label: counted("Snooze", mine),
              icon: "clock" as const,
              groups: [
                snoozeChoices(Date.now()).map(({ label }, index) => ({
                  label,
                  onSelect: () =>
                    acts.snooze(
                      mine.map(({ key }) => key),
                      index,
                    ),
                })),
              ],
            },
          ]),
    ],
  ];
};

/** The quiet first line after the key: one thing, whole or cut once at its
 * end (why it needs you; whose it is, where it isn't the person's; else its
 * parent), and the team, which the row shows only where it fits whole. */
export const contextOf = (
  issue: Issue,
  asking: Activity | null,
  /** Whose it is, said where it isn't the person's. */
  whose: string | null,
): { readonly main: string | null; readonly team: string | null } => ({
  main: asking !== null ? askingWords(asking) : (whose ?? issue.parent?.title ?? null),
  team: issue.team?.name ?? null,
});

/** The status a group's heading already says, which its rows don't repeat,
 * neither mark nor word. */
const PLAIN: Partial<Record<Group, string>> = {
  inProgress: "in progress",
  upNext: "to do",
  backlog: "to do",
  doneRecently: "done",
};
export const statusSaid = (group: Group, status: Issue["status"]) =>
  PLAIN[group] !== status.name.trim().toLowerCase();

/** Whose it is, where it isn't the person's. */
const whoseOf = (issue: Issue, me: string) =>
  issue.assignee?.accountId === me ? null : (issue.assignee?.name ?? "Unassigned");

interface RowProps {
  issue: Issue;
  group: Group;
  asking: Activity | null;
  me: string;
  site: string;
  current: boolean;
  picked: boolean;
  press: (press: Press) => void;
  /** The picked issues' menu, which this row opens while it is picked. */
  set: { readonly label: string; readonly groups: () => MenuGroups } | null;
  acts: Acts;
  pickedNote: string;
}

/** A row in the hand: two lines, when it changed, and its menu by a hold. */
export function HandRow({ issue, group, asking, me, site, current, acts }: RowProps) {
  const menu = useActionMenu();
  const whose = whoseOf(issue, me);
  const now = useNow();
  return (
    <li className="jira-line-item" data-menu={menu.open || undefined} {...menu.target}>
      <button
        type="button"
        className="jira-line-row"
        aria-current={current ? "page" : undefined}
        onClick={() => acts.open(issue.key)}
      >
        <span className="jira-line-title">{issue.title}</span>
        <time className="jira-line-time" dateTime={new Date(issue.updated).toISOString()}>
          {relativeTime(issue.updated, now)}
        </time>
        <span className="jira-line-about" data-asking={asking !== null || undefined}>
          {[issue.key, asking === null ? whose : askingWords(asking)].filter(Boolean).join(" · ")}
        </span>
        <StatusMark status={issue.status} />
      </button>
      <ActionMenu
        menu={menu}
        label={`More for ${issue.key}`}
        name={issue.title}
        detail={issue.key}
        groups={issueMenu({ issue, me, site, snoozed: group === "snoozed", current, acts })}
      />
    </li>
  );
}

export function Row({
  issue,
  group,
  asking,
  me,
  site,
  current,
  picked,
  press,
  set,
  acts,
  pickedNote,
}: RowProps) {
  const menu = useActionMenu();
  const parts = quickOf(issue, group, me);
  const context = contextOf(issue, asking, whoseOf(issue, me));
  return (
    <li className="jira-row-item" data-menu={menu.open || undefined} {...menu.target}>
      <button
        type="button"
        className="jira-row"
        data-key={issue.key}
        data-picked={picked || undefined}
        data-asking={asking !== null || undefined}
        aria-current={current ? "page" : undefined}
        aria-describedby={picked ? pickedNote : undefined}
        onClick={(event) => {
          const how = pressOf(event);
          press(how);
          if (how === "alone") acts.open(issue.key);
        }}
        onKeyDown={(event) => {
          const how = pressOf(event);
          if (event.key !== "Enter" || how === "alone") return;
          event.preventDefault();
          press(how);
        }}
      >
        <span
          className="jira-row-context"
          title={[issue.key, context.main, context.team].filter(Boolean).join(" · ")}
        >
          <span className="jira-row-lead" data-asking={asking !== null || undefined}>
            <span className="jira-row-key">{issue.key}</span>
            {context.main !== null && ` · ${context.main}`}
          </span>
          {context.team !== null && <span className="jira-row-team">{` · ${context.team}`}</span>}
        </span>
        <span className="jira-row-end">
          <QuickRoom parts={parts} />
        </span>
        <span className="jira-row-title" title={issue.title}>
          {issue.title}
        </span>
        {statusSaid(group, issue.status) && <StatusMark status={issue.status} />}
      </button>
      {parts.length > 0 && <QuickActions issue={issue} parts={parts} acts={acts} />}
      <Tooltip label={`More for ${issue.key}`}>
        <Button
          {...menu.button}
          size="sm"
          variant="ghost"
          className="jira-row-more"
          icon={<Icon name="more" />}
          aria-label={`More for ${issue.key}`}
          active={menu.open}
        />
      </Tooltip>
      <ActionMenu
        menu={menu}
        label={set?.label ?? `More for ${issue.key}`}
        groups={
          set?.groups() ??
          issueMenu({ issue, me, site, snoozed: group === "snoozed", current, acts })
        }
      />
    </li>
  );
}
