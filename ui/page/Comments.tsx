// An issue's comments in order, the latest fifty with the earlier a press
// away, and a box at the foot to write one: Enter sends, Shift+Enter starts
// a new line, Markdown in and Jira's format out.
import { useCall, useRead } from "@matter/sdk/window";
import { ProblemNotice, relativeTime, TextAreaField, useNow } from "@matter/ui";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { adfOf } from "../../src/adf/adf.ts";
import { type CommentsPage, issuesService } from "../../src/service.ts";
import { Adf, type Drawing } from "./Adf.tsx";
import { useKept } from "./kept.ts";

type Shown = (typeof CommentsPage.Type)["comments"][number];

function Comment({ comment, drawing, now }: { comment: Shown; drawing: Drawing; now: number }) {
  const body = adfOf(comment.body);
  return (
    <li className="jira-comment">
      <div className="jira-comment-head">
        <span className="jira-comment-author">{comment.author?.name ?? "Someone"}</span>
        <time className="jira-comment-time" dateTime={new Date(comment.created).toISOString()}>
          {relativeTime(comment.created, now)}
        </time>
      </div>
      {body !== null && <Adf doc={body} drawing={drawing} />}
    </li>
  );
}

export function Comments({
  issueKey,
  drawing,
  updated,
  foot,
}: {
  issueKey: string;
  drawing: Drawing;
  /** The page's foot, where the box to answer sits under what scrolls. */
  foot: HTMLElement | null;
  /** When the list saw the issue change since it was read: the comments are read again. */
  updated: number | undefined;
}) {
  const now = useNow();
  const latest = useRead(issuesService.comments, { key: issueKey });
  const more = useCall(issuesService.comments);
  const send = useCall(issuesService.sendComment);
  const [earlier, setEarlier] = useState<readonly Shown[]>([]);
  const [draft, setDraft] = useState("");
  const { again } = latest;
  useEffect(() => {
    if (updated !== undefined) again();
  }, [updated, again]);
  // Another issue's comments start again from its latest.
  useEffect(() => {
    setEarlier([]);
    setDraft("");
  }, [issueKey]);
  const page = useKept(latest, `${issueKey} comments`);
  const last = page?.comments ?? [];
  // Earlier ones asked for while a kept copy shows can reach into the latest.
  const shown = [...earlier.filter(({ id }) => last.every((each) => each.id !== id)), ...last];
  const before = page === undefined ? 0 : Math.max(0, page.earlier - earlier.length);
  const sendIt = async () => {
    const markdown = draft.trim();
    if (markdown === "") return;
    const ran = await send.run({ key: issueKey, markdown });
    if (!ran.ok) return;
    setDraft("");
    again();
  };
  return (
    <section className="jira-comments" aria-label="Comments">
      {shown.length > 0 && <h2>Comments</h2>}
      {before > 0 && (
        <button
          type="button"
          className="jira-more"
          disabled={more.busy}
          onClick={() =>
            void more.run({ key: issueKey, shown: shown.length }).then((ran) => {
              if (ran.ok) setEarlier([...ran.value.comments, ...earlier]);
            })
          }
        >
          {more.busy ? "Reading…" : `Show ${before} earlier`}
        </button>
      )}
      {latest.kind === "failed" && <ProblemNotice problem={latest.problem} />}
      <ProblemNotice problem={more.problem} />
      <ol className="jira-comment-list">
        {shown.map((comment) => (
          <Comment key={comment.id} comment={comment} drawing={drawing} now={now} />
        ))}
      </ol>
      {foot !== null &&
        createPortal(
          <div className="jira-composer">
            <TextAreaField
              className="jira-composer-field"
              aria-label={`Comment on ${issueKey}`}
              placeholder="Write a comment"
              noResize
              rows={1}
              maxLength={32_000}
              value={draft}
              readOnly={send.busy}
              aria-busy={send.busy || undefined}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                void sendIt();
              }}
            />
            <ProblemNotice problem={send.problem} />
          </div>,
          foot,
        )}
    </section>
  );
}
