import { Button } from "@volvel/ui";
import { Panel } from "../kit/layout.tsx";
import {
  type ModelRun,
  type PipelineRun,
  rangeWords,
  sliceCounts,
  sliceCountWords,
} from "./runs.ts";

/**
 * A backfill's progress on its run's page (#530, decision 0019 §7): its range and its slices
 * counted (done, failed, running, waiting, not run), kept current as they end (the page is read
 * again on each event). The slices themselves are drawn once, in the page's Slices view, the
 * partition grid (#529), which this opens. Cancel and retry are the page's header's, as for any
 * run.
 */
export function BackfillProgress({
  run,
  modelRuns,
  onShowSlices,
}: {
  run: PipelineRun;
  modelRuns: ModelRun[];
  /** Opens the Slices view; left out while it is open, or when there is no slice to show. */
  onShowSlices?: (() => void) | undefined;
}) {
  if (!run.range) return null;
  const counts = sliceCounts(modelRuns);
  const heading = `backfill-${run.id}`;
  return (
    <Panel
      aria-labelledby={heading}
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4"
      data-backfill-progress=""
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={heading} className="m-0 text-title font-semibold">
          Backfill, {rangeWords(run.range)}
        </h2>
        <p className="m-0 text-body-sm text-ink-muted" aria-live="polite" data-slice-counts="">
          {counts.total === 0 ? "No slice was made." : sliceCountWords(counts)}
        </p>
      </div>
      {onShowSlices ? (
        <Button size="small" onClick={onShowSlices}>
          Show the slices
        </Button>
      ) : null}
    </Panel>
  );
}
