import { Panel } from "../kit/layout.tsx";
import { modelRunState } from "../kit/pipelines.tsx";
import { Code, lookUp } from "../kit/status.tsx";
import {
  type ModelRun,
  type PipelineRun,
  rangeWords,
  sliceCounts,
  sliceCountWords,
  sliceDays,
} from "./runs.ts";

/**
 * A backfill's progress on its run's page (#530, decision 0019 §7): its range, its slices counted
 * (done, failed, running, waiting, not run), and each model's slices as a strip, oldest first,
 * kept current as they end (the page is read again on each event). A cell shows its model run;
 * the list below names every slice, for the keyboard and a screen reader, so the cells are not
 * each a stop of the Tab key. Cancel and retry are the page's header's, as for any run.
 */
export function BackfillProgress({
  run,
  modelRuns,
  chosen,
  onPick,
}: {
  run: PipelineRun;
  modelRuns: ModelRun[];
  chosen: string | undefined;
  onPick: (one: ModelRun) => void;
}) {
  if (!run.range) return null;
  const counts = sliceCounts(modelRuns);
  const byPath = new Map<string, ModelRun[]>();
  for (const one of modelRuns) {
    if (one.slice) byPath.set(one.path, [...(byPath.get(one.path) ?? []), one]);
  }
  const heading = `backfill-${run.id}`;
  return (
    <Panel
      aria-labelledby={heading}
      className="flex min-w-0 flex-col gap-3 p-4"
      data-backfill-progress=""
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={heading} className="m-0 text-title font-semibold">
          Backfill, {rangeWords(run.range)}
        </h2>
        <p className="m-0 text-body-sm text-ink-muted" aria-live="polite" data-slice-counts="">
          {counts.total === 0 ? "No slice was made." : sliceCountWords(counts)}
        </p>
      </div>
      {[...byPath].map(([path, slices]) => (
        <div key={path} className="flex min-w-0 flex-col gap-1.5">
          {byPath.size > 1 ? (
            <span className="text-meta">
              <Code wrap>{path}</Code>
            </span>
          ) : null}
          <ul
            aria-label={`The slices of ${path}, oldest first`}
            className="m-0 flex list-none flex-wrap gap-1 p-0"
            data-slice-strip={path}
          >
            {slices.map((one) => (
              <li key={one.id} className="flex">
                <SliceCell one={one} chosen={one.id === chosen} onPick={() => onPick(one)} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <ul
        aria-label="What a slice's mark means"
        className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta text-ink-muted"
      >
        {LEGEND.map(([status, words]) => (
          <li key={status} className="inline-flex items-center gap-1.5">
            <Mark status={status} />
            {words}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const LEGEND: [string, string][] = [
  ["succeeded", "Done"],
  ["failed", "Failed"],
  ["running", "Running"],
  ["waiting", "Waiting"],
  ["blocked", "Not run"],
];

/** How a slice is drawn: its shape says it as well as its color (filled, crossed, hollow, dashed). */
function markClass(status: string): string {
  switch (status) {
    case "succeeded":
      return "border-success bg-success";
    case "failed":
    case "tests_failed":
      return "border-danger bg-danger";
    case "running":
      return "border-2 border-action bg-action/25";
    case "waiting":
    case "queued":
      return "border-line-strong bg-transparent";
    default:
      // Blocked, canceled or skipped: it did not run.
      return "border-dashed border-ink-subtle bg-transparent";
  }
}

function Mark({ status, size = "size-3" }: { status: string; size?: string }) {
  const failed = status === "failed" || status === "tests_failed";
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex ${size} shrink-0 items-center justify-center rounded-inner border ${markClass(status)}`}
    >
      {failed ? (
        <svg viewBox="0 0 10 10" className="size-full p-[1px]" aria-hidden="true">
          <path d="M2 2 8 8M8 2 2 8" stroke="var(--vx-surface)" strokeWidth="1.6" />
        </svg>
      ) : null}
    </span>
  );
}

function SliceCell({
  one,
  chosen,
  onPick,
}: {
  one: ModelRun;
  chosen: boolean;
  onPick: () => void;
}) {
  const said = `${one.slice ? sliceDays(one.slice) : one.path}: ${lookUp(modelRunState(one.status))[0]}`;
  return (
    <button
      type="button"
      // The list below is the keyboard's way to each slice: a year's strip is 366 cells.
      tabIndex={-1}
      onClick={onPick}
      aria-label={said}
      aria-pressed={chosen}
      title={said}
      data-slice-status={one.status}
      className={`inline-flex size-4 items-center justify-center rounded-inner p-0 outline-offset-1 hover:outline-1 hover:outline-ink-muted ${
        chosen ? "outline-2 outline-action" : ""
      }`}
    >
      <Mark status={one.status} />
    </button>
  );
}
