// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { adfOf } from "../src/adf/adf.ts";
import { JiraUnreachable } from "../src/failures.ts";
import { requests } from "../src/jira/api.ts";
import { issueOf, pageOf } from "../src/jira/wire.ts";
import type { Issue } from "../src/model.ts";
import { type ChangeLine, issuesService } from "../src/service.ts";
import { FoundCard } from "../ui/held/FoundCard.tsx";
import { IssueHeld } from "../ui/held/IssueHeld.tsx";
import { List } from "../ui/list/List.tsx";
import { Adf } from "../ui/page/Adf.tsx";
import { Comments } from "../ui/page/Comments.tsx";
import { IssuePage } from "../ui/page/IssuePage.tsx";
import { CLOUD, doc, EMAIL, FakeJira, FIELDS, ME, SITE, siteAt, TOKEN } from "./fake-jira.ts";
import EVERY_NODE from "./fixtures/every-node.json" with { type: "json" };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;

/** The fake site's issues as the list holds them: read through the quark's own decoding. */
const issuesNow = (): Issue[] => {
  const site = new FakeJira(siteAt(NOW), NOW);
  const ask = requests.search({
    jql: "project in (WEB, OPS)",
    fields: ["*all"],
    expand: "transitions",
    max: 100,
  });
  const answer = site.answer({
    method: "POST",
    url: `https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3${ask.path}`,
    headers: { authorization: `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}` },
    body: JSON.stringify(ask.body),
  });
  const page = pageOf(JSON.parse(new TextDecoder().decode(answer.body)));
  return (page?.issues ?? []).flatMap((raw) => issueOf(raw, FIELDS) ?? []);
};

const connection = {
  connected: {
    site: SITE,
    email: EMAIL,
    cloudId: CLOUD,
    me: { accountId: ME.accountId, name: ME.displayName },
    fields: FIELDS,
  },
  last: null,
};
const asked = {
  "WEB-214": [
    {
      kind: "commented" as const,
      at: NOW - HOUR,
      by: "Sam Carter",
      words: "The total is still off.",
    },
  ],
};

const mounted: (() => void)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await act(async () => unmount());
});

/** What the window asked of the quark, its reads apart: the acts. */
const acted = (calls: readonly { service: string; member: string; input: unknown }[]) =>
  calls.filter((call) => call.member !== "types");

/** Draws `element` on a port holding the list's states. */
const draw = async (
  element: ReactNode,
  change: ChangeLine = null,
  connectedAs = connection,
  prepare: (run: ReturnType<typeof testWindowPort>) => void = () => {},
) => {
  // The project's types, as the site answers them; every act is done.
  const run = testWindowPort();
  run.on(issuesService.types, () => ["Bug", "Task"]);
  run.set(issuesService.connection, connectedAs);
  run.set(issuesService.issues, issuesNow());
  run.set(issuesService.activity, asked);
  run.set(issuesService.kept, { seen: {}, snoozed: {}, pulled: {}, since: NOW - 24 * HOUR });
  run.set(issuesService.loaded, true);
  run.set(issuesService.cut, { yours: false, watching: false });
  run.set(issuesService.failure, null);
  run.set(issuesService.change, change);
  run.set(issuesService.made, { project: "WEB", type: "Task" });
  prepare(run);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (shown: ReactNode) =>
    act(async () => root.render(run.window(<Suspense>{shown}</Suspense>).element));
  await show(element);
  mounted.push(() => {
    root.unmount();
    container.remove();
  });
  return { run, container, show };
};

const headings = (container: HTMLElement) =>
  [...container.querySelectorAll("h2, .jira-fold-head")].map((each) => each.textContent);
const rowsUnder = (container: HTMLElement, heading: string) => {
  const section = [...container.querySelectorAll("section.jira-group")].find((each) =>
    each.querySelector("h2")?.textContent?.startsWith(heading),
  );
  return [...(section?.querySelectorAll("button.jira-row") ?? [])].map((row) =>
    row.getAttribute("data-key"),
  );
};
const press = (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) throw new Error("Nothing there to press");
  element.click();
};

