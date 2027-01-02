// What can go wrong with Jira, in the person's words, each with what they or
// an agent can do. A refusal Jira explains keeps Jira's own words.
import { CodedError, type MatterFailure } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { beyondMarkdownLine } from "./adf/markdownable.ts";

export class NotConnected extends CodedError<NotConnected>()("NOT_CONNECTED", {
  message: "Jira isn't connected.",
  guidance: "Connect your site in Jira's window.",
  agentGuidance:
    "Ask the person to connect their site in Jira's window, or call connect_site with its address and their email.",
}) {}

/** Connected, but Matter's secrets no longer hold the token. */
export class TokenMissing extends CodedError<TokenMissing>()("TOKEN_MISSING", {
  message: "Jira's token is no longer in Matter's secrets.",
  guidance: "Disconnect from the site's menu at the foot of Jira's list, then connect again.",
  agentGuidance: "Ask the person to connect their site again in Jira's window.",
}) {}

export class SiteNotFound extends CodedError<SiteNotFound>()("SITE_NOT_FOUND", {
  fields: { site: Schema.String },
  message: ({ site }) => `${site} isn't a Jira site.`,
  guidance:
    "Check the address: it is the one in your browser when you open Jira, as yours.atlassian.net.",
}) {}

export class TokenRefused extends CodedError<TokenRefused>()("TOKEN_REFUSED", {
  fields: { site: Schema.String },
  message: ({ site }) => `Atlassian refused this email and token for ${site}.`,
  guidance:
    "Make a new API token with scopes (read:jira-user, read:jira-work, write:jira-work) for this email, and connect again.",
}) {}

export class NoSuchIssue extends CodedError<NoSuchIssue>()("NO_SUCH_ISSUE", {
  fields: { key: Schema.String },
  message: ({ key }) => `There's no issue ${key} you can see.`,
  agentGuidance: "Find it first with find_issues.",
}) {}

export class MoveNotAllowed extends CodedError<MoveNotAllowed>()("MOVE_NOT_ALLOWED", {
  fields: { key: Schema.String, to: Schema.String, allowed: Schema.Array(Schema.String) },
  message: ({ key, to }) => `${key} can't move to ${to} from where it is.`,
  guidance: ({ allowed }) =>
    allowed.length === 0
      ? "Its workflow allows no move from here."
      : `Its workflow allows: ${allowed.join(", ")}.`,
}) {}

/** A description edit that would drop what Markdown can't carry: the
 * window's Edit description goes to Jira for it, and edit_issue refuses. */
export class DescriptionBeyondMarkdown extends CodedError<DescriptionBeyondMarkdown>()(
  "DESCRIPTION_BEYOND_MARKDOWN",
  {
    fields: { key: Schema.String, held: Schema.Array(Schema.String) },
    message: ({ key, held }) => beyondMarkdownLine(key, held),
    guidance: "Edit it in Jira.",
    agentGuidance: "Change only its title here, or ask the person to edit the description in Jira.",
  },
) {}

/** Someone changed the description since the person began to write over it:
 * nothing is written until they save knowing it. */
export class DescriptionChanged extends CodedError<DescriptionChanged>()("DESCRIPTION_CHANGED", {
  message: "The description changed in Jira since you began.",
  guidance: "Save again to replace it with yours, or Cancel to see it.",
}) {}

/** Jira answered, and refused: its own words say why. */
export class JiraRefused extends CodedError<JiraRefused>()("JIRA_REFUSED", {
  fields: { words: Schema.String, status: Schema.Finite },
  unsent: ["words"],
  message: ({ words }) => words,
}) {}

export class JiraLimited extends CodedError<JiraLimited>()("JIRA_LIMITED", {
  message: "Jira asked to slow down.",
  guidance: "Wait a minute, then try again. The list asks again on its own.",
}) {}

export class JiraUnreachable extends CodedError<JiraUnreachable>()("JIRA_UNREACHABLE", {
  fields: { cause: Schema.Defect() },
  message: "Jira didn't answer.",
  guidance: "Check this computer's connection. The list asks again on its own.",
}) {}

/** Jira answered with what this quark can't read. */
export class JiraUnreadable extends CodedError<JiraUnreadable>()("JIRA_UNREADABLE", {
  fields: { what: Schema.String },
  message: ({ what }) => `Jira's answer about ${what} couldn't be read.`,
  guidance: "The quark's log says what didn't fit. Open it in Jira meanwhile.",
}) {}

/** A held issue Jira's quark hasn't read since it started. */
export class IssueNotLoaded extends CodedError<IssueNotLoaded>()("ISSUE_NOT_LOADED", {
  fields: { key: Schema.String },
  message: ({ key }) => `${key} shows once Jira's window or an agent reads it.`,
}) {}

export class NothingToUndo extends CodedError<NothingToUndo>()("NOTHING_TO_UNDO", {
  message: "That change can no longer be undone.",
}) {}

/** The person has no projects on this site where they can create issues. */
export class NoProjects extends CodedError<NoProjects>()("NO_PROJECTS", {
  message: "There are no projects you can create issues in.",
  guidance: "Check your permissions on this Jira site.",
}) {}

/** The chosen project has no non-subtask issue types the person can create. */
export class NoIssueTypes extends CodedError<NoIssueTypes>()("NO_ISSUE_TYPES", {
  fields: { project: Schema.String },
  message: ({ project }) => `${project} has no issue types you can create.`,
  guidance: "Pick another project, or create the issue in Jira.",
  agentGuidance: "Ask which project to use, or pass a project with creatable issue types.",
}) {}

/** A new issue's project isn't one the person can create issues in. */
export class NoSuchProject extends CodedError<NoSuchProject>()("NO_SUCH_PROJECT", {
  fields: { project: Schema.String, projects: Schema.Array(Schema.String) },
  message: ({ project }) => `There's no project ${project} you can create issues in.`,
  guidance: ({ projects }) => `Those last worked in: ${projects.join(", ")}.`,
}) {}

/** A new issue's type isn't one its project has. */
export class NoSuchIssueType extends CodedError<NoSuchIssueType>()("NO_SUCH_ISSUE_TYPE", {
  fields: { project: Schema.String, type: Schema.String, types: Schema.Array(Schema.String) },
  message: ({ project, type }) => `${project} has no issue type ${type} you can create.`,
  guidance: ({ types }) => `It has: ${types.join(", ")}.`,
}) {}

/** Every failure a request to Jira can end in. */
export const REQUEST_FAILURES = [
  NotConnected,
  TokenMissing,
  TokenRefused,
  NoSuchIssue,
  JiraRefused,
  JiraLimited,
  JiraUnreachable,
  JiraUnreadable,
] as const;

/** Any of them, or Matter's own (its secrets store couldn't answer). */
export type AskFailure = InstanceType<(typeof REQUEST_FAILURES)[number]> | MatterFailure;
