import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Motion that script code starts, such as a canvas gliding to a step, follows
 * the same rule as the stylesheet's (07 §7.10): none when the reader's system
 * asks for reduced motion.
 */
export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** How long a moving view takes, in ms: `ms`, or nothing under reduced motion. */
export const glide = (ms: number) => (reducedMotion() ? 0 : ms);

/** How long a lane or a group takes to grow or shrink in place: the board's 200 ms. */
export const GROW_MS = 200;
const GROW_EASE = "cubic-bezier(0.2, 0, 0, 1)";

/**
 * A box that grows or shrinks in place from its own top (decision 0028 §1): what is above it never
 * moves, and what is below is carried by it (F8). Call `before()` just before the change that
 * opens or closes it; its height then moves from what it was to what it is now, over 200 ms, or at
 * once under reduced motion. Lineage's lanes and a parent pipeline's sub-pipeline groups (#763)
 * grow so.
 */
export function useGrowInPlace<T extends HTMLElement>(): {
  ref: RefObject<T | null>;
  before: () => void;
} {
  const ref = useRef<T>(null);
  const was = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const node = ref.current;
    const from = was.current;
    was.current = undefined;
    if (!node || from === undefined || reducedMotion()) return;
    const to = node.offsetHeight;
    if (Math.abs(to - from) < 1) return;
    node.style.overflow = "hidden";
    const played = node.animate?.([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: GROW_MS,
      easing: GROW_EASE,
    });
    const done = () => {
      node.style.overflow = "";
    };
    if (played) played.finished.then(done, done);
    else done();
  });
  return {
    ref,
    before: () => {
      was.current = ref.current?.offsetHeight;
    },
  };
}
