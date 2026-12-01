// An issue's status as its row and its page say it: a small mark in its
// category's colour and the status's own name, together, so it never rests
// on colour.
import type { Status } from "../src/model.ts";

export function StatusMark({ status }: { status: Status }) {
  return (
    <span className="jira-status" data-category={status.category}>
      <span className="jira-status-mark" aria-hidden="true" />
      {status.name}
    </span>
  );
}
