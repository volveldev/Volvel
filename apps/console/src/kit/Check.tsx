import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { type ApiError, useLoad } from "../api.ts";
import { useDelayed } from "./LoadState.tsx";

/**
 * A check: a read that answers "can this be done?" for what is chosen now (a deploy, a promotion,
 * a publish), drawn so that an answer is never shown as the answer to something else (#726).
 *
 * `useLoad` keeps the last answer on screen while a new path loads, or while the same path is asked
 * again after a write. That is right for a list and wrong for a verdict: "These changes cannot be
 * deployed yet" for the drafts chosen before reads as the new check failing. So:
 *
 * - `answer` is the answer to what is asked now, and nothing while it is asked again. A button that
 *   acts on the check (Deploy, Promote, Publish) follows `answer` alone.
 * - `last` is what the screen showed before, kept for context while it checks: drawn dimmed and
 *   named the last check (`CheckResult`), never as the answer.
 * - `checking` is said only after `LOADING_DELAY_MS`, so a quick check goes from one answer to the
 *   next with no flash; until then the screen keeps what it showed, and acting waits for `answer`.
 * - A check that could not be made (network, 5xx) is `error`, with `retry`: never a refusal.
 *
 * Answers are kept by path, so a late answer to an earlier choice is kept under that choice and
 * never replaces the answer to the newer one; asking one path again lets go of the earlier ask.
 */
export interface Check<T> {
  /** The answer to what is asked now; `undefined` while it is asked, or when the check failed. */
  answer: T | undefined;
  /** What was shown before, while a new check runs; `undefined` once `answer` is in. */
  last: T | undefined;
  /** A check is under way and has taken longer than the delay: say so. */
  checking: boolean;
  /** A check is under way, said or not: what acts on the check waits. */
  asking: boolean;
  /** The check could not be made; it is not an answer. */
  error: ApiError | undefined;
  /** Asks again. */
  retry: () => Promise<void>;
}

export function useCheck<T>(path: string | null): Check<T> {
  const found = useLoad<T>(path);
  const asking = path !== null && (found.loading || found.stale === true);
  const checking = useDelayed(asking);
  const failed = !asking && found.error !== undefined;
  return {
    answer: asking || failed ? undefined : found.data,
    last: asking ? found.data : undefined,
    checking: checking || (asking && found.data === undefined),
    asking,
    error: failed ? found.error : undefined,
    retry: found.reload,
  };
}

/**
 * Where a check's verdict is drawn. While it checks: a line that says so, with a spinner, and the
 * last verdict under it dimmed, named "Last check" and out of reach (`inert`), so neither the eye,
 * the keyboard nor a screen reader takes it for the answer. The verdict keeps its place in the
 * page between the two, so an alert in it is said once, when its words change.
 *
 * One live region, always in the page, says "Checking…" while it checks and then `said`, the
 * answer in a few words, once each. Leave `said` out where the verdict says itself (a refusal is
 * an alert), so it is not heard twice.
 *
 * `words` says what is checked: "Checking 42 changes…".
 */
export function CheckResult({
  checking,
  words,
  said,
  children,
}: {
  checking: boolean;
  words: string;
  said?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div data-check={checking ? "checking" : "answered"} className="flex flex-col gap-2">
      <p
        role="status"
        className={checking ? "m-0 flex items-center gap-2 text-ink-muted" : "sr-only"}
      >
        {checking ? (
          <>
            <LoaderCircle aria-hidden="true" size={14} className="shrink-0 animate-spin" />
            {words}
          </>
        ) : (
          (said ?? "")
        )}
      </p>
      <div
        inert={checking}
        data-last-check={checking ? "" : undefined}
        className={
          checking
            ? "flex flex-col gap-2 opacity-50 transition-opacity motion-fast"
            : "flex flex-col gap-2"
        }
      >
        {checking && children ? (
          <span className="text-label text-ink-subtle uppercase">Last check</span>
        ) : null}
        {children}
      </div>
    </div>
  );
}
