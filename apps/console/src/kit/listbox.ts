import type { KeyboardEvent } from "react";

export interface ListboxKeys {
  /** How many options there are. */
  count: number;
  active: number;
  setActive: (index: number) => void;
  /** Home and End go to the first and the last. A one-line search that wants the caret's use of them leaves them off. */
  edges?: boolean;
}

/**
 * The keys a search field gives to the list of options under it, as a combobox does: Down and
 * Up move the active option, and Home and End go to its ends. The list is in reading order, so
 * the same keys serve one column or two. Returns whether the key was one of them; the caller
 * handles Enter and Escape, which differ.
 */
export function moveActive(
  event: KeyboardEvent,
  { count, active, setActive, edges = true }: ListboxKeys,
): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  const to = (index: number) => {
    event.preventDefault();
    setActive(Math.max(0, Math.min(index, count - 1)));
    return true;
  };
  if (event.key === "ArrowDown") return to(active + 1);
  if (event.key === "ArrowUp") return to(active - 1);
  if (edges && event.key === "Home") return to(0);
  if (edges && event.key === "End") return to(count - 1);
  return false;
}