/** The list's search field, and typing in it. */
const searchOf = (container: HTMLElement) => {
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Search issues"]');
  if (field === null) throw new Error("A search field");
  const type = async (text: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  return { field, type };
};

test("the list shows what needs you, what is under way and what is up next; the rest is folded", async () => {
  const opened: string[] = [];
  const { container } = await draw(
    <List
      current={undefined}
      watching={false}
      open={(key) => opened.push(key)}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
  );
  expect(headings(container)).toEqual([
    "Needs you",
    "In progress",
    "Up next· Sprint 31",
    "Backlog2",
    "Done recently1",
  ]);
  expect(rowsUnder(container, "Needs you")).toEqual(["WEB-214"]);
  expect(rowsUnder(container, "Up next")).toEqual(["WEB-230", "WEB-231"]);
  // Why it needs you is the first thing its row says after its key.
  const needs = container.querySelector('[data-key="WEB-214"]');
  expect(needs?.querySelector(".jira-row-lead")?.textContent).toBe(
    "WEB-214 · Sam Carter commented",
  );
  // A status the heading says already shows neither mark nor word; one that
  // says more shows both.
  expect(container.querySelector('[data-key="WEB-221"] .jira-status')).toBeNull();
  expect(container.querySelector('[data-key="WEB-214"] .jira-status')?.textContent).toBe(
    "In Review",
  );
  // The next move is a verb that says move: the workflow's own, or "Move to".
  expect(container.querySelector('[aria-label="Move WEB-221 to Done"]')?.textContent).toBe(
    "Move to Done",
  );
  expect(container.querySelector('[aria-label="Move WEB-230 to In Progress"]')?.textContent).toBe(
    "Start",
  );
  // A folded group opens on a press.
  await act(async () =>
    press(
      [...container.querySelectorAll(".jira-fold-head")].find((each) =>
        each.textContent?.startsWith("Backlog"),
      ),
    ),
  );
  expect(
    container.querySelector('[aria-label="Backlog"]')?.querySelectorAll("button.jira-row"),
  ).toHaveLength(2);
  await act(async () => press(container.querySelector('[data-key="WEB-230"]')));
  expect(opened).toEqual(["WEB-230"]);
});

test("a row's quick button moves it on, and Up next pulls a backlog issue up", async () => {
  const { run, container } = await draw(
    <List
      current={undefined}
      watching={false}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
  );
  await act(async () =>
    press(container.querySelector('[aria-label="Move WEB-230 to In Progress"]')),
  );
  await act(async () =>
    press(
      [...container.querySelectorAll(".jira-fold-head")].find((each) =>
        each.textContent?.startsWith("Backlog"),
      ),
    ),
  );
  await act(async () => press(container.querySelector('[aria-label="Put WEB-240 up next"]')));
  expect(acted(run.calls)).toEqual([
    { service: "issues", member: "move", input: { keys: ["WEB-230"], to: "In Progress" } },
    { service: "issues", member: "upNext", input: { keys: ["WEB-240"], on: true } },
  ]);
});

test("several picked issues act together, and are let go as they do", async () => {
  const { run, container } = await draw(
    <List
      current={undefined}
      watching={false}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
  );
  const row = (key: string) => container.querySelector(`[data-key="${key}"]`);
  for (const key of ["WEB-230", "WEB-231"])
    await act(async () =>
      row(key)?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })),
    );
  expect(container.querySelectorAll("[data-picked]")).toHaveLength(2);
  await act(async () =>
    row("WEB-230")?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    ),
  );
  await act(async () =>
    press(
      [...document.querySelectorAll('[role="menuitem"]')].find((each) =>
        each.textContent?.startsWith("Unassign (2)"),
      ),
    ),
  );
  expect(acted(run.calls)).toEqual([
    { service: "issues", member: "assign", input: { keys: ["WEB-230", "WEB-231"], to: "nobody" } },
  ]);
  expect(container.querySelectorAll("[data-picked]")).toHaveLength(0);
});

