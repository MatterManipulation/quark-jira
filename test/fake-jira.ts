// A Jira site in memory, answering the requests Jira's quark makes in the
// shapes Jira Cloud's REST API v3 documents (its OpenAPI examples): the
// tests stand it in for Atlassian (`fakeHttp`), and `stand-in.ts` serves it
// on this computer for looking at the window. It counts what it was asked.
import type * as Effect from "effect/Effect";
import type { HttpAnswer, HttpRequest } from "../src/jira/http.ts";

export const CLOUD = "cloud-1";
export const SITE = "acme.atlassian.net";
export const EMAIL = "mia@example.com";
export const TOKEN = "token-1";
export const ME = { accountId: "5b10a2844c20165700ede21g", displayName: "Mia Krystof" };
export const SAM = { accountId: "5b10ac8d82e05b22cc7d4ef5", displayName: "Sam Carter" };
export const LEO = { accountId: "5b109f2e9729b51b54dc274d", displayName: "Leo Park" };
export const PEOPLE = [ME, SAM, LEO];

export const FIELDS = {
  sprint: "customfield_10020",
  team: "customfield_10001",
  rank: "customfield_10019",
};

/** The statuses of the site's one workflow, by name: its category's key and id. */
export const STATUSES: Readonly<Record<string, { key: string; id: number; colorName: string }>> = {
  "To Do": { key: "new", id: 2, colorName: "blue-gray" },
  "In Progress": { key: "indeterminate", id: 4, colorName: "yellow" },
  "In Review": { key: "indeterminate", id: 4, colorName: "yellow" },
  Done: { key: "done", id: 3, colorName: "green" },
};
/** The workflow's moves: each status's ways on, by the move's name. */
export const WORKFLOW: Readonly<Record<string, readonly { name: string; to: string }[]>> = {
  "To Do": [
    { name: "Start", to: "In Progress" },
    { name: "Done", to: "Done" },
  ],
  "In Progress": [
    { name: "Review", to: "In Review" },
    { name: "Done", to: "Done" },
    { name: "Stop", to: "To Do" },
  ],
  "In Review": [
    { name: "Done", to: "Done" },
    { name: "Back to work", to: "In Progress" },
  ],
  Done: [{ name: "Reopen", to: "To Do" }],
};

export interface FakeComment {
  id: string;
  author: string;
  created: number;
  body: unknown;
}
export interface FakeIssue {
  key: string;
  summary: string;
  status: string;
  type: string;
  priority?: string;
  parent?: string;
  assignee: string | null;
  reporter: string;
  created: number;
  updated: number;
  statusChanged: number;
  sprint?: { id: number; name: string; state: "active" | "closed" | "future" };
  team?: { id: string; name: string };
  rank: string;
  description?: unknown;
  comments: FakeComment[];
  history: { author: string; created: number; items: { field: string; to: string | null }[] }[];
  watchers: string[];
  labels?: string[];
  /** Jira refuses every move of it, in these words. */
  refuseMoves?: string;
  /** Reading several at once fails for it, in these words. */
  failsInBulk?: string;
}

const iso = (at: number) => new Date(at).toISOString().replace("Z", "+0000");
const user = (accountId: string | null) => {
  const person = PEOPLE.find((each) => each.accountId === accountId);
  return person === undefined
    ? null
    : {
        accountId: person.accountId,
        accountType: "atlassian",
        active: true,
        displayName: person.displayName,
        self: `https://${SITE}/rest/api/3/user?accountId=${person.accountId}`,
      };
};
const status = (name: string) => {
  const category = STATUSES[name] ?? { key: "new", id: 2, colorName: "blue-gray" };
  return {
    name,
    id: name,
    statusCategory: { id: category.id, key: category.key, colorName: category.colorName },
  };
};

