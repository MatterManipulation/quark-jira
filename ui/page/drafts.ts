// What is being written on an issue, its comment and its description, by site
// and issue: each outlasts its page, so what was typed is there again when
// the person comes back to the issue, until it is sent, saved or let go.
// Memory only, for the Matter page's life.
import { useSyncExternalStore } from "react";

const drafts = new Map<string, string>();
const heard = new Set<() => void>();
const subscribe = (hear: () => void) => {
  heard.add(hear);
  return () => void heard.delete(hear);
};

export const draftAt = (site: string, issue: string, what: "comment" | "description") =>
  `${site}/${issue}/${what}`;

/** Keeps `words` as the draft at `at`; undefined, there is none. */
export const keepDraft = (at: string, words: string | undefined) => {
  if (words === undefined) drafts.delete(at);
  else drafts.set(at, words);
  for (const hear of heard) hear();
};

export const useDraft = (at: string) => useSyncExternalStore(subscribe, () => drafts.get(at) ?? "");
/** Whether there is one, which its letters don't draw again. */
export const useHasDraft = (at: string) => useSyncExternalStore(subscribe, () => drafts.has(at));
