// What Jira's quark offers: the live state its window draws, the methods its
// window calls, and the tools agents get. The window's acts on an issue
// answer at once and show the rest as state (the change line, a refusal);
// an agent's wait for Jira's answer and say what happened.
import { defineCommands, defineService, PermissionOff } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { views } from "../ui/views.ts";
import {
  DescriptionBeyondMarkdown,
  DescriptionChanged,
  JiraLimited,
  JiraRefused,
  JiraUnreachable,
  JiraUnreadable,
  MoveNotAllowed,
  NoIssueTypes,
  NoProjects,
  NoSuchIssue,
  NoSuchIssueType,
  NoSuchProject,
  NotConnected,
  NothingToUndo,
  SiteNotFound,
  TokenMissing,
  TokenRefused,
} from "./failures.ts";
import { FindInput, FindResult } from "./find.ts";
import { Activity, Connection, Issue, IssueKey, Person } from "./model.ts";
import { SeveralKeys } from "./several.ts";

/** Every failure an ask of Jira can end in. */
const asking = [
  NotConnected,
  TokenMissing,
  TokenRefused,
  NoSuchIssue,
  JiraRefused,
  JiraLimited,
  JiraUnreachable,
  JiraUnreadable,
];

/** And every failure making an issue can. */
const creating = [...asking, NoProjects, NoIssueTypes, NoSuchProject, NoSuchIssueType];

const Problem = Schema.Struct({
  message: Schema.String,
  guidance: Schema.optionalKey(Schema.String),
});

/** A site's host as a person types it: `yours.atlassian.net`, with or
 * without `https://` and a path, which the connect reads away. */
export const SiteInput = Schema.String.annotate({
  description: "The site's address, as yours.atlassian.net.",
}).check(Schema.isMinCodePoints(3), Schema.isMaxCodePoints(253));

export const EmailInput = Schema.String.annotate({
  description: "The email of the Atlassian account the token is made for.",
}).check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/, { message: "An email, as you@example.com." }));

/** What a person or an agent may write as an issue's title. */
export const TitleInput = Schema.String.annotate({ description: "The issue's title." }).check(
  Schema.isPattern(/\S/, { message: "A title says something." }),
  Schema.isMaxCodePoints(255),
);

export const Markdown = Schema.String.annotate({ description: "Markdown." }).check(
  Schema.isPattern(/\S/, { message: "It says something." }),
  Schema.isMaxCodePoints(32_000),
);

const KeyInput = { key: IssueKey };
/** The connection a window reads on, which tells its answers from another's. */
const On = { on: Schema.optionalKey(Schema.String) };
/** The issues a window's act takes: one row, or several picked. */
const Keys = Schema.Array(IssueKey).check(Schema.isMinLength(1), Schema.isMaxLength(100));

/** The connected site, as it was checked when connected, and what was
 * asked for last, which the window's fields start from. */
export const ConnectionState = Schema.Struct({
  connected: Schema.NullOr(Connection),
  last: Schema.NullOr(Schema.Struct({ site: Schema.String, email: Schema.String })),
});
export type ConnectionState = typeof ConnectionState.Type;

/** What the person keeps of their issues in the quark (`inbox.ts`'s `Kept`). */
export const KeptState = Schema.Struct({
  seen: Schema.Record(Schema.String, Schema.Finite),
  snoozed: Schema.Record(Schema.String, Schema.Struct({ until: Schema.Finite, at: Schema.Finite })),
  pulled: Schema.Record(Schema.String, Schema.Finite),
  /** When the site was connected: what happened before asks for nobody. */
  since: Schema.Finite,
});

/** The latest change, with Undo while it lasts, or a refusal of one. */
export const ChangeLine = Schema.NullOr(
  Schema.Union([
    Schema.TaggedStruct("changed", {
      id: Schema.Finite,
      line: Schema.String,
      at: Schema.Finite,
      undoable: Schema.Boolean,
    }),
    Schema.TaggedStruct("refused", { line: Schema.String, message: Schema.String }),
  ]),
);
export type ChangeLine = typeof ChangeLine.Type;

/** How long a change's Undo is offered. */
export const UNDO_MS = 10_000;

/** The project and type a new issue is made in: the last ones used. */
export const Made = Schema.NullOr(Schema.Struct({ project: Schema.String, type: Schema.String }));

/** An issue's page: what a person reads, in one answer. */
export const IssuePage = Schema.Struct({
  issue: Issue,
  url: Schema.String,
  /** Jira's document, as Jira sent it; null when it has none. */
  description: Schema.Unknown,
  children: Schema.Array(Issue),
  /** Every other field Jira has a value for, by its name, as words. */
  more: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  /** The issue's image attachments, which the description shows by name. */
  images: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** Issues linked to it, each with how ("blocks", "is blocked by"). */
  links: Schema.Array(
    Schema.Struct({
      relation: Schema.String,
      key: Schema.String,
      title: Schema.String,
      status: Schema.String,
    }),
  ),
});
export type IssuePage = typeof IssuePage.Type;