test("what changed shows with Undo where it can go back, and a refusal in Jira's words", async () => {
  const changed = await draw(
    <List
      current={undefined}
      watching={false}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
    { _tag: "changed", id: 3, line: "Moved WEB-221 to Done", at: Date.now(), undoable: true },
  );
  expect(changed.container.querySelector('[role="status"]')?.textContent).toBe(
    "Moved WEB-221 to DoneUndo",
  );
  await act(async () =>
    press(
      [...changed.container.querySelectorAll("button")].find((each) => each.textContent === "Undo"),
    ),
  );
  expect(acted(changed.run.calls)).toEqual([
    { service: "issues", member: "undo", input: { id: 3 } },
  ]);

  const final = await draw(
    <List
      current={undefined}
      watching={false}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
    { _tag: "changed", id: 4, line: "Moved WEB-221 to Done", at: Date.now(), undoable: false },
  );
  expect(final.container.querySelector('[role="status"]')?.textContent).toBe(
    "Moved WEB-221 to Done",
  );

  const refused = await draw(
    <List
      current={undefined}
      watching={false}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
    { _tag: "refused", line: "Couldn't move WEB-221", message: "Resolution is required." },
  );
  expect(refused.container.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't move WEB-221 Resolution is required.",
  );
});

/** Types `text` into `field` in place of what it held, as one press of a key does. */
const typeInto = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

test("search finds by words and opens an issue by its key", async () => {
  const opened: string[] = [];
  const { container } = await draw(
    <List
      current={undefined}
      watching={false}
      open={(key) => opened.push(key)}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
  );
  const { field, type } = searchOf(container);
  await type("platform");
  expect(rowsUnder(container, "Found")).toEqual(["WEB-214", "WEB-221", "WEB-230", "WEB-231"]);
  await type("ops-99");
  expect(container.textContent).toContain("Enter opens OPS-99.");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(opened).toEqual(["OPS-99"]);
});

test("a letter shows before the rows it finds, and Enter opens the first of what is typed", async () => {
  const opened: string[] = [];
  const { container } = await draw(
    <List
      current={undefined}
      watching={false}
      open={(key) => opened.push(key)}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
  );
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Search issues"]');
  if (field === null) throw new Error("A search field");
  await act(async () => typeInto(field, "platform"));
  const before = rowsUnder(container, "Found");
  expect(before[0]).toBe("WEB-214");
  await act(async () => {
    typeInto(field, "coupon field");
    expect(field.value).toBe("coupon field");
    expect(rowsUnder(container, "Found")).toEqual(before);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(opened).toEqual(["WEB-230"]);
  expect(rowsUnder(container, "Found")).toEqual(["WEB-230"]);
});

test("a letter typed in the comment box draws no comment again", async () => {
  const foot = document.createElement("footer");
  document.body.append(foot);
  mounted.push(() => foot.remove());
  const comments = ["One", "Two"].map((words, at) => ({
    id: String(at),
    author: { accountId: ME.accountId, name: ME.displayName },
    created: NOW - HOUR,
    body: {
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text: words }] }],
    },
  }));
  const drawing = { issue: "WEB-214", images: [], openLink: () => {} };
  const { container } = await draw(
    <Comments
      issueKey="WEB-214"
      drawing={drawing}
      latest={{ kind: "ready", value: { comments, earlier: 0 }, again: () => {} }}
      said={undefined}
      foot={foot}
    />,
  );
  expect(container.querySelectorAll(".jira-comment")).toHaveLength(2);
  const box = foot.querySelector("textarea");
  if (box === null) throw new Error("A comment box");
  // Each comment drawn writes its time once.
  const drawn = vi.spyOn(Date.prototype, "toISOString");
  await act(async () => typeInto(box, "L"));
  expect(box.value).toBe("L");
  expect(drawn).not.toHaveBeenCalled();
  drawn.mockRestore();
});

