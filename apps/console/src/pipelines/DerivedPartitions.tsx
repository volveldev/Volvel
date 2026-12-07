/**
 * A partitioned derived table's partitions (#529, decision 0021): the partition grid of its model,
 * a page at a time (a month of days, two years of weeks or months), newest first, live from the
 * event stream. The table's page shows it in its Partitions tab; a table that is not partitioned
 * has no such tab, and no grid.
 */
import { Button, EmptyState, Notice } from "@volvel/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { type ApiError, useLoad } from "../api.ts";
import { PermissionTo } from "../kit/Can.tsx";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { Code } from "../kit/status.tsx";
import { useUrlParam } from "../router.tsx";
import { useStreamConnected } from "../stream.ts";
import { usePartitionRuns } from "./ModelBackfill.tsx";
import { PartitionGrid } from "./PartitionGrid.tsx";
import {
  type Grain,
  gridOfModel,
  isMonth,
  type ModelPartitionsAnswer,
  monthsAfter,
  PAGE_MONTHS,
  pageOf,
  pageWords,
  thisMonth,
} from "./partitions.ts";
import { dayWords } from "./runs.ts";

const GRAIN_WORDS: Record<Grain, string> = { day: "day", week: "week", month: "month" };

export function DerivedPartitions({
  root,
  link,
  builtBy,
  grain,
  by,
}: {
  root: string;
  link: string;
  /** The model that builds the table, by its path. */
  builtBy: string;
  grain: Grain;
  /** The column its partitions are cut on: its `incremental.by`. */
  by: string | undefined;
}) {
  const now = thisMonth();
  // The page shown, by its newest month: in the address, so a reload or a link keeps it.
  const [asked, setThrough] = useUrlParam("through", undefined, { push: true });
  const through = isMonth(asked) && asked <= now ? asked : now;
  const page = pageOf(grain, through);
  const streaming = useStreamConnected();
  // The event stream says when a model run changes; while it is down, the page asks again.
  const found = useLoad<ModelPartitionsAnswer>(
    `${root}/models/${builtBy}/partitions?${new URLSearchParams(page)}`,
    { every: streaming ? undefined : 5000 },
  );
  // A range of cells is a backfill of it, in the backfill's sheet (#530).
  const runs = usePartitionRuns(root, link, builtBy);
  const step = PAGE_MONTHS[grain];
  const newer = monthsAfter(through, step);
  const older = monthsAfter(through, -step);

  const pager = (
    <nav aria-label="Pages of partitions" className="flex min-w-0 flex-wrap items-center gap-2">
      <Button
        size="small"
        disabled={through >= now}
        aria-label={`Newer: ${pageWords(grain, newer)}`}
        onClick={() => setThrough(newer >= now ? undefined : newer)}
      >
        <ChevronLeft aria-hidden="true" size={14} />
        Newer
      </Button>
      {/* On a phone the page's name has a line of its own, above its arrows. */}
      <span className="min-w-0 font-medium max-sm:order-first max-sm:w-full" aria-live="polite">
        {pageWords(grain, through)}
      </span>
      <Button
        size="small"
        aria-label={`Older: ${pageWords(grain, older)}`}
        onClick={() => setThrough(older)}
      >
        Older
        <ChevronRight aria-hidden="true" size={14} />
      </Button>
    </nav>
  );

  const status = (found.error as Partial<ApiError> | undefined)?.status;
  let body: ReactNode;
  if (found.error && !found.data && status === 403) {
    body = (
      <Notice tone="plain">
        Its partitions are not shown: they take <PermissionTo permission="model_run:read" /> in this
        workspace. Ask whoever manages roles in this tenant.
      </Notice>
    );
  } else if (found.error && !found.data && status === 409) {
    body = (
      <Notice tone="info">
        <Code wrap>{builtBy}</Code> is not partitioned now, so its table has no partitions to show.
      </Notice>
    );
  } else if (found.error && !found.data) {
    body = (
      <ErrorState
        error={found.error}
        what="the partitions of this table"
        onRetry={() => void found.reload()}
      />
    );
  } else if (!found.data) {
    body = <Loading what="the partitions of this table" />;
  } else {
    const { columns, rows } = gridOfModel(found.data);
    const none = found.data.partitions.every((one) => one.state === "never_run");
    body = (
      <div className="flex min-w-0 flex-col gap-3">
        {found.error ? (
          <Notice tone="attention">
            The newest partitions could not be read. What is shown was read before.
          </Notice>
        ) : null}
        {none ? (
          <EmptyState title="No partition built in these days">
            No run of <Code wrap>{builtBy}</Code> has written a partition from{" "}
            {dayWords(found.data.from)} to {dayWords(found.data.to)}, and the table holds no rows
            for them. Its next run writes the partitions its window covers; a backfill writes any
            range.
          </EmptyState>
        ) : null}
        <PartitionGrid
          label={`Partitions of ${builtBy}`}
          grain={grain}
          columns={columns}
          rows={rows}
          root={root}
          link={link}
          heading={pager}
          onRun={runs.onRun}
        />
        {runs.sheets}
      </div>
    );
  }

  return (
    <section aria-labelledby="derived-partitions" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="derived-partitions" className="m-0 text-title font-semibold">
          Partitions
        </h2>
        <p className="m-0 max-w-measure text-ink-muted">
          Cut by {GRAIN_WORDS[grain]}
          {by ? (
            <>
              {" "}
              on <Code>{by}</Code>
            </>
          ) : null}
          , at midnight UTC. Each run rewrites the whole partitions its window covers, and records
          how each one went. A partition is never marked stale: when an input changes, the model
          says so, and a backfill writes older partitions again.
        </p>
        {found.data?.keep && found.data.firstKept ? (
          <p className="m-0 text-body-sm">
            <span className="text-ink-subtle">Keeps:</span> {found.data.keep}, from{" "}
            {dayWords(found.data.firstKept)}. Each run deletes the rows before it.
          </p>
        ) : null}
      </div>
      {/* With partitions, the pager is the grid's heading; without, above what is said instead. */}
      {found.data || status === 403 || status === 409 ? (
        body
      ) : (
        <>
          {pager}
          {body}
        </>
      )}
    </section>
  );
}
