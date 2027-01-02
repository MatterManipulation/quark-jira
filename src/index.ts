// Jira's backend: one run's graph of what the quark keeps and asks, and the
// handlers its window and agents call. The window's acts on issues answer
// once they show; an agent's wait for Jira and answer in a line.
import { PALETTE_LIMITS, PermissionOff } from "@matter/sdk";
import {
  Call,
  callLine,
  defineQuark,
  Gluons,
  implement,
  Palette,
  Person,
  Poller,
  Quark,
  State,
  Windows,
} from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { markdownToAdf } from "marklassian";
import { views } from "../ui/views.ts";
import { adfOf } from "./adf/adf.ts";
import { beyondMarkdown } from "./adf/markdownable.ts";
import { toMarkdown } from "./adf/to-markdown.ts";
import { makeChanges, named } from "./changes.ts";
import {
  DescriptionBeyondMarkdown,
  DescriptionChanged,
  IssueNotLoaded,
  JiraUnreadable,
  NoIssueTypes,
  NoProjects,
  NoSuchIssue,
  NoSuchIssueType,
  NoSuchProject,
  NotConnected,
} from "./failures.ts";
import { FIND_PAGE, type FindInput, type Found } from "./find.ts";
import { askingOf, askingWords, GROUP_NAMES, groupNames, groupsOf, matching } from "./inbox.ts";
import { atlassian, requests } from "./jira/api.ts";
import { Http } from "./jira/http.ts";
import { decodeJira, decodePage, issueOf } from "./jira/wire.ts";
import type { Activity, Issue } from "./model.ts";
import { makePages, pageMarkdown } from "./page.ts";
import { commands, issuesService } from "./service.ts";
import { makeSession } from "./session.ts";
import { changeEach, namesOf, toBeside } from "./several.ts";
import { MOST, makeSnapshot, PACE, type Told } from "./snapshot.ts";

export const IssueGluon = Gluons.of("issue");

/** How far back a first connect looks for what asks for the person. */
const FIRST_LOOK_MS = 24 * 60 * 60 * 1000;

/** How long a snapshot an agent reads may be: older, it is read again first. */
const FRESH_MS = 2 * 60 * 1000;

/** What of the person's list `MOST` cut, until a check says. */
const NOTHING_CUT = { yours: false, watching: false };

/** Said once where a JQL search came without the person's list beside it. */
const LIST_LEFT_OUT =
  "Where each is in the person's list and what it asks of them: a find without jql says.";

/** Whether two names are one, whatever their case. */
const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What an issue that needs the person asks of them, and since when (UTC). */
const askOf = (asking: Activity) =>
  `${askingWords(asking)} ${new Date(asking.at).toISOString().slice(0, 16).replace("T", " ")}${
    asking.words === undefined ? "" : `: ${asking.words.replace(/\s+/g, " ")}`
  }`;

/** An issue as a find answers it, in its `group` of the person's list, with
 * what is `asking` for them on it; whose it is only where it isn't theirs. */
const foundOf = (
  issue: Issue,
  me: string,
  group: string | undefined,
  asking: Activity | null,
): Found => ({
  key: issue.key,
  title: issue.title,
  status: issue.status.name,
  ...(issue.priority === null ? {} : { priority: issue.priority }),
  ...(group === undefined ? {} : { group }),
  ...(asking === null ? {} : { asks: askOf(asking) }),
  ...(issue.parent === null ? {} : { parent: `${issue.parent.key} ${issue.parent.title}` }),
  ...(issue.team === null ? {} : { team: issue.team.name }),
  ...(issue.assignee === null
    ? { assignee: "Unassigned" }
    : issue.assignee.accountId === me
      ? {}
      : { assignee: issue.assignee.name }),
});

