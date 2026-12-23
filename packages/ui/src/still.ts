import { useEffect, useState } from "react";

/** Whether a mouse button, a finger or a pen is down, until the click it makes has arrived. */
let down = false;
const waiting = new Set<() => void>();

const release = () => {
  down = false;
  for (const go of [...waiting]) go();
};
let ending: ReturnType<typeof setTimeout> | undefined;

/** A press begins. On a touch screen the mouse events come after the finger went up: one more. */
const begin = () => {
  clearTimeout(ending);
  down = true;
};
/** The click comes right after, and only then may something move. A press can end without one. */
const end = () => {
  clearTimeout(ending);
  ending = setTimeout(release);
};

let listens: Window | undefined;
function listen() {
  if (typeof window === "undefined" || listens === window) return;
  listens = window;
  const options = { capture: true, passive: true };
  for (const name of ["pointerdown", "mousedown"]) window.addEventListener(name, begin, options);
  for (const name of ["pointerup", "mouseup"]) window.addEventListener(name, end, options);
  // The click has its button by now. A drag, a menu of the browser and another window take the
  // press away without one.
  for (const name of ["click", "pointercancel", "dragend", "contextmenu", "keydown", "blur"])
    window.addEventListener(
      name,
      (event) => {
        // A field that is left says "blur" too: only the window's own counts.
        if (event.type === "blur" && event.target !== window) return;
        clearTimeout(ending);
        release();
      },
      options,
    );
}

/**
 * `now`, but unchanged while a press is under way. For what takes room above a button, such as why a
 * field is refused: leaving the field to press **Save** says it, and the button must not move before
 * the press has reached it. `now` is a text or another value that is compared as itself: an element
 * made anew on each render would set state without end.
 */
export function useStill<T>(now: T): T {
  const [shown, setShown] = useState(now);
  const wait = down && now !== shown;
  if (!wait && now !== shown) setShown(now);
  useEffect(listen, []);
  useEffect(() => {
    if (!wait) return;
    const go = () => setShown(now);
    if (!down) return go();
    waiting.add(go);
    return () => void waiting.delete(go);
  }, [wait, now]);
  return wait ? shown : now;
}