test("a held issue says nothing at rest and why while it needs you", async () => {
  const props = {
    framed: true,
    place: "preview" as const,
    open: () => {},
    client: testClient(),
  };
  const resting = await draw(<IssueHeld id="WEB-221" {...props} />);
  expect(resting.container.textContent).toBe("");
  const asking = await draw(<IssueHeld id="WEB-214" {...props} />);
  expect(asking.container.textContent).toBe("Sam Carter commented: The total is still off.");
});

test("the find card draws eight rows at most and says how many more", async () => {
  const issues = Array.from({ length: 11 }, (_, at) => ({
    key: `WEB-${at + 1}`,
    title: `Issue ${at + 1}`,
    status: "To Do",
    ...(at === 0 ? { parent: "WEB-200 Checkout redesign" } : {}),
  }));
  const called: unknown[] = [];
  const { container } = await draw(
    <FoundCard
      input={{ words: "issue" }}
      result={{ total: 40, issues, next: "25" }}
      caller={{ kind: "outside" } as never}
      callTool={async (name, input) => {
        called.push({ name, input });
        return { content: [] };
      }}
      client={testClient()}
    />,
  );
  expect(container.querySelectorAll("button.jira-found-row")).toHaveLength(8);
  expect(container.querySelector(".jira-found-more")?.textContent).toBe("and 32 more");
  expect(container.querySelector(".jira-found-parent")?.textContent).toBe(
    "WEB-200 Checkout redesign",
  );
  await act(async () => press(container.querySelector("button.jira-found-row")));
  expect(called).toEqual([{ name: "open_issue", input: { key: "WEB-1" } }]);
});

test("a list Jira has more for says so, yours and Watching each for itself", async () => {
  const list = (watching: boolean) => (
    <List
      current={undefined}
      watching={watching}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />
  );
  const yours = await draw(list(false));
  const watching = await draw(list(true));
  for (const { run } of [yours, watching])
    await act(async () => run.set(issuesService.cut, { yours: true, watching: false }));
  expect(yours.container.querySelector(".jira-cut")?.textContent).toBe(
    "Only those changed last. Jira has more.",
  );
  expect(watching.container.querySelector(".jira-cut")).toBeNull();
  // A search says it once: under what it found, or as why it found nothing.
  const said = () => yours.container.querySelector(".jira-list")?.textContent;
  const { type } = searchOf(yours.container);
  await type("platform");
  expect(said()).toContain("Only those changed last. Jira has more.");
  await type("nothing like it");
  expect(said()).toBe("None of those changed last has those words.");
  await type("ops-99");
  expect(said()).toBe("Enter opens OPS-99.");
});

test("the find card counts what is left only where it is known", async () => {
  const issues = Array.from({ length: 25 }, (_, at) => ({
    key: `WEB-${at + 1}`,
    title: `Issue ${at + 1}`,
    status: "To Do",
  }));
  const left = async (result: { total?: number; next?: string }) => {
    const { container } = await draw(
      <FoundCard
        input={{}}
        result={{ issues, ...result }}
        caller={{ kind: "outside" } as never}
        callTool={async () => ({ content: [] })}
        client={testClient()}
      />,
    );
    return container.querySelector(".jira-found-more")?.textContent;
  };
  // A later page carries no total; Jira's estimate may be under what came.
  expect(await left({ next: "50" })).toBe("and more");
  expect(await left({ total: 10, next: "25" })).toBe("and more");
  expect(await left({ total: 90, next: "25" })).toBe("and 82 more");
  expect(await left({ total: 10 })).toBe("and 17 more");
});

