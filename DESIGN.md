# Jira

Your Jira issues as an inbox: what needs you first, current work in view, the backlog folded away.

## The shape

One window: your issues at the left, the issue you opened at the right. Nothing else.

- **The list is yours.** Needs you, In progress and Up next are open; Backlog, Snoozed and Done recently are folded lines with their counts, opened by a press and paged twenty-five at a time. Every issue assigned to you is in exactly one of them. Watching (issues you watch or reported that aren't yours) is the second list, one press away.
- **Needs you** is what someone else did since you last looked: assigned it to you, mentioned you, commented. You have looked at an issue when you leave its page, or when you act on it (a comment, a move, an assignment). A first connect looks back a day.
- **Up next** is current To do work: the active sprint's issues first, in the sprint's order (Jira's rank), then the ones you pulled up yourself, the first pulled first. Without sprints, only your own pull decides. One pure function, `currentness` (`src/inbox.ts`), says current or backlog. **In progress** lists the active sprint's issues first too.
- **Sprints and teams are signals** the quark reads and shows quietly (the issue's quiet line, what an agent reads, the search), never manages: active sprints take priority in the list, and an issue carries its team as context only.
- **An issue carries its parent** (alongside an option to open it in the browser): on its row beside the key, on its page's quiet line as a press that opens it; a parent's page lists its children.
- **Changes show at once.** They are sent one at a time. A line at the sidebar's foot names the change for ten seconds without moving the list. A refusal puts the issue back and says why in Jira's words. Undo of a move appears once Jira confirms a transition back to the previous state; a different move such as Reopen stays in the menu. A failed Undo says why.
- **Nothing is deleted.** Boards, backlogs to groom, sprint planning, reports, administration, time tracking, attachments beyond a description's pictures, several sites and the other Atlassian products are out.

## How the backend is put together

`src/index.ts` builds one run's graph and serves the `issues` service and the `issue` gluon.

| Part | Owns |
| --- | --- |
| `Http` (`src/jira/http.ts`) | The one way out: an HTTP request, no redirect followed, the answer read to a limit. The quark's `provide`; tests stand a fake Jira in for it |
| `src/jira/api.ts` | Each request the quark makes, signed with the person's token, and how a refusal reads |
| `src/jira/wire.ts` | Jira's JSON read into `src/model.ts`'s shapes; nothing past it reads Jira's raw fields |
| Session (`src/session.ts`) | The connected site and its token, connecting and disconnecting |
| Snapshot (`src/snapshot.ts`) | The one snapshot of your issues and those you watch, its pace, what asked for you, and the changes on their way drawn on it |
| Changes (`src/changes.ts`) | A change shown, sent, said with Undo, or put back |
| Pages (`src/page.ts`) | An issue's page, and the same as Markdown for an agent |

## Where each fact lives

| Fact | Owner | Notes |
| --- | --- | --- |
| The connected site | `connection.json` (`State.stored`, the `connection` member) | Site, email, cloud id, who the token is, the site's sprint, team and rank field ids; and the site and email asked for last |
| The token | Matter's secrets, `token` | Never in state, a window, the log or a tool's answer |
| When you last looked, snoozes, your pull into Up next | `kept.json` (`kept`) | By key; `since` is when the site was connected, less a day |
| The project and type used last | `made.json` (`made`) | Set by each new issue |
| Your issues and those you watch | Memory, `issues` | The snapshot with changes on their way drawn on it; read again on the pace |
| What asked for you | Memory, `activity` | Read only for your open issues that changed since the last read |
| The latest change and its Undo, or a refusal | Memory, `change` | Undo for `UNDO_MS` |

## How often it asks Jira

| When | Requests |
| --- | --- |
| A check, on `PACE` (two minutes) while something of the quark is on screen | One search (`SNAPSHOT_JQL`), a page of 100 up to 400 issues; one more, in pages of 50, for what asked for you on your open issues that changed |
| A quiet hour on screen | Thirty searches (`test/list.test.ts` counts them) |
| Off screen | Nothing, until an agent reads the list and it is older than two minutes |
| A change | Its own request, then one read of that issue |
| Opening an issue | The issue with every field, its children, its latest fifty comments: three |
| Connecting | The site's cloud id, who the token is, the site's fields: three |

A failed check backs off as Matter's poller does, doubling with jitter. Jira's own limit (429) is a coded failure the poller backs off on.

## Why a scoped token, through Atlassian's gateway

A token with scopes is what Atlassian recommends, and lets the person give only `read:jira-user`, `read:jira-work` and `write:jira-work`. Atlassian documents that such a token's requests go to `api.atlassian.com/ex/jira/<cloudId>`; the cloud id is read once, at connect, from the site's public `/_edge/tenant_info` (widely used, though not on the pages Atlassian's token docs link). Atlassian doesn't document a classic token there, so the card asks for one with scopes; if Jira refuses the token, the person reads that and what to make instead. None of this has run against a real site yet.

## The window

- `ui/index.tsx` holds the window's `connect`, `disconnect` and `look` calls: the page each one changes unmounts as it succeeds, and a call ends with its component.
- `ui/list/` is the sidebar, adapted from T3 Code's: rows of two lines (the key and what the issue belongs to, quiet, with the quick buttons' room at the end, which the line always keeps; the title under them, with the status at its end where it says more than the heading: mark and word together, or neither), the next move's button a verb with an arrow, the menu, picking several, the new issue's line.
- `ui/page/` is an issue's page: its quiet line of facts, `Adf.tsx` drawing Jira's document, the comments and the box at the foot. A description made only of what Markdown carries is edited here; any other is edited in Jira, whole, and Edit in Jira says what it holds. `edit_issue` keeps the same rule in the same words (`src/adf/markdownable.ts`): rewriting such a description as Markdown would drop a table or a mention.
- `ui/held/` is the issue where a conversation holds it (framed, nothing at rest and one line while it needs you; beside a conversation, its page) and the find tool's card.
