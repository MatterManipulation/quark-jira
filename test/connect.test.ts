import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "@effect/vitest";
import { CodedError } from "@matter/sdk";
import { Secrets } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import quark from "../src/index.ts";
import { Http } from "../src/jira/http.ts";
import { issuesService } from "../src/service.ts";
import { EMAIL, FakeJira, ME, SITE, siteAt } from "./fake-jira.ts";
import { fakeHttp, recording, START, typesToken } from "./support.ts";

/** Matter's word when its secrets store can't answer, as a test raises it. */
class SecretsDown extends CodedError<SecretsDown>()("SECRETS_DOWN", {
  message: "Matter's secrets can't be read now.",
}) {}

const start = (token: string) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const site = new FakeJira(siteAt(START), START);
    const { layer } = recording();
    const run = yield* startQuark(quark, {
      provide: Layer.merge(fakeHttp(site), layer),
      answer: typesToken(token),
    });
    return { run, site };
  });

it.effect("connecting asks Jira who the token is before keeping anything", () =>
  Effect.gen(function* () {
    const { run, site } = yield* start("token-1");
    const answer = yield* run.call(issuesService.connect, {
      site: "https://ACME.atlassian.net/jira/your-work",
      email: EMAIL,
    });
    expect(answer).toEqual({ name: ME.displayName });
    expect((yield* run.read(issuesService.connection)).connected).toMatchObject({
      site: SITE,
      email: EMAIL,
      cloudId: "cloud-1",
      me: { accountId: ME.accountId, name: ME.displayName },
      fields: { sprint: "customfield_10020", team: "customfield_10001", rank: "customfield_10019" },
    });
    // The card asked for the token, naming the site, the email and the scopes,
    // without claiming the token is encrypted.
    expect(run.asked[0]?.input).toMatchObject({
      title: "Connect Jira",
      rows: [
        { label: "Site", value: SITE },
        { label: "Email", value: EMAIL },
        { label: "Scopes", value: "read:jira-user, read:jira-work, write:jira-work" },
      ],
      input: {
        secret: true,
        source: { url: "https://id.atlassian.com/manage-profile/security/api-tokens" },
      },
    });
    const summary = String(
      (run.asked[0]?.input as { summary?: unknown } | undefined)?.summary ?? "",
    );
    expect(summary).not.toMatch(/\bencrypted\b/i);
    expect(site.asked.slice(0, 3).map((each) => each.path)).toEqual([
      "/_edge/tenant_info",
      "/rest/api/3/myself",
      "/rest/api/3/field",
    ]);
    // The token never reaches what a window reads.
    expect(JSON.stringify(yield* run.read(issuesService.connection))).not.toContain("token-1");
  }),
);

it.effect("a token Atlassian refuses is not kept, and says what to do in the person's words", () =>
  Effect.gen(function* () {
    const { run } = yield* start("wrong");
    const failed = yield* Effect.flip(
      run.call(issuesService.connect, { site: SITE, email: EMAIL }),
    );
    expect(failed).toMatchObject({
      _tag: "TOKEN_REFUSED",
      message: `Atlassian refused this email and token for ${SITE}.`,
    });
    expect(failed.guidance).toContain("read:jira-user, read:jira-work, write:jira-work");
    expect((yield* run.read(issuesService.connection)).connected).toBeNull();
    // What was asked for stays in the fields for the next try.
    expect((yield* run.read(issuesService.connection)).last).toEqual({ site: SITE, email: EMAIL });
  }),
);

it.effect("an address that isn't a Jira site fails before any token is asked for", () =>
  Effect.gen(function* () {
    const { run } = yield* start("token-1");
    const failed = yield* Effect.flip(
      run.call(issuesService.connect, { site: "not a site", email: EMAIL }),
    );
    expect(failed).toMatchObject({ _tag: "SITE_NOT_FOUND" });
    expect(run.asked).toEqual([]);
  }),
);

it.effect("disconnecting forgets the site's issues and its token", () =>
  Effect.gen(function* () {
    const { run } = yield* start("token-1");
    yield* run.call(issuesService.connect, { site: SITE, email: EMAIL });
    yield* run.until(issuesService.loaded, (loaded) => loaded);
    yield* run.call(issuesService.disconnect);
    expect(yield* run.read(issuesService.connection)).toEqual({
      connected: null,
      last: { site: SITE, email: EMAIL },
    });
    expect(yield* run.read(issuesService.issues)).toEqual([]);
    const failed = yield* Effect.flip(run.call(issuesService.read, { key: "WEB-214" }));
    expect(failed).toMatchObject({ _tag: "NOT_CONNECTED" });
  }),
);

it.effect(
  "a token gone from Matter's secrets says so, and the store's own failure stays its own",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const site = new FakeJira(siteAt(START), START);
      const kept = new Map<string, Redacted.Redacted<string>>();
      let storeAnswers = true;
      const secrets = Layer.succeed(
        Secrets,
        Secrets.of({
          get: (key: string) =>
            storeAnswers
              ? Effect.succeed(Option.fromUndefinedOr(kept.get(key)))
              : // Matter's own failure crosses the same way: by its code.
                Effect.fail(new SecretsDown() as never),
          set: (key: string, value: Redacted.Redacted<string>) =>
            Effect.sync(() => void kept.set(key, value)),
          remove: (key: string) => Effect.sync(() => void kept.delete(key)),
          changes: Stream.empty,
        } as never),
      );
      const { layer } = recording();
      const run = yield* startQuark(quark, {
        provide: Layer.mergeAll(fakeHttp(site), layer, secrets),
        answer: typesToken(),
      });
      yield* run.call(issuesService.connect, { site: SITE, email: EMAIL });
      kept.clear();
      const missing = yield* Effect.flip(run.call(issuesService.read, { key: "WEB-214" }));
      expect(missing).toMatchObject({
        _tag: "TOKEN_MISSING",
        guidance: "Disconnect from the site's menu at the foot of Jira's list, then connect again.",
      });
      storeAnswers = false;
      const down = yield* Effect.flip(run.call(issuesService.read, { key: "WEB-214" }));
      expect(down).toMatchObject({ code: "SECRETS_DOWN" });
    }),
);

it.effect(
  "a request Jira never answers ends before its caller's time is up, and its connection with it",
  () =>
    Effect.gen(function* () {
      const server = createServer(() => {});
      yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
      server.listen(0, "127.0.0.1");
      yield* Effect.promise(() => once(server, "listening"));
      const { port } = server.address() as AddressInfo;
      const http = yield* Http;
      const asked = once(server, "request");
      const sent = yield* Effect.forkChild(
        Effect.flip(
          http.send({ method: "GET", url: `http://127.0.0.1:${port}/`, headers: {} }, 64),
        ),
      );
      const [request] = yield* Effect.promise(() => asked);
      const closed = once(request.socket, "close");
      yield* TestClock.adjust("20 seconds");
      expect((yield* Fiber.join(sent))._tag).toBe("NoAnswer");
      yield* Effect.promise(() => closed);
    }).pipe(Effect.scoped, Effect.provide(Http.layer)),
);
