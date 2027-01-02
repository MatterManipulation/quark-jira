// @vitest-environment jsdom
import { testClient, testFailure, testFrame, testWindowPort } from "@matter/testing";
import type { WindowActions, WindowDock } from "@matter/ui";
import { act, type ComponentProps, type ReactNode, Suspense } from "react";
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
import ui from "../ui/index.tsx";
import { List } from "../ui/list/List.tsx";
import { Adf } from "../ui/page/Adf.tsx";
import { Comments } from "../ui/page/Comments.tsx";
import { IssuePage } from "../ui/page/IssuePage.tsx";
import { CLOUD, doc, EMAIL, FakeJira, FIELDS, ME, SITE, siteAt, TOKEN } from "./fake-jira.ts";
import EVERY_NODE from "./fixtures/every-node.json" with { type: "json" };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Drawn on a phone's page while `hand`, until the test ends. */
const page = { hand: false };
// In the hand, a page's bar and what its "…" holds, as Matter's frame draws them.
vi.mock("@matter/ui", async (importActual) => {
  const actual = await importActual<typeof import("@matter/ui")>();
  return {
    ...actual,
    WindowDock: ({ label, children, lead }: ComponentProps<typeof WindowDock>) => (
      <section aria-label={`Bar ${label}`}>
        {children}
        {lead && (
          <button type="button" onClick={lead.onSelect}>
            {lead.label}
          </button>
        )}
      </section>
    ),
    WindowActions: ({ more = [] }: ComponentProps<typeof WindowActions>) => (
      <section aria-label="More">
        {more.flat().map((each) => (
          <button
            key={each.label}
            type="button"
            onClick={each.kind === "submenu" ? undefined : each.onSelect}
          >
            {each.label}
          </button>
        ))}
      </section>
    ),
  };
});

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
  page.hand = false;
});

/** What the window asked of the quark, its reads apart: the acts. */
const acted = (calls: readonly { service: string; member: string; input: unknown }[]) =>
  calls.filter((call) => !["types", "read", "comments"].includes(call.member));

/** What Jira answers a read of an issue: a failure, or with these over the
 * list's own. A test changes them as it goes. */
interface Reading {
  fails: boolean;
  commentsFail?: boolean;
  title?: string;
  description?: string;
}
const documentOf = (text: string) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const refuses = () => {
  throw testFailure({ code: "JIRA_AWAY", message: "Jira didn't answer." });
};

