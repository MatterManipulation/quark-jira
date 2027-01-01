// An issue where a conversation or another quark holds it. Framed (under
// Matter's head, which names it, says its key and state, and opens it), it
// draws nothing at rest, and one quiet line while it needs you, saying why.
// Beside a conversation it is the issue's page in use. In a quark's own box,
// with no frame, it draws its own small head.
import type { GluonProps } from "@matter/sdk/window";
import { useLive } from "@matter/sdk/window";
import { Button } from "@matter/ui";
import { askingOf, groupsOf, type Kept } from "../../src/inbox.ts";
import type { Activity, Issue } from "../../src/model.ts";
import { issuesService } from "../../src/service.ts";
import { IssuePage } from "../page/IssuePage.tsx";
import { StatusMark } from "../StatusMark.tsx";
import type { views } from "../views.ts";
import "../list/list.css";

/** Why the issue needs you, in one line: who, and a comment's first words. */
export const needsYouLine = (asking: Activity): string =>
  asking.kind === "assigned"
    ? `${asking.by} assigned it to you`
    : `${asking.by} ${asking.kind === "mentioned" ? "mentioned you" : "commented"}${asking.words === undefined ? "" : `: ${asking.words}`}`;

function NeedsYou({ issue }: { issue: Issue }) {
  const issues = useLive(issuesService.issues) as readonly Issue[];
  const activity = useLive(issuesService.activity) as Readonly<Record<string, readonly Activity[]>>;
  const kept = useLive(issuesService.kept) as Kept;
  const me = useLive(issuesService.connection, (state) => state.connected?.me.accountId ?? "");
  const groups = groupsOf(issues, me, activity, kept, Date.now());
  if (!groups.needsYou.some((each) => each.key === issue.key)) return null;
  const asking = askingOf(issue, activity[issue.key], kept);
  return asking === null ? null : <p className="jira-held-now">{needsYouLine(asking)}</p>;
}

export function IssueHeld({ id, place, framed, open, client }: GluonProps<typeof views>) {
  const issue = useLive(issuesService.issues, (issues) => issues.find((each) => each.key === id));
  if (place === "pane")
    return (
      <div className="jira-held-pane">
        <IssuePage
          key={id}
          issueKey={id}
          open={(key) => open("inbox", { key })}
          client={client}
          head={false}
        />
      </div>
    );
  if (framed) return issue === undefined ? null : <NeedsYou issue={issue} />;
  return (
    <div className="jira-held">
      <div className="jira-held-head">
        <span className="jira-row-key">{id}</span>
        {issue !== undefined && <StatusMark status={issue.status} />}
      </div>
      {issue !== undefined && <p className="jira-held-title">{issue.title}</p>}
      <Button size="sm" onClick={() => open("inbox", { key: id })}>
        Open
      </Button>
    </div>
  );
}
