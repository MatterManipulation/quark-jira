// What changed last, for ten seconds, with Undo where it can go back; or what
// Jira refused, in its words: at the list's foot, and in the hand, where the
// list is another page, over an issue's bar too.
import { useCall, useCommand, useLive } from "@matter/sdk/window";
import { Button, Icon, ProblemNotice, Tooltip } from "@matter/ui";
import { useEffect, useState } from "react";
import { commands, issuesService, UNDO_MS } from "../src/service.ts";

/** The time now, drawn again when an Undo or a snooze ends. */
export function useClock(next: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}

export function ChangeLine() {
  const change = useLive(issuesService.change);
  const undo = useCall(issuesService.undo);
  const dismiss = useCall(issuesService.dismiss);
  const now = useClock(change?._tag === "changed" ? change.at + UNDO_MS : Number.POSITIVE_INFINITY);
  const changed = change?._tag === "changed" && now < change.at + UNDO_MS ? change : null;
  useCommand(commands.undo, () => {
    if (change?._tag === "changed" && change.undoable && Date.now() < change.at + UNDO_MS)
      void undo.run({ id: change.id });
  });
  return (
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
  );
}