/** Draws `element` on a port holding the list's states. */
const draw = async (
  element: ReactNode,
  change: ChangeLine = null,
  reading: Reading = { fails: false },
  // Its own, so nothing another test read is kept for it.
  connectedAs = structuredClone(connection),
  prepare: (run: ReturnType<typeof testWindowPort>) => void = () => {},
) => {
  // The project's types, as the site answers them; every act is done.
  const run = testWindowPort();
  run.on(issuesService.types, () => ["Bug", "Task"]);
  run.on(issuesService.read, ({ key }) => {
    if (reading.fails) refuses();
    // One beyond the list is read as any of the list's.
    const issue = (issuesNow().find((each) => each.key === key) ?? issuesNow()[0]) as Issue;
    return {
      issue: { ...issue, key, title: reading.title ?? issue.title },
      url: `https://acme.atlassian.net/browse/${key}`,
      description: reading.description === undefined ? null : documentOf(reading.description),
      children: [],
      more: [],
      images: [],
      links: [],
    };
  });
  run.on(issuesService.comments, () => {
    if (reading.commentsFail) refuses();
    return { comments: [], earlier: 0 };
  });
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
  const frame = testFrame({ hand: page.hand });
  const show = (shown: ReactNode) =>
    act(async () => {
      const { element } = run.window(<Suspense>{shown}</Suspense>, {
        at: { view: "inbox", params: {} },
      });
      root.render(page.hand ? frame.wrap(element) : element);
    });
  await show(element);
  mounted.push(() => {
    root.unmount();
    container.remove();
  });
  return {
    run,
    container,
    show,
    back: () => act(async () => void frame.back()),
    widen: () => act(async () => frame.setCompact(false)),
  };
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
      account=""
      hand={false}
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

const commentField = (container: HTMLElement) => {
  const field = container.querySelector<HTMLTextAreaElement>(
    'section[aria-label="Bar Comment"] textarea',
  );
  if (field === null) throw new Error("A field for a comment");
  return field;
};
const write = (field: HTMLTextAreaElement, words: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      words,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** The whole window in the hand, at its list; `pick` opens an issue from it. */
const drawWindow = async (reading?: Reading) => {
  page.hand = true;
  if (!ui.View) throw new Error("Jira draws no window");
  const drawn = await draw(<ui.View client={testClient()} />, null, reading);
  const pick = (key: string) =>
    act(async () =>
      press(
        [...drawn.container.querySelectorAll("button.jira-line-row")].find((row) =>
          row.textContent?.includes(key),
        ),
      ),
    );
  return { ...drawn, pick };
};

const named = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll("button")].find((each) => each.textContent === name);

test("in the hand a row says the issue, why it needs you and its state, and a press opens it", async () => {
  page.hand = true;
  const opened: string[] = [];
  const watched: boolean[] = [];
  const { container } = await draw(
    <List
      current={undefined}
      watching={false}
      open={(key) => opened.push(key)}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={(on) => watched.push(on)}
    />,
  );
  const [first] = container.querySelectorAll("button.jira-line-row");
  expect([...(first?.children ?? [])].map((each) => each.textContent)).toEqual([
    "Payment page shows the wrong total after a coupon",
    expect.any(String),
    "WEB-214 · Sam Carter commented",
    "In Review",
  ]);
  await act(async () => press(first));
  expect(opened).toEqual(["WEB-214"]);
  // The filter and the site are the page's "…", the search and New issue its bar's.
  await act(async () => press(named(container, "Watching")));
  expect(watched).toEqual([true]);
  expect(container.querySelector(".jira-sidebar-head, .jira-sidebar-foot, .jira-new")).toBeNull();
  await act(async () => press(named(container, "New issue")));
  expect(document.querySelector('[role="dialog"] input')?.getAttribute("aria-label")).toBe("Title");
});

test("in the hand an issue is moved by its state's button and answered from the bar", async () => {
  page.hand = true;
  const { run, container } = await draw(
    <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
    { _tag: "refused", line: "Couldn't move WEB-214", message: "Resolution is required." },
  );
  await act(async () => press(container.querySelector('[aria-label="Status: In Review"]')));
  await act(async () =>
    press(
      [...document.querySelectorAll('[role="menuitem"]')].find((each) =>
        each.textContent?.startsWith("Done"),
      ),
    ),
  );
  const field = commentField(container);
  expect(field.placeholder).toBe("Add a comment");
  expect(named(container, "Send")).toBeUndefined();
  await write(field, "Fixed in the branch.");
  await act(async () => press(named(container, "Send")));
  expect(acted(run.calls)).toEqual([
    { service: "issues", member: "move", input: { keys: ["WEB-214"], to: "Done" } },
    {
      service: "issues",
      member: "sendComment",
      input: { key: "WEB-214", markdown: "Fixed in the branch.", breaks: true },
    },
  ]);
  // The list is another page: what Jira refused shows here too.
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't move WEB-214");
  // What its row offers by a hold, and its description.
  expect(named(container, "Add a description")).toBeTruthy();
  expect(named(container, "Unassign")).toBeTruthy();
});

test("in the hand an issue that couldn't be read says why, and its bar tries again", async () => {
  page.hand = true;
  const reading = { fails: true };
  const { container } = await draw(
    <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
    null,
    reading,
  );
  expect(container.textContent).toContain("Jira didn't answer.");
  reading.fails = false;
  await act(async () => press(named(container, "Try again")));
  expect(container.querySelector("h1")?.textContent).toBe(
    "Payment page shows the wrong total after a coupon",
  );
});

test("a comment typed on one issue is there again after another was opened, until it is sent", async () => {
  const { container, back, pick } = await drawWindow();
  await pick("WEB-214");
  await write(commentField(container), "Is it the rounding?");
  await back();
  await pick("WEB-221");
  expect(commentField(container).value).toBe("");
  await back();
  await pick("WEB-214");
  expect(commentField(container).value).toBe("Is it the rounding?");
  await act(async () => press(named(container, "Send")));
  await back();
  await pick("WEB-221");
  await back();
  await pick("WEB-214");
  expect(commentField(container).value).toBe("");
});

test("while a description is being written, nothing offers to start it again", async () => {
  const { container, pick } = await drawWindow();
  await pick("WEB-214");
  await act(async () => press(named(container, "Add a description")));
  const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]');
  if (field === null) throw new Error("A field for the description");
  await write(field, "Coupons round twice.");
  expect(named(container, "Add a description")).toBeUndefined();
  expect(field.value).toBe("Coupons round twice.");
  await act(async () => press(named(container, "Cancel")));
  expect(named(container, "Add a description")).toBeTruthy();
});

