// Jira Cloud's REST API v3, as this quark asks it: each request it makes,
// signed with the person's scoped API token, and each answer's failure in
// the person's words. A scoped token is sent to Atlassian's gateway
// (`api.atlassian.com/ex/jira/<cloudId>`), never to the site itself.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { AdfNode } from "../adf/adf.ts";
import {
  JiraLimited,
  JiraRefused,
  JiraUnreachable,
  JiraUnreadable,
  NoSuchIssue,
  SiteNotFound,
  TokenRefused,
} from "../failures.ts";
import { Http, type HttpAnswer, type NoAnswer } from "./http.ts";
import { refusalWords } from "./wire.ts";

/** The most an answer about issues may hold. */
const MAX_JSON = 8 * 1024 * 1024;
/** The most an image from an issue may hold. */
export const MAX_IMAGE = 5 * 1024 * 1024;

/** Where Atlassian is: its gateway, and a site by its host. A stand-in for
 * Atlassian on this computer (`MATTER_JIRA_STAND_IN`, an http://127.0.0.1
 * address, for looking at the window without a site) takes both. */
export interface Origins {
  readonly gateway: string;
  readonly site: (host: string) => string;
}

export const atlassian = (standIn: string | undefined): Origins =>
  standIn !== undefined && /^http:\/\/127\.0\.0\.1:\d+$/.test(standIn)
    ? { gateway: standIn, site: () => standIn }
    : { gateway: "https://api.atlassian.com", site: (host) => `https://${host}` };

/** A connected site and how to sign requests to it. */
export interface Signed {
  readonly site: string;
  readonly cloudId: string;
  readonly email: string;
  readonly token: Redacted.Redacted<string>;
}

const authOf = (signed: Signed) =>
  `Basic ${Buffer.from(`${signed.email}:${Redacted.value(signed.token)}`).toString("base64")}`;

const jsonOf = (answer: HttpAnswer): unknown => {
  try {
    // Jira's answer is data, read into the quark's shapes at once (`wire.ts`).
    // @effect-diagnostics-next-line globalJsonInEffect:off
    return JSON.parse(new TextDecoder().decode(answer.body));
  } catch {
    return undefined;
  }
};

/** What an answer that isn't a success says, for `about` (an issue's key
 * where one is asked about). */
const refusalOf = (answer: HttpAnswer, site: string, about: string | undefined) => {
  if (answer.status === 401) return new TokenRefused({ site });
  if (answer.status === 429) return new JiraLimited();
  if (answer.status === 404 && about !== undefined) return new NoSuchIssue({ key: about });
  const words = refusalWords(jsonOf(answer));
  return new JiraRefused({
    status: answer.status,
    words: words ?? `Jira refused this (${answer.status}).`,
  });
};

export interface Ask {
  readonly method: "GET" | "POST" | "PUT";
  /** After `/rest/api/3`, with its query. */
  readonly path: string;
  readonly body?: unknown;
  /** The issue asked about: a 404 is that it isn't there. */
  readonly about?: string;
  /** Asked once, whatever Jira answers: it makes something, which asking
   * again could make twice. */
  readonly once?: true;
}

const q = (value: string) => encodeURIComponent(value);

/** How many times more a request is asked when Jira says to slow down, and
 * the longest wait it may ask for, in seconds: an agent's call has thirty,
 * for three requests in turn. */
const AGAIN = 2;
const LONGEST_WAIT = 3;

/** Sends a request, up to `again` times more after a 429, each once the
 * `Retry-After` it gives has passed. */
const patiently = (send: Effect.Effect<HttpAnswer, NoAnswer>, again: number) =>
  Effect.gen(function* () {
    for (let left = again; ; left--) {
      const answer = yield* send;
      // An empty one gives no wait, as a negative one doesn't.
      const wait = Number(answer.headers["retry-after"] || Number.NaN);
      if (answer.status !== 429 || left === 0 || !(wait >= 0 && wait <= LONGEST_WAIT))
        return answer;
      yield* Effect.sleep(`${wait} seconds`);
    }
  });

/** Asks Jira as the person, and answers its JSON. */
export const ask = (origins: Origins, signed: Signed, request: Ask) =>
  Effect.gen(function* () {
    const http = yield* Http;
    const answer = yield* patiently(
      http.send(
        {
          method: request.method,
          url: `${origins.gateway}/ex/jira/${q(signed.cloudId)}/rest/api/3${request.path}`,
          headers: { authorization: authOf(signed), accept: "application/json" },
          // The request's body is data the quark made.
          // @effect-diagnostics-next-line globalJsonInEffect:off
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        },
        MAX_JSON,
      ),
      request.once === true ? 0 : AGAIN,
    ).pipe(Effect.mapError((failure) => new JiraUnreachable({ cause: failure.cause })));
    if (answer.status < 200 || answer.status >= 300)
      return yield* refusalOf(answer, signed.site, request.about);
    if (answer.status === 204 || answer.body.byteLength === 0) return undefined;
    const json = jsonOf(answer);
    if (json === undefined) {
      const what = request.path.split("?")[0] ?? "";
      yield* Effect.logWarning(`Jira's answer about ${what} wasn't valid JSON.`);
      return yield* new JiraUnreadable({ what });
    }
    return json;
  });