export interface Asked {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

export const json = (status: number, value: unknown): HttpAnswer => ({
  status,
  headers: { "content-type": "application/json" },
  // The fake writes what Jira would send.
  body: new TextEncoder().encode(JSON.stringify(value)),
});
const none = (status: number): HttpAnswer => ({ status, headers: {}, body: new Uint8Array() });
const refused = (status: number, words: string) =>
  json(status, { errorMessages: [words], errors: {} });
/** Too many requests in a second, and the seconds to wait. */
export const limited = (seconds: number): HttpAnswer => ({
  status: 429,
  headers: { "retry-after": String(seconds), "ratelimit-reason": "jira-burst-based" },
  body: new Uint8Array(),
});

/** A tiny PNG, which the site serves as every image attachment. */
export const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export class FakeJira {
  issues: FakeIssue[];
  asked: Asked[] = [];
  /** Answers the next requests with this status, once each. */
  failNext: number[] = [];
  /** The site's clock: a test moves it with its own. */
  time: number;
  /** What every image attachment holds. */
  png: Uint8Array = PNG;
  /** What happens while a request is on its way, before the site answers it. */
  before?: (request: HttpRequest) => Effect.Effect<void>;
  /** Answers a matching request in place of the fake's own route. */
  override?: (request: HttpRequest) => HttpAnswer | undefined;
  private ids = 20_000;

  constructor(issues: FakeIssue[], time: number) {
    this.issues = issues;
    this.time = time;
  }

  now() {
    return this.time;
  }

  /** Requests to Jira itself, the tenant's lookup apart. */
  get jiraRequests() {
    return this.asked.filter((each) => each.path.startsWith("/rest/"));
  }

  issue(key: string) {
    const found = this.issues.find((each) => each.key === key);
    if (found === undefined) throw new Error(`No fake issue ${key}`);
    return found;
  }

  /** The issue in Jira's JSON, with the fields asked for. */
  private bean(issue: FakeIssue, fields: readonly string[], expand: readonly string[]) {
    const all = fields.includes("*all");
    const want = (name: string) => all || fields.includes(name);
    const parent =
      issue.parent === undefined
        ? undefined
        : this.issues.find((each) => each.key === issue.parent);
    const out: Record<string, unknown> = {};
    const put = (name: string, value: unknown) => {
      if (want(name)) out[name] = value;
    };
    put("summary", issue.summary);
    put("status", status(issue.status));
    put("issuetype", { name: issue.type, subtask: issue.type === "Sub-task" });
    put("project", { key: issue.key.split("-")[0], name: "Web" });
    put("priority", issue.priority === undefined ? null : { name: issue.priority });
    if (parent !== undefined)
      put("parent", {
        key: parent.key,
        fields: { summary: parent.summary, status: status(parent.status) },
      });
    put("assignee", user(issue.assignee));
    put("reporter", user(issue.reporter));
    put("created", iso(issue.created));
    put("updated", iso(issue.updated));
    put("statuscategorychangedate", iso(issue.statusChanged));
    put("description", issue.description ?? null);
    put("labels", issue.labels ?? []);
    put(FIELDS.sprint, issue.sprint === undefined ? null : [{ ...issue.sprint, boardId: 1 }]);
    put(FIELDS.team, issue.team ?? null);
    put(FIELDS.rank, issue.rank);
    put("attachment", [
      { id: 10001, filename: "screen.png", mimeType: "image/png", size: this.png.byteLength },
      { id: 10002, filename: "debuglog.txt", mimeType: "text/plain", size: 2460 },
    ]);
    put("issuelinks", []);
    put("watches", {
      isWatching: issue.watchers.includes(ME.accountId),
      watchCount: issue.watchers.length,
    });
    put("comment", {
      comments: issue.comments.map((comment) => this.comment(comment)),
      maxResults: issue.comments.length,
      startAt: 0,
      total: issue.comments.length,
    });
    return {
      expand: "",
      id: issue.key.split("-")[1],
      key: issue.key,
      self: `https://${SITE}/rest/api/3/issue/${issue.key}`,
      fields: out,
      ...(expand.includes("transitions") ? { transitions: this.transitions(issue) } : {}),
      ...(expand.includes("names")
        ? {
            names: {
              labels: "Labels",
              issuetype: "Issue Type",
              reporter: "Reporter",
              created: "Created",
              updated: "Updated",
            },
          }
        : {}),
      ...(expand.includes("changelog")
        ? {
            changelog: {
              histories: issue.history
                .toSorted((a, b) => b.created - a.created)
                .map((each, at) => ({
                  id: String(at),
                  author: user(each.author),
                  created: iso(each.created),
                  items: each.items.map((item) => ({
                    field: item.field,
                    fieldtype: "jira",
                    to: item.to,
                  })),
                })),
            },
          }
        : {}),
    };
  }

  private comment(comment: FakeComment) {
    return {
      id: comment.id,
      author: user(comment.author),
      body: comment.body,
      created: iso(comment.created),
      updated: iso(comment.created),
      self: `https://${SITE}/rest/api/3/comment/${comment.id}`,
    };
  }

  private transitions(issue: FakeIssue) {
    return (WORKFLOW[issue.status] ?? []).map((move, at) => ({
      id: String(11 + at),
      name: move.name,
      to: status(move.to),
      hasScreen: false,
      isAvailable: true,
    }));
  }

  /** The issues a JQL query this quark sends finds; any other query finds
   * the issues whose summary holds its quoted words, or all of them. */
  private search(jql: string): FakeIssue[] {
    const keys = /^key in \(([^)]*)\)$/.exec(jql);
    if (keys) {
      const wanted = (keys[1] ?? "").split(",").map((each) => each.trim());
      return this.issues.filter((issue) => wanted.includes(issue.key));
    }
    const parent = /^parent = ([A-Z0-9_]+-\d+)/.exec(jql);
    if (parent)
      return this.issues
        .filter((issue) => issue.parent === parent[1])
        .toSorted((a, b) => (a.rank < b.rank ? -1 : 1));
    const yours = jql.startsWith("assignee = currentUser()");
    if (yours || jql.startsWith("(watcher = currentUser()")) {
      const day = 24 * 60 * 60 * 1000;
      const done = (issue: FakeIssue) => STATUSES[issue.status]?.key === "done";
      return this.issues
        .filter((issue) =>
          yours
            ? issue.assignee === ME.accountId &&
              (!done(issue) || this.now() - issue.statusChanged < day)
            : issue.assignee !== ME.accountId &&
              (issue.watchers.includes(ME.accountId) || issue.reporter === ME.accountId) &&
              !done(issue),
        )
        .toSorted((a, b) => b.updated - a.updated);
    }
    const words = /text ~ "([^"]*)"/.exec(jql);
    return words
      ? this.issues.filter((issue) =>
          issue.summary.toLowerCase().includes((words[1] ?? "").toLowerCase()),
        )
      : this.issues;
  }

  private touch(issue: FakeIssue) {
    issue.updated = Math.max(this.now(), issue.updated + 1);
  }

  /** Answers one request as Jira would. */
  answer(request: HttpRequest): HttpAnswer {
    const url = new URL(request.url);
    // The request's body is the quark's own JSON.
    const body = request.body === undefined ? undefined : JSON.parse(request.body);
    const prefix = `/ex/jira/${CLOUD}/rest/api/3`;
    const path = url.pathname.startsWith(prefix)
      ? `/rest/api/3${url.pathname.slice(prefix.length)}`
      : url.pathname;
    this.asked.push({
      method: request.method,
      path: `${path}${url.search}`,
      ...(body === undefined ? {} : { body }),
    });
    if (path === "/_edge/tenant_info") return json(200, { cloudId: CLOUD });
    if (!url.pathname.startsWith(prefix)) return none(404);
    const expected = `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}`;
    if (request.headers.authorization !== expected) return none(401);
    const failing = this.failNext.shift();
    if (failing !== undefined)
      return failing === 429 ? limited(1) : refused(failing, "Jira is down for maintenance.");
    const route = path.slice("/rest/api/3".length);
    const issueRoute = /^\/issue\/([A-Z0-9_]+-\d+)(\/[a-z]+)?$/.exec(route);
    if (request.method === "GET" && route === "/myself")
      return json(200, {
        ...user(ME.accountId),
        emailAddress: EMAIL,
        timeZone: "Australia/Sydney",
      });
    if (request.method === "GET" && route === "/field")
      return json(200, [
        {
          id: "summary",
          name: "Summary",
          custom: false,
          schema: { type: "string", system: "summary" },
        },
        {
          id: FIELDS.sprint,
          name: "Sprint",
          custom: true,
          schema: {
            type: "array",
            items: "json",
            custom: "com.pyxis.greenhopper.jira:gh-sprint",
            customId: 10020,
          },
        },
        {
          id: FIELDS.team,
          name: "Team",
          custom: true,
          schema: {
            type: "team",
            custom: "com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team",
            customId: 10001,
          },
        },
        {
          id: FIELDS.rank,
          name: "Rank",
          custom: true,
          schema: {
            type: "any",
            custom: "com.pyxis.greenhopper.jira:gh-lexo-rank",
            customId: 10019,
          },
        },
      ]);
    if (request.method === "POST" && route === "/search/jql") {
      const found = this.search(String(body.jql));
      const from = Number(body.nextPageToken ?? 0);
      const page = found.slice(from, from + Number(body.maxResults ?? 50));
      const expand = String(body.expand ?? "").split(",");
      const next = from + page.length < found.length ? String(from + page.length) : undefined;
      return json(200, {
        isLast: next === undefined,
        issues: page.map((issue) => this.bean(issue, body.fields ?? ["id"], expand)),
        ...(next === undefined ? {} : { nextPageToken: next }),
      });
    }
    if (request.method === "POST" && route === "/issue/bulkfetch") {
      const keys: readonly string[] = body.issueIdsOrKeys ?? [];
      if (keys.length === 0 || keys.length > 100 || !Array.isArray(body.expand ?? []))
        return refused(400, "The request isn't valid.");
      // By id, whatever the order asked; one that isn't there, or that the
      // person may not see, is left out of both lists.
      const id = (issue: FakeIssue) => Number(issue.key.split("-")[1]);
      const found = this.issues
        .filter((issue) => keys.includes(issue.key))
        .toSorted((a, b) => id(a) - id(b));
      return json(200, {
        expand: "schema,names",
        issues: found
          .filter((issue) => issue.failsInBulk === undefined)
          .map((issue) => this.bean(issue, body.fields ?? ["*navigable"], body.expand ?? [])),
        issueErrors: found
          .filter((issue) => issue.failsInBulk !== undefined)
          .map((issue) => ({ id: String(id(issue)), errorMessage: issue.failsInBulk })),
      });
    }
    if (request.method === "POST" && route === "/search/approximate-count")
      return json(200, { count: this.search(String(body.jql)).length });
    if (request.method === "GET" && route.startsWith("/project/search"))
      return json(200, {
        values: [
          { key: "WEB", name: "Web" },
          { key: "OPS", name: "Operations" },
        ],
        total: 2,
        isLast: true,
      });
    const meta = /^\/issue\/createmeta\/([A-Z0-9_]+)\/issuetypes$/.exec(route);
    if (request.method === "GET" && meta)
      return json(200, {
        issueTypes: [
          { id: "1", name: "Bug", subtask: false },
          { id: "2", name: "Task", subtask: false },
          { id: "3", name: "Story", subtask: false },
          { id: "4", name: "Sub-task", subtask: true },
        ],
        total: 4,
      });
    const attachment = /^\/attachment\/content\/(\d+)$/.exec(route);
    if (request.method === "GET" && attachment)
      return attachment[1] === "10001"
        ? { status: 200, headers: { "content-type": "image/png" }, body: this.png }
        : {
            status: 200,
            headers: { "content-type": "text/plain" },
            body: new TextEncoder().encode("log"),
          };
    if (request.method === "POST" && route === "/issue") {
      const fields = body.fields;
      const project = String(fields.project.key);
      const number =
        this.issues.filter((issue) => issue.key.startsWith(`${project}-`)).length + 100;
      const key = `${project}-${number}`;
      const at = this.now();
      this.issues.push({
        key,
        summary: fields.summary,
        status: "To Do",
        type: fields.issuetype.name,
        assignee: fields.assignee?.accountId ?? null,
        reporter: ME.accountId,
        created: at,
        updated: at,
        statusChanged: at,
        rank: "0|zzzzzz:",
        ...(fields.description == null ? {} : { description: fields.description }),
        comments: [],
        history: [],
        watchers: [ME.accountId],
      });
      return json(201, {
        id: String(this.ids++),
        key,
        self: `https://${SITE}/rest/api/3/issue/${key}`,
      });
    }
    if (issueRoute) {
      const key = issueRoute[1] ?? "";
      const issue = this.issues.find((each) => each.key === key);
      if (issue === undefined)
        return refused(404, "Issue does not exist or you do not have permission to see it.");
      const tail = issueRoute[2];
      if (request.method === "GET" && tail === undefined) {
        const fields = (url.searchParams.get("fields") ?? "*all").split(",");
        const expand = (url.searchParams.get("expand") ?? "").split(",");
        return json(200, this.bean(issue, fields, expand));
      }
      if (request.method === "PUT" && tail === undefined) {
        if (body.fields.summary !== undefined) issue.summary = body.fields.summary;
        if (body.fields.description !== undefined)
          issue.description = body.fields.description ?? undefined;
        this.touch(issue);
        return none(204);
      }
      if (request.method === "GET" && tail === "/comment") {
        const startAt = Number(url.searchParams.get("startAt") ?? 0);
        const max = Number(url.searchParams.get("maxResults") ?? 50);
        const newest = issue.comments.toSorted((a, b) => b.created - a.created);
        return json(200, {
          comments: newest.slice(startAt, startAt + max).map((comment) => this.comment(comment)),
          startAt,
          maxResults: max,
          total: newest.length,
        });
      }
      if (request.method === "POST" && tail === "/comment") {
        const comment = {
          id: String(this.ids++),
          author: ME.accountId,
          created: this.now(),
          body: body.body,
        };
        issue.comments.push(comment);
        this.touch(issue);
        return json(201, this.comment(comment));
      }
      if (request.method === "POST" && tail === "/transitions") {
        const move = this.transitions(issue).find((each) => each.id === body.transition.id);
        if (issue.refuseMoves !== undefined) return refused(400, issue.refuseMoves);
        if (move === undefined) return refused(400, "Transition id is not valid for this issue.");
        const before = STATUSES[issue.status]?.key;
        issue.status = move.to.name;
        if (STATUSES[issue.status]?.key !== before) issue.statusChanged = this.now();
        this.touch(issue);
        return none(204);
      }
      if (request.method === "PUT" && tail === "/assignee") {
        issue.assignee = body.accountId ?? null;
        issue.history.push({
          author: ME.accountId,
          created: this.now(),
          items: [{ field: "assignee", to: issue.assignee }],
        });
        this.touch(issue);
        return none(204);
      }
    }
    return refused(404, `No route ${request.method} ${route}`);
  }
}

