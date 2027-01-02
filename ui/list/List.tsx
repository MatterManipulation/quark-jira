// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/Sidebar.tsx
// Your issues as an inbox: what needs you, what is under way and what is up
// next stay open; Backlog, Snoozed and Done recently fold under their names.
// The list holds every act's call, since its rows move between groups as
// they act; up, down, J and K move between rows, Enter opens one.
import { useCall, useCommand, useLive } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  Icon,
  ListState,
  ProblemNotice,
  SearchField,
  Tooltip,
  useActionMenu,
  useCommandKeys,
  useInHand,
  useSidebar,
  useWindowKeys,
  WindowActions,
  WindowDock,
} from "@matter/ui";
import {
  type ComponentProps,
  type ReactNode,
  startTransition,
  useId,
  useRef,
  useState,
} from "react";
import { askingOf, groupsOf, type Kept, matching, sprintOfGroup } from "../../src/inbox.ts";
import { type Activity, type Issue, keyIn } from "../../src/model.ts";
import { commands, issuesService } from "../../src/service.ts";
import { ChangeLine, useClock } from "../ChangeLine.tsx";
import { type Acts, type Group, useActs } from "./acts.ts";
import { NewIssue, NewIssueSheet } from "./NewIssue.tsx";
import { HandRow, Row, setMenu } from "./Row.tsx";
import { NOTHING_PICKED, pressed } from "./selection.ts";
import "./list.css";

/** How many rows a folded group shows at a time once opened. */
export const FOLD_PAGE = 25;

/** The search field. What is typed is its own, so a letter shows at once and
 * the rows are drawn after it; Enter is told what is typed, not what is drawn. */
function Search({
  from,
  onValue,
  onEnter,
  ...rest
}: Omit<ComponentProps<typeof SearchField>, "value" | "onKeyDown"> & {
  /** What was typed already: a phone turned wide draws the field anew. */
  from: string;
  /** Whether it opened an issue. */
  onEnter: (typed: string) => boolean;
}) {
  const [typed, setTyped] = useState(from);
  return (
    <SearchField
      {...rest}
      value={typed}
      onValue={(value) => {
        setTyped(value);
        startTransition(() => onValue(value));
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && onEnter(typed.trim())) event.preventDefault();
      }}
    />
  );
}

