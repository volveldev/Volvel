import { useCallback, useEffect, useRef, useState } from "react";
import { retryAfter } from "./retry.ts";

/** How many saves in a row may fail before it waits for the person. */
const TRIES = 5;

/**
 * Saves by itself what an editor holds in `useDraftSave`: at once after a change, and again when a
 * save failed, waiting longer each time. After five failures it stops until the next change or
 * until `again`, as the flow editor does. What someone else saved first is never saved over: a
 * draft that `clashed` waits for the person.
 */
export function useSaveRetries(
  draft: {
    dirty: boolean;
    saving: boolean;
    clashed: boolean;
    save: () => Promise<boolean>;
  },
  /** What is on the screen. Another value is a change, which is worth trying at once. */
  value: unknown,
): { again: () => Promise<boolean> } {
  const { dirty, saving, clashed, save } = draft;
  // A new object after each try, so that the wait starts again also when the count is the same.
  const [failed, setFailed] = useState({ count: 0 });
  /** A try is on its way, or has ended and is not counted yet: nothing else is started. */
  const trying = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change is the reason to try again
  useEffect(() => setFailed({ count: 0 }), [value]);
  const attempt = useCallback(
    async (before: number) => {
      trying.current = true;
      let saved = false;
      try {
        saved = await save();
      } finally {
        trying.current = false;
        setFailed({ count: saved ? 0 : before + 1 });
      }
      return saved;
    },
    [save],
  );
  useEffect(() => {
    if (!dirty || saving || clashed || trying.current || failed.count >= TRIES) return;
    const wait = failed.count === 0 ? 0 : retryAfter(failed.count);
    const timer = setTimeout(() => void attempt(failed.count), wait);
    return () => clearTimeout(timer);
  }, [dirty, saving, clashed, failed, attempt]);
  /** Saves now, as when the person asks for it. Resolves to whether everything is saved. */
  const again = useCallback(() => attempt(0), [attempt]);
  return { again };
}