/** Each issue as Matter's search finds it: by its key and title, opening it. */
const entryOf = (issue: Issue) => ({
  id: issue.key,
  title: Array.from(`${issue.key} ${issue.title}`).slice(0, PALETTE_LIMITS.titleChars).join(""),
  kind: "Issue",
  detail: issue.status.name,
  target: Palette.open(views.inbox, { key: issue.key }),
});

/** Markdown as a person types it on a phone: a single new line is a line break
 * (two spaces before it say so), but in code. */
const breaking = (typed: string) =>
  typed.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)|(`+)[^`]+\2|(?<=[^\n\\])\n(?=[^\n])/g, (found) =>
    found === "\n" ? "  \n" : found,
  );

export default defineQuark({
  services: [issuesService, IssueGluon],
  commands,
  provide: Http.layer,
  start: Effect.gen(function* () {
    const connection = yield* State.stored(issuesService.connection, {
      file: "connection.json",
      initial: { connected: null, last: null },
    });
    const kept = yield* State.stored(issuesService.kept, {
      file: "kept.json",
      initial: { seen: {}, snoozed: {}, pulled: {}, since: 0 },
    });
    const made = yield* State.stored(issuesService.made, { file: "made.json", initial: null });
    const issues = yield* State.memory(issuesService.issues, []);
    const activity = yield* State.memory(issuesService.activity, {});
    const loaded = yield* State.memory(issuesService.loaded, false);
    const cut = yield* State.memory(issuesService.cut, NOTHING_CUT);
    const failure = yield* State.memory(issuesService.failure, null);
    const change = yield* State.memory(issuesService.change, null);
    const now = Clock.currentTimeMillis;

    const session = yield* makeSession(connection, atlassian(process.env.MATTER_JIRA_STAND_IN));

    // Matter's search and every held issue follow what the list shows, told one
    // at a time.
    const telling = yield* Semaphore.make(1);
    const tell = (shown: Effect.Effect<readonly Issue[]>) =>
      telling.withPermit(
        Effect.gen(function* () {
          yield* Palette.publish((yield* shown).slice(0, PALETTE_LIMITS.entries).map(entryOf)).pipe(
            Effect.catch((failed) =>
              Effect.logWarning(`Matter's search wasn't told: ${failed.message}`),
            ),
          );
          yield* Gluons.changed("issue");
        }),
      );
    const snapshot = yield* makeSnapshot(session, { issues, activity }, tell, now);

    const look = (keys: readonly string[]) =>
      Effect.flatMap(now, (at) =>
        kept.change((draft) => {
          for (const key of keys) draft.seen[key] = at;
        }),
      ).pipe(Effect.orDie);

    const lane = yield* Semaphore.make(1);
    const changes = yield* makeChanges(session, snapshot, { change, look }, lane, now);
    const pages = makePages(session, snapshot);

    /** When the last check ended, for an agent's fresh read: never from a new
     * list until what asks for the person on it is read, as that is missing. */
    const checkedAt = yield* Ref.make(Number.NEGATIVE_INFINITY);
    const check = Effect.gen(function* () {
      const began = (yield* connection.get).connected;
      if (began === null) return;
      const ran = yield* Effect.exit(
        Effect.gen(function* () {
          yield* cut.set(yield* snapshot.checkList);
          yield* Ref.set(checkedAt, Number.NEGATIVE_INFINITY);
          yield* loaded.set(true);
          yield* snapshot.checkActivity(yield* kept.get);
        }),
      );
      // Of a connection gone or another by now: how it ended isn't this one's.
      if ((yield* connection.get).connected?.cloudId !== began.cloudId)
        return yield* new NotConnected();
      if (ran._tag === "Success") {
        yield* Ref.set(checkedAt, yield* now);
        yield* failure.set(null);
        return;
      }
      const reason = ran.cause.reasons.find((each) => each._tag === "Fail");
      if (reason === undefined) return yield* Effect.failCause(ran.cause);
      const { message } = reason.error;
      const guidance =
        "guidance" in reason.error && typeof reason.error.guidance === "string"
          ? reason.error.guidance
          : undefined;
      yield* failure.set(guidance === undefined ? { message } : { message, guidance });
      return yield* Effect.fail(reason.error);
    });
    const checkNow = yield* Poller.every(PACE, check);

    /** The snapshot, read again first when it is older than the pace. */
    const fresh = Effect.gen(function* () {
      yield* session.connection;
      if ((yield* now) - (yield* Ref.get(checkedAt)) > FRESH_MS) yield* checkNow;
      return yield* snapshot.shown;
    });

    /** Whether the snapshot is the list as Jira had it within the pace. */
    const isFresh = Effect.gen(function* () {
      if ((yield* now) - (yield* Ref.get(checkedAt)) > FRESH_MS) return false;
      return (yield* loaded.get) && (yield* failure.get) === null;
    });

    const groupsNow = Effect.gen(function* () {
      const { connected } = yield* connection.get;
      return groupsOf(
        yield* snapshot.shown,
        connected?.me.accountId ?? "",
        yield* activity.get,
        yield* kept.get,
        yield* now,
      );
    });

    const me = Effect.map(session.connection, (connected) => connected.me);
    const forked = (work: Effect.Effect<void, never, Told>) => Quark.background(work);
    const attach = (key: string) => Call.attach({ gluon: { kind: "issue", id: key } });

    /** Connects, then reads the list in a fork of the run's: the window
     * that asked shows the list as the connection is kept, which ends its
     * call. What changes with the site is one uninterruptible step. */
    const connect = (input: { site: string; email: string }) =>
      Effect.gen(function* () {
        const before = (yield* connection.get).connected?.site;
        const person = yield* session.connect(input);
        yield* Effect.gen(function* () {
          const site = (yield* connection.get).connected?.site;
          if (site !== before || (yield* kept.get).since === 0) {
            // A first connect shows what asked for the person in the last day.
            const at = yield* now;
            yield* kept.set({ seen: {}, snoozed: {}, pulled: {}, since: at - FIRST_LOOK_MS });
            yield* made.set(null);
          }
          yield* snapshot.clear;
          yield* Ref.set(checkedAt, Number.NEGATIVE_INFINITY);
          yield* loaded.set(false);
          yield* cut.set(NOTHING_CUT);
          yield* failure.set(null);
        }).pipe(Effect.orDie, Effect.uninterruptible);
        // An Undo of the site before would be sent to it: it goes.
        yield* changes.dismiss;
        yield* Quark.background(Effect.ignore(checkNow));
        return person;
      });

    /** Forgets the site, its token and its issues, in one step a window
     * leaving can't cut. */
    const disconnect = Effect.gen(function* () {
      yield* changes.dismiss;
      yield* session.disconnect;
      yield* snapshot.clear;
      yield* loaded.set(false);
      yield* cut.set(NOTHING_CUT);
      yield* failure.set(null);
      yield* change.set(null);
    }).pipe(Effect.orDie, Effect.uninterruptible);

    /** Snoozes `keys` until `until`, with Undo. */
    const snooze = (keys: readonly string[], until: number) =>
      Effect.gen(function* () {
        const at = yield* now;
        const was = yield* kept.get;
        yield* kept.change((draft) => {
          for (const key of keys) draft.snoozed[key] = { until, at };
        });
        yield* changes.local(
          `Snoozed ${named(keys)}`,
          kept.change((draft) => {
            for (const key of keys) {
              const before = was.snoozed[key];
              if (before === undefined) delete draft.snoozed[key];
              else draft.snoozed[key] = before;
            }
          }),
        );
      });

    const wake = (keys: readonly string[]) =>
      Effect.gen(function* () {
        const was = yield* kept.get;
        yield* kept.change((draft) => {
          for (const key of keys) delete draft.snoozed[key];
        });
        yield* changes.local(
          `Woke ${named(keys)}`,
          kept.change((draft) => {
            for (const key of keys) {
              const before = was.snoozed[key];
              if (before !== undefined) draft.snoozed[key] = before;
            }
          }),
        );
      });

    const upNext = (keys: readonly string[], on: boolean) =>
      Effect.gen(function* () {
        const at = yield* now;
        const was = yield* kept.get;
        const set = (pulled: (key: string) => number | undefined) =>
          kept.change((draft) => {
            for (const key of keys) {
              const value = pulled(key);
              if (value === undefined) delete draft.pulled[key];
              else draft.pulled[key] = value;
            }
          });
        yield* set(() => (on ? at : undefined));
        yield* changes.local(
          on ? `Put ${named(keys)} up next` : `Put ${named(keys)} back in Backlog`,
          set((key) => was.pulled[key]),
        );
      });

    /** The project and type a new issue goes in: as asked, else the last
     * used, else the project of your latest issue as a Task where it has one. */
    const placeFor = (input: { project?: string; type?: string }) =>
      Effect.gen(function* () {
        const last = yield* made.get;
        const shown = yield* snapshot.shown;
        const project = input.project ?? last?.project ?? shown[0]?.project;
        if (project === undefined) {
          const projects = yield* listProjects;
          const first = projects[0];
          if (first === undefined) return yield* new NoProjects();
          return yield* placeIn(first.key, input.type);
        }
        return yield* placeIn(
          project,
          input.type ?? (project === last?.project ? last.type : undefined),
        );
      });
    const placeIn = (project: string, type: string | undefined) =>
      Effect.gen(function* () {
        if (type !== undefined) return { project, type };
        const types = makeable(yield* typesIn(project));
        const chosen = types.find((each) => each === "Task") ?? types[0];
        if (chosen === undefined) return yield* new NoIssueTypes({ project });
        return { project, type: chosen };
      });

    const ProjectsAnswer = Schema.Struct({
      values: Schema.Array(Schema.Struct({ key: Schema.String, name: Schema.String })),
    });
    const listProjects = Effect.gen(function* () {
      const raw = yield* session.ask(requests.projects());
      const answer = yield* decodeJira(ProjectsAnswer, raw, "the projects you can make issues in");
      return answer.values.map(({ key, name }) => ({ key, name }));
    });
    const IssueTypesAnswer = Schema.Struct({
      issueTypes: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          subtask: Schema.optional(Schema.Boolean),
        }),
      ),
    });
    const readTypes = (project: string) =>
      Effect.gen(function* () {
        const raw = yield* session.ask(requests.issueTypes(project));
        const answer = yield* decodeJira(IssueTypesAnswer, raw, `the issue types in ${project}`);
        return answer.issueTypes;
      });
    const makeable = (types: (typeof IssueTypesAnswer.Type)["issueTypes"]) =>
      types.filter((each) => each.subtask !== true).map((each) => each.name);
    const listTypes = (project: string) => Effect.map(readTypes(project), makeable);

    /** The types of a project a new issue names; where Jira says there is no
     * such project, it is refused with the ones there are. */
    const typesIn = (project: string) =>
      readTypes(project).pipe(
        Effect.catchTag("JIRA_REFUSED", (refusal) =>
          Effect.gen(function* () {
            if (!("status" in refusal) || (refusal.status !== 400 && refusal.status !== 404))
              return yield* Effect.fail(refusal);
            const projects = yield* listProjects;
            if (projects.length === 0 || projects.some(({ key }) => isSame(key, project)))
              return yield* Effect.fail(refusal);
            return yield* new NoSuchProject({
              project,
              projects: projects.map(({ key, name }) => `${key} (${name})`),
            });
          }),
        ),
      );

    /** Why Jira refused a new issue in `project` as a `type`: one of them
     * isn't there, said with those that are, or Jira's own words. */
    const refusedIn = <E>({ project, type }: { project: string; type: string }, refusal: E) =>
      Effect.gen(function* () {
        const read = yield* Effect.result(typesIn(project));
        if (read._tag === "Failure")
          return read.failure._tag === "NO_SUCH_PROJECT" ? read.failure : refusal;
        const types = read.success;
        return types.length === 0 || types.some(({ name }) => isSame(name, type))
          ? refusal
          : new NoSuchIssueType({ project, type, types: makeable(types) });
      });

    const CreatedIssueAnswer = Schema.Struct({ key: Schema.NonEmptyString });
    const create = (input: {
      title: string;
      project?: string;
      type?: string;
      description?: string;
    }) =>
      Effect.gen(function* () {
        const place = yield* placeFor(input);
        const person = yield* me;
        const raw = yield* session
          .ask(
            requests.create({
              project: { key: place.project },
              issuetype: { name: place.type },
              summary: input.title.trim(),
              assignee: { accountId: person.accountId },
              ...(input.description === undefined || input.description.trim() === ""
                ? {}
                : { description: markdownToAdf(input.description) }),
            }),
          )
          .pipe(
            Effect.catchTag("JIRA_REFUSED", (refusal) =>
              "status" in refusal && refusal.status === 400
                ? Effect.flatMap(refusedIn(place, refusal), (why) => Effect.fail(why))
                : Effect.fail(refusal),
            ),
          );
        const answer = yield* decodeJira(CreatedIssueAnswer, raw, "the new issue");
        yield* made.set(place);
        yield* look([answer.key]);
        yield* snapshot.refreshOne(answer.key, true).pipe(Effect.ignore);
        return { key: answer.key, ...place };
      });

    const sendComment = (key: string, markdown: string) =>
      Effect.gen(function* () {
        yield* session.ask(requests.comment(key, markdownToAdf(markdown)));
        yield* look([key]);
        yield* snapshot.refreshOne(key).pipe(Effect.ignore);
      });

    const DescriptionAnswer = Schema.Struct({
      fields: Schema.Struct({
        description: Schema.optional(Schema.Unknown),
      }),
    });
    /** Refuses to write over a description holding what Markdown can't
     * carry, as Jira holds it now: the window's door and an agent's alike.
     * Else that description, as Markdown. */
    const replaceable = (key: string) =>
      Effect.gen(function* () {
        const raw = yield* session.ask(requests.issue(key, ["description"], ""));
        const answer = yield* decodeJira(DescriptionAnswer, raw, key);
        const doc = adfOf(answer.fields.description);
        const held = doc === null ? [] : beyondMarkdown(doc);
        if (held.length > 0) return yield* new DescriptionBeyondMarkdown({ key, held });
        return doc === null ? "" : toMarkdown(doc);
      });

    const edit = (key: string, fields: { title?: string; description?: string }) =>
      Effect.gen(function* () {
        yield* session.ask(
          requests.edit(key, {
            ...(fields.title === undefined ? {} : { summary: fields.title.trim() }),
            ...(fields.description === undefined
              ? {}
              : {
                  description:
                    fields.description.trim() === "" ? null : markdownToAdf(fields.description),
                }),
          }),
        );
        yield* snapshot.refreshOne(key).pipe(Effect.ignore);
      });

    const readMarkdown = (key: string) =>
      Effect.gen(function* () {
        const [read, comments] = yield* Effect.all(
          [pages.read(key), Effect.exit(pages.comments(key))],
          { concurrency: 2 },
        );
        return pageMarkdown(read, yield* comments);
      });

    const CountAnswer = Schema.Struct({ count: Schema.Finite });
    /** How many issues `jql` finds, where Jira says. */
    const countOf = (jql: string) =>
      Effect.option(
        Effect.flatMap(session.ask(requests.count(jql)), (raw) =>
          decodeJira(CountAnswer, raw, "how many there are"),
        ),
      );

    /** The issues as a find answers them: each where the person's list has it. */
    const rowsOf = (found: readonly Issue[], me: string) =>
      Effect.gen(function* () {
        const names = groupNames(yield* groupsNow);
        const happened = yield* activity.get;
        const keeps = yield* kept.get;
        return found.map((issue) => {
          const group = names.get(issue.key);
          const needsYou = group === GROUP_NAMES.needsYou;
          return foundOf(
            issue,
            me,
            group,
            needsYou ? askingOf(issue, happened[issue.key], keeps) : null,
          );
        });
      });

    /** Your issues by words, or the site's by JQL, a page at a time. */
    const find = (input: FindInput) =>
      Effect.gen(function* () {
        const connected = yield* session.connection;
        if (input.jql !== undefined) {
          const answer = yield* decodePage(
            yield* session.ask(
              requests.search({
                jql: input.jql,
                fields: snapshot.fieldsFor(connected),
                expand: "transitions",
                max: FIND_PAGE,
                next: input.next,
              }),
            ),
            "the search",
          );
          const found = answer.issues.flatMap((raw) => issueOf(raw, connected.fields) ?? []);
          for (const issue of found) yield* snapshot.remember(issue);
          const more = answer.nextPageToken ? { next: answer.nextPageToken } : {};
          const count =
            input.next !== undefined
              ? undefined
              : more.next === undefined
                ? found.length
                : Option.getOrUndefined(yield* countOf(input.jql))?.count;
          const total = count === undefined ? {} : { total: count };
          // It waits for its own search alone: the list isn't read for it.
          if (found.length > 0 && !(yield* isFresh))
            return {
              ...total,
              issues: found.map((issue) => foundOf(issue, connected.me.accountId, undefined, null)),
              leftOut: LIST_LEFT_OUT,
              ...more,
            };
          return { ...total, issues: yield* rowsOf(found, connected.me.accountId), ...more };
        }
        const shown = yield* fresh;
        const groups = yield* groupsNow;
        const ordered =
          input.words === undefined
            ? [...groups.needsYou, ...groups.inProgress, ...groups.upNext, ...groups.backlog]
            : matching(shown, input.words);
        const from = Number(input.next ?? 0) || 0;
        const page = ordered.slice(from, from + FIND_PAGE);
        const { yours, watching } = yield* cut.get;
        // Only what this find looked through, and of it only what was cut.
        const partly = [
          ...(yours ? ["the person's issues"] : []),
          ...(watching && input.words !== undefined ? ["the issues the person watches"] : []),
        ];
        return {
          ...(from === 0 ? { total: ordered.length } : {}),
          issues: yield* rowsOf(page, connected.me.accountId),
          ...(from + FIND_PAGE < ordered.length
            ? { next: String(from + FIND_PAGE) }
            : partly.length > 0
              ? {
                  note: `Only the ${MOST} changed last of ${partly.join(" and of ")} were looked through; find others with jql.`,
                }
              : {}),
        };
      });

    const known = (key: string) =>
      Effect.flatMap(snapshot.known(key), (issue) =>
        issue === undefined ? Effect.fail(new NoSuchIssue({ key })) : Effect.succeed(issue),
      );

    return [
      implement(
        issuesService,
        {
          connection,
          issues,
          activity,
          kept,
          loaded,
          cut,
          failure,
          change,
          made,
          connect: Effect.fn(function* (input) {
            const person = yield* connect(input);
            return { name: person.name };
          }),
          disconnect: () => disconnect,
          refresh: () => checkNow,
          look: ({ key }) => look([key]),
          move: ({ keys, to }) =>
            Effect.asVoid(Effect.ignore(changes.move(keys, to, false, forked))),
          assign: Effect.fn(function* ({ keys, to }) {
            const person = to === "me" ? yield* Effect.orDie(me) : null;
            yield* Effect.ignore(changes.assign(keys, person, false, forked));
          }),
          snooze: ({ keys, until }) => Effect.orDie(snooze(keys, until)),
          wake: ({ keys }) => Effect.orDie(wake(keys)),
          upNext: ({ keys, on }) => Effect.orDie(upNext(keys, on)),
          undo: ({ id }) => changes.undo(id),
          dismiss: () => changes.dismiss,
          read: ({ key }) => Effect.map(pages.read(key), ({ page }) => page),
          comments: ({ key, shown }) => pages.comments(key, shown),
          image: Effect.fn(function* ({ id }) {
            const { mimeType, bytes } = yield* session.image(id);
            if (!mimeType.startsWith("image/")) {
              yield* Effect.logWarning(
                `Jira's answer about an image had content type ${mimeType || "(none)"}.`,
              );
              return yield* new JiraUnreadable({ what: "an image" });
            }
            return { mimeType, data: Buffer.from(bytes).toString("base64") };
          }),
          projects: () => listProjects,
          types: ({ project }) => listTypes(project),
          create: Effect.fn(function* (input) {
            const made = yield* create(input);
            return { key: made.key };
          }),
          sendComment: ({ key, markdown, breaks }) =>
            sendComment(key, breaks === true ? breaking(markdown) : markdown),
          retitle: ({ key, title }) => edit(key, { title }),
          setDescription: Effect.fn(function* ({ key, markdown, over }) {
            const now = yield* replaceable(key);
            if (over !== undefined && over !== now) return yield* new DescriptionChanged();
            yield* edit(key, { description: markdown });
          }),

          findIssues: (input) => find(input),
          readIssue: Effect.fn(function* ({ key }) {
            const text = yield* readMarkdown(key);
            yield* attach(key);
            return text;
          }),
          createIssue: Effect.fn(function* (input) {
            const made = yield* create(input);
            yield* attach(made.key);
            return `Created ${made.key}, a ${made.type} in ${made.project}, assigned to the person.`;
          }),
          commentOnIssue: Effect.fn(function* ({ key, markdown }) {
            yield* sendComment(key, markdown);
            yield* attach(key);
            return `Commented on ${key}.`;
          }),
          moveIssue: ({ keys, to }) =>
            changeEach(keys, (key) =>
              Effect.gen(function* () {
                const target = yield* changes.move([key], to, true, forked);
                yield* attach(key);
                return `Moved ${key} to ${target}.`;
              }),
            ),
          assignIssue: Effect.fn(function* ({ keys, to }) {
            const person = to === "me" ? yield* me : null;
            return yield* changeEach(keys, (key) =>
              Effect.gen(function* () {
                yield* changes.assign([key], person, true, forked);
                yield* attach(key);
                return to === "me" ? `Assigned ${key} to the person.` : `Unassigned ${key}.`;
              }),
            );
          }),
          editIssue: Effect.fn(function* ({ key, title, description }) {
            if (description !== undefined) {
              yield* replaceable(key);
              // The read took time: the person may have turned changing off
              // meanwhile, so it is looked at again as the last thing before
              // the write.
              if (!(yield* Quark.allowed("change")))
                return yield* new PermissionOff({ permission: "change" });
            }
            yield* edit(key, {
              ...(title === undefined ? {} : { title }),
              ...(description === undefined ? {} : { description }),
            });
            yield* attach(key);
            return `Edited ${key}${title === undefined ? "" : "'s title"}${title !== undefined && description !== undefined ? " and" : ""}${description === undefined ? "" : `${title === undefined ? "'s" : ""} description`}.`;
          }),
          // Kept by the quark alone: one it doesn't know fails the call before
          // any is changed.
          snoozeIssue: Effect.fn(function* ({ keys, until }) {
            yield* Effect.forEach(keys, known);
            yield* Effect.orDie(snooze(keys, Date.parse(until)));
            yield* Effect.forEach(keys, attach);
            return `Snoozed ${keys.join(", ")} until ${new Date(Date.parse(until)).toISOString()}.`;
          }),
          wakeIssue: Effect.fn(function* ({ keys }) {
            yield* Effect.orDie(wake(keys));
            return `Woke ${keys.join(", ")}.`;
          }),
          setUpNext: Effect.fn(function* ({ keys, on }) {
            yield* Effect.forEach(keys, known);
            yield* Effect.orDie(upNext(keys, on));
            return on
              ? `Put ${keys.join(", ")} up next.`
              : `Put ${keys.join(", ")} back in Backlog.`;
          }),
          openIssue: Effect.fn(function* ({ key }) {
            yield* session.connection;
            yield* Windows.open(views.inbox, { key });
          }),
          connectSite: Effect.fn(function* (input) {
            const person = yield* connect(input);
            return `Connected ${(yield* connection.get).connected?.site ?? input.site} as ${person.name}.`;
          }),
          disconnectSite: Effect.fn(function* () {
            const site = (yield* connection.get).connected?.site;
            if (site === undefined) return "Jira isn't connected.";
            yield* Person.confirm({
              title: `Disconnect ${site}?`,
              summary: "Jira's quark deletes the stored token and stops reading your issues.",
              confirmLabel: "Disconnect",
              danger: true,
            });
            // What the person approved is that site: another one connected
            // meanwhile stays.
            if ((yield* connection.get).connected?.site !== site)
              return `Nothing was disconnected: the site changed from ${site} while the person was asked.`;
            yield* disconnect;
            return `Disconnected ${site}.`;
          }),
        },
        {
          describe: {
            createIssue: ({ title, project, type }) =>
              Effect.succeed(
                callLine`Create ${type ?? "an issue"} in ${project ?? "the last project"}: ${title}`,
              ),
            commentOnIssue: ({ key, markdown }) =>
              Effect.succeed(callLine`Comment on ${key}: ${markdown}`),
            moveIssue: ({ keys, to }) =>
              Effect.succeed(callLine`Move ${namesOf(keys)} to ${toBeside(keys, to)}`),
            assignIssue: ({ keys, to }) =>
              to === "me"
                ? Effect.succeed(callLine`Assign ${namesOf(keys)} to you`)
                : Effect.succeed(callLine`Unassign ${namesOf(keys)}`),
            editIssue: ({ key, title, description }) =>
              title !== undefined
                ? Effect.succeed(callLine`Rename ${key} to ${title}`)
                : description !== undefined && description.trim() === ""
                  ? Effect.succeed(callLine`Clear ${key}'s description`)
                  : Effect.succeed(callLine`Rewrite ${key}'s description`),
            snoozeIssue: ({ keys }) => Effect.succeed(callLine`Snooze ${namesOf(keys)}`),
            wakeIssue: ({ keys }) => Effect.succeed(callLine`Wake ${namesOf(keys)}`),
            setUpNext: ({ keys, on }) =>
              on
                ? Effect.succeed(callLine`Put ${namesOf(keys)} up next`)
                : Effect.succeed(callLine`Put ${namesOf(keys)} back in Backlog`),
          },
        },
      ),
      implement(IssueGluon, {
        find: ({ query, limit }) =>
          Effect.map(snapshot.shown, (shown) => {
            const found = query === undefined ? shown : matching(shown, query);
            return {
              items: found.slice(0, limit).map((issue) => ({ id: issue.key, title: issue.title })),
              more: found.length > limit,
            };
          }),
        describe: ({ id }) =>
          Effect.gen(function* () {
            const issue = yield* snapshot.known(id);
            if (issue === undefined) return yield* new IssueNotLoaded({ key: id });
            const groups = yield* groupsNow;
            return {
              title: [...issue.title].slice(0, 200).join(""),
              status: `${issue.key} · ${issue.status.name}`,
              ...(groups.needsYou.some((each) => each.key === id) ? { needsYou: true } : {}),
            };
          }),
      }),
    ];
  }),
});
