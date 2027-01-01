// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { adfOf } from "../src/adf/adf.ts";
import { requests } from "../src/jira/api.ts";
import { issueOf, pageOf } from "../src/jira/wire.ts";
import type { Issue } from "../src/model.ts";
import { type ChangeLine, issuesService } from "../src/service.ts";
import { FoundCard } from "../ui/held/FoundCard.tsx";
import { IssueHeld } from "../ui/held/IssueHeld.tsx";
import { List } from "../ui/list/List.tsx";
import { Adf } from "../ui/page/Adf.tsx";
import { Comments } from "../ui/page/Comments.tsx";
import { CLOUD, EMAIL, FakeJira, FIELDS, ME, SITE, siteAt, TOKEN } from "./fake-jira.ts";
import EVERY_NODE from "./fixtures/every-node.json" with { type: "json" };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;

/** The fake site's issues as the list holds them: read through the quark's own decoding. */
const issuesNow = (): Issue[] => {
  const site = new FakeJira(siteAt(NOW), NOW);
  const ask = requests.search({
    jql: "(assignee = currentUser()",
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
  answers: (run: ReturnType<typeof testWindowPort>) => void = () => {},
) => {
  // The project's types, as the site answers them; every act is done.
  const run = testWindowPort();
  run.on(issuesService.types, () => ["Bug", "Task"]);
  answers(run);
  run.set(issuesService.connection, connection);
  run.set(issuesService.issues, issuesNow());
  run.set(issuesService.activity, asked);
  run.set(issuesService.kept, { seen: {}, snoozed: {}, pulled: {}, since: NOW - 24 * HOUR });
  run.set(issuesService.loaded, true);
  run.set(issuesService.failure, null);
  run.set(issuesService.change, change);
  run.set(issuesService.made, { project: "WEB", type: "Task" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(run.window(<Suspense>{element}</Suspense>).element));
  mounted.push(() => {
    root.unmount();
    container.remove();
  });
  return { run, container };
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
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Search issues"]');
  if (field === null) throw new Error("A search field");
  const type = async (text: string) => act(async () => typeInto(field, text));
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
    <Comments issueKey="WEB-214" drawing={drawing} updated={undefined} foot={foot} />,
    null,
    (run) => run.on(issuesService.comments, () => ({ comments, earlier: 0 })),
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
      result={{ issues }}
      caller={{ kind: "outside" } as never}
      callTool={async (name, input) => {
        called.push({ name, input });
        return { content: [] };
      }}
      client={testClient()}
    />,
  );
  expect(container.querySelectorAll("button.jira-found-row")).toHaveLength(8);
  expect(container.querySelector(".jira-found-more")?.textContent).toBe("and 3 more");
  expect(container.querySelector(".jira-found-parent")?.textContent).toBe(
    "WEB-200 Checkout redesign",
  );
  await act(async () => press(container.querySelector("button.jira-found-row")));
  expect(called).toEqual([{ name: "open_issue", input: { key: "WEB-1" } }]);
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
