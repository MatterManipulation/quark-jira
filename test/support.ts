// What the tests share: Atlassian stood in for by a fake site, and the quark
// started on the test's clock and connected to it as a person would.
import { Call, Palette } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import quark from "../src/index.ts";
import { Http } from "../src/jira/http.ts";
import { issuesService } from "../src/service.ts";
import { EMAIL, FakeJira, SITE, siteAt, TOKEN } from "./fake-jira.ts";

/** 2026-11-16, a Monday, 10:00 UTC: the tests' now as they start. */
export const START = Date.UTC(2026, 10, 16, 10);

export const fakeHttp = (site: FakeJira) =>
  Layer.succeed(Http, {
    // `before` runs first: what a test has happen while a request is on its way.
    send: (request) =>
      Effect.andThen(
        site.before?.(request) ?? Effect.void,
        Effect.sync(() => site.override?.(request) ?? site.answer(request)),
      ),
  });

type PaletteEntry = Parameters<typeof Palette.publish>[0][number];

/** What `startQuark` has no Matter for, recorded: the palette's index as it
 * was last published, and the parts each call attached. `runQuark` checks
 * both through Matter itself (`tools.test.ts`). */
export interface Recorded {
  palette: readonly PaletteEntry[];
  /** How many times the palette was published. */
  told: number;
  readonly attached: unknown[];
}

export const recording = (): { recorded: Recorded; layer: Layer.Layer<Palette> } => {
  const recorded: Recorded = { palette: [], told: 0, attached: [] };
  return {
    recorded,
    layer: Layer.succeed(
      Palette,
      Palette.of({
        publish: (entries: readonly PaletteEntry[]) =>
          Effect.sync(() => {
            recorded.palette = entries;
            recorded.told++;
          }),
      } as never),
    ),
  };
};

/** The quark with each handler's attached parts recorded in `attached`. */
export const attaching = (attached: unknown[]): typeof quark => ({
  ...quark,
  start: Effect.map(quark.start, (implementations) =>
    implementations.map((implementation) => ({
      ...implementation,
      handlers: Object.fromEntries(
        Object.entries(implementation.handlers).map(([member, handler]) => [
          member,
          typeof handler === "function"
            ? (input: unknown) =>
                (handler as (input: unknown) => Effect.Effect<unknown>)(input).pipe(
                  Effect.updateService(Call, (call) => ({
                    ...call,
                    attach: (...parts: readonly unknown[]) =>
                      Effect.sync(() => {
                        attached.push(...parts);
                      }),
                  })),
                )
            : handler,
        ]),
      ),
    })),
  ) as typeof quark.start,
});

/** The person types the token on the card. */
export const typesToken =
  (token = TOKEN) =>
  () => ({
    decision: "confirmed" as const,
    inputValue: token,
  });

/** The quark, connected to a fake site at the test clock's now, its first
 * list read. */
export const connected = (
  options: { site?: FakeJira; permissions?: { read?: boolean; change?: boolean } } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const site = options.site ?? new FakeJira(siteAt(START), START);
    const { recorded, layer } = recording();
    const quark_ = yield* startQuark(attaching(recorded.attached), {
      provide: Layer.merge(fakeHttp(site), layer),
      answer: typesToken(),
      ...(options.permissions === undefined ? {} : { permissions: options.permissions }),
    });
    yield* quark_.call(issuesService.connect, { site: SITE, email: EMAIL });
    yield* quark_.until(issuesService.loaded, (loaded) => loaded);
    return { quark: quark_, site, recorded };
  });

/** Moves the test's clock and the site's together. */
export const advance = (site: FakeJira, ms: number) =>
  Effect.gen(function* () {
    site.time += ms;
    yield* TestClock.adjust(`${ms} millis`);
  });