test("a description draws every node kind Jira documents, its attached picture read through the quark", async () => {
  const doc = adfOf(EVERY_NODE);
  if (doc === null) throw new Error("The fixture is a document");
  const opened: string[] = [];
  const { run, container } = await draw(
    <Adf
      doc={doc}
      drawing={{
        issue: "WEB-214",
        images: [{ id: "10001", name: "screen.png" }],
        openLink: (url) => opened.push(url),
      }}
    />,
  );
  const text = (selector: string) =>
    [...container.querySelectorAll(selector)].map((each) => each.textContent);
  expect(text("h2")).toEqual(["Coupon totals"]);
  expect(text("strong")).toEqual(["twice"]);
  expect(text("em")).toEqual(["a"]);
  expect(text("s")).toEqual(["bug"]);
  expect(text(".jira-doc-mention")).toEqual(["Sam Carter"]);
  expect(text(".jira-doc-lozenge")).toEqual(["IN REVIEW"]);
  expect(text("pre code")).toEqual(["const total = 1;"]);
  expect(text("blockquote")).toEqual(["quoted"]);
  expect(container.querySelector('.jira-doc-panel[data-kind="warning"]')?.textContent).toBe(
    "Check the tax.",
  );
  expect(text("th")).toEqual(["Name", "Total"]);
  expect(text("td")).toEqual(["Coupon", "10 | 12"]);
  // The nested list counts from one, the second numbered list from where Jira starts it.
  expect([...container.querySelectorAll("ol")].map((each) => each.getAttribute("start"))).toEqual([
    "1",
    "3",
  ]);
  expect(text("details summary")).toEqual(["Details"]);
  expect(text(".jira-doc-tasks li[data-done]")).toEqual(["Fix it"]);
  expect(text(".jira-doc-decisions li")).toEqual(["Ship on Monday"]);
  // A picture from the web is unseen until it has loaded (jsdom loads none).
  expect(
    container.querySelector('img[src="https://example.com/d.png"]')?.hasAttribute("data-loading"),
  ).toBe(true);
  // The attachment is the quark's to read: the person's token never reaches the window.
  expect(run.calls).toContainEqual({
    service: "issues",
    member: "image",
    input: { key: "WEB-214", id: "10001" },
  });
  await act(async () =>
    press([...container.querySelectorAll("a")].find((each) => each.textContent === "link")),
  );
  expect(opened).toEqual(["https://example.com"]);
});

/** An issue's page on a site where WEB-214's description and comments are
 * these; each draw is a window of its own. */
const reading = () => {
  const connectedAs = structuredClone(connection);
  const jira = {
    description: doc("The total is off.") as unknown,
    updated: undefined as number | undefined,
    comments: ["first", "second"],
    earlier: 0,
  };
  const commentOf = (text: string, at: number) => ({
    id: text,
    author: { accountId: ME.accountId, name: ME.displayName },
    created: NOW - HOUR + at,
    body: doc(text),
  });
  const listed = issuesNow().find((each) => each.key === "WEB-214");
  if (listed === undefined) throw new Error("WEB-214 is in the list");
  const open = (issueKey = "WEB-214", hold = false, as = connectedAs) => {
    const release: (() => void)[] = [];
    return draw(
      <IssuePage issueKey={issueKey} open={() => {}} client={testClient()} head />,
      null,
      as,
      (run) => {
        run.on(issuesService.read, ({ key }) => ({
          issue: { ...listed, key, updated: jira.updated ?? listed.updated },
          url: `https://${SITE}/browse/${key}`,
          description: jira.description,
          children: [],
          more: [],
          images: [],
          links: [],
        }));
        run.on(issuesService.comments, ({ shown }) =>
          shown === undefined
            ? { comments: jira.comments.map(commentOf), earlier: jira.earlier }
            : { comments: ["zeroth", "first"].map(commentOf), earlier: 0 },
        );
        if (hold) release.push(run.hold(issuesService.read), run.hold(issuesService.comments));
      },
    ).then((drawn) => ({
      ...drawn,
      release: () => act(async () => release.splice(0).forEach((each) => void each())),
      asked: () => ({
        issue: drawn.run.callsOf(issuesService.read).length,
        comments: drawn.run.callsOf(issuesService.comments).length,
      }),
      /** The list sees WEB-214 as last changed at `updated`. */
      sees: (updated: number) =>
        act(async () =>
          drawn.run.set(
            issuesService.issues,
            issuesNow().map((each) => (each.key === "WEB-214" ? { ...each, updated } : each)),
          ),
        ),
    }));
  };
  return { jira, listed, open };
};
const commentsIn = (container: HTMLElement) =>
  [...container.querySelectorAll(".jira-comment .jira-doc")].map((each) => each.textContent);
