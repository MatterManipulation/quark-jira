// An issue's comments in order, the latest fifty with the earlier a press
// away, and a box at the foot to write one: Enter sends, Shift+Enter starts
// a new line, Markdown in and Jira's format out.
import { type Read, useCall } from "@matter/sdk/window";
import {
  Button,
  ProblemNotice,
  relativeTime,
  TextAreaField,
  useInHand,
  useNow,
  WindowDock,
} from "@matter/ui";
import { type ChangeEvent, memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { adfOf } from "../../src/adf/adf.ts";
import { type CommentsPage, issuesService } from "../../src/service.ts";
import { Adf, type Drawing } from "./Adf.tsx";
import { draftAt, keepDraft, useDraft } from "./drafts.ts";
import { useKept } from "./kept.ts";

type Shown = (typeof CommentsPage.Type)["comments"][number];

/** Drawn again as it or the time changes, not for each letter typed under it. */
const Comment = memo(function Comment({
  comment,
  drawing,
  now,
}: {
  comment: Shown;
  drawing: Drawing;
  now: number;
}) {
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
});

export function Comments({
  account,
  issueKey,
  drawing,
  latest,
  said,
  foot,
  hand,
}: {
  /** Whose drafts they are. */
  account: string;
  issueKey: string;
  drawing: Drawing;
  /** The page's foot, where the box to answer sits under what scrolls. */
  foot: HTMLElement | null;
  /** The box is the bar's field. */
  hand: boolean;
  latest: Read<typeof CommentsPage.Type, Error> & { readonly again: () => void };
  /** What the page already says went wrong, not said again here. */
  said: string | undefined;
}) {
  const now = useNow();
  const more = useCall(issuesService.comments);
  const send = useCall(issuesService.sendComment);
  const [earlier, setEarlier] = useState<readonly Shown[]>([]);
  const at = draftAt(account, issueKey, "comment");
  const draft = useDraft(at);
  // On a phone, the bar's field or not, Enter is a new line and that a line break.
  const breaks = useInHand();
  const setDraft = (words: string) => keepDraft(at, words || undefined);
  const { again } = latest;
  const page = useKept(latest, `${issueKey} comments`);
  const last = page?.comments ?? [];
  // Earlier ones asked for while a kept copy shows can reach into the latest.
  const shown = [...earlier.filter(({ id }) => last.every((each) => each.id !== id)), ...last];
  const before = page === undefined ? 0 : Math.max(0, page.earlier - earlier.length);
  const sendIt = async () => {
    const markdown = draft.trim();
    if (markdown === "") return;
    const ran = await send.run({ key: issueKey, markdown, ...(breaks && { breaks }) });
    if (!ran.ok) return;
    setDraft("");
    sent.current = true;
    again();
  };
  // In the hand the page is one long scroll: what was just sent is shown.
  const end = useRef<HTMLOListElement>(null);
  const sent = useRef(false);
  const newest = shown.at(-1)?.id;
  useEffect(() => {
    if (!hand || !sent.current || newest === undefined) return;
    sent.current = false;
    end.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
  }, [hand, newest]);
  const field = {
    "aria-label": `Comment on ${issueKey}`,
    rows: 1,
    maxLength: 32_000,
    value: draft,
    readOnly: send.busy,
    "aria-busy": send.busy || undefined,
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value),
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
      {latest.kind === "failed" && latest.problem.message !== said && (
        <ProblemNotice problem={latest.problem} />
      )}
      <ProblemNotice problem={more.problem} />
      <ol ref={end} className="jira-comment-list">
        {shown.map((comment) => (
          <Comment key={comment.id} comment={comment} drawing={drawing} now={now} />
        ))}
      </ol>
      {hand && (
        <WindowDock
          label="Comment"
          {...(draft.trim() !== "" && {
            lead: {
              label: "Send",
              icon: "arrowUp",
              busy: send.busy,
              onSelect: () => void sendIt(),
            },
          })}
        >
          {/* Its Enter is a new line there, as a phone's keyboard says. */}
          <textarea {...field} placeholder="Add a comment" />
        </WindowDock>
      )}
      {foot !== null &&
        createPortal(
          <div className={`jira-composer${breaks && !hand ? " jira-description-edit" : ""}`}>
            {!hand && (
              <TextAreaField
                {...field}
                className="jira-composer-field"
                placeholder="Write a comment"
                noResize
                onKeyDown={(event) => {
                  if (breaks) return;
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  void sendIt();
                }}
              />
            )}
            {breaks && !hand && draft.trim() !== "" && (
              <div className="jira-description-actions">
                <Button size="sm" variant="primary" busy={send.busy} onClick={() => void sendIt()}>
                  Send
                </Button>
              </div>
            )}
            <ProblemNotice problem={send.problem} />
          </div>,
          foot,
        )}
    </section>
  );
}