test("only an issue that was read counts as looked at once it is left", async () => {
  const reading = { fails: true };
  const { run, container, back, pick } = await drawWindow(reading);
  await pick("WEB-214");
  expect(container.textContent).toContain("Jira didn't answer.");
  await back();
  expect(run.callsOf(issuesService.look)).toEqual([]);
  await pick("WEB-214");
  reading.fails = false;
  await act(async () => press(named(container, "Try again")));
  expect(run.callsOf(issuesService.look)).toEqual([]);
  await back();
  expect(run.callsOf(issuesService.look)).toEqual([{ key: "WEB-214" }]);
});

test("an issue behind the list is read again only once it is back in sight", async () => {
  const { run, back, pick } = await drawWindow();
  const reads = () =>
    run.callsOf(issuesService.read).length + run.callsOf(issuesService.comments).length;
  await pick("WEB-214");
  await back();
  const before = reads();
  await act(async () =>
    run.set(
      issuesService.issues,
      issuesNow().map((each) =>
        each.key === "WEB-214" ? { ...each, updated: each.updated + HOUR } : each,
      ),
    ),
  );
  expect(reads()).toBe(before);
  await pick("WEB-214");
  expect(reads()).toBe(before + 2);
});

test("a description being written is there again after another issue was opened, until Save or Cancel", async () => {
  const { run, container, back, pick } = await drawWindow();
  const editor = () =>
    container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]');
  const write214 = async (words: string) => {
    await act(async () => press(named(container, "Add a description")));
    await write(editor() as HTMLTextAreaElement, words);
  };
  const awayAndBack = async () => {
    await back();
    await pick("WEB-221");
    expect(editor()).toBeNull();
    await back();
    await pick("WEB-214");
  };
  await pick("WEB-214");
  await write214("Coupons round twice.");
  await awayAndBack();
  expect(editor()?.value).toBe("Coupons round twice.");
  // Coming back to it raises no keyboard.
  expect(document.activeElement).not.toBe(editor());
  await act(async () => press(named(container, "Cancel")));
  await awayAndBack();
  expect(editor()).toBeNull();
  await write214("Once a line.");
  await awayAndBack();
  await act(async () => press(named(container, "Save")));
  expect(run.callsOf(issuesService.setDescription)).toEqual([
    { key: "WEB-214", markdown: "Once a line.", over: "" },
  ]);
  await awayAndBack();
  expect(editor()).toBeNull();
});

