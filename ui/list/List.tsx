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
  useSidebar,
  useWindowKeys,
} from "@matter/ui";
import {
  type ComponentProps,
  type ReactNode,
  startTransition,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  askingOf,
  groupsOf,
  type Kept,
  matching,
  snoozeChoices,
  sprintOfGroup,
} from "../../src/inbox.ts";
import { type Activity, type Issue, issueUrl, keyIn } from "../../src/model.ts";
import { commands, issuesService, UNDO_MS } from "../../src/service.ts";
import type { Acts, Group } from "./acts.ts";
import { NewIssue } from "./NewIssue.tsx";
import { Row, setMenu } from "./Row.tsx";
import { NOTHING_PICKED, pressed } from "./selection.ts";
import "./list.css";

/** How many rows a folded group shows at a time once opened. */
export const FOLD_PAGE = 25;

/** The time now, drawn again when an Undo or a snooze ends. */
function useClock(next: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}

/** The search field. What is typed is its own, so a letter shows at once and
 * the rows are drawn after it; Enter is told what is typed, not what is drawn. */
function Search({
  onValue,
  onEnter,
  ...rest
}: Omit<ComponentProps<typeof SearchField>, "value" | "onKeyDown"> & {
  /** Whether it opened an issue. */
  onEnter: (typed: string) => boolean;
}) {
  const [typed, setTyped] = useState("");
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
  const change = useLive(issuesService.change);
  const move = useCall(issuesService.move);
  const assign = useCall(issuesService.assign);
  const snooze = useCall(issuesService.snooze);
  const wake = useCall(issuesService.wake);
  const upNext = useCall(issuesService.upNext);
  const undo = useCall(issuesService.undo);
  const dismiss = useCall(issuesService.dismiss);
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
  const lineEnds = change?._tag === "changed" ? change.at + UNDO_MS : Number.POSITIVE_INFINITY;
  const wakes = Math.min(
    ...Object.values(kept.snoozed)
      .map((each) => each.until)
      .filter((until) => until > Date.now()),
  );
  const now = useClock(Math.min(lineEnds, wakes));
  const groups = groupsOf(issues, me, activity, kept, now);
  const acts: Acts = {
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

  const row = (issue: Issue, group: Group) => (
    <Row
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
  useCommand(commands.undo, () => {
    if (change?._tag === "changed" && change.undoable && Date.now() < change.at + UNDO_MS)
      void undo.run({ id: change.id });
  });
  const newKeys = useCommandKeys(commands.newIssue);
  const searchKeys = useCommandKeys(commands.search);

  const isCut = searching !== "" ? cut.yours || cut.watching : watching ? cut.watching : cut.yours;
  const changed = change?._tag === "changed" && now < change.at + UNDO_MS ? change : null;
  const empty =
    groups.needsYou.length +
      groups.inProgress.length +
      groups.upNext.length +
      groups.backlog.length +
      groups.snoozed.length +
      groups.doneRecently.length ===
    0;

  return (
    <div className="jira-sidebar">
      <header className="jira-sidebar-head">
        <Search
          ref={search}
          variant="quiet"
          className="jira-search"
          label="Search issues"
          placeholder="Search"
          maxLength={200}
          onValue={setQuery}
          onEnter={(typed) => {
            const first = keyIn(typed) ?? (typed === "" ? null : matching(issues, typed)[0]?.key);
            if (first) open(first);
            return Boolean(first);
          }}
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
            <ListState>
              {typedKey !== null
                ? `Enter opens ${typedKey}.`
                : isCut
                  ? "None of those changed last has those words."
                  : "No issue of yours has those words."}
            </ListState>
          ) : (
            <Section title="Found">{found.map((issue) => row(issue, "found"))}</Section>
          )
        ) : watching ? (
          groups.watching.length === 0 ? (
            <ListState>Issues you watch or reported show here.</ListState>
          ) : (
            <Section title="Watching">
              {groups.watching.map((issue) => row(issue, "watching"))}
            </Section>
          )
        ) : empty ? (
          <ListState>Nothing is assigned to you. Type a title above to make an issue.</ListState>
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
      <div className="jira-lines">
        <ProblemNotice problem={undo.problem} />
        {changed !== null && (
          <p className="jira-line" role="status">
            <span>{changed.line}</span>
            {changed.undoable && (
              <Button
                size="sm"
                variant="ghost"
                busy={undo.busy}
                onClick={() => void undo.run({ id: changed.id })}
              >
                Undo
              </Button>
            )}
          </p>
        )}
        {change?._tag === "refused" && (
          <div className="jira-line" data-tone="danger" role="alert">
            <span>
              <strong>{change.line}</strong> {change.message}
            </span>
            <Tooltip label="Dismiss">
              <Button
                size="sm"
                variant="ghost"
                icon={<Icon name="close" />}
                aria-label="Dismiss"
                onClick={() => void dismiss.run()}
              />
            </Tooltip>
          </div>
        )}
      </div>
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
              { label: "Open in the browser", onSelect: () => openSite(`https://${site}`) },
              { label: "Refresh", onSelect: () => void refresh.run() },
            ],
            [{ label: "Disconnect", danger: true, onSelect: disconnect }],
          ]}
        />
      </footer>
    </div>
  );
}
