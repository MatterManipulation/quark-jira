// @vitest-environment jsdom
import { testClient, testFailure, testFrame, testWindowPort } from "@matter/testing";
import type { WindowActions, WindowDock } from "@matter/ui";
import { act, type ComponentProps, type ReactNode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { adfOf } from "../src/adf/adf.ts";
import { requests } from "../src/jira/api.ts";
import { issueOf, pageOf } from "../src/jira/wire.ts";
import type { Issue } from "../src/model.ts";
import { type ChangeLine, issuesService } from "../src/service.ts";
import { FoundCard } from "../ui/held/FoundCard.tsx";
import { IssueHeld } from "../ui/held/IssueHeld.tsx";
import ui from "../ui/index.tsx";
import { List } from "../ui/list/List.tsx";
import { Adf } from "../ui/page/Adf.tsx";
import { IssuePage } from "../ui/page/IssuePage.tsx";
import { CLOUD, EMAIL, FakeJira, FIELDS, ME, SITE, siteAt, TOKEN } from "./fake-jira.ts";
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
  const frame = testFrame({ hand: page.hand });
  const shown = run.window(<Suspense>{element}</Suspense>, {
    at: { view: "inbox", params: {} },
  }).element;
  await act(async () => root.render(page.hand ? frame.wrap(shown) : shown));
  mounted.push(() => {
    root.unmount();
    container.remove();
  });
  return { run, container, back: () => act(async () => void frame.back()) };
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
  const type = async (text: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("platform");
  expect(rowsUnder(container, "Found")).toEqual(["WEB-214", "WEB-221", "WEB-230", "WEB-231"]);
  await type("ops-99");
  expect(container.textContent).toContain("Enter opens OPS-99.");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(opened).toEqual(["OPS-99"]);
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
  // At the desk Save asks nothing first.
  expect(run.callsOf(issuesService.setDescription)).toEqual([
    { key: "WEB-214", markdown: "Coupons round twice." },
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
