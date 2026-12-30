// A new issue in one line, at the list's head: Enter makes it in the project
// and type used last (shown quietly beside the box, where a press changes
// them), assigned to you, and opens it; with the command key the box stays
// for the next.
import { useCall, useLive } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  type CommandKeys,
  Icon,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  TextField,
  Tooltip,
  useActionMenu,
} from "@matter/ui";
import { type RefObject, useEffect, useId, useState } from "react";
import { issuesService } from "../../src/service.ts";

/** The issue being written, its project and type, and making it. */
function useNewIssue(opened: (key: string) => void) {
  const made = useLive(issuesService.made);
  /** Where Enter puts the issue before one was made here: the project of the
   * latest issue, as the backend chooses it. */
  const latest = useLive(issuesService.issues, (issues) => issues[0]?.project);
  const create = useCall(issuesService.create);
  const projects = useCall(issuesService.projects);
  const types = useCall(issuesService.types);
  const [title, setTitle] = useState("");
  /** A project and type chosen here, for the next issue made. */
  const [chosen, setChosen] = useState<{ project: string; type?: string } | null>(null);
  const place = chosen ?? made ?? (latest === undefined ? null : { project: latest });
  const menu = useActionMenu();
  const [projectList, setProjectList] = useState<readonly { key: string; name: string }[]>([]);
  const [typeList, setTypeList] = useState<{ project: string; types: readonly string[] } | null>(
    null,
  );
  const project = place?.project;
  /** The type shown: the chosen, the last used, else the project's Task or
   * first, as the backend picks it, once the menu has read them. */
  const known = typeList !== null && typeList.project === project ? typeList.types : [];
  const type = place?.type ?? known.find((each) => each === "Task") ?? known[0];
  const { run: readProjects } = projects;
  const { run: readTypes } = types;
  // The projects are read when the menu opens; a project's types once it is
  // the one shown, so the press names the type Enter would use.
  useEffect(() => {
    if (!menu.open) return;
    void readProjects().then((ran) => {
      if (ran.ok) setProjectList(ran.value);
    });
  }, [menu.open, readProjects]);
  const typesRead = typeList !== null && typeList.project === project;
  useEffect(() => {
    if (project === undefined || typesRead) return;
    void readTypes({ project }).then((ran) => {
      if (ran.ok) setTypeList({ project, types: ran.value });
    });
  }, [project, typesRead, readTypes]);

  const send = async (stay: boolean) => {
    const text = title.trim();
    if (text === "") return;
    const ran = await create.run({ title: text, ...(chosen ?? {}) });
    if (!ran.ok) return;
    setTitle("");
    setChosen(null);
    if (!stay) opened(ran.value.key);
  };

  const problem = create.problem ?? projects.problem ?? types.problem;
  return {
    title,
    setTitle,
    send,
    busy: create.busy,
    problem,
    place: (
      <>
        <Tooltip label="Project and type">
          <button
            {...menu.button}
            type="button"
            className="jira-new-place"
            aria-label="Project and type"
          >
            {project === undefined
              ? "Project"
              : type === undefined
                ? project
                : `${project} · ${type}`}
            <Icon name="chevronDown" />
          </button>
        </Tooltip>
        <ActionMenu
          menu={menu}
          label="Project and type"
          groups={[
            [
              {
                kind: "submenu",
                label: "Project",
                groups: [
                  projectList.map((each) => ({
                    kind: "choice" as const,
                    label: `${each.name} (${each.key})`,
                    checked: each.key === project,
                    // Its type is the project's Task, or its first, until one is chosen.
                    onSelect: () => setChosen({ project: each.key }),
                  })),
                ],
              },
              {
                kind: "submenu",
                label: "Type",
                groups: [
                  known.map((each) => ({
                    kind: "choice" as const,
                    label: each,
                    checked: each === type,
                    onSelect: () => project !== undefined && setChosen({ project, type: each }),
                  })),
                ],
              },
            ],
          ]}
        />
      </>
    ),
  };
}

export function NewIssue({
  inputRef,
  keys,
  opened,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  keys: CommandKeys | undefined;
  opened: (key: string) => void;
}) {
  const { title, setTitle, send, busy, problem, place } = useNewIssue(opened);
  return (
    <div className="jira-new">
      <div className="jira-new-line">
        <TextField
          ref={inputRef}
          size="sm"
          className="jira-new-field"
          aria-label="New issue"
          placeholder="New issue"
          aria-keyshortcuts={keys?.keys}
          maxLength={255}
          value={title}
          aria-busy={busy || undefined}
          readOnly={busy}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void send(event.metaKey || event.ctrlKey);
          }}
        />
        {place}
      </div>
      <ProblemNotice problem={problem} />
    </div>
  );
}

/** The same in the hand, in a sheet from the bar: it opens the issue it makes. */
export function NewIssueSheet({
  close,
  opened,
}: {
  close: () => void;
  opened: (key: string) => void;
}) {
  const heading = useId();
  const { title, setTitle, send, busy, problem, place } = useNewIssue((key) => {
    close();
    opened(key);
  });
  return (
    <ModalBackdrop
      onClose={close}
      label="Close New issue"
      dismissible={title.trim() === "" && !busy}
    >
      <ModalPanel
        as="form"
        width="narrow"
        aria-labelledby={heading}
        onSubmit={(event) => {
          event.preventDefault();
          void send(false);
        }}
      >
        <h2 id={heading} className="jira-new-heading">
          New issue
        </h2>
        <TextField
          aria-label="Title"
          placeholder="Title"
          autoFocus
          maxLength={255}
          value={title}
          readOnly={busy}
          onChange={(event) => setTitle(event.target.value)}
        />
        <div>{place}</div>
        <ProblemNotice problem={problem} />
        <div className="jira-new-actions">
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={title.trim() === ""}>
            Create
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
