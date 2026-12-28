# Jira

Jira issues as an inbox. Code, types, Biome, and tests are the reference.

- **No agent-facing prose docs:** do not create or expand `AGENTS.md`, `DESIGN.md`, or internal `docs/` maps or checklists without checking with Alex first.

## Working here

- With npm 12+ and `~/.matter/bin` on `PATH`: `npm install`, `npm run validate` (`npm test` while iterating; `matter-quark link` after installs or Matter updates). Kit docs live under `node_modules/@matter/sdk/.kit/docs/` (`quark-contract.md`, `building-quarks.md`).
- **Throwaway Matter only:** `home=$(matter-quark home)`, start Matter with `MATTER_HOME="$home"`, then `MATTER_HOME="$home" "$home/bin/matter-quark" dev` and `"$home/bin/matter-quark" mcp`. Never touch `~/.matter` or the person's Matter; stop only processes you started, by PID; never print secrets.
- **Tests:** no network (`test/fake-jira.ts`, `test/support.ts`). For manual dev against the in-memory fake, run `test/stand-in.ts` and start dev Matter with `MATTER_JIRA_STAND_IN=http://127.0.0.1:<port>`.

## Non-obvious traps

- The Basic auth token goes only to Atlassian's gateway (`src/jira/http.ts`) and never enters state, windows, logs, or tool answers.
- Nothing is deleted by anyone; sprints and teams are read-only.
- `src/markdownable.ts` is the single rule for `DESCRIPTION_BEYOND_MARKDOWN` across both window and `edit_issue`.

## Git and publishing

- Work on a branch; commit locally, push only when asked. Keep tool descriptions, failure guidance, and `skills/` updated with behavior changes.
- `MatterManipulation/quarks` pins a commit: raise `version`, merge to `main`, then move the pin.