export const CommentShown = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Person),
  created: Schema.Finite,
  body: Schema.Unknown,
});

export const CommentsPage = Schema.Struct({
  /** Oldest first. */
  comments: Schema.Array(CommentShown),
  /** How many came before these. */
  earlier: Schema.Finite,
});

const Until = Schema.String.annotate({
  description: "When it comes back, an ISO 8601 time in the future.",
}).check(Schema.isPattern(/^\d{4}-\d\d-\d\dT/, { message: "An ISO 8601 time." }));

const Answer = Schema.String;

/** How long a change to several issues may take, one after another. */
const SEVERAL_TIMEOUT = "5 minutes";

const assignTo = Schema.Literals(["me", "nobody"]).annotate({
  description: "me, or nobody to unassign it.",
});

const findIssues = {
  input: FindInput.fields,
  output: FindResult,
  errors: asking,
};

export const issuesService = defineService("issues", {
  connection: ConnectionState,
  /** Your issues and those you watch, with your changes still on their way. */
  issues: Schema.Array(Issue),
  /** What asked for you on each of your issues, newest first. */
  activity: Schema.Record(Schema.String, Schema.Array(Activity)),
  kept: KeptState,
  /** Whether the list has been read since the site was connected. */
  loaded: Schema.Boolean,
  /** Whether Jira has more issues of yours, or that you watch, than the list
   * holds: it holds those changed last. */
  cut: Schema.Struct({ yours: Schema.Boolean, watching: Schema.Boolean }),
  /** Why the list couldn't be read the last time, until it can. */
  failure: Schema.NullOr(Problem),
  change: ChangeLine,
  made: Made,

  // The window's own.
  connect: {
    input: { site: SiteInput, email: EmailInput },
    output: Schema.Struct({ name: Schema.String }),
    errors: [SiteNotFound, TokenRefused, JiraRefused, JiraLimited, JiraUnreachable, JiraUnreadable],
    timeout: "5 minutes",
  },
  disconnect: {},
  refresh: { errors: asking },
  look: { input: KeyInput },
  move: { input: { keys: Keys, to: Schema.String } },
  assign: { input: { keys: Keys, to: assignTo } },
  snooze: { input: { keys: Keys, until: Schema.Finite } },
  wake: { input: { keys: Keys } },
  upNext: { input: { keys: Keys, on: Schema.Boolean } },
  undo: {
    input: { id: Schema.Finite },
    errors: [NothingToUndo],
    // It waits for the change to land, then sends as many back.
    timeout: "5 minutes",
  },
  dismiss: {},
  read: { input: { ...KeyInput, ...On }, output: IssuePage, errors: asking },
  comments: {
    input: { ...KeyInput, ...On, shown: Schema.optionalKey(Schema.Finite) },
    output: CommentsPage,
    errors: asking,
  },
  image: {
    input: { key: IssueKey, id: Schema.String },
    output: Schema.Struct({ mimeType: Schema.String, data: Schema.String }),
    errors: asking,
  },
  projects: {
    output: Schema.Array(Schema.Struct({ key: Schema.String, name: Schema.String })),
    errors: asking,
  },
  types: {
    input: { project: Schema.String },
    output: Schema.Array(Schema.String),
    errors: asking,
  },
  create: {
    input: {
      title: TitleInput,
      project: Schema.optionalKey(Schema.String),
      type: Schema.optionalKey(Schema.String),
    },
    output: Schema.Struct({ key: Schema.String }),
    errors: creating,
  },
  sendComment: {
    /** `breaks`: its single new lines are line breaks, as typed on a phone. */
    input: { key: IssueKey, markdown: Markdown, breaks: Schema.optionalKey(Schema.Boolean) },
    errors: asking,
  },
  retitle: { input: { key: IssueKey, title: TitleInput }, errors: asking },
  setDescription: {
    /** `over`: the description the person began from; refused where it isn't Jira's now. */
    input: { key: IssueKey, markdown: Schema.String, over: Schema.optionalKey(Schema.String) },
    errors: [...asking, DescriptionBeyondMarkdown, DescriptionChanged],
  },

  // Agents' tools: the same acts, waiting for Jira's answer.
  findIssues: {
    ...findIssues,
    permission: "read",
    tool: {
      title: "Find Jira issues",
      description:
        "Finds issues: yours, or by words or JQL. `total` says how many there are, `group` where the person's list has one, `asks` what it asks of them (UTC). `next` gives the page after.",
      read: true,
      outside: true,
      card: views.found,
    },
  },
  readIssue: {
    input: KeyInput,
    output: Answer,
    errors: asking,
    permission: "read",
    tool: {
      title: "Read a Jira issue",
      description:
        "Reads an issue as its page shows it, in Markdown: its fields, parent, sprint, team, description, comments, children, the moves its workflow allows and its address.",
      read: true,
      outside: true,
    },
  },
  createIssue: {
    input: {
      title: TitleInput,
      project: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "A project's key. If left out: the last project created in, else the latest issue's project, else the first project you can create issues in.",
        }),
      ),
      type: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "An issue type's name. If left out: the last type created in that project, else Task if the project offers it, else its first non-subtask type.",
        }),
      ),
      description: Schema.optionalKey(Markdown),
    },
    output: Answer,
    errors: creating,
    permission: "change",
    tool: {
      title: "Create a Jira issue",
      description: "Creates an issue assigned to the person.",
      outside: true,
      describes: true,
    },
  },
  commentOnIssue: {
    input: { key: IssueKey, markdown: Markdown },
    output: Answer,
    errors: asking,
    permission: "change",
    tool: {
      title: "Comment on a Jira issue",
      description: "Adds a comment, written in Markdown, to the issue as the person.",
      outside: true,
      describes: true,
    },
  },
  moveIssue: {
    input: {
      keys: SeveralKeys,
      to: Schema.String.annotate({
        description: "The status to move them to, or the move's name, as read_issue lists them.",
      }),
    },
    output: Answer,
    errors: [...asking, MoveNotAllowed],
    permission: "change",
    timeout: SEVERAL_TIMEOUT,
    tool: {
      title: "Move Jira issues",
      description:
        "Moves issues to another status their workflow allows from where each is. One it doesn't allow is said, with the moves it does; the rest are moved.",
      outside: true,
      describes: true,
    },
  },
  assignIssue: {
    input: { keys: SeveralKeys, to: assignTo },
    output: Answer,
    errors: asking,
    permission: "change",
    timeout: SEVERAL_TIMEOUT,
    tool: {
      title: "Assign Jira issues",
      description: "Assigns issues to the person, or unassigns them.",
      outside: true,
      describes: true,
    },
  },
  editIssue: {
    input: {
      key: IssueKey,
      title: Schema.optionalKey(TitleInput),
      description: Schema.optionalKey(
        Schema.String.annotate({ description: "Markdown; an empty one clears it." }).check(
          Schema.isMaxCodePoints(32_000),
        ),
      ),
    },
    output: Answer,
    errors: [...asking, DescriptionBeyondMarkdown, PermissionOff],
    permission: "change",
    tool: {
      title: "Edit a Jira issue",
      description:
        "Changes an issue's title, its description (Markdown, which replaces the whole), or both.",
      outside: true,
      describes: true,
    },
  },
  snoozeIssue: {
    input: { keys: SeveralKeys, until: Until },
    output: Answer,
    errors: [NoSuchIssue],
    permission: "change",
    tool: {
      title: "Snooze Jira issues",
      description:
        "Puts the person's issues out of their list until a time, in this quark only; something that asks for them wakes one sooner.",
      describes: true,
    },
  },
  wakeIssue: {
    input: { keys: SeveralKeys },
    output: Answer,
    permission: "change",
    tool: {
      title: "Wake Jira issues",
      description: "Brings snoozed issues back into the person's list now.",
      describes: true,
    },
  },
  setUpNext: {
    input: {
      keys: SeveralKeys,
      on: Schema.Boolean.annotate({
        description: "true puts them in Up next, false back in Backlog.",
      }),
    },
    output: Answer,
    errors: [NoSuchIssue],
    permission: "change",
    tool: {
      title: "Put Jira issues up next",
      description:
        "Puts To do issues of the person's in Up next, or back in Backlog, in this quark only; an active sprint's issues are up next already.",
      describes: true,
    },
  },
  openIssue: {
    input: KeyInput,
    errors: [NotConnected],
    tool: {
      title: "Show a Jira issue",
      description: "Opens Jira's window at the issue, to show it to the person.",
      read: true,
    },
  },
  connectSite: {
    input: { site: SiteInput, email: EmailInput },
    output: Answer,
    errors: [SiteNotFound, TokenRefused, JiraRefused, JiraLimited, JiraUnreachable, JiraUnreadable],
    permission: "change",
    timeout: "5 minutes",
    tool: {
      title: "Connect a Jira site",
      description:
        "Asks the person for an API token on Matter's card and connects the site with it, once Jira says whose it is.",
      outside: true,
      asks: true,
    },
  },
  disconnectSite: {
    output: Answer,
    permission: "change",
    tool: {
      title: "Disconnect Jira",
      description: "Disconnects the site and deletes the stored token, once the person confirms.",
      asks: true,
      destructive: true,
    },
  },
});

export const commands = defineCommands({
  newIssue: { title: "New issue", keys: ["Mod+N"], inFields: true },
  search: { title: "Search your issues", keys: ["Mod+F"], inFields: true },
  moveOn: { title: "Move this issue on", keys: ["Mod+Shift+M"], inFields: true },
  assignMe: {
    title: "Assign this issue to me, or unassign it",
    keys: ["Mod+Shift+A"],
    inFields: true,
  },
  copyKey: { title: "Copy this issue's key", keys: ["Mod+Shift+C"], inFields: true },
  openInJira: { title: "Open this issue in Jira", keys: ["Mod+Shift+O"], inFields: true },
  undo: { title: "Undo the last change to your issues", keys: ["Mod+Z"] },
  refresh: { title: "Refresh your issues", keys: [], run: issuesService.refresh },
});
