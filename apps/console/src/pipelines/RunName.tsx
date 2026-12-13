import { type RunTitleOf, runTitle } from "@volvel/manifest";
import { Truncate } from "../kit/Truncate.tsx";

/**
 * A pipeline run's name, by the one rule every place follows (#812, `runTitle`): a run of a whole
 * pipeline is named by the pipeline's title, with its path beside it in the code face; a pipeline
 * with no title, and a run of models, by the path alone. The run's page, Operate › Runs and its
 * details, a pipeline's own runs and the alerts list show it.
 *
 * `cut` ends a long path in an ellipsis in its middle, for a row of a list; otherwise it wraps.
 */
export function RunName({
  run,
  cut = false,
  className = "",
}: {
  run: RunTitleOf;
  cut?: boolean;
  className?: string;
}) {
  const named = runTitle(run);
  const path = cut ? <Truncate mode="middle">{named.path}</Truncate> : named.path;
  if (!named.title) {
    return (
      <span className={`min-w-0 font-mono [overflow-wrap:anywhere] ${className}`}>{path}</span>
    );
  }
  return (
    <span className={`inline min-w-0 [overflow-wrap:anywhere] ${className}`}>
      <span className="font-sans">{named.title}</span>{" "}
      <span className="font-mono text-code font-normal text-ink-muted">{path}</span>
    </span>
  );
}
