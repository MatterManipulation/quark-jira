// The connected site: what was checked when it was connected (the
// `connection` state, kept in `connection.json`) and its token (Matter's
// secrets, `token`), and every request to Jira signed with them.
// Connecting asks Jira who the token is before anything is kept.
import type { StateWriteFailed } from "@matter/sdk";
import { Person, Secrets } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { type AskFailure, NotConnected, SiteNotFound, TokenMissing } from "./failures.ts";
import {
  type Ask,
  ask,
  attachmentBytes,
  cloudIdOf,
  type Origins,
  requests,
  type Signed,
} from "./jira/api.ts";
import { Http } from "./jira/http.ts";
import { decodeFields, decodePerson } from "./jira/wire.ts";
import type { ConnectionState } from "./service.ts";

/** The scopes a token needs, as Atlassian's token page lists them. */
export const SCOPES = ["read:jira-user", "read:jira-work", "write:jira-work"] as const;
export const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";
export const TOKEN = "token";

/** A site's host from what a person typed: `https://yours.atlassian.net/jira`
 * is `yours.atlassian.net`. Null where it can't be a host. */
export const siteOf = (typed: string): string | null => {
  const text =
    typed
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split(/[/?#]/)[0] ?? "";
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(text)
    ? text
    : null;
};

/** The connection's state, as `State` keeps it. */
export interface ConnectionStore {
  readonly get: Effect.Effect<ConnectionState>;
  readonly set: (value: ConnectionState) => Effect.Effect<void, StateWriteFailed>;
}

export const makeSession = (store: ConnectionStore, origins: Origins) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    const http = yield* Http;
    const asking = <A, E>(effect: Effect.Effect<A, E, Http>) =>
      Effect.provideService(effect, Http, http);

    const connection = Effect.flatMap(store.get, ({ connected }) =>
      connected === null ? Effect.fail(new NotConnected()) : Effect.succeed(connected),
    );

    const signed = Effect.gen(function* () {
      const { site, cloudId, email } = yield* connection;
      // The store's own failure stays its own: it isn't the token's absence.
      const token = yield* secrets.get(TOKEN);
      if (Option.isNone(token)) return yield* new TokenMissing();
      return { site, cloudId, email, token: token.value } satisfies Signed;
    });

    /** Asks Jira as the person, on `as`: the connection a change was chosen
     * on, so a site connected meanwhile never receives it. */
    const askAs = (as: Signed, request: Ask): Effect.Effect<unknown, AskFailure> =>
      asking(ask(origins, as, request));

    /** Asks Jira as the person, on the connection now. */
    const asked = (request: Ask): Effect.Effect<unknown, AskFailure> =>
      Effect.flatMap(signed, (each) => askAs(each, request));

    /** Asks for the token on Matter's card, checks it with Jira and keeps
     * the connection; refused or unread, nothing is kept. */
    const connect = (input: { site: string; email: string }) =>
      Effect.gen(function* () {
        const site = siteOf(input.site);
        if (site === null) return yield* new SiteNotFound({ site: input.site.trim() });
        const email = input.email.trim();
        yield* store.set({ ...(yield* store.get), last: { site, email } });
        const cloudId = yield* asking(cloudIdOf(origins, site));
        const token = yield* Person.ask({
          title: "Connect Jira",
          summary:
            "Paste an API token with scopes made for this account. Matter keeps it unencrypted among its files on this computer, where programs running as you can read it, and sends it only to Atlassian.",
          rows: [
            { label: "Site", value: site },
            { label: "Email", value: email },
            { label: "Scopes", value: SCOPES.join(", ") },
          ],
          confirmLabel: "Connect",
          input: {
            label: "API token",
            secret: true,
            source: { label: "Make a token at Atlassian", url: TOKEN_PAGE },
          },
        });
        const trial: Signed = { site, cloudId, email, token: Redacted.make(Redacted.value(token)) };
        // With no issue asked about, Jira's 404 is a refusal, never NO_SUCH_ISSUE.
        const asked = (request: Ask) =>
          asking(ask(origins, trial, request)).pipe(Effect.catchTag("NO_SUCH_ISSUE", Effect.die));
        const me = yield* decodePerson(yield* asked(requests.myself()), "your account");
        const fields = yield* decodeFields(yield* asked(requests.fields()), "the site's fields");
        // The token and the connection are kept together, or neither.
        yield* Effect.gen(function* () {
          yield* secrets.set(TOKEN, trial.token);
          yield* store.set({
            connected: { site, email, cloudId, me, fields },
            last: { site, email },
          });
        }).pipe(Effect.uninterruptible);
        return me;
      });

    const disconnect = Effect.gen(function* () {
      const was = yield* store.get;
      const last =
        was.connected === null
          ? was.last
          : { site: was.connected.site, email: was.connected.email };
      yield* store.set({ connected: null, last });
      yield* secrets.remove(TOKEN);
    });

    /** An image an issue shows. */
    const image = (id: string) =>
      Effect.flatMap(signed, (each) => asking(attachmentBytes(origins, each, id)));

    return { connection, signed, ask: asked, askAs, connect, disconnect, image };
  });

export type Session = Effect.Success<ReturnType<typeof makeSession>>;
