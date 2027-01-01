// What a search an agent ran found, under its call: the issues as rows a
// person reads at a glance (key, title, status, parent quietly), at most
// eight and how many more, each opening its issue in Jira's window.
import type { CardPropsOf } from "@matter/sdk/window";
import { useState } from "react";
import type { views } from "../views.ts";
import "../list/list.css";
import "./found.css";

/** The most rows the card draws. */
export const FOUND_SHOWN = 8;

export function FoundCard({ result, callTool }: CardPropsOf<typeof views, "found">) {
  const [failed, setFailed] = useState<string | null>(null);
  const rows = result.issues.slice(0, FOUND_SHOWN);
  const { issues, total = 0, next } = result;
  // With pages to come, only a total above what came says how many there are.
  const count = next === undefined ? issues.length : total > issues.length ? total : null;
  if (rows.length === 0) return <p className="jira-found-none">No issues found.</p>;
  return (
    <div className="jira-found">
      <ul>
        {rows.map((issue) => (
          <li key={issue.key}>
            <button
              type="button"
              className="jira-found-row"
              title={issue.parent === undefined ? issue.title : `${issue.title} · ${issue.parent}`}
              onClick={() =>
                void callTool("open_issue", { key: issue.key }).catch((failure: unknown) =>
                  setFailed(
                    failure instanceof Error ? failure.message : "Jira's window didn't open.",
                  ),
                )
              }
            >
              <span className="jira-row-key">{issue.key}</span>
              <span className="jira-found-title">{issue.title}</span>
              {issue.parent !== undefined && (
                <span className="jira-found-parent">{issue.parent}</span>
              )}
              <span className="jira-status">{issue.status}</span>
            </button>
          </li>
        ))}
      </ul>
      {count !== rows.length && (
        <p className="jira-found-more">
          {count === null ? "and more" : `and ${count - rows.length} more`}
        </p>
      )}
      {failed !== null && <p className="jira-found-failed">{failed}</p>}
    </div>
  );
}
