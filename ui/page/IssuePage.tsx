// An issue's page, something to read and answer as a conversation is: its
// title (edited in place), one quiet line of what matters (its status, a
// press that offers its moves; its assignee; its priority; its parent, a
// press that opens it; its sprint and team), its description as Jira drew
// it, its children and links, the rest of its fields folded, then its
// comments in order with a box at the foot to write one.
import type { QuarkClient } from "@matter/sdk/window";
import { useCall, useLive, useRead } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  Icon,
  ListState,
  ProblemNotice,
  TextAreaField,
  TextField,
  Tooltip,
  useActionMenu,
  useCommandKeys,
  useInHand,
  useWindowInSight,
  WindowActions,
  WindowDock,
} from "@matter/ui";
import { type ComponentProps, useEffect, useEffectEvent, useRef, useState } from "react";
import { adfOf } from "../../src/adf/adf.ts";
import { beyondMarkdown, beyondMarkdownLine } from "../../src/adf/markdownable.ts";
import { toMarkdown } from "../../src/adf/to-markdown.ts";
import { type Issue, issueUrl } from "../../src/model.ts";
import { commands, issuesService, type IssuePage as Page } from "../../src/service.ts";
import { ChangeLine } from "../ChangeLine.tsx";
import { useActs } from "../list/acts.ts";
import { issueMenu } from "../list/Row.tsx";
import { OpenOutside } from "../OpenOutside.tsx";
import { StatusMark } from "../StatusMark.tsx";
import { Adf, type Drawing } from "./Adf.tsx";
import { Comments } from "./Comments.tsx";
import { draftAt, draftOf, keepDraft, useDraft, useHasDraft } from "./drafts.ts";
import { answerOf, useKept } from "./kept.ts";
import "./page.css";

/** What ends an edit in its place: Cancel lets it go, Save sends it to Jira. */
const EditEnd = ({
  busy,
  cancel,
  save,
}: {
  busy: boolean;
  cancel: () => void;
  save: () => void;
}) => (
  <div className="jira-description-actions">
    <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
      Cancel
    </Button>
    <Button size="sm" variant="primary" busy={busy} onClick={save}>
      Save
    </Button>
  </div>
);

/** The title, as a heading a press makes a field, open until Jira took what it
 * says: Enter keeps, Escape puts back. Leaving it keeps too, but in the hand,
 * where Back leaves it half typed, its draft at `at`, and Save and Cancel
 * under it say it isn't sent. */
function Title({
  issue,
  at,
  hand,
  saved,
}: {
  issue: Issue;
  at: string;
  hand: boolean;
  saved: () => void;
}) {
  const retitle = useCall(issuesService.retitle);
  const [draft, setWords] = useState((hand && draftOf(at)) || null);
  const setDraft = (words: string | null) => {
    setWords(words);
    if (hand) keepDraft(at, words ?? undefined);
  };
  // Coming back to it raises no keyboard.
  const [began, setBegan] = useState(false);
  const title = draft?.trim() ?? "";
  const changed = title !== "" && title !== issue.title;
  const keep = async () => {
    if (changed && !(await retitle.run({ key: issue.key, title })).ok) return;
    setDraft(null);
    if (changed) saved();
  };
  return (
    <>
      {draft === null ? (
        <h1 className="jira-page-title">
          <button
            type="button"
            className="jira-page-title-press"
            title="Rename"
            onClick={() => {
              setBegan(true);
              setDraft(issue.title);
            }}
          >
            {issue.title}
          </button>
        </h1>
      ) : (
        <TextField
          className="jira-page-title-field"
          aria-label="Title"
          maxLength={255}
          autoFocus={began}
          enterKeyHint="done"
          value={draft}
          readOnly={retitle.busy}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (!hand || !changed) void keep();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void keep();
            } else if (event.key === "Escape" && !retitle.busy) {
              event.preventDefault();
              setDraft(null);
            }
          }}
        />
      )}
      {hand && draft !== null && (
        <EditEnd busy={retitle.busy} cancel={() => setDraft(null)} save={() => void keep()} />
      )}
      <ProblemNotice problem={retitle.problem} />
    </>
  );
}

