import { ComboboxField, type Option } from "@volvel/ui";
import type { ReactNode } from "react";

/**
 * The Script box under RUNS, for every step that runs a script (a Script step, a For each that
 * runs a script): one piece, so the two drawers say the same things the same way (POLISH-013).
 *
 * With none chosen the box is marked without words: the step's problem says it once, boxed under
 * RUNS. While the scripts are read it says so, and when they could not be, it says that with
 * Try again (POLISH-001).
 */

/** The scripts are still being read, or could not be. Undefined once they are here. */
export type ScriptsState = { loading: true } | { failed: string } | undefined;

/** The state of the workspace's scripts, from what loads them. */
export function scriptsStateOf(load: {
  data?: unknown;
  error?: { message: string } | null | undefined;
}): ScriptsState {
  if (load.data !== undefined) return undefined;
  return load.error ? { failed: load.error.message } : { loading: true };
}

export function ScriptChoice({
  scripts,
  value,
  state,
  onRetry,
  note,
  onChange,
}: {
  scripts: Option[];
  /** The script chosen: empty or undefined when none is. */
  value: string | undefined;
  state?: ScriptsState;
  onRetry?: (() => void) | undefined;
  /** What is said of the chosen script, with the way to it. */
  note?: ReactNode;
  onChange: (script: string | undefined) => void;
}) {
  return (
    <>
      <ComboboxField
        field="script"
        label="Script"
        options={scripts}
        value={value || undefined}
        placeholder="Choose a script"
        empty={scripts.length === 0 ? "This workspace has no scripts yet." : "Nothing matches."}
        // With none, it is marked without words: they are said once, in the box under RUNS.
        {...(value ? {} : { error: "" })}
        onChange={onChange}
      />
      {state && "loading" in state ? (
        <p className="m-0 text-meta text-ink-muted" role="status">
          Reading the scripts…
        </p>
      ) : state && "failed" in state ? (
        <p className="m-0 break-words text-meta text-danger" role="alert">
          The scripts could not be read. {state.failed}{" "}
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
            >
              Try again
            </button>
          ) : null}
        </p>
      ) : null}
      {note}
    </>
  );
}