/** A paragraph of words, in Jira's document format. */
export const doc = (...paragraphs: string[]) => ({
  type: "doc",
  version: 1,
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

const HOUR = 60 * 60 * 1000;

/** The site's issues at `now`: Mia's, in every group, and some she watches. */
export const siteAt = (now: number): FakeIssue[] => {
  const base = (key: string, summary: string, rest: Partial<FakeIssue>): FakeIssue => ({
    key,
    summary,
    status: "To Do",
    type: "Task",
    assignee: ME.accountId,
    reporter: ME.accountId,
    created: now - 30 * 24 * HOUR,
    updated: now - 48 * HOUR,
    statusChanged: now - 30 * 24 * HOUR,
    rank: "0|m00000:",
    comments: [],
    history: [],
    watchers: [ME.accountId],
    ...rest,
  });
  const sprint = { id: 31, name: "Sprint 31", state: "active" as const };
  const team = { id: "a1b2c3d4-team-web", name: "Web Platform" };
  return [
    base("WEB-200", "Checkout redesign", {
      type: "Epic",
      status: "In Progress",
      rank: "0|a00000:",
    }),
    base("WEB-214", "Payment page shows the wrong total after a coupon", {
      type: "Bug",
      status: "In Review",
      priority: "High",
      parent: "WEB-200",
      sprint,
      team,
      rank: "0|b00000:",
      updated: now - 1 * HOUR,
      comments: [
        {
          id: "301",
          author: ME.accountId,
          created: now - 5 * HOUR,
          body: doc("Fixed in the branch; ready for review."),
        },
        {
          id: "302",
          author: SAM.accountId,
          created: now - 1 * HOUR,
          body: doc("The total is still off by the coupon's tax. Can you check the rounding?"),
        },
      ],
    }),
    base("WEB-221", "Cache the price breakdown", {
      status: "In Progress",
      parent: "WEB-200",
      sprint,
      team,
      rank: "0|c00000:",
      updated: now - 3 * HOUR,
    }),
    base("WEB-230", "Move the coupon field above the total", {
      parent: "WEB-200",
      sprint,
      team,
      rank: "0|d00000:",
      updated: now - 26 * HOUR,
    }),
    base("WEB-231", "Show saved cards first", {
      sprint,
      team,
      rank: "0|e00000:",
      updated: now - 30 * HOUR,
    }),
    base("WEB-240", "Write the release notes for checkout", {
      rank: "0|f00000:",
      updated: now - 70 * HOUR,
    }),
    base("WEB-180", "Remove the old cart page", {
      rank: "0|g00000:",
      updated: now - 300 * HOUR,
      priority: "Low",
    }),
    base("WEB-199", "Update the payment provider's SDK", {
      status: "Done",
      statusChanged: now - 4 * HOUR,
      updated: now - 4 * HOUR,
    }),
    base("OPS-12", "Rotate the staging certificates", {
      assignee: LEO.accountId,
      reporter: ME.accountId,
      status: "In Progress",
      updated: now - 2 * HOUR,
      team: { id: "e5f6-team-ops", name: "Operations" },
    }),
    base("WEB-250", "Analytics for the new checkout", {
      assignee: SAM.accountId,
      reporter: SAM.accountId,
      updated: now - 6 * HOUR,
    }),
  ];
};
