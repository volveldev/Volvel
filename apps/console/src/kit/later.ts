import { useEffect, useState } from "react";

/**
 * A timer and an animation frame that end with the component that asked for them. What a press
 * leads to a moment later (the view fitted, the focus moved) is not done once the screen is gone,
 * and nothing can be asked for then either, such as by an answer that arrives late.
 *
 * For what an event asks for. An effect clears its own timer when it ends. What must happen even
 * though the screen goes, such as a change to save, is not for this.
 */
export function useLater() {
  const [later] = useState(() => {
    const waiting = new Set<() => void>();
    let ended = false;
    return {
      after(run: () => void, ms?: number) {
        if (ended) return;
        const timer = setTimeout(() => {
          waiting.delete(stop);
          run();
        }, ms);
        const stop = () => clearTimeout(timer);
        waiting.add(stop);
      },
      onFrame(run: () => void) {
        if (ended) return;
        const frame = requestAnimationFrame(() => {
          waiting.delete(stop);
          run();
        });
        const stop = () => cancelAnimationFrame(frame);
        waiting.add(stop);
      },
      begin() {
        ended = false;
        return () => {
          ended = true;
          for (const stop of waiting) stop();
          waiting.clear();
        };
      },
    };
  });
  useEffect(() => later.begin(), [later]);
  return later;
}
