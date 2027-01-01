---
name: jira
description: Read and work the person's Jira issues: find them, read one whole, comment, move, assign, edit, create, snooze. Use when the person names a Jira issue, holds one in the conversation, or asks about their tickets.
---

# Jira

An issue is named by its key (WEB-214). A held issue's id is its key: read it with `read_issue`.

- `find_issues` with no input lists the person's issues in their order (what needs them first); `words` finds by key, title, parent or team among theirs and those they watch; `jql` searches the whole site as written. Follow `next` for the next page. A `note` on the last page says their list was cut, at 400 of theirs and 400 they watch: find the rest with `jql`.
- `read_issue` answers what the issue's page shows, as Markdown, in one call: its fields, parent, sprint, team, description, children, links, the latest comments, the statuses its workflow allows next (`Moves`) and its address.
- `edit_issue` rewrites a description as Markdown only where Markdown carries all of it; one holding a table, a mention or the like is the person's to edit in Jira, and the call says what it holds.
- `move_issue` takes a status from `Moves`; a move the workflow doesn't allow fails with the ones it does. Changes follow the person's mode and are said to them in a line before they approve.
- Nothing is deleted. Sprints and teams are read, never managed. Snooze and Up next are the person's own, kept by Jira's quark.
- Not connected: the person connects their site in Jira's window (or `connect_site`, which asks them for the token on Matter's card). Never ask them for a token in the conversation.
