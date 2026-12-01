// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/threadSelectionStore.ts
// The issues the person has picked to act on together, and the row a range
// starts from: each move a press makes, worked out without a window. Kept in
// the list while it is drawn, never stored.

export interface Selection {
  readonly picked: ReadonlySet<string>;
  /** The row the next range starts from: the last one pressed. */
  readonly anchor: string | null;
}

export const NOTHING_PICKED: Selection = { picked: new Set(), anchor: null };

/** How a press on a row picks: alone, adding or removing it (Cmd or Ctrl),
 * or a range from the last one pressed (Shift). */
export type Press = "alone" | "toggle" | "range";

export const pressOf = (event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}): Press => (event.metaKey || event.ctrlKey ? "toggle" : event.shiftKey ? "range" : "alone");

/** The selection after a press on `key`, the rows drawn in `order`. A press
 * alone picks nothing, opens the issue and starts the next range there. */
export const pressed = (
  selection: Selection,
  key: string,
  press: Press,
  order: readonly string[],
  open: string | undefined,
): Selection => {
  if (press === "alone") return { picked: new Set(), anchor: key };
  const picked = new Set(selection.picked);
  if (press === "toggle") {
    if (picked.has(key)) {
      picked.delete(key);
      return { picked, anchor: selection.anchor };
    }
    picked.add(key);
    return { picked, anchor: key };
  }
  const anchor = selection.anchor ?? open ?? null;
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(key);
  if (from === -1 || to === -1) {
    picked.add(key);
    return { picked, anchor: key };
  }
  for (const each of order.slice(Math.min(from, to), Math.max(from, to) + 1)) picked.add(each);
  return { picked, anchor };
};
