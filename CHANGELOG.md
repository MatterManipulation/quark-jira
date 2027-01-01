# Changes

## Unreleased

- An agent's find says how many issues there are, where each is in your list and who asked what of you; a search by JQL says the last two where your list was read in the last two minutes. It changes several issues in one go, and the line you approve names each. Where several are moved or assigned, its answer says which were and why any weren't. A new issue in a project or of a type that isn't there is refused with the ones there are.
- An issue an agent finds with JQL keeps its moves: its row keeps its next move, and the agent can move it.
- An agent's `edit_issue` keeps a description holding what Markdown can't carry, as the page does: it says what the description holds (a table, a mention) and leaves it to be edited in Jira. Edit in Jira on the page says the same.

- Jira, new: your issues as an inbox. What needs you first (assigned to you, a mention, a comment since you last looked), then what is in progress and what is up next, the active sprint first. Backlog, Snoozed and Done recently stay folded.
- Point at a row for its next move and Snooze; Up next pulls a backlog issue up. A right click offers every move, assigning, copying and Open in Jira. Pick several with ⌘ or Ctrl, or Shift, to act on them together. Every change shows at once and says itself at the sidebar's foot for ten seconds, with Undo where it can go back.
- An issue's page reads as a conversation: its description as Jira draws it, its children and links, its comments, and a box to answer (Markdown in, Jira's format out). Its parent, sprint and team are on its quiet line.
- A new issue in one line, in the project and type you used last.
- Agents find, read, create, comment on, move, assign, edit, snooze and wake issues, and open the window at one, under two allowed actions: Read your issues, and Change your issues. An issue rides in any conversation as a held item.