/** A group under its heading. */
function Section({
  title,
  label,
  children,
}: {
  title: string;
  label?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="jira-group" aria-labelledby={id}>
      <h2 id={id}>
        {title}
        {label !== undefined && <span className="jira-group-label">· {label}</span>}
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

/** A group folded under its name and count until opened, then a page at a time. */
function Fold({
  title,
  issues,
  current,
  row,
}: {
  title: string;
  issues: readonly Issue[];
  current: string | undefined;
  row: (issue: Issue) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(FOLD_PAGE);
  if (issues.length === 0) return null;
  // The open issue stays drawn while its group is folded.
  const drawn = open ? issues.slice(0, shown) : issues.filter((issue) => issue.key === current);
  return (
    <section className="jira-fold">
      <button
        type="button"
        className="jira-fold-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="chevronRight" className="jira-fold-chevron" />
        {title}
        <span className="jira-count">{issues.length}</span>
      </button>
      {drawn.length > 0 && (
        <ul aria-label={title}>
          {drawn.map(row)}
          {open && issues.length > shown && (
            <li>
              <button
                type="button"
                className="jira-more"
                onClick={() => setShown(shown + FOLD_PAGE)}
              >
                Show more
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/** What stands where the first row would be: in the hand a line there, not
 * the middle of the page. */
const Nothing = ({ hand, children }: { hand: boolean; children: ReactNode }) =>
  hand ? <p className="jira-none">{children}</p> : <ListState>{children}</ListState>;

export function List({
  current,
  watching,
  open: openIssue,
  openSite,
  disconnect,
  showWatching,
}: {
  current: string | undefined;
  watching: boolean;
  open: (key: string) => void;
  openSite: (url: string) => void;
  /** The window's own call, which outlasts this list. */
  disconnect: () => void;
  showWatching: (on: boolean) => void;
}) {
  const sidebar = useSidebar();
  // A pick puts away the drawer a narrow window opens the list in.
  const open = (key: string) => {
    openIssue(key);
    sidebar.picked();
  };
  const issues = useLive(issuesService.issues) as readonly Issue[];
  const activity = useLive(issuesService.activity) as Readonly<Record<string, readonly Activity[]>>;
  const kept = useLive(issuesService.kept) as Kept;
  const connection = useLive(issuesService.connection);
  const loaded = useLive(issuesService.loaded);
  const cut = useLive(issuesService.cut);
  const failure = useLive(issuesService.failure);
  const refresh = useCall(issuesService.refresh);
  const siteMenu = useActionMenu();
  const me = connection.connected?.me.accountId ?? "";
  const site = connection.connected?.site ?? "";
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState(NOTHING_PICKED);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  const newIssue = useRef<HTMLInputElement>(null);
  const pickedNote = useId();
  const hand = useInHand();
  const [making, setMaking] = useState(false);
  const wakes = Math.min(
    ...Object.values(kept.snoozed)
      .map((each) => each.until)
      .filter((until) => until > Date.now()),
  );
  const now = useClock(wakes);
  const groups = groupsOf(issues, me, activity, kept, now);
  const acts = useActs(site, open, openSite);
  const searching = query.trim();
  const typedKey = keyIn(searching);
  const found = searching === "" ? [] : matching(issues, searching);
  const sprint = sprintOfGroup(groups.upNext);

  const pickedIssues = issues.filter((issue) => selection.picked.has(issue.key));
  const set =
    pickedIssues.length < 2
      ? null
      : {
          label: `${pickedIssues.length} issues`,
          groups: () => setMenu(pickedIssues, me, setActs),
        };
  // A set's act lets the picked issues go as it begins.
  const setActs: Acts = Object.fromEntries(
    Object.entries(acts).map(([name, act]) => [
      name,
      (...args: unknown[]) => {
        if (name !== "open" && name !== "openInJira") setSelection(NOTHING_PICKED);
        return (act as (...args: unknown[]) => void)(...args);
      },
    ]),
  ) as unknown as Acts;

  const RowHere = hand ? HandRow : Row;
  const row = (issue: Issue, group: Group) => (
    <RowHere
      key={issue.key}
      issue={issue}
      group={group}
      asking={group === "needsYou" ? askingOf(issue, activity[issue.key], kept) : null}
      me={me}
      site={site}
      current={issue.key === current}
      picked={selection.picked.has(issue.key)}
      press={(how) => {
        // A range runs over the rows drawn now, an open fold's included.
        const order = [
          ...(list.current?.querySelectorAll<HTMLElement>("button.jira-row[data-key]") ?? []),
        ].map((row) => row.dataset.key ?? "");
        setSelection((was) => pressed(was, issue.key, how, order, current));
      }}
      set={selection.picked.has(issue.key) ? set : null}
      acts={setActs}
      pickedNote={pickedNote}
    />
  );

  // Up, down, J and K move between the rows; Enter on one opens it; C starts
  // a new issue and / searches.
  useWindowKeys((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("button.jira-row") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const step =
      event.key === "ArrowDown" || event.key === "j"
        ? 1
        : event.key === "ArrowUp" || event.key === "k"
          ? -1
          : 0;
    if (step !== 0 && rows.length > 0) {
      event.preventDefault();
      const from =
        at === -1 ? rows.findIndex((each) => each.getAttribute("aria-current") === "page") : at;
      const next = rows[Math.min(rows.length - 1, Math.max(0, from === -1 ? 0 : from + step))];
      next?.focus();
      next?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "c") {
      event.preventDefault();
      newIssue.current?.focus();
    } else if (event.key === "/") {
      event.preventDefault();
      search.current?.focus();
    }
  });
  useCommand(commands.search, () => search.current?.focus());
  useCommand(commands.newIssue, () => newIssue.current?.focus());
  const newKeys = useCommandKeys(commands.newIssue);
  const searchKeys = useCommandKeys(commands.search);

  const isCut = searching !== "" ? cut.yours || cut.watching : watching ? cut.watching : cut.yours;
  const empty =
    groups.needsYou.length +
      groups.inProgress.length +
      groups.upNext.length +
      groups.backlog.length +
      groups.snoozed.length +
      groups.doneRecently.length ===
    0;

  const searches = {
    label: "Search issues",
    maxLength: 200,
    from: query,
    onValue: setQuery,
    onEnter: (typed: string) => {
      const first = keyIn(typed) ?? (typed === "" ? null : matching(issues, typed)[0]?.key);
      if (first) open(first);
      return Boolean(first);
    },
  };
  const siteActs = {
    browse: () => openSite(`https://${site}`),
    refresh: () => void refresh.run(),
  };
  const head = hand ? (
    <>
      <WindowActions
        more={[
          [
            {
              kind: "choice",
              label: "Your issues",
              checked: !watching,
              onSelect: () => showWatching(false),
            },
            {
              kind: "choice",
              label: "Watching",
              checked: watching,
              onSelect: () => showWatching(true),
            },
          ],
          [
            { label: "Refresh", icon: "restart", onSelect: siteActs.refresh },
            {
              label: "Open in the browser",
              icon: "link",
              detail: site,
              onSelect: siteActs.browse,
            },
          ],
          [{ label: "Disconnect", icon: "close", danger: true, onSelect: disconnect }],
        ]}
      />
      <WindowDock
        label="Issues"
        lead={{ label: "New issue", icon: "add", onSelect: () => setMaking(true) }}
      >
        <Search {...searches} />
      </WindowDock>
      {making && <NewIssueSheet close={() => setMaking(false)} opened={open} />}
    </>
  ) : (
    <>
      <header className="jira-sidebar-head">
        <Search
          {...searches}
          ref={search}
          variant="quiet"
          className="jira-search"
          placeholder="Search"
          aria-keyshortcuts={searchKeys?.keys}
        />
        <Tooltip label={watching ? "Your issues" : "Watching"}>
          <Button
            variant="ghost"
            className="jira-head-icon"
            icon={<Icon name={watching ? "you" : "show"} />}
            aria-label={watching ? "Your issues" : "Watching"}
            aria-pressed={watching}
            onClick={() => showWatching(!watching)}
          />
        </Tooltip>
      </header>
      <NewIssue inputRef={newIssue} keys={newKeys} opened={open} />
    </>
  );

  return (
    <div className="jira-sidebar" data-place={hand ? "hand" : undefined}>
      {head}
      {failure !== null && (
        <div className="jira-failure">
          <ProblemNotice problem={failure} />
          <Button size="sm" variant="ghost" busy={refresh.busy} onClick={() => void refresh.run()}>
            Try again
          </Button>
        </div>
      )}
      <span id={pickedNote} hidden>
        Picked
      </span>
      <section
        ref={list}
        className="jira-list"
        aria-label={watching ? "Watching" : "Your issues"}
        onKeyDown={(event) => {
          // Escape lets the picked issues go; a menu drawn from a row keeps its own.
          if (event.key !== "Escape" || selection.picked.size === 0) return;
          event.preventDefault();
          event.stopPropagation();
          setSelection(NOTHING_PICKED);
        }}
      >
        {!loaded ? (
          <ListState tone="loading">Reading your issues…</ListState>
        ) : searching !== "" ? (
          found.length === 0 ? (
            <Nothing hand={hand}>
              {typedKey === null ? (
                isCut ? (
                  "None of those changed last has those words."
                ) : (
                  "No issue of yours has those words."
                )
              ) : hand ? (
                <Button onClick={() => open(typedKey)}>Open {typedKey}</Button>
              ) : (
                `Enter opens ${typedKey}.`
              )}
            </Nothing>
          ) : (
            <Section title="Found">{found.map((issue) => row(issue, "found"))}</Section>
          )
        ) : watching ? (
          groups.watching.length === 0 ? (
            <Nothing hand={hand}>Issues you watch or reported show here.</Nothing>
          ) : (
            <Section title="Watching">
              {groups.watching.map((issue) => row(issue, "watching"))}
            </Section>
          )
        ) : empty ? (
          <Nothing hand={hand}>
            Nothing is assigned to you.{!hand && " Type a title above to make an issue."}
          </Nothing>
        ) : (
          <>
            {groups.needsYou.length > 0 && (
              <Section title="Needs you">
                {groups.needsYou.map((issue) => row(issue, "needsYou"))}
              </Section>
            )}
            {groups.inProgress.length > 0 && (
              <Section title="In progress">
                {groups.inProgress.map((issue) => row(issue, "inProgress"))}
              </Section>
            )}
            {groups.upNext.length > 0 && (
              <Section title="Up next" {...(sprint === null ? {} : { label: sprint })}>
                {groups.upNext.map((issue) => row(issue, "upNext"))}
              </Section>
            )}
            <div className="jira-folds">
              <Fold
                title="Backlog"
                issues={groups.backlog}
                current={current}
                row={(issue) => row(issue, "backlog")}
              />
              <Fold
                title="Snoozed"
                issues={groups.snoozed}
                current={current}
                row={(issue) => row(issue, "snoozed")}
              />
              <Fold
                title="Done recently"
                issues={groups.doneRecently}
                current={current}
                row={(issue) => row(issue, "doneRecently")}
              />
            </div>
          </>
        )}
        {loaded && isCut && typedKey === null && (searching === "" || found.length > 0) && (
          <p className="jira-cut">Only those changed last. Jira has more.</p>
        )}
      </section>
      {/* What changed, and what Jira refused, take their own room at the
          foot: the list above gives up height at its bottom, so the rows
          being read keep their place. */}
      <ChangeLine />
      {!hand && (
        <footer className="jira-sidebar-foot">
          <Tooltip label={site}>
            <button
              {...siteMenu.button}
              type="button"
              className="jira-site"
              aria-label={`Site ${site}`}
            >
              {site}
            </button>
          </Tooltip>
          <ActionMenu
            menu={siteMenu}
            label={site}
            groups={[
              [
                { label: "Open in the browser", onSelect: siteActs.browse },
                { label: "Refresh", onSelect: siteActs.refresh },
              ],
              [{ label: "Disconnect", danger: true, onSelect: disconnect }],
            ]}
          />
        </footer>
      )}
    </div>
  );
}
