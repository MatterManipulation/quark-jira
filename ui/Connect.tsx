// Not connected: the site's address and the account's email, then Matter's
// card asks for the token. What was typed last stays for the next try.
import { useLive } from "@matter/sdk/window";
import { Button, FieldRow, ProblemNotice, TextField, useInHand, WindowDock } from "@matter/ui";
import { useRef, useState } from "react";
import { issuesService } from "../src/service.ts";
import "./connect.css";

/** `connect` is the window's own call, which outlasts this page: the page
 * goes as the connection is kept. */
export function Connect({
  connect,
}: {
  connect: {
    readonly run: (input: { site: string; email: string }) => Promise<unknown>;
    readonly busy: boolean;
    readonly problem: { readonly message: string; readonly guidance?: string } | undefined;
  };
}) {
  const connection = useLive(issuesService.connection);
  const [site, setSite] = useState(connection.last?.site ?? "");
  const [email, setEmail] = useState(connection.last?.email ?? "");
  const ready = site.trim() !== "" && /^[^@\s]+@[^@\s]+$/.test(email.trim());
  const hand = useInHand();
  const form = useRef<HTMLFormElement>(null);
  return (
    <div className="jira-connect" data-place={hand ? "hand" : undefined}>
      <form
        ref={form}
        className="jira-connect-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void connect.run({ site: site.trim(), email: email.trim() });
        }}
      >
        {!hand && <h1>Connect Jira</h1>}
        <p>Your issues from your Atlassian site. Matter asks for an API token next.</p>
        <FieldRow label="Site">
          <TextField
            placeholder="yours.atlassian.net"
            autoComplete="off"
            spellCheck={false}
            value={site}
            readOnly={connect.busy}
            onChange={(event) => setSite(event.target.value)}
          />
        </FieldRow>
        <FieldRow label="Email">
          <TextField
            type="email"
            placeholder="you@example.com"
            autoComplete="off"
            spellCheck={false}
            value={email}
            readOnly={connect.busy}
            onChange={(event) => setEmail(event.target.value)}
          />
        </FieldRow>
        <ProblemNotice problem={connect.problem} />
        {/* In the hand the bar's: unseen, it still takes the keyboard's Go. */}
        <div className="jira-connect-actions" hidden={hand}>
          <Button type="submit" variant="primary" busy={connect.busy} disabled={!ready}>
            {connect.busy ? "Connecting…" : "Connect"}
          </Button>
        </div>
      </form>
      {hand && (
        <WindowDock
          label="Connect Jira"
          lead={{
            label: connect.busy ? "Connecting…" : "Connect",
            busy: connect.busy,
            disabled: !ready,
            onSelect: () => form.current?.requestSubmit(),
          }}
        />
      )}
    </div>
  );
}
