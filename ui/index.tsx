// Jira's window: your issues at the left, the one you opened at the right.
// Not connected, it asks for the site. An issue you opened counts as looked
// at once you leave it, so it leaves Needs you then, not while you read it.
import type { PlaceProps } from "@matter/sdk/window";
import {
  defineUi,
  useCall,
  useCommand,
  useLive,
  useNavigate,
  useWindowName,
} from "@matter/sdk/window";
import { ListState, SidebarLayout } from "@matter/ui";
import { useEffect } from "react";
import { nextMove } from "../src/inbox.ts";
import { issueUrl } from "../src/model.ts";
import { commands, issuesService } from "../src/service.ts";
import { Connect } from "./Connect.tsx";
import { FoundCard } from "./held/FoundCard.tsx";
import { IssueHeld } from "./held/IssueHeld.tsx";
import { copy } from "./list/acts.ts";
import { List } from "./list/List.tsx";
import { IssuePage } from "./page/IssuePage.tsx";
import { views } from "./views.ts";

/** The commands that act on the issue open in the window. */
function IssueCommands({
  issueKey,
  site,
  openSite,
}: {
  issueKey: string | undefined;
  site: string;
  openSite: (url: string) => void;
}) {
  const issue = useLive(issuesService.issues, (issues) =>
    issues.find((each) => each.key === issueKey),
  );
  const me = useLive(issuesService.connection, (state) => state.connected?.me.accountId);
  const move = useCall(issuesService.move);
  const assign = useCall(issuesService.assign);
  useCommand(commands.moveOn, () => {
    const next = issue === undefined ? null : nextMove(issue);
    if (issue !== undefined && next !== null)
      void move.run({ keys: [issue.key], to: next.to.name });
  });
  useCommand(commands.assignMe, () => {
    if (issue !== undefined)
      void assign.run({
        keys: [issue.key],
        to: issue.assignee?.accountId === me ? "nobody" : "me",
      });
  });
  useCommand(commands.copyKey, () => {
    if (issueKey !== undefined) copy(issueKey);
  });
  useCommand(commands.openInJira, () => {
    if (issueKey !== undefined) openSite(issueUrl(site, issueKey));
  });
  return null;
}

function Inbox({ params, client }: PlaceProps<typeof views, "inbox">) {
  const navigate = useNavigate<typeof views>();
  const connection = useLive(issuesService.connection);
  const look = useCall(issuesService.look);
  // Held here, the root, which outlasts the page each one changes.
  const connect = useCall(issuesService.connect);
  const disconnect = useCall(issuesService.disconnect);
  const { run: looked } = look;
  const key = params.key?.toUpperCase();
  useWindowName(key);
  // Leaving an issue counts as having looked at it.
  useEffect(() => {
    if (key === undefined) return;
    return () => void looked({ key });
  }, [key, looked]);
  const site = connection.connected?.site;
  if (site === undefined) return <Connect connect={connect} />;
  const watching = params.list === "watching";
  const open = (to: string) =>
    navigate("inbox", { key: to, ...(watching ? { list: "watching" as const } : {}) });
  return (
    <>
      <IssueCommands issueKey={key} site={site} openSite={(url) => void client.openExternal(url)} />
      <SidebarLayout
        width={340}
        sidebar={
          <List
            current={key}
            watching={watching}
            open={open}
            openSite={(url) => void client.openExternal(url)}
            disconnect={() => void disconnect.run()}
            showWatching={(on) =>
              navigate("inbox", {
                ...(key === undefined ? {} : { key }),
                ...(on ? { list: "watching" as const } : {}),
              })
            }
          />
        }
      >
        {key === undefined ? (
          <ListState className="jira-nothing-open">Open an issue to read and answer it.</ListState>
        ) : (
          <IssuePage key={key} issueKey={key} open={open} client={client} head />
        )}
      </SidebarLayout>
    </>
  );
}

export default defineUi({
  views,
  components: { inbox: Inbox, issue: IssueHeld, found: FoundCard },
});
