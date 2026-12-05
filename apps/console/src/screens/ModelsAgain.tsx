import { useCallback, useEffect, useState } from "react";
import { failureText } from "../ask.tsx";

/**
 * What a pipeline run's retry dialog says when the caller does not know which models run again:
 * the runs list's row menu (#406). It finds them while the dialog is open and then says them in
 * the words the run page's dialog uses, so both name the same models. Until it knows, and when it
 * cannot find out, it says so: the retry still runs what the server chooses.
 */
export function ModelsAgain({ load, after }: { load: () => Promise<string[]>; after: string }) {
  const [found, setFound] = useState<
    { state: "loading" } | { state: "done"; models: string[] } | { state: "failed"; why: string }
  >({ state: "loading" });

  const find = useCallback(() => {
    let current = true;
    setFound({ state: "loading" });
    load().then(
      (models) => current && setFound({ state: "done", models }),
      (caught: unknown) => current && setFound({ state: "failed", why: failureText(caught) }),
    );
    return () => {
      current = false;
    };
  }, [load]);
  useEffect(find, [find]);

  if (found.state === "loading") {
    return <span role="status">Finding the models that run again… {after}</span>;
  }
  if (found.state === "failed") {
    return (
      <span className="flex flex-col items-start gap-2">
        <span role="alert">
          Could not find which models run again: {found.why} The retry still runs every model of the
          run that failed, failed its tests, was blocked or was canceled.
        </span>
        <button
          type="button"
          className="cursor-pointer rounded-inner px-1 text-action underline underline-offset-2 hover:bg-action-soft"
          onClick={find}
        >
          Look again
        </button>
        <span>{after}</span>
      </span>
    );
  }
  return (
    <span role="status">
      {found.models.length > 0
        ? `Runs again: ${found.models.join(", ")}. `
        : "No model of the run failed, failed its tests, was blocked or was canceled. "}
      {after}
    </span>
  );
}
