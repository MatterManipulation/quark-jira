# Jira

A quark for Matter: the person's Jira issues as an inbox. `DESIGN.md` says what it is for, how it is built and where each fact lives.

## Working here

- With npm 12 or later (Matter's own is in `<Matter home>/kit/<sha>/bin`) and the installed Matter's `bin` on PATH (`~/.matter/bin` by default): `npm install`, then `npm run validate` (type check, tests, Biome). `npm test` alone while iterating. `matter-quark link` after an npm install or a Matter update.
- The kit is under `node_modules/@matter/<package>/.kit/`: a path the contract names in `src/sdk/` or `src/testing/` is there (the test API is `@matter/testing/.kit/api.ts`).
- Run it in a throwaway Matter, never the person's: `home=$(matter-quark home)`, start Matter on it (macOS: `MATTER_HOME="$home" /Applications/Matter.app/Contents/MacOS/Matter`; Linux: `MATTER_HOME="$home" matter`), then `MATTER_HOME="$home" "$home/bin/matter-quark" dev` installs each change. `"$home/bin/matter-quark" mcp` connects you to that Matter: `matter_window_open` opens the quark, `matter_screenshot` shows you its window. Quit that Matter and remove the home when done.
- Tests reach no network. `test/fake-jira.ts` is a Jira site in memory, answering the requests the quark makes in the shapes Jira Cloud's REST API v3 documents; `test/support.ts` starts the quark on the test's clock with the fake as Atlassian. `test/stand-in.ts` serves the same fake on this computer: start it, then a dev Matter with `MATTER_JIRA_STAND_IN=http://127.0.0.1:<port>`, and connect with the fake's email and token.

## Where things are

- `src/service.ts`: the one service, `issues`: its live state, the window's methods, the agents' tools, and the commands. `src/failures.ts`: every failure in the person's words.
- `src/index.ts`: `defineQuark`; its `provide` is `Http`, the one way out (`src/jira/http.ts`). `start` builds the session, the snapshot and the changes over it and serves the handlers.
- `src/jira/`: `api.ts` is every request the quark makes and how a refusal reads; `wire.ts` reads Jira's JSON into `src/model.ts`'s shapes, and nothing past it reads Jira's raw fields.
- `src/session.ts`: the connection (`connection.json`) and its token (Matter's secrets), and connecting. `src/snapshot.ts`: the one snapshot of the person's issues, its pace and its JQL. `src/changes.ts`: a change shown at once, sent after, with Undo; a refusal put back. `src/page.ts`: an issue's page, and the same as Markdown for an agent.
- `src/inbox.ts`: the list's groups, their order, what needs the person, the next move, snooze's choices and search, as pure functions. `src/adf/`: Jira's document format read (`adf.ts`) and written as Markdown (`to-markdown.ts`); Markdown is written into it with `marklassian`. `markdownable.ts` is the one rule both doors keep: a description holding what Markdown can't carry is edited in Jira, so the page offers Edit in Jira and `edit_issue` refuses (`DESCRIPTION_BEYOND_MARKDOWN`), in the same words.
- `ui/`: `index.tsx` the window; `list/` the sidebar (its rows, menus, quick buttons and the new issue's line); `page/` an issue's page (its document, its comments); `held/` an issue held elsewhere and the find card.

## What it keeps to

- One snapshot feeds the list, the gluons and the tools, read by one search on `PACE` while something of the quark is on screen, or when an agent asks and it is older than that. A change refreshes the issue it touched, nothing more. What asked for the person is read only for issues that changed.
- The token goes only to Atlassian's gateway, signed as Basic with the account's email; it never reaches state, a window, the log or a tool's answer.
- Nothing is deleted, by anyone. Sprints and teams are read and shown, never managed.
- A refusal by Jira shows in Jira's own words.

## Conventions

The standards are `node_modules/@matter/sdk/.kit/docs/building-quarks.md`; the contract is `node_modules/@matter/sdk/.kit/docs/quark-contract.md`, and `matter_quark_guide` is the guide Matter's agent reads. Read the standards before changing code, tests, UI or text, and their Reviewing section before reviewing.

- Agents and people do the same things. Every act on the work has its tool, one act per tool, and a tool's answer names what acts on it next. No tool for what only arranges the person's view. Only approvals stay the person's.
- Versioned stored shapes. A shape that changes raises its version and brings each older one to it after a copy; a file from a newer version, or without one, is refused unchanged with a coded failure (the contract's A stored shape that changes, and A database of its own).
- The README is for someone choosing and using the quark; `AGENTS.md`, `DESIGN.md` and `docs/` are for building it. Tool descriptions, guidance and the skill change in the same commit as the behaviour.
- Never touch the person's own Matter, its home or any quark's data there. Stop only processes you started, by PID. Never print a secret.

### Publishing

Matter's own marketplace (`MatterManipulation/quarks`) lists this repository. People install from `main`; `README.md` and any `screenshots/` make its page. Matter offers an update whenever `main` changes, whatever `version` says: raise the version when publishing.
