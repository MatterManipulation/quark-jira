// One HTTP request to Atlassian: a redirect is never followed, the answer
// begins within twenty seconds and is read to a limit, and the request ends
// with its caller. Every request the quark makes goes through `Http.send`, so
// a test stands in for Atlassian here and counts what was asked.
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT";
  readonly url: string;
  /** By lowercase name. */
  readonly headers: Readonly<Record<string, string>>;
  /** JSON, already written. */
  readonly body?: string;
}

export interface HttpAnswer {
  readonly status: number;
  /** By lowercase name. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: Uint8Array;
}

/** No answer: what Node threw, kept until a coded failure takes it as cause. */
export class NoAnswer extends Data.TaggedError("NoAnswer")<{ readonly cause: unknown }> {}

/** The longest Jira may take to begin an answer: less than the thirty seconds
 * Matter gives a call, so its caller hears that Jira didn't answer. */
const LONGEST_WAIT = "20 seconds";

/** Reads `response`'s body to at most `maxBytes`, aborting past it. */
const readCapped = async (response: Response, maxBytes: number, controller: AbortController) => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body === null) return new Uint8Array();
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      controller.abort();
      throw new Error(`The answer passed ${maxBytes} bytes`);
    }
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
};

const tried = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new NoAnswer({ cause }) });

export class Http extends Context.Service<
  Http,
  {
    readonly send: (request: HttpRequest, maxBytes: number) => Effect.Effect<HttpAnswer, NoAnswer>;
  }
>()("@matter/jira/Http") {
  static readonly layer = Layer.succeed(Http, {
    send: (request, maxBytes) =>
      Effect.acquireUseRelease(
        Effect.sync(() => new AbortController()),
        (controller) =>
          Effect.gen(function* () {
            const response = yield* tried(() =>
              fetch(request.url, {
                method: request.method,
                headers: {
                  ...request.headers,
                  ...(request.body === undefined ? {} : { "content-type": "application/json" }),
                },
                ...(request.body === undefined ? {} : { body: request.body }),
                redirect: "manual",
                signal: controller.signal,
              }),
            ).pipe(
              Effect.timeoutOrElse({
                duration: LONGEST_WAIT,
                orElse: () =>
                  Effect.fail(new NoAnswer({ cause: new Error(`No answer in ${LONGEST_WAIT}`) })),
              }),
            );
            return {
              status: response.status,
              headers: Object.fromEntries(response.headers),
              body: yield* tried(() => readCapped(response, maxBytes, controller)),
            };
          }),
        (controller) => Effect.sync(() => controller.abort()),
      ),
  });
}
