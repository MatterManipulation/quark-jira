// Jira's window: your issues at the left, the one you opened at the right.
// Not connected, it asks for the site. An issue you opened counts as looked
// at once you leave it, so it leaves Needs you then, not while you read it.
import type { LayoutProps, PlaceProps } from "@matter/sdk/window";
import {
  defineUi,
  useCall,
  useCommand,
  useLive,
  useNavigate,
  useWindowName,
} from "@matter/sdk/window";
import { ListState, SidebarLayout, useInHand, useWindowInSight } from "@matter/ui";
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

/** The list beside the issue, which stays while the issue changes; not
 * connected, what asks for the site in their place. */
function InboxLayout({ place, client, children }: LayoutProps<typeof views>) {
  const navigate = useNavigate<typeof views>();
  const connection = useLive(issuesService.connection);
  // Held here, the root, which outlasts the page each one changes.
  const connect = useCall(issuesService.connect);
  const disconnect = useCall(issuesService.disconnect);
  const { key, watching } = shownAt(place.params);
  useWindowName(key);
  const site = connection.connected?.site;
  if (site === undefined) return <Connect connect={connect} />;
  const openSite = (url: string) => void client.openExternal(url);
  return (
    <>
      <IssueCommands issueKey={key} site={site} openSite={openSite} />
      <SidebarLayout
        width={340}
        sidebar={
          <List
            current={key}
            watching={watching}
            open={(to) => navigate("inbox", placeOf(to, watching))}
            openSite={openSite}
            disconnect={() => void disconnect.run()}
            showWatching={(on) => navigate("inbox", placeOf(key, on))}
          />
        }
      >
        {children}
      </SidebarLayout>
    </>
  );
}

type Params = PlaceProps<typeof views, "inbox">["params"];
const shownAt = (params: Params) => ({
  key: params.key?.toUpperCase(),
  watching: params.list === "watching",
});
const placeOf = (key: string | undefined, watching: boolean): Params => ({
  ...(key === undefined ? {} : { key }),
  ...(watching ? { list: "watching" as const } : {}),
});

function Inbox({ params, client }: PlaceProps<typeof views, "inbox">) {
  const navigate = useNavigate<typeof views>();
  const { run: looked } = useCall(issuesService.look);
  const { key, watching } = shownAt(params);
  // Leaving an issue counts as having looked at it. In the hand Back leaves
  // it for the list, where it stays the window's place.
  const inSight = useWindowInSight();
  const away = useInHand() && !inSight;
  useEffect(() => {
    if (key === undefined || away) return;
    return () => void looked({ key });
  }, [key, away, looked]);
  if (key === undefined)
    return (
      <ListState className="jira-nothing-open">Open an issue to read and answer it.</ListState>
    );
  return (
    <IssuePage
      key={key}
      issueKey={key}
      open={(to) => navigate("inbox", placeOf(to, watching))}
      client={client}
      head
    />
  );
}

export default defineUi({
  views,
  components: { inbox: Inbox, issue: IssueHeld, found: FoundCard },
  layout: InboxLayout,
});
