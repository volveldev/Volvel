import type { Dialog as Base } from "@base-ui/react/dialog";
import { useEffect, useRef } from "react";

interface Layer {
  /** The order it opened in. */
  opened: number;
  close: () => void;
}

const layers = new Set<Layer>();
let opened = 0;
/** The presses of Escape that closed something: one press closes one layer. */
const answered = new WeakSet<Event>();

/**
 * Escape closes the dialog or sheet that opened last, also when the press lands in the one beneath.
 * A question gets the focus a frame after it is drawn. Until then the key is still heard by the
 * sheet it was asked from, which closed itself, with what was typed in it, and left the question.
 *
 * Give the answer to the `onOpenChange` of the library's dialog.
 */
export function useLayer(open: boolean, close: () => void) {
  const mine = useRef<Layer>({ opened: 0, close });
  const was = useRef(false);
  // Counted as it is drawn, not in an effect: a dialog drawn inside a sheet that opens with it
  // comes after the sheet, and its effects run before the sheet's.
  if (open && !was.current) mine.current.opened = ++opened;
  was.current = open;
  mine.current.close = close;
  useEffect(() => {
    if (!open) return;
    const layer = mine.current;
    layers.add(layer);
    return () => {
      layers.delete(layer);
    };
  }, [open]);
  return (next: boolean, details: Base.Root.ChangeEventDetails) => {
    if (next) return;
    if (details.reason !== "escape-key") return close();
    if (answered.has(details.event)) return details.cancel();
    answered.add(details.event);
    const last = [...layers].reduce((a, b) => (b.opened > a.opened ? b : a), mine.current);
    if (last !== mine.current) details.cancel();
    last.close();
  };
}