/** The issue's status, a press that offers its moves. */
function MoveButton({ issue, className }: { issue: Issue; className: string }) {
  const move = useCall(issuesService.move);
  const moves = useActionMenu({ disabled: issue.moves.length === 0 });
  return (
    <>
      <button
        {...moves.button}
        type="button"
        className={className}
        aria-label={`Status: ${issue.status.name}`}
      >
        <StatusMark status={issue.status} />
        {issue.moves.length > 0 && <Icon name="chevronDown" className="jira-fact-chevron" />}
      </button>
      <ActionMenu
        menu={moves}
        label={`Move ${issue.key}`}
        name="Move to"
        detail={issue.key}
        groups={[
          issue.moves.map((each) => ({
            label: each.to.name,
            // The move's own name, where it says more than where it goes.
            ...(each.to.name.toLowerCase().includes(each.name.toLowerCase())
              ? {}
              : { detail: each.name }),
            onSelect: () => void move.run({ keys: [issue.key], to: each.to.name }),
          })),
        ]}
      />
      <ProblemNotice problem={move.problem} />
    </>
  );
}

/** What matters of the issue in the hand: the one button that moves it, and
 * the rest in a line to read. Who has it changes in the page's "…". */
function HandFacts({ issue }: { issue: Issue }) {
  return (
    <div className="jira-hand-facts">
      <MoveButton issue={issue} className="jira-move" />
      <p className="jira-hand-about">
        {[
          issue.type,
          issue.assignee?.name ?? "Unassigned",
          issue.priority,
          issue.sprint?.name,
          issue.team?.name,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </div>
  );
}

/** The quiet line: what matters of the issue, each a press where it acts. */
function Facts({ issue, me, open }: { issue: Issue; me: string; open: (key: string) => void }) {
  const assign = useCall(issuesService.assign);
  const people = useActionMenu();
  const mine = issue.assignee?.accountId === me;
  return (
    <div className="jira-facts">
      <MoveButton issue={issue} className="jira-fact-press" />
      <button {...people.button} type="button" className="jira-fact-press" aria-label="Assignee">
        {issue.assignee?.name ?? "Unassigned"}
      </button>
      <ActionMenu
        menu={people}
        label={`Assign ${issue.key}`}
        groups={[
          [
            mine
              ? {
                  label: "Unassign",
                  onSelect: () => void assign.run({ keys: [issue.key], to: "nobody" }),
                }
              : {
                  label: "Assign to me",
                  onSelect: () => void assign.run({ keys: [issue.key], to: "me" }),
                },
          ],
        ]}
      />
      {issue.priority !== null && <span className="jira-fact">{issue.priority}</span>}
      {issue.parent !== null && (
        <button
          type="button"
          className="jira-fact-press jira-fact-parent"
          title={`${issue.parent.key} ${issue.parent.title}`}
          onClick={() => issue.parent !== null && open(issue.parent.key)}
        >
          <span className="jira-fact-quiet">{issue.parent.key}</span> {issue.parent.title}
        </button>
      )}
      {issue.sprint !== null && <span className="jira-fact">{issue.sprint.name}</span>}
      {issue.team !== null && <span className="jira-fact">{issue.team.name}</span>}
      <ProblemNotice problem={assign.problem} />
    </div>
  );
}

/** The page's description: its document, and what of it Markdown can't carry,
 * which is edited in Jira: the one rule edit_issue keeps too. */
const describedBy = (page: Page) => {
  const doc = adfOf(page.description);
  return { doc, held: doc === null ? [] : beyondMarkdown(doc) };
};

/** The description being written: it alone reads the words, so a letter typed
 * draws nothing else of the page. */
function DescriptionEditor({
  issueKey,
  at,
  overAt,
  began,
  saved,
  again,
}: {
  issueKey: string;
  /** Where its draft is kept, and what it was begun from. */
  at: string;
  overAt: string;
  /** The person just asked to write it, and hasn't come back to it. */
  began: boolean;
  saved: () => void;
  /** Reads the issue again. */
  again: () => void;
}) {
  const draft = useDraft(at);
  const save = useCall(issuesService.setDescription);
  const hand = useInHand();
  const warned = save.problem?.code === "DESCRIPTION_CHANGED";
  const close = () => {
    keepDraft(at, undefined);
    keepDraft(overAt, undefined);
  };
  const keep = async () => {
    // In the hand it says first when Jira's changed since the person began. While
    // that shows, Save replaces it and Cancel shows it.
    const over = hand && !warned ? draftOf(overAt) : undefined;
    const ran = await save.run({
      key: issueKey,
      markdown: draft,
      ...(over !== undefined && { over }),
    });
    if (ran.ok) {
      close();
      saved();
    } else if (ran.problem?.code === "DESCRIPTION_CHANGED") again();
  };
  return (
    <div className="jira-description-edit">
      <TextAreaField
        aria-label="Description"
        className="jira-description-field"
        autoFocus={began}
        value={draft}
        readOnly={save.busy}
        onChange={(event) => keepDraft(at, event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void keep();
          } else if (event.key === "Escape" && !save.busy) {
            event.preventDefault();
            close();
          }
        }}
      />
      <EditEnd busy={save.busy} cancel={close} save={() => void keep()} />
      <ProblemNotice problem={save.problem} />
    </div>
  );
}

function Description({
  page,
  drawing,
  client,
  hand,
  fresh,
  editing,
  write,
}: {
  page: Page;
  drawing: Drawing;
  client: QuarkClient;
  /** Edited from the page's "…" there, with no button beside it. */
  hand: boolean;
  /** The page is as Jira last answered: from an older copy, nothing is edited. */
  fresh: boolean;
  /** What is being written in its place, while it is. */
  editing: Omit<ComponentProps<typeof DescriptionEditor>, "issueKey"> | undefined;
  /** Starts writing it, from these words. */
  write: (markdown: string) => void;
}) {
  const { doc, held } = describedBy(page);
  const editable = held.length === 0;
  if (editing) return <DescriptionEditor issueKey={page.issue.key} {...editing} />;
  if (doc === null && hand) return null;
  if (doc === null)
    return (
      <button
        type="button"
        className="jira-description-add"
        disabled={!fresh}
        onClick={() => write("")}
      >
        Add a description
      </button>
    );
  return (
    <div className="jira-description">
      <Adf doc={doc} drawing={drawing} />
      {!hand && (
        <Tooltip
          label={
            editable
              ? "Edit description"
              : `Edit in Jira. ${beyondMarkdownLine(page.issue.key, held)}`
          }
        >
          <Button
            size="sm"
            variant="ghost"
            className="jira-description-edit-press"
            icon={<Icon name="pencil" />}
            aria-label={editable ? "Edit description" : "Edit in Jira"}
            disabled={editable && !fresh}
            onClick={() => (editable ? write(toMarkdown(doc)) : void client.openExternal(page.url))}
          />
        </Tooltip>
      )}
    </div>
  );
}

/** Issues beside this one, each a row that opens it. */
function Related({
  title,
  rows,
  open,
}: {
  title: string;
  rows: readonly {
    key: string;
    title: string;
    status: Issue["status"] | string;
    relation?: string;
  }[];
  open: (key: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="jira-related">
      <h2>{title}</h2>
      <ul>
        {rows.map((row) => (
          <li key={`${row.relation ?? ""}${row.key}`}>
            <button type="button" className="jira-related-row" onClick={() => open(row.key)}>
              {row.relation !== undefined && (
                <span className="jira-related-relation">{row.relation}</span>
              )}
              <span className="jira-row-key">{row.key}</span>
              <span className="jira-related-title">{row.title}</span>
              {typeof row.status === "string" ? (
                row.status !== "" && <span className="jira-status">{row.status}</span>
              ) : (
                <StatusMark status={row.status} />
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A field's words as a person reads them: a time Jira wrote as ISO 8601
 * in their own format, anything else as it is. */
const fieldWords = (value: string) => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) return value;
  const at = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  return Number.isFinite(at)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(at)
    : value;
};

function MoreFields({ fields }: { fields: Page["more"] }) {
  if (fields.length === 0) return null;
  return (
    <details className="jira-more-fields">
      <summary>More fields</summary>
      <dl>
        {fields.map((field) => (
          <div key={field.name}>
            <dt>{field.name}</dt>
            <dd>{fieldWords(field.value)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The page's "…" in the hand: what the issue's row offers by a hold, there
 * before the issue is read, and its description where it can be written here. */
function IssueActs({
  page,
  issue,
  me,
  site,
  edit,
  open,
  openSite,
}: {
  /** The issue as Jira last answered; none from an older copy. */
  page: Page | undefined;
  issue: Issue;
  me: string;
  site: string;
  /** Starts writing the description; none while it is being written. */
  edit: ((markdown: string) => void) | undefined;
  open: (key: string) => void;
  openSite: (url: string) => void;
}) {
  const kept = useLive(issuesService.kept);
  const acts = useActs(site, open, openSite);
  const described = page && describedBy(page);
  const snoozed = (kept.snoozed[issue.key]?.until ?? 0) > Date.now();
  return (
    <WindowActions
      more={[
        ...(described === undefined || described.held.length > 0 || edit === undefined
          ? []
          : [
              [
                {
                  label: described.doc === null ? "Add a description" : "Edit description",
                  icon: "pencil" as const,
                  onSelect: () => edit(described.doc === null ? "" : toMarkdown(described.doc)),
                },
              ],
            ]),
        ...issueMenu({ issue, me, site, snoozed, current: false, acts }),
      ]}
    />
  );
}

/** An issue's page, begun anew for another issue or another connection. */
export function IssuePage(props: Omit<ComponentProps<typeof Opened>, "on">) {
  const on = useLive(issuesService.connection, ({ connected }) =>
    connected === null ? "" : `${connected.site} ${connected.email}`,
  );
  return <Opened key={`${on} ${props.issueKey}`} on={on} {...props} />;
}

function Opened({
  issueKey,
  on,
  open,
  client,
  head,
  looked,
}: {
  issueKey: string;
  on: string;
  open: (key: string) => void;
  client: QuarkClient;
  /** Its own head (the window's); a pane has Matter's over it. */
  head: boolean;
  /** Hears that the person left the issue having had it before them. Its
   * holder's own call, which outlasts this page. */
  looked?: (issue: { key: string }) => unknown;
}) {
  const live = useLive(issuesService.issues, (issues) =>
    issues.find((each) => each.key === issueKey),
  );
  const connection = useLive(issuesService.connection);
  const read = useRead(issuesService.read, { key: issueKey, on });
  const openKeys = useCommandKeys(commands.openInJira);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  // Asked for with the issue; drawn by Comments.
  const comments = useRead(issuesService.comments, { key: issueKey, on });
  const { again } = read;
  const { again: commentsAgain } = comments;
  const last = useKept(read, `${issueKey} page`);
  const site = connection.connected?.site ?? "";
  const me = connection.connected?.me.accountId ?? "";
  const account = `${site}/${me}`;
  const at = draftAt(account, issueKey, "description");
  const overAt = draftAt(account, issueKey, "over");
  const editing = useHasDraft(at);
  const [began, setBegan] = useState(false);
  const write = (markdown: string) => {
    setBegan(true);
    keepDraft(overAt, markdown);
    keepDraft(at, markdown);
  };
  // The window's page in the hand: its head and its bar are Matter's.
  const hand = useInHand() && head;
  const inSight = useWindowInSight();
  // Back in the hand leaves the issue for the list, drawn on behind it.
  const away = hand && !inSight;
  // Read again when the list sees the issue changed since it was read: once
  // for each change, so a reread that fails isn't tried over and over. While
  // it loads there is nothing to compare yet. Away, once it is back in sight.
  const updated = live?.updated ?? 0;
  const asked = useRef(updated);
  const answer = answerOf(read);
  const readAt = read.kind === "loading" ? undefined : answer?.issue.updated;
  useEffect(() => {
    if (away || readAt === undefined || updated <= Math.max(readAt, asked.current)) return;
    asked.current = updated;
    again();
    commentsAgain();
  }, [away, readAt, updated, again, commentsAgain]);
  // Leaving an issue that was read counts as having looked at it, not its kept
  // copy; in the hand not while what is new on it is still to be read.
  const beforeThem = answer !== undefined && !away;
  const missed = useEffectEvent(() => hand && (read.kind !== "ready" || comments.kind !== "ready"));
  useEffect(() => {
    if (!beforeThem || looked === undefined) return;
    return () => {
      if (!missed()) void looked({ key: issueKey });
    };
  }, [beforeThem, looked, issueKey]);
  const retry = () => {
    again();
    commentsAgain();
  };
  const waiting =
    read.kind !== "failed" ? (
      <ListState tone="loading">Opening {issueKey}…</ListState>
    ) : hand ? (
      <div className="jira-none">
        <ProblemNotice problem={read.problem} />
        <WindowDock label={issueKey} lead={{ label: "Try again", onSelect: retry }} />
      </div>
    ) : (
      <ListState tone="danger">{read.problem.message}</ListState>
    );
  // The list's issue draws the head at once; one it doesn't hold waits whole.
  const issue = live ?? last?.issue;
  if (issue === undefined || connection.connected === null) return waiting;
  const url = issueUrl(site, issue.key);
  const drawing: Drawing = {
    issue: issue.key,
    images: last?.images ?? [],
    openLink: (href) => void client.openExternal(href),
  };
  const fresh = read.kind === "ready";
  // The list sees what is saved on an issue of its own, which reads it again.
  const saved = () => {
    if (live === undefined) again();
  };
  const title = (
    <Title issue={issue} at={draftAt(account, issueKey, "title")} hand={hand} saved={saved} />
  );
  // Over its kept copy the bar has the comment: what tries again is beside why.
  const stale =
    read.kind === "failed" &&
    last &&
    (hand ? (
      <div className="jira-failure">
        <ProblemNotice problem={read.problem} />
        <Button size="sm" variant="ghost" onClick={retry}>
          Try again
        </Button>
      </div>
    ) : (
      <ProblemNotice problem={read.problem} />
    ));
  const description = last && (
    <Description
      page={last}
      drawing={drawing}
      client={client}
      hand={hand}
      fresh={fresh}
      editing={editing ? { at, overAt, began, saved, again } : undefined}
      write={write}
    />
  );
  const related = last && (
    <>
      <Related
        title={issue.type === "Epic" ? "Issues in this epic" : "Subtasks"}
        rows={last.children.map((child) => ({
          key: child.key,
          title: child.title,
          status: child.status,
        }))}
        open={open}
      />
      <Related title="Linked issues" rows={last.links} open={open} />
      <MoreFields fields={last.more} />
      <Comments
        account={account}
        issueKey={issue.key}
        drawing={drawing}
        latest={comments}
        said={read.kind === "failed" ? read.problem.message : undefined}
        foot={foot}
        hand={hand}
      />
    </>
  );
  if (hand)
    return (
      <article className="jira-page" data-place="hand">
        <IssueActs
          page={fresh ? last : undefined}
          issue={issue}
          me={me}
          site={site}
          edit={editing ? undefined : write}
          open={open}
          openSite={drawing.openLink}
        />
        <div className="jira-page-body">
          {title}
          <HandFacts issue={issue} />
          {stale}
          {last === undefined && waiting}
          {description}
          {last !== undefined && issue.parent !== null && (
            <Related
              title="Parent"
              rows={[{ key: issue.parent.key, title: issue.parent.title, status: "" }]}
              open={open}
            />
          )}
          {related}
        </div>
        <footer ref={setFoot} className="jira-page-foot">
          <ChangeLine />
        </footer>
      </article>
    );
  return (
    <article className="jira-page" data-place={head ? "window" : "pane"}>
      {head && (
        <header className="jira-page-head">
          <div className="jira-page-names">
            <span className="jira-page-key">
              {issue.key} · {issue.type}
            </span>
            {title}
          </div>
          <div className="jira-page-actions">
            <Tooltip
              label="Open in Jira"
              {...(openKeys === undefined ? {} : { shortcut: openKeys })}
            >
              <Button
                variant="ghost"
                icon={<OpenOutside />}
                aria-label="Open in Jira"
                onClick={() => void client.openExternal(url)}
              />
            </Tooltip>
          </div>
        </header>
      )}
      <Facts issue={issue} me={me} open={open} />
      {stale}
      <div className="jira-page-body">
        {last === undefined && waiting}
        {description}
        {related}
      </div>
      <footer ref={setFoot} className="jira-page-foot" />
    </article>
  );
}