const TenantInfo = Schema.Struct({ cloudId: Schema.NonEmptyString });

/** Atlassian's id of a site, which every request through the gateway names. */
export const cloudIdOf = (origins: Origins, site: string) =>
  Effect.gen(function* () {
    const http = yield* Http;
    const answer = yield* http
      .send(
        { method: "GET", url: `${origins.site(site)}/_edge/tenant_info`, headers: {} },
        64 * 1024,
      )
      .pipe(Effect.mapError((failure) => new JiraUnreachable({ cause: failure.cause })));
    const tenant =
      answer.status === 200
        ? Option.getOrUndefined(Schema.decodeUnknownOption(TenantInfo)(jsonOf(answer)))
        : undefined;
    if (tenant === undefined) return yield* new SiteNotFound({ site });
    return tenant.cloudId;
  });

/** An attachment's bytes and type, for an image a description shows. */
export const attachmentBytes = (origins: Origins, signed: Signed, id: string) =>
  Effect.gen(function* () {
    const http = yield* Http;
    const answer = yield* http
      .send(
        {
          method: "GET",
          url: `${origins.gateway}/ex/jira/${q(signed.cloudId)}/rest/api/3/attachment/content/${q(id)}?redirect=false`,
          headers: { authorization: authOf(signed) },
        },
        MAX_IMAGE,
      )
      .pipe(Effect.mapError((failure) => new JiraUnreachable({ cause: failure.cause })));
    if (answer.status !== 200) return yield* refusalOf(answer, signed.site, undefined);
    return { mimeType: answer.headers["content-type"] ?? "", bytes: answer.body };
  });

/** The requests the quark makes, by what each is for. */
export const requests = {
  myself: (): Ask => ({ method: "GET", path: "/myself" }),
  fields: (): Ask => ({ method: "GET", path: "/field" }),
  search: (input: {
    jql: string;
    fields: readonly string[];
    expand?: string;
    max: number;
    next?: string | undefined;
  }): Ask => ({
    method: "POST",
    path: "/search/jql",
    body: {
      jql: input.jql,
      fields: input.fields,
      maxResults: input.max,
      ...(input.expand === undefined ? {} : { expand: input.expand }),
      ...(input.next === undefined ? {} : { nextPageToken: input.next }),
    },
  }),
  /** How many issues a query finds, by Jira's estimate. */
  count: (jql: string): Ask => ({
    method: "POST",
    path: "/search/approximate-count",
    body: { jql },
  }),
  issue: (key: string, fields: readonly string[], expand: string): Ask => ({
    method: "GET",
    path: `/issue/${q(key)}?fields=${q(fields.join(","))}&expand=${q(expand)}`,
    about: key,
  }),
  /** Several issues in one answer, a hundred at most. One Jira can't find or
   * show the person is left out of it. */
  issues: (keys: readonly string[], fields: readonly string[], expand: readonly string[]): Ask => ({
    method: "POST",
    path: "/issue/bulkfetch",
    body: { issueIdsOrKeys: keys, fields, expand },
  }),
  comments: (key: string, startAt: number, max: number): Ask => ({
    method: "GET",
    path: `/issue/${q(key)}/comment?orderBy=-created&startAt=${startAt}&maxResults=${max}`,
    about: key,
  }),
  transition: (key: string, id: string): Ask => ({
    method: "POST",
    path: `/issue/${q(key)}/transitions`,
    body: { transition: { id } },
    about: key,
  }),
  assign: (key: string, accountId: string | null): Ask => ({
    method: "PUT",
    path: `/issue/${q(key)}/assignee`,
    body: { accountId },
    about: key,
  }),
  comment: (key: string, body: AdfNode | object): Ask => ({
    method: "POST",
    path: `/issue/${q(key)}/comment`,
    body: { body },
    about: key,
    once: true,
  }),
  edit: (key: string, fields: Readonly<Record<string, unknown>>): Ask => ({
    method: "PUT",
    path: `/issue/${q(key)}?notifyUsers=true`,
    body: { fields },
    about: key,
  }),
  create: (fields: Readonly<Record<string, unknown>>): Ask => ({
    method: "POST",
    path: "/issue",
    body: { fields },
    once: true,
  }),
  projects: (): Ask => ({
    method: "GET",
    path: "/project/search?maxResults=50&orderBy=-lastIssueUpdatedTime",
  }),
  issueTypes: (project: string): Ask => ({
    method: "GET",
    path: `/issue/createmeta/${q(project)}/issuetypes?maxResults=50`,
  }),
};
