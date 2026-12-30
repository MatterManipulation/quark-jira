// The comments being written, by site and issue: each outlasts its page, so
// what was typed is there again when the person comes back to the issue,
// until it is sent or cleared. Memory only, for the Matter page's life.
import { useCallback, useSyncExternalStore } from "react";

const drafts = new Map<string, string>();
const heard = new Set<() => void>();
const subscribe = (hear: () => void) => {
  heard.add(hear);
  return () => void heard.delete(hear);
};

/** The comment being written on an issue, and what changes it; empty, none is kept. */
export function useCommentDraft(site: string, issue: string) {
  const at = `${site}/${issue}`;
  const draft = useSyncExternalStore(subscribe, () => drafts.get(at) ?? "");
  const setDraft = useCallback(
    (words: string) => {
      if (words === "") drafts.delete(at);
      else drafts.set(at, words);
      for (const hear of heard) hear();
    },
    [at],
  );
  return [draft, setDraft] as const;
}
