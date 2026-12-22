import { Button } from "@volvel/ui";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/**
 * Whether a box that cuts what it holds has a part of it out of view, measured while `cutting`,
 * and again when the box changes size. Until it is measured, it counts as cut: a part that may be
 * hidden is never without its way to show it.
 */
function useCut(box: RefObject<HTMLElement | null>, cutting: boolean): boolean {
  const [cut, setCut] = useState(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (!cutting || !element) return;
    const measure = () => {
      if (element.clientHeight === 0) return;
      // The space under the last line holds nothing to show.
      const space = Number.parseFloat(getComputedStyle(element).paddingBottom) || 0;
      setCut(element.scrollHeight - space > element.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [box, cutting]);
  return cut;
}

/**
 * A box that is cut until **Show all**, and the button for it, which is there only while a part is
 * hidden or the whole was asked for (#931). Put `box` on the element that is cut while `cutting`.
 */
export function useShowAll<E extends HTMLElement>(long = true) {
  const box = useRef<E>(null);
  const [all, setAll] = useState(false);
  const cutting = long && !all;
  const cut = useCut(box, cutting);
  return {
    box,
    cutting,
    button:
      long && (all || cut) ? (
        <Button size="small" variant="quiet" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </Button>
      ) : null,
  };
}
