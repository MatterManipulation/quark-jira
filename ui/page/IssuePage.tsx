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
} from "@matter/ui";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { adfOf } from "../../src/adf/adf.ts";
import { beyondMarkdown, beyondMarkdownLine } from "../../src/adf/markdownable.ts";
import { toMarkdown } from "../../src/adf/to-markdown.ts";
import { type Issue, issueUrl } from "../../src/model.ts";
import { commands, issuesService, type IssuePage as Page } from "../../src/service.ts";
import { OpenOutside } from "../OpenOutside.tsx";
import { StatusMark } from "../StatusMark.tsx";
import { Adf, type Drawing } from "./Adf.tsx";
import { Comments } from "./Comments.tsx";
import { answerOf, useKept } from "./kept.ts";
import "./page.css";

/** The title, as a heading a press makes a field: Enter keeps, Escape puts back. */
function Title({ issue }: { issue: Issue }) {
  const retitle = useCall(issuesService.retitle);
  const [draft, setDraft] = useState<string | null>(null);
  const keep = () => {
    const title = draft?.trim() ?? "";
    setDraft(null);
    if (title !== "" && title !== issue.title) void retitle.run({ key: issue.key, title });
  };
  return (
    <>
      {draft === null ? (
        <h1 className="jira-page-title">
          <button
            type="button"
            className="jira-page-title-press"
            title="Rename"
            onClick={() => setDraft(issue.title)}
          >
            {retitle.busy ? "…" : issue.title}
          </button>
        </h1>
      ) : (
        <TextField
          className="jira-page-title-field"
          aria-label="Title"
          maxLength={255}
          // The person just pressed the title to edit it.
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={keep}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              keep();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraft(null);
            }
          }}
        />
      )}
      <ProblemNotice problem={retitle.problem} />
    </>
  );
}

/** The quiet line: what matters of the issue, each a press where it acts. */
function Facts({ issue, me, open }: { issue: Issue; me: string; open: (key: string) => void }) {
  const move = useCall(issuesService.move);
  const assign = useCall(issuesService.assign);
  const moves = useActionMenu({ disabled: issue.moves.length === 0 });
  const people = useActionMenu();
  const mine = issue.assignee?.accountId === me;
  return (
    <div className="jira-facts">
      <button
        {...moves.button}
        type="button"
        className="jira-fact-press"
        aria-label={`Status: ${issue.status.name}`}
      >
        <StatusMark status={issue.status} />
        {issue.moves.length > 0 && <Icon name="chevronDown" className="jira-fact-chevron" />}
      </button>
      <ActionMenu
        menu={moves}
        label={`Move ${issue.key}`}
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
      <ProblemNotice problem={move.problem ?? assign.problem} />
    </div>
  );
}

function Description({
  page,
  drawing,
  client,
  fresh,
}: {
  page: Page;
  drawing: Drawing;
  client: QuarkClient;
  /** The page is as Jira last answered: from an older copy, nothing is edited. */
  fresh: boolean;
}) {
  const doc = adfOf(page.description);
  const save = useCall(issuesService.setDescription);
  const [draft, setDraft] = useState<string | null>(null);
  // The one rule edit_issue keeps too: what Markdown can't carry is edited in Jira.
  const held = doc === null ? [] : beyondMarkdown(doc);
  const editable = held.length === 0;
  const keep = async () => {
    if (draft === null) return;
    if ((await save.run({ key: page.issue.key, markdown: draft })).ok) setDraft(null);
  };
  if (draft !== null)
    return (
      <div className="jira-description-edit">
        <TextAreaField
          aria-label="Description"
          className="jira-description-field"
          // The person asked to write it.
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void keep();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraft(null);
            }
          }}
        />
        <div className="jira-description-actions">
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" busy={save.busy} onClick={() => void keep()}>
            Save
          </Button>
        </div>
        <ProblemNotice problem={save.problem} />
      </div>
    );
  if (doc === null)
    return (
      <button
        type="button"
        className="jira-description-add"
        disabled={!fresh}
        onClick={() => setDraft("")}
      >
        Add a description
      </button>
    );
  return (
    <div className="jira-description">
      <Adf doc={doc} drawing={drawing} />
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
          onClick={() =>
            editable ? setDraft(toMarkdown(doc)) : void client.openExternal(page.url)
          }
        />
      </Tooltip>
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
                <span className="jira-status">{row.status}</span>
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
}: {
  issueKey: string;
  on: string;
  open: (key: string) => void;
  client: QuarkClient;
  /** Its own head (the window's); a pane has Matter's over it. */
  head: boolean;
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
  // Read again when the list sees the issue changed since it was read: once
  // for each change, so a reread that fails isn't tried over and over. While
  // it loads there is nothing to compare yet.
  const updated = live?.updated ?? 0;
  const asked = useRef(updated);
  const readAt = read.kind === "loading" ? undefined : answerOf(read)?.issue.updated;
  useEffect(() => {
    if (readAt === undefined || updated <= Math.max(readAt, asked.current)) return;
    asked.current = updated;
    again();
    commentsAgain();
  }, [readAt, updated, again, commentsAgain]);
  const site = connection.connected?.site ?? "";
  const me = connection.connected?.me.accountId ?? "";
  const waiting =
    read.kind === "failed" ? (
      <ListState tone="danger">{read.problem.message}</ListState>
    ) : (
      <ListState tone="loading">Opening {issueKey}…</ListState>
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
  return (
    <article className="jira-page" data-place={head ? "window" : "pane"}>
      {head && (
        <header className="jira-page-head">
          <div className="jira-page-names">
            <span className="jira-page-key">
              {issue.key} · {issue.type}
            </span>
            <Title issue={issue} />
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
      {read.kind === "failed" && last && <ProblemNotice problem={read.problem} />}
      <div className="jira-page-body">
        {last === undefined ? (
          waiting
        ) : (
          <>
            <Description
              page={last}
              drawing={drawing}
              client={client}
              fresh={read.kind === "ready"}
            />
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
              issueKey={issue.key}
              drawing={drawing}
              latest={comments}
              said={read.kind === "failed" ? read.problem.message : undefined}
              foot={foot}
            />
          </>
        )}
      </div>
      <footer ref={setFoot} className="jira-page-foot" />
    </article>
  );
}