const editing = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('[aria-label="Edit description"]');

test("an issue's head is the list's at once, its body and comments asked for once, together", async () => {
  const { open } = reading();
  const page = await open("WEB-214", true);
  expect(page.container.querySelector("h1")?.textContent).toBe(
    "Payment page shows the wrong total after a coupon",
  );
  expect(page.container.querySelector('[aria-label="Status: In Review"]')).not.toBeNull();
  expect(page.container.querySelector(".jira-page-body")?.textContent).toBe("Opening WEB-214…");
  expect(page.asked()).toEqual({ issue: 1, comments: 1 });
  await page.release();
  expect(page.container.querySelector(".jira-description")?.textContent).toBe("The total is off.");
  expect(commentsIn(page.container)).toEqual(["first", "second"]);
  expect(page.asked()).toEqual({ issue: 1, comments: 1 });
});

test("an issue the list doesn't hold waits whole, its comments asked for meanwhile", async () => {
  const { open } = reading();
  const page = await open("WEB-999", true);
  expect(page.container.textContent).toBe("Opening WEB-999…");
  expect(page.asked()).toEqual({ issue: 1, comments: 1 });
  await page.release();
  expect(commentsIn(page.container)).toEqual(["first", "second"]);
  expect(page.asked()).toEqual({ issue: 1, comments: 1 });
});

test("an open issue is read again only once the list sees it newer, the comment being written kept", async () => {
  const { jira, listed, open } = reading();
  // Jira has it newer than the list did as it opened: the list catching up asks for nothing.
  jira.updated = listed.updated + 1;
  const page = await open();
  await page.sees(listed.updated + 1);
  expect(page.asked()).toEqual({ issue: 1, comments: 1 });
  const box = page.container.querySelector<HTMLTextAreaElement>(
    '[aria-label="Comment on WEB-214"]',
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      box,
      "half a thought",
    );
    box?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  jira.updated = listed.updated + 2;
  jira.comments.push("third");
  await page.sees(listed.updated + 2);
  expect(page.asked()).toEqual({ issue: 2, comments: 2 });
  expect(commentsIn(page.container)).toEqual(["first", "second", "third"]);
  expect(
    page.container.querySelector<HTMLTextAreaElement>('[aria-label="Comment on WEB-214"]')?.value,
  ).toBe("half a thought");
});

test("an issue read before shows at once, edited only once it is read again, and goes with the site", async () => {
  const { jira, open } = reading();
  await open();
  jira.description = doc("Rewritten by Sam.");
  jira.comments.push("third");
  const back = await open("WEB-214", true);
  expect(back.container.querySelector(".jira-description")?.textContent).toBe("The total is off.");
  expect(commentsIn(back.container)).toEqual(["first", "second"]);
  expect(editing(back.container)?.disabled).toBe(true);
  await back.release();
  expect(back.container.querySelector(".jira-description")?.textContent).toBe("Rewritten by Sam.");
  expect(commentsIn(back.container)).toEqual(["first", "second", "third"]);
  expect(editing(back.container)?.disabled).toBe(false);
  // Connected anew, to this site or another, nothing read before is shown.
  const anew = await open("WEB-214", true, structuredClone(connection));
  expect(anew.container.querySelector(".jira-page-body")?.textContent).toBe("Opening WEB-214…");
});

test("a description kept as empty isn't added to before it is read again", async () => {
  const { jira, open } = reading();
  jira.description = null;
  await open();
  const back = await open("WEB-214", true);
  const add = () =>
    back.container.querySelector<HTMLButtonElement>(".jira-description-add")?.disabled;
  expect(add()).toBe(true);
  await back.release();
  expect(add()).toBe(false);
});

