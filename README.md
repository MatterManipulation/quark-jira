<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/icon-dark.svg">
    <img src=".github/readme/icon-light.svg" width="72" height="72" alt="">
  </picture>
</p>

<h1 align="center">Jira</h1>

<p align="center">
  Your Jira issues as an inbox: what needs you first, what you work on next, and each issue to read, answer and move on.<br>
  A quark for <a href="https://mattermanipulation.com">Matter</a>: get it in Matter’s <b>Marketplace</b>.
</p>

<p align="center">
  <img src=".github/readme/inbox.png" alt="A rocket team's issues in Jira's window: two under Needs you, three in progress, two up next in Sprint 14, and a telemetry bug open beside them with its code, a note and a linked issue">
</p>

What needs you comes first, then what you're working on and what's up next. The rest waits, folded, until you want it. Open an issue to read it, answer it at its foot, and move it on.

## Connect your site

You need your site's address (as `yours.atlassian.net`), the email of your Atlassian account and an API token made at [id.atlassian.com](https://id.atlassian.com/manage-profile/security/api-tokens). Give the token these scopes:

- `read:jira-user`
- `read:jira-work`
- `write:jira-work`

Type the site and email in Jira's window and press **Connect**. Matter's card asks for the token. Jira checks who it is before anything is kept. Matter keeps the token unencrypted among its files on this computer, where programs running as you can read it, and sends it only to Atlassian.

One site at a time. The site's name at the sidebar's foot opens it or disconnects.

![Matter's card asking for an API token for acme-rockets.atlassian.net, with the email, the three scopes and a link to make a token at id.atlassian.com](screenshots/5-connect.png)

## Your issues, in order

The list holds the issues assigned to you. **Needs you** comes first: an issue someone assigned to you, mentioned you in or commented on since you last looked. It leaves **Needs you** once you've been to it.

Then **In progress** and **Up next**, your active sprint's issues first, in the sprint's order. Pull a backlog issue up with **Up next**, and put it back with **Back to backlog**. **Backlog**, **Snoozed** and **Done recently** stay folded until you open them.

The list holds up to 400 issues of yours, those changed last, and as many of those you watch. If Jira has more, the list says so at its end.

## Read and answer

An issue reads as Jira draws it: headings, lists, code, tables, mentions and its pictures. Its parent, sprint and team are on its quiet line, and its parent and its children open. **More fields** keeps the rest, folded.

Answer in the box at the foot. Enter sends, Shift+Enter starts a new line, and Markdown works.

## Move it on

Point at a row for its next move, by the name your workflow gives it (**Start**, **Done**) or as **Move to** and where, and **Snooze**. A right click, or the menu key, offers every move, assigning, copying the key, link or title, and opening it in Jira.

![The menu of a gimbal task in progress: Move to, Unassign, Snooze, Copy and Open in Jira, with Move to Done on the row behind it](screenshots/3-quick-actions.png)

Pick several with ⌘ or Ctrl, or Shift, to act on them together.

![Two issues up next picked together, their menu offering Move to (2), Unassign (2) and Snooze (2), and Move to open on In Progress and Done](screenshots/4-several-at-once.png)

Every change shows at once, and a line at the sidebar's foot says it for ten seconds, with **Undo** where it can go back. A move gets Undo once Jira has it, and only where the workflow moves the issue back to where it was. If Jira refuses a change, the issue goes back and the line says why, in Jira's words.

![An epic, Stage II guidance, open with the five issues in it and their states, and the line "Moved ROCK-125 to In Progress" with Undo at the sidebar's foot](screenshots/2-epic-and-undo.png)

## Make and find issues

Type a title in the box at the list's head and press Enter. The issue is made in the project and type you used last, assigned to you. Press the project beside the box to change them, and write its description on its page.

Search your issues as you type, by key, title, parent or team. Type an issue's key to open it. **Watching** lists the issues you watch or reported that aren't yours.

Up and Down (or J and K) move through the list, Enter opens the issue, C starts a new one and / searches. The commands with modifier keys are in Settings → General → Shortcuts.

## What your agent can do

When you allow it (Settings → Allowed actions: **Read your issues**, **Change your issues**):

- Find your issues: how many there are, where each is in your list, and who asked what of you. Or search the site with JQL.
- Read an issue whole, as you'd read its page.
- Create, comment on, move, assign or unassign, and edit an issue, each said to you in a line before you approve it ("Move ROCK-118 to Done"). Up to ten issues move, or are assigned, snoozed, woken or put up next, in one go, each named in that line.
- Snooze and wake issues, put them up next, and open this window at one.
- Hold an issue in the conversation: its card says its key and state, and, when it needs you, why. **Open beside** puts its page next to the conversation.

Nothing is ever deleted, by you or an agent.

## How often it asks Jira

While Jira's window, its page in Settings or a held issue is on screen, Jira checks your issues every two minutes. A change you make reads again only the issue it touched. Off screen it asks nothing, unless an agent asks.