const editor = (container: HTMLElement) => {
  const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]');
  if (field === null) throw new Error("A field for the description");
  return field;
};
const titleField = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[aria-label="Title"]');
const heading = (container: HTMLElement) => container.querySelector("h1")?.textContent;
/** Presses the title and writes `words` in its field. */
const writeTitle = async (container: HTMLElement, words: string) => {
  await act(async () => press(container.querySelector("h1 button")));
  await act(async () => {
    const field = titleField(container);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, words);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const strike = (field: HTMLElement | null, key: string) =>
  act(async () => {
    field?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
/** WEB-214 changed in Jira, as the list sees it. */
const movedOn = () =>
  issuesNow().map((each) =>
    each.key === "WEB-214" ? { ...each, updated: each.updated + HOUR } : each,
  );

test("what one account was writing isn't there for another on the same site", async () => {
  const { run, container, pick } = await drawWindow();
  await pick("WEB-214");
  await write(commentField(container), "Is it the rounding?");
  const other = { ...connection.connected, me: { accountId: "sam", name: "Sam" } };
  await act(async () => run.set(issuesService.connection, { ...connection, connected: other }));
  expect(commentField(container).value).toBe("");
  await act(async () => run.set(issuesService.connection, connection));
  expect(commentField(container).value).toBe("Is it the rounding?");
  await write(commentField(container), "");
});

const CHANGED = "The description changed in Jira since you began.";
/** Jira's side of a save: refused where the person began from other words than `reading`'s. */
const keepsNewer =
  (reading: Reading) =>
  ({ over }: { over?: string }) => {
    if (over !== undefined && over !== reading.description)
      throw testFailure({ code: "DESCRIPTION_CHANGED", message: CHANGED });
  };
test("in the hand Save goes with what the person began from; Jira's changed, it says so and the next Save replaces it", async () => {
  const reading: Reading = { fails: false, description: "Before." };
  const { run, container, pick } = await drawWindow(reading);
  run.on(issuesService.setDescription, keepsNewer(reading));
  await pick("WEB-214");
  await act(async () => press(named(container, "Edit description")));
  await write(editor(container), "Mine.");
  reading.description = "Theirs.";
  await act(async () => press(named(container, "Save")));
  expect(editor(container).value).toBe("Mine.");
  expect(container.textContent).toContain(CHANGED);
  await act(async () => press(named(container, "Save")));
  expect(container.querySelector('textarea[aria-label="Description"]')).toBeNull();
  expect(run.callsOf(issuesService.setDescription)).toEqual([
    { key: "WEB-214", markdown: "Mine.", over: "Before." },
    { key: "WEB-214", markdown: "Mine." },
  ]);
});

test("at the desk a description draft come back to says Jira's changed before Save replaces it", async () => {
  const reading: Reading = { fails: false, description: "Before." };
  const page = (key: string) => (
    <IssuePage issueKey={key} open={() => {}} client={testClient()} head />
  );
  const { run, container, show } = await draw(page("WEB-214"), null, reading);
  run.on(issuesService.setDescription, keepsNewer(reading));
  await act(async () => press(container.querySelector('[aria-label="Edit description"]')));
  await write(editor(container), "Mine.");
  await show(page("WEB-221"));
  reading.description = "Theirs.";
  await show(page("WEB-214"));
  expect(editor(container).value).toBe("Mine.");
  await act(async () => press(named(container, "Save")));
  expect(editor(container).value).toBe("Mine.");
  expect(container.textContent).toContain(CHANGED);
  await act(async () => press(named(container, "Save")));
  expect(container.querySelector('textarea[aria-label="Description"]')).toBeNull();
  expect(run.callsOf(issuesService.setDescription)).toEqual([
    { key: "WEB-214", markdown: "Mine.", over: "Before." },
    { key: "WEB-214", markdown: "Mine." },
  ]);
});

test("the yes to replace a changed description goes with its warning: coming back to the draft, Save asks again", async () => {
  const reading: Reading = { fails: false, description: "Before." };
  const { run, container, back, pick } = await drawWindow(reading);
  run.on(issuesService.setDescription, keepsNewer(reading));
  await pick("WEB-214");
  await act(async () => press(named(container, "Edit description")));
  await write(editor(container), "Mine.");
  reading.description = "Theirs.";
  await act(async () => press(named(container, "Save")));
  expect(container.textContent).toContain(CHANGED);
  await back();
  await pick("WEB-221");
  await back();
  await pick("WEB-214");
  expect(editor(container).value).toBe("Mine.");
  expect(container.textContent).not.toContain(CHANGED);
  await act(async () => press(named(container, "Save")));
  expect(container.textContent).toContain(CHANGED);
  expect(run.callsOf(issuesService.setDescription)).toEqual([
    { key: "WEB-214", markdown: "Mine.", over: "Before." },
    { key: "WEB-214", markdown: "Mine.", over: "Before." },
  ]);
  await act(async () => press(named(container, "Cancel")));
});

test("an issue opened large from a conversation on a phone keeps the person's words as its window does", async () => {
  page.hand = true;
  const reading: Reading = { fails: false, description: "Before." };
  const { run, container } = await draw(
    <IssueHeld id="WEB-214" place="pane" framed open={() => {}} client={testClient()} />,
    null,
    reading,
  );
  run.on(issuesService.setDescription, keepsNewer(reading));
  await act(async () => press(container.querySelector('[aria-label="Edit description"]')));
  await write(editor(container), "Mine.");
  reading.description = "Theirs.";
  await act(async () => press(named(container, "Save")));
  expect(container.textContent).toContain(CHANGED);
  await act(async () => press(named(container, "Cancel")));
  const field = container.querySelector<HTMLTextAreaElement>("textarea.jira-composer-field");
  // Its Enter is a new line there: Send, once there is something to send, sends it.
  expect(named(container, "Send")).toBeUndefined();
  await write(field as HTMLTextAreaElement, "One\ntwo");
  await strike(field, "Enter");
  expect(run.callsOf(issuesService.sendComment)).toEqual([]);
  await act(async () => press(named(container, "Send")));
  expect(run.callsOf(issuesService.sendComment)).toEqual([
    { key: "WEB-214", markdown: "One\ntwo", breaks: true },
  ]);
});

test("a description being saved takes no more writing, and nothing puts it away meanwhile", async () => {
  const { run, container } = await draw(
    <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
  );
  let answer = () => {};
  run.on(
    issuesService.setDescription,
    () =>
      new Promise<void>((done) => {
        answer = done;
      }),
  );
  await act(async () => press(named(container, "Add a description")));
  await write(editor(container), "Coupons round twice.");
  await act(async () => press(named(container, "Save")));
  expect(editor(container).readOnly).toBe(true);
  await act(async () => press(named(container, "Cancel")));
  await strike(editor(container), "Escape");
  expect(editor(container).value).toBe("Coupons round twice.");
  await act(async () => answer());
  expect(container.querySelector('textarea[aria-label="Description"]')).toBeNull();
  expect(run.callsOf(issuesService.setDescription)).toEqual([
    { key: "WEB-214", markdown: "Coupons round twice.", over: "" },
  ]);
});

test("an issue beyond the list shows what was just saved: its description and its title", async () => {
  const reading: Reading = { fails: false, title: "Tax", description: "Before." };
  const { run, container } = await draw(
    <IssuePage issueKey="OPS-7" open={() => {}} client={testClient()} head />,
    null,
    reading,
  );
  run.on(issuesService.setDescription, ({ markdown }) => {
    reading.description = markdown;
  });
  run.on(issuesService.retitle, ({ title }) => {
    reading.title = title;
  });
  await act(async () => press(container.querySelector('[aria-label="Edit description"]')));
  await write(editor(container), "After.");
  await act(async () => press(named(container, "Save")));
  expect(container.querySelector(".jira-description")?.textContent).toBe("After.");
  await writeTitle(container, "Tax rate");
  await strike(titleField(container), "Enter");
  expect(heading(container)).toBe("Tax rate");
});

test("a title Jira didn't take stays written, saying why, until it does", async () => {
  const { run, container } = await draw(
    <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
  );
  run.on(issuesService.retitle, refuses);
  await writeTitle(container, "Coupon total");
  // At the desk leaving the field saves.
  await act(async () => titleField(container)?.blur());
  expect(titleField(container)?.value).toBe("Coupon total");
  expect(container.textContent).toContain("Jira didn't answer.");
  run.on(issuesService.retitle, () => undefined);
  await strike(titleField(container), "Enter");
  expect(titleField(container)).toBeNull();
  expect(run.callsOf(issuesService.retitle)).toEqual([
    { key: "WEB-214", title: "Coupon total" },
    { key: "WEB-214", title: "Coupon total" },
  ]);
});

test("in the hand a title being written has Cancel, which puts it back, and Save; the desk has neither", async () => {
  const { run, container, pick } = await drawWindow();
  await pick("WEB-214");
  const before = heading(container);
  expect(named(container, "Save")).toBeUndefined();
  await writeTitle(container, "Coupon total");
  await act(async () => press(named(container, "Cancel")));
  expect(heading(container)).toBe(before);
  expect(run.callsOf(issuesService.retitle)).toEqual([]);
  await writeTitle(container, "Coupon total");
  await act(async () => press(named(container, "Save")));
  expect(run.callsOf(issuesService.retitle)).toEqual([{ key: "WEB-214", title: "Coupon total" }]);
  expect(titleField(container)).toBeNull();
  page.hand = false;
  const desk = await draw(
    <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
  );
  await writeTitle(desk.container, "Coupon total");
  expect(named(desk.container, "Save") ?? named(desk.container, "Cancel")).toBeUndefined();
});

test("in the hand Back sends no half-typed title; Done does, and an untouched one closes", async () => {
  const { run, container, back, pick } = await drawWindow();
  await pick("WEB-214");
  await writeTitle(container, "Coup");
  await act(async () => titleField(container)?.blur());
  await back();
  expect(run.callsOf(issuesService.retitle)).toEqual([]);
  // Another issue has its own title; this one's words wait, raising no keyboard.
  await pick("WEB-221");
  expect(titleField(container)).toBeNull();
  await back();
  await pick("WEB-214");
  expect(titleField(container)?.value).toBe("Coup");
  expect(document.activeElement).not.toBe(titleField(container));
  await strike(titleField(container), "Enter");
  expect(run.callsOf(issuesService.retitle)).toEqual([{ key: "WEB-214", title: "Coup" }]);
  expect(titleField(container)).toBeNull();
  await act(async () => press(container.querySelector("h1 button")));
  await act(async () => titleField(container)?.blur());
  expect(titleField(container)).toBeNull();
});

test.each([
  ["the issue", { fails: true }],
  ["its comments", { commentsFail: true }],
])("in the hand an issue left while %s couldn't be read isn't looked at", async (_, failing) => {
  const reading: Reading = { fails: false };
  const { run, back, pick } = await drawWindow(reading);
  await pick("WEB-214");
  Object.assign(reading, failing);
  await act(async () => run.set(issuesService.issues, movedOn()));
  await back();
  expect(run.callsOf(issuesService.look)).toEqual([]);
});

test("in the hand an issue left while its comments are being read again isn't looked at", async () => {
  const { run, back, pick } = await drawWindow();
  await pick("WEB-214");
  run.on(issuesService.comments, () => new Promise<never>(() => {}));
  await act(async () => run.set(issuesService.issues, movedOn()));
  await back();
  expect(run.callsOf(issuesService.look)).toEqual([]);
});

test("a comment's new lines are asked for as line breaks in the hand alone", async () => {
  const { run, container } = await draw(
    <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
  );
  const field = container.querySelector<HTMLTextAreaElement>("textarea.jira-composer-field");
  await write(field as HTMLTextAreaElement, "One\ntwo");
  expect(named(container, "Send")).toBeUndefined();
  await strike(field, "Enter");
  expect(run.callsOf(issuesService.sendComment)).toEqual([
    { key: "WEB-214", markdown: "One\ntwo" },
  ]);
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
      undefined,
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

test("in the hand an issue's title and state are there at once with what its row offers, its description once it is read", async () => {
  page.hand = true;
  const { jira, open } = reading();
  const first = await open("WEB-214", true);
  expect(heading(first.container)).toBe("Payment page shows the wrong total after a coupon");
  expect(first.container.querySelector('[aria-label="Status: In Review"]')).not.toBeNull();
  expect(named(first.container, "Unassign")).toBeTruthy();
  expect(first.container.textContent).toContain("Opening WEB-214…");
  expect(named(first.container, "Edit description")).toBeUndefined();
  await first.release();
  expect(commentsIn(first.container)).toEqual(["first", "second"]);
  expect(named(first.container, "Edit description")).toBeTruthy();
  expect(first.asked()).toEqual({ issue: 1, comments: 1 });
  // Gone back to, it shows as it was left, edited only once it is read again.
  jira.comments.push("third");
  const back = await open("WEB-214", true);
  expect(commentsIn(back.container)).toEqual(["first", "second"]);
  expect(named(back.container, "Edit description")).toBeUndefined();
  await back.release();
  expect(commentsIn(back.container)).toEqual(["first", "second", "third"]);
  expect(named(back.container, "Edit description")).toBeTruthy();
});

test("in the hand an issue gone back to that couldn't be read again says so once over its kept copy, and tries again", async () => {
  page.hand = true;
  const connectedAs = structuredClone(connection);
  const jira: Reading = { fails: false, description: "Before." };
  const open = () =>
    draw(
      <IssuePage issueKey="WEB-214" open={() => {}} client={testClient()} head />,
      null,
      jira,
      connectedAs,
    );
  await open();
  Object.assign(jira, { fails: true, commentsFail: true });
  const { container } = await open();
  const described = () => container.querySelector(".jira-description")?.textContent;
  expect(described()).toBe("Before.");
  expect((container.textContent ?? "").split("Jira didn't answer.")).toHaveLength(2);
  Object.assign(jira, { fails: false, commentsFail: false, description: "After." });
  await act(async () => press(named(container, "Try again")));
  expect(described()).toBe("After.");
  expect(container.textContent).not.toContain("Jira didn't answer.");
});

test("what is saved on an issue of the list is read again once, as the list sees it", async () => {
  page.hand = true;
  const { jira, listed, open } = reading();
  const drawn = await open();
  drawn.run.on(issuesService.retitle, () => {
    jira.updated = listed.updated + 1;
    drawn.run.set(
      issuesService.issues,
      issuesNow().map((each) =>
        each.key === "WEB-214"
          ? { ...each, title: "Coupon total", updated: each.updated + 1 }
          : each,
      ),
    );
  });
  await writeTitle(drawn.container, "Coupon total");
  await strike(titleField(drawn.container), "Enter");
  expect(heading(drawn.container)).toBe("Coupon total");
  expect(drawn.asked()).toEqual({ issue: 2, comments: 2 });
});

test("in the hand the list says what Jira has more of, and a phone turned wide keeps what was searched", async () => {
  page.hand = true;
  const drawn = await draw(
    <List
      current={undefined}
      watching={false}
      open={() => {}}
      openSite={() => {}}
      disconnect={() => {}}
      showWatching={() => {}}
    />,
  );
  const cut = () => drawn.container.querySelector(".jira-cut")?.textContent;
  expect(cut()).toBeUndefined();
  await act(async () => drawn.run.set(issuesService.cut, { yours: true, watching: false }));
  expect(cut()).toBe("Only those changed last. Jira has more.");
  await searchOf(drawn.container).type("no such words");
  expect(drawn.container.querySelector(".jira-none")?.textContent).toBe(
    "None of those changed last has those words.",
  );
  await drawn.widen();
  expect(searchOf(drawn.container).field.value).toBe("no such words");
});