test("an issue that can't be read says why once: under its head, or over its kept copy, which isn't edited", async () => {
  const { open } = reading();
  const down = new JiraUnreachable({ cause: "down" });
  const failing = async () => {
    const page = await open("WEB-214", true);
    page.run.fail(issuesService.read, down);
    page.run.fail(issuesService.comments, down);
    await page.release();
    return page.container;
  };
  const said = (container: HTMLElement) =>
    (container.textContent ?? "").split(down.message).length - 1;
  const first = await failing();
  expect(first.querySelector("h1")).not.toBeNull();
  expect(first.querySelector(".jira-page-body")?.textContent).toBe(down.message);
  expect(said(first)).toBe(1);
  await open();
  const back = await failing();
  expect(back.querySelector(".jira-description")?.textContent).toBe("The total is off.");
  expect(editing(back)?.disabled).toBe(true);
  expect(said(back)).toBe(1);
});

test("a page that stays drawn as the site changes shows, keeps and edits nothing of the one before", async () => {
  const other = { ...structuredClone(connection), last: null };
  if (other.connected === null) throw new Error("connected");
  other.connected.site = "other.atlassian.net";
  for (const disconnects of [true, false]) {
    const { jira, open } = reading();
    const page = await open();
    expect(commentsIn(page.container)).toEqual(["first", "second"]);
    const hold = () => [page.run.hold(issuesService.read), page.run.hold(issuesService.comments)];
    if (disconnects) {
      await act(async () =>
        page.run.set(issuesService.connection, { connected: null, last: null }),
      );
      expect(page.container.textContent).toBe("Opening WEB-214…");
    }
    jira.description = doc("The other site's.");
    jira.comments = ["theirs"];
    const release = hold();
    await act(async () => page.run.set(issuesService.connection, other));
    expect(page.container.querySelector(".jira-page-body")?.textContent).toBe("Opening WEB-214…");
    // Nor is it kept as the other site's, for the next window there.
    const next = await open("WEB-214", true, other);
    expect(next.container.querySelector(".jira-page-body")?.textContent).toBe("Opening WEB-214…");
    await act(async () => release.forEach((each) => void each()));
    expect(page.container.querySelector(".jira-description")?.textContent).toBe(
      "The other site's.",
    );
    expect(commentsIn(page.container)).toEqual(["theirs"]);
    other.connected = structuredClone(other.connected);
  }
});

test("an issue gone back to at once, changed meanwhile, is asked for once", async () => {
  const { jira, listed, open } = reading();
  const page = await open();
  await page.show(null);
  jira.updated = listed.updated + 1;
  await page.sees(listed.updated + 1);
  const release = [page.run.hold(issuesService.read), page.run.hold(issuesService.comments)];
  const back = <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />;
  await page.show(back);
  // Seen changed again while it loads, and answered as changed: nothing more to ask.
  jira.updated = listed.updated + 2;
  await page.sees(listed.updated + 2);
  await act(async () => release.forEach((each) => void each()));
  expect(page.asked()).toEqual({ issue: 2, comments: 2 });
  // Nor when that one read fails.
  await page.show(null);
  await page.sees(listed.updated + 3);
  page.run.fail(issuesService.read, new JiraUnreachable({ cause: "down" }));
  await page.show(back);
  expect(page.asked()).toEqual({ issue: 3, comments: 3 });
});

test("a reread that fails isn't tried again until the list sees another change", async () => {
  const { listed, open } = reading();
  const page = await open();
  // Nor is one Jira still answers as older than the list saw it.
  await page.sees(listed.updated + 1);
  expect(page.asked()).toEqual({ issue: 2, comments: 2 });
  const down = new JiraUnreachable({ cause: "down" });
  page.run.fail(issuesService.read, down);
  page.run.fail(issuesService.comments, down);
  await page.sees(listed.updated + 2);
  expect(page.asked()).toEqual({ issue: 3, comments: 3 });
  await page.sees(listed.updated + 3);
  expect(page.asked()).toEqual({ issue: 4, comments: 4 });
});

test("earlier comments asked for over a kept copy show none twice", async () => {
  const { jira, open } = reading();
  jira.earlier = 1;
  await open();
  const back = await open("WEB-214");
  await act(async () => press(back.container.querySelector(".jira-more")));
  expect(commentsIn(back.container)).toEqual(["zeroth", "first", "second"]);
});
