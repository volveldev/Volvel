import { Button, CheckboxField, Notice, SegmentedControl, SideSheet } from "@volvel/ui";
import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ApiError, api, useLoad } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { PermissionTo, permissionTo } from "../kit/Can.tsx";
import { count, counted, listOf } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { useWide } from "../kit/layout.tsx";
import { Code } from "../kit/status.tsx";
import { Link, navigate } from "../router.tsx";
import {
  dayRows,
  type Grain,
  monthAfter,
  monthRows,
  type PartitionFact,
  type PickCell,
  type PickRow,
  pageDays,
  partitionLast,
  partitionsBetween,
  type QuickPick,
  quickPick,
  quickPickLabels,
  rangeOfWords,
  runsOf,
  slicesOf,
  sliceWords,
  todayOf,
  weekRows,
} from "./backfillPicks.ts";
import type { Pipeline, PipelineNode } from "./graph.ts";
import { PlanGroups } from "./ModelRun.tsx";
import type { ModelPartitionsAnswer } from "./partitions.ts";
import { MONTHS, type PipelineRun } from "./runs.ts";
import { isUnder, runGroups, type TitledPipeline } from "./subPipelines.ts";

/**
 * The backfill sheet (#685, #530, decision 0019 §6): "Which part of this table do I want rebuilt,
 * and what will that do?" A person picks partitions straight from a grid that shows which have
 * rows and which the last backfill wrote, in UTC, and reads the plan, one numbered line per run of
 * the model, oldest first, with its size, before it starts. Nothing picked is widened (F12): a
 * model stored by a grain is picked by whole partitions, and one that is not is picked by days, cut
 * into the slices the person chooses.
 *
 * It is the console's twin of `volvel run <model> --from --until [--slice] [--downstream]
 * [--check]`: each run of picks that follow one another is a `POST …/models/run` with `range`,
 * checked first with `check: true` (#673), so the sheet refuses what a start would refuse, in the
 * same words. Picks that do not follow one another are backfills of their own, started in order.
 *
 * One sheet for every place a backfill starts (POLISH-013): the model editor's Backfill…, the
 * pipeline's Run menu, a derived table's page and its partition grid, and a backfill's run page.
 *
 * From a pipeline's Run menu it backfills the pipeline (#797, decision 0031 §7): every deployed
 * model in it and in its sub-pipelines, in one run sliced by the range, as `volvel run --pipeline
 * <path> --from --until`. The grid is its first model's; the plan groups the models by pipeline
 * and sub-pipeline, as a run's confirmation does (#763).
 */

export type SliceGrain = Grain;

/**
 * What a backfill opens on: the cells a person came from (`from` to `to`, both included), and
 * whether what reads it runs too. Without days, nothing is picked.
 */
export interface BackfillStart {
  from?: string | undefined;
  to?: string | undefined;
  downstream?: boolean | undefined;
}

/** What `POST …/models/run` with `check: true` answers. */
export interface BackfillPlan {
  range: { from: string; to: string; slice: SliceGrain } | null;
  slices: number;
  most: number;
  modelRuns: number;
  words: string | null;
  models: {
    path: string;
    slices: number | null;
    /** The pipeline it is in: its folder (#763). */
    pipeline?: string | undefined;
    paused: boolean;
    /** The pause that holds it: its own path, or a paused folder above it (#763). */
    heldBy?: string | null | undefined;
    skips?: string | null | undefined;
    last: {
      written: number;
      given: number;
      slice: { from: string; to: string } | null;
      grain: SliceGrain | null;
      finishedAt: string | null;
    } | null;
  }[];
  /** A run of the model asked for that is queued or running now (#673). */
  runningRun?: { id: string; since: string } | null;
  /** The pipelines its models are in and those above them, with their titles (#763). */
  pipelines?: TitledPipeline[] | undefined;
}

export const MAY_NOT_RUN_BACKFILL = `Starting a backfill takes ${permissionTo("model_run:write")} in this workspace. Ask whoever manages roles in this tenant.`;

/** The words that say a model cannot be backfilled (F12). */
export const CANNOT_BACKFILL = "Only a model that reads by a date can be backfilled.";

export function BackfillSheet({
  model,
  opening = 0,
  ...rest
}: {
  root: string;
  link: string;
  pipeline: Pipeline;
  /** The model backfilled: kept while the sheet slides shut. */
  model: string | undefined;
  /** Counts each opening: each starts from the cells it is given, not from the last one's. */
  opening?: number;
  open: boolean;
  onClose: () => void;
  /** The graph shows drafts: a backfill runs what is deployed. */
  drafts: boolean;
  mayRun: boolean;
  /** The cells to open on, and whether what reads it runs too. Left out, nothing is picked. */
  initial?: BackfillStart | undefined;
  /**
   * A backfill of this pipeline, by its folder's path (#797): every model in it and in its
   * sub-pipelines. `model` is then its first model, whose grid is picked from.
   */
  of?: string | undefined;
}) {
  const node = model ? rest.pipeline.nodes.get(model) : undefined;
  if (!node) return null;
  return <BackfillBody key={`${node.id}:${opening}`} node={node} {...rest} />;
}

/** The plural noun of a grain: "months". */
const many = (grain: Grain) => `${grain}s`;

/** What the checks of the picks say. */
type Checked =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "planned"; plans: BackfillPlan[] }
  | { state: "refused"; words: string }
  | { state: "failed"; words: string };

function BackfillBody({
  root,
  link,
  pipeline,
  node,
  open,
  drafts,
  mayRun,
  initial,
  of,
  onClose,
}: {
  root: string;
  link: string;
  pipeline: Pipeline;
  node: PipelineNode;
  open: boolean;
  drafts: boolean;
  mayRun: boolean;
  initial?: BackfillStart | undefined;
  of?: string | undefined;
  onClose: () => void;
}) {
  const today = todayOf();
  const stored = node.partition;
  // A model not stored by a grain is picked by days, and cut into the slices chosen.
  const grain: Grain = stored ?? "day";
  const [slice, setSlice] = useState<Grain>("day");
  const canBackfill = node.kind === "model" && Boolean(node.incremental) && !node.code;
  // A pipeline's backfill covers its models and its sub-pipelines' (#797): what reads it is
  // what reads them from outside it.
  const covered = of !== undefined ? coveredModels(pipeline, of) : [node];
  const readers = [
    ...new Set(
      covered.flatMap((one) =>
        one.readBy.filter(
          (path) =>
            pipeline.nodes.get(path)?.kind === "model" && !covered.some((mine) => mine.id === path),
        ),
      ),
    ),
  ];
  const subject = of !== undefined ? `the pipeline ${of}` : node.id;
  const thisYear = Number(today.slice(0, 4));

  // The page shown: every year of months at once; a year of weeks, or a month of days, at a time.
  const [page, setPage] = useState(() =>
    grain === "week" ? (initial?.from ?? today).slice(0, 4) : (initial?.from ?? today).slice(0, 7),
  );
  const asked =
    grain === "month"
      ? { from: `${thisYear - 29}-01-01`, to: today }
      : (() => {
          const days = pageDays(grain, page);
          return { from: days.from, to: [days.to, today].sort()[0] as string };
        })();
  const reading = asked.from <= today;
  const partitions = useLoad<ModelPartitionsAnswer>(
    open && canBackfill && stored && reading
      ? `${root}/models/${node.id}/partitions?${new URLSearchParams(asked)}`
      : null,
  );
  const lastRuns = useLoad<{ items: PipelineRun[] }>(
    open && canBackfill
      ? `${root}/pipeline-runs?${new URLSearchParams({ model: node.id, backfill: "true", limit: "1" })}`
      : null,
  );
  const lastBackfill = lastRuns.data?.items[0];

  // What every page read says of its partitions, kept as pages turn: the plan's rows.
  const [facts, setFacts] = useState<Map<string, PartitionFact>>(() => new Map());
  useEffect(() => {
    const read = partitions.data;
    if (!read) return;
    setFacts((was) => {
      const next = new Map(was);
      for (const one of read.partitions) next.set(one.starts, one as PartitionFact);
      return next;
    });
  }, [partitions.data]);
  const limits = {
    today,
    firstKept: partitions.data?.firstKept,
    keep: partitions.data?.keep,
  };

  const [picked, setPicked] = useState<Set<string>>(
    () =>
      new Set(
        initial?.from && initial.to
          ? partitionsBetween(initial.from, initial.to, grain).filter((one) => one <= today)
          : [],
      ),
  );
  const [downstream, setDownstream] = useState(initial?.downstream === true && readers.length > 0);

  // On a phone the sheet is the screen: a year of months is two rows of six, each cell 32 px.
  const phone = !useWide(640);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `limits` is read from the answer
  const rows = useMemo((): PickRow[] => {
    const known = stored ? facts : undefined;
    if (grain === "month") {
      // From the first year that holds rows (or a record, or a pick), and at least last year.
      const years = [...facts.values()]
        .filter((one) => (one.rows ?? 0) > 0 || one.state !== "never_run")
        .map((one) => Number(one.starts.slice(0, 4)));
      for (const one of picked) years.push(Number(one.slice(0, 4)));
      if (lastBackfill?.range) years.push(Number(lastBackfill.range.from.slice(0, 4)));
      const first = Math.max(thisYear - 29, Math.min(thisYear - 1, ...years));
      return monthRows(first, known, limits, phone ? 6 : 12);
    }
    if (grain === "week") return weekRows(Number(page), known, limits);
    return dayRows(page, known, limits);
  }, [grain, page, facts, picked, lastBackfill, stored, partitions.data, thisYear, phone]);
  const cells = rows.flatMap((row) => row.cells.filter((one): one is PickCell => one !== null));
  const offOf = (starts: string) =>
    starts > today ? "Not yet" : cells.find((one) => one.starts === starts)?.off;

  const runs = runsOf(picked, grain);
  const requests = runs.map((run) => ({
    ...(of !== undefined ? { pipeline: of } : { model: node.id }),
    range: { from: run.from, to: run.to },
    ...(stored ? {} : { slice }),
    ...(downstream ? { downstream: true } : {}),
  }));
  const key = JSON.stringify(requests);
  const [checked, setChecked] = useState<Checked>({ state: "idle" });
  const [running, setRunning] = useState<{ id: string; since: string } | null>(null);
  const [again, setAgain] = useState(0);
  const askedAt = useRef(0);
  // Checked a moment after each change, as a start would be: what it runs, or why it would not.
  // With nothing picked, a check of a run says whether one is going (one run at a time).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the requests
  useEffect(() => {
    if (!open || !canBackfill) return;
    const mine = ++askedAt.current;
    setChecked(requests.length === 0 ? { state: "idle" } : { state: "checking" });
    const timer = setTimeout(
      () => {
        const asks =
          requests.length > 0
            ? requests
            : [of !== undefined ? { pipeline: of } : { model: node.id }];
        Promise.all(
          asks.map((one) =>
            api
              .post<{ plan: BackfillPlan }>(`${root}/models/run`, { ...one, check: true })
              .then((answer) => answer.plan),
          ),
        )
          .then((plans) => {
            if (mine !== askedAt.current) return;
            setRunning(plans.find((one) => one.runningRun)?.runningRun ?? null);
            if (requests.length > 0) setChecked({ state: "planned", plans });
          })
          .catch((caught: unknown) => {
            if (mine !== askedAt.current || requests.length === 0) return;
            const status = (caught as Partial<ApiError>).status ?? 0;
            const refusal = status >= 400 && status < 500;
            setChecked({ state: refusal ? "refused" : "failed", words: failureText(caught) });
          });
      },
      requests.length > 0 ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [key, root, again, open, canBackfill]);

  const plans = checked.state === "planned" ? checked.plans : undefined;
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new pick starts clean
  useEffect(() => setRefused(undefined), [key]);

  const total = runs.reduce(
    (sum, run) => sum + (stored ? run.starts.length : slicesOf(run.from, run.to, slice).length),
    0,
  );
  const unit = stored ?? slice;

  const startBackfill = async () => {
    setStarting(true);
    setRefused(undefined);
    const started: string[] = [];
    try {
      // In order: each backfill of the model waits for the one before (one run at a time).
      for (const request of requests) {
        const { pipelineRun } = await api.post<{ pipelineRun: { id: string } }>(
          `${root}/models/run`,
          request,
        );
        started.push(pipelineRun.id);
      }
      onClose();
      const first = started[0] as string;
      const last = started[started.length - 1] as string;
      notify.success(
        started.length === 1
          ? `Started a backfill of ${subject}, ${counted(total, unit)}.`
          : `Started ${count(started.length)} backfills of ${subject}, ${counted(total, unit)}. Each waits for the one before.`,
        started.length > 1
          ? { link: { label: "Open the last", href: `${link}/pipeline-runs/${last}` } }
          : undefined,
      );
      // Its page follows the runs as they end.
      navigate(`${link}/pipeline-runs/${first}`);
    } catch (caught) {
      // Said where the person is looking; the picks stay (POLISH-012). What started is said too.
      setRefused(
        started.length > 0
          ? `${counted(started.length, "backfill")} started; the next was refused: ${failureText(caught)}`
          : failureText(caught),
      );
    } finally {
      setStarting(false);
    }
  };

  const lastWords = lastBackfill?.range
    ? (() => {
        const range = lastBackfill.range;
        const written = partitionsBetween(range.from, range.to, grain)
          .map((one) => facts.get(one))
          .filter((one) => one?.pipelineRunId === lastBackfill.id);
        const rowsWritten = written.reduce((sum, one) => sum + (one?.rows ?? 0), 0);
        return `Last backfill: ${rangeOfWords(range.from, range.to, grain)}${
          stored && written.length > 0 ? `, ${counted(rowsWritten, "row")}` : ""
        }`;
      })()
    : undefined;
  const lastSet = new Set(
    lastBackfill?.range
      ? partitionsBetween(lastBackfill.range.from, lastBackfill.range.to, grain)
      : [],
  );

  const blocked = !mayRun || starting || running !== null || !plans || total === 0;
  const footer = (
    <div className="flex w-full flex-col gap-2">
      {refused ? (
        <Notice tone="danger" data-backfill-start-refused="">
          {refused}
        </Notice>
      ) : null}
      {running ? (
        <p className="m-0 text-meta text-ink-muted" data-backfill-running="">
          {of !== undefined ? "A model of the pipeline" : <Code>{node.id}</Code>} is running ·{" "}
          <Link to={`${link}/pipeline-runs/${running.id}`}>Open the run</Link>
        </p>
      ) : null}
      {drafts ? (
        <p className="m-0 text-meta text-ink-muted">
          A backfill runs what is deployed, not what a draft changes.
        </p>
      ) : null}
      {mayRun ? null : (
        <p className="m-0 text-meta text-ink-muted" id="backfill-unavailable">
          {MAY_NOT_RUN_BACKFILL}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-meta text-ink-muted" data-backfill-last="">
          {lastWords}
        </span>
        <span className="ms-auto flex gap-2">
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={blocked}
            {...(mayRun ? {} : { "aria-describedby": "backfill-unavailable" })}
            onClick={() => void startBackfill()}
          >
            <RotateCcw size={14} aria-hidden />
            {starting ? "Starting…" : total > 0 ? `Backfill ${counted(total, unit)}` : "Backfill"}
          </Button>
        </span>
      </div>
    </div>
  );

  const editHref = `${link}/pipelines/edit/${node.id}`;
  // Nothing to rewrite yet: the runner says it never kept rows, or no partition holds any.
  const empty =
    (node.facts !== undefined && node.built === false) ||
    (grain === "month" &&
      partitions.data !== undefined &&
      partitions.data.partitions.every(
        (one) => (one.rows ?? 0) === 0 && one.state === "never_run",
      ));
  let picker: ReactNode;
  if (!canBackfill) {
    picker = (
      <Notice tone="info" data-backfill-cannot="">
        {CANNOT_BACKFILL} <Link to={editHref}>How it updates</Link>
      </Notice>
    );
  } else if (stored && partitions.error && !partitions.data) {
    picker =
      partitions.error.status === 403 ? (
        <Notice tone="plain">
          Its partitions take <PermissionTo permission="model_run:read" /> in this workspace. Ask
          whoever manages roles in this tenant.
        </Notice>
      ) : (
        <ErrorState
          error={partitions.error}
          what="its partitions"
          onRetry={() => void partitions.reload()}
        />
      );
  } else if (stored && reading && !partitions.data) {
    picker = <Loading what="its partitions" lines={4} />;
  } else {
    picker = (
      <PickGrid
        label={`The ${many(grain)} of ${node.id}`}
        grain={grain}
        rows={rows}
        stored={Boolean(stored)}
        picked={picked}
        onPick={setPicked}
        lastBackfill={lastSet}
        offOf={offOf}
      />
    );
  }

  const labels = quickPickLabels(grain, Boolean(stored));
  const pager =
    grain === "month" || !canBackfill ? null : (
      <nav
        aria-label={grain === "week" ? "Years" : "Months"}
        className="flex items-center justify-between gap-2"
      >
        <Button
          size="small"
          variant="quiet"
          onClick={() =>
            setPage(grain === "week" ? String(Number(page) - 1) : monthAfter(page, -1))
          }
        >
          <ChevronLeft size={14} aria-hidden />
          Previous
        </Button>
        <span className="font-medium" aria-live="polite">
          {grain === "week" ? page : `${MONTHS[Number(page.slice(5)) - 1]} ${page.slice(0, 4)}`}
        </span>
        <Button
          size="small"
          variant="quiet"
          disabled={grain === "week" ? Number(page) >= thisYear : page >= today.slice(0, 7)}
          onClick={() => setPage(grain === "week" ? String(Number(page) + 1) : monthAfter(page, 1))}
        >
          Next
          <ChevronRight size={14} aria-hidden />
        </Button>
      </nav>
    );

  const sentence = stored
    ? grain === "month"
      ? "It's stored by month, so you pick whole months; click or drag. Months are in UTC."
      : grain === "week"
        ? "It's stored by week, Monday to Sunday, so you pick whole weeks; click or drag. Weeks are in UTC."
        : "It's stored by day; click or drag. Days are in UTC."
    : "Pick the days to read again; click or drag. Days are in UTC.";

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={of !== undefined ? `Backfill the pipeline ${of}` : `Backfill ${node.id}`}
      description={
        of !== undefined
          ? `Runs each model of the pipeline${covered.some((one) => one.folder !== of) ? " and its sub-pipelines" : ""} again over ${many(grain)} you pick, oldest first. You pick from ${node.id}.`
          : `Runs the model again over ${many(grain)} you pick, oldest first.`
      }
      width={480}
      footer={footer}
    >
      <div className="flex h-full min-h-0 flex-col gap-4" data-backfill="">
        {/* The one region that scrolls: the picks. The plan and the footer stay. */}
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1">
          <section aria-labelledby="backfill-picks" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <h3 id="backfill-picks" className="m-0 flex-1 text-label text-ink-subtle uppercase">
                {many(grain)}
              </h3>
              {picked.size > 0 ? (
                <>
                  <span className="text-meta text-action" data-backfill-picked="">
                    {count(picked.size)} picked
                  </span>
                  <Button size="small" variant="quiet" onClick={() => setPicked(new Set())}>
                    Clear
                  </Button>
                </>
              ) : null}
            </div>
            {canBackfill ? (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(labels) as QuickPick[])
                    .filter((one) => labels[one])
                    .map((one) => (
                      <Button
                        key={one}
                        size="small"
                        onClick={() => {
                          const next = quickPick(one, grain, cells, today).filter(
                            (at) => !offOf(at),
                          );
                          setPicked(new Set(next));
                          // The newest picked is shown, wherever the grid was scrolled.
                          const newest = next[next.length - 1];
                          requestAnimationFrame(() =>
                            document
                              .querySelector(`[data-pick="${newest}"]`)
                              ?.scrollIntoView?.({ block: "nearest" }),
                          );
                        }}
                      >
                        {labels[one]}
                      </Button>
                    ))}
                </div>
                {/* Above the grid, so it stays in view above a long plan. */}
                {stored ? null : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body-sm text-ink-muted" id="backfill-slice">
                      Each run reads
                    </span>
                    <SegmentedControl<Grain>
                      label="Each run reads"
                      size="small"
                      value={slice}
                      onChange={setSlice}
                      options={[
                        { value: "day", label: "A day" },
                        { value: "week", label: "A week" },
                        { value: "month", label: "A month" },
                      ]}
                    />
                  </div>
                )}
                {pager}
              </>
            ) : null}
            {canBackfill && empty ? (
              // A model never run is still backfilled: that is how a new model's history is
              // filled. It is said, so a backfill is not taken for a rewrite of rows it has.
              <Notice tone="info" data-backfill-empty="">
                No rows yet: run it first, or pick what to fill.
              </Notice>
            ) : null}
            {picker}
            {canBackfill ? (
              <>
                <Legend
                  stored={Boolean(stored)}
                  keep={
                    partitions.data?.keep && partitions.data.firstKept ? partitions.data.keep : null
                  }
                />
                <p className="m-0 text-meta text-ink-muted" data-backfill-utc="">
                  {sentence}
                </p>
              </>
            ) : null}
          </section>
          {canBackfill ? (
            <section aria-labelledby="backfill-also" className="flex flex-col gap-2">
              <h3 id="backfill-also" className="m-0 text-label text-ink-subtle uppercase">
                Also
              </h3>
              <div className="flex flex-wrap items-center gap-x-2">
                <CheckboxField
                  name="downstream"
                  label={
                    of !== undefined
                      ? "Rebuild what reads them, after"
                      : "Rebuild what reads it, after"
                  }
                  checked={downstream}
                  disabled={readers.length === 0}
                  onChange={setDownstream}
                />
                <span className="min-w-0 text-meta text-ink-muted [overflow-wrap:anywhere]">
                  ·{" "}
                  {readers.length === 0
                    ? of !== undefined
                      ? "nothing outside it reads them"
                      : "nothing reads it"
                    : listOf(readers)}
                </span>
              </div>
            </section>
          ) : null}
        </div>
        {canBackfill ? (
          <PlanBox
            node={node}
            of={of}
            grain={grain}
            stored={Boolean(stored)}
            slice={slice}
            runs={runs}
            facts={facts}
            today={today}
            downstream={downstream}
            checked={checked}
            onRetry={() => setAgain((n) => n + 1)}
          />
        ) : null}
      </div>
    </SideSheet>
  );
}

/** What each cell's look means. */
function Legend({ stored, keep }: { stored: boolean; keep: string | null }) {
  const swatch = (className: string) => (
    <span aria-hidden="true" className={`inline-block size-3 rounded-inner ${className}`} />
  );
  return (
    <ul
      aria-label="What each cell means"
      className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-meta text-ink-muted"
    >
      {stored ? (
        <>
          <li className="flex items-center gap-1.5">
            {swatch("border border-success/40 bg-success-soft")}Has rows
          </li>
          <li className="flex items-center gap-1.5">
            {swatch("border border-dashed border-line-strong")}No rows
          </li>
        </>
      ) : null}
      <li className="flex items-center gap-1.5">{swatch("bg-action")}Picked</li>
      <li className="flex items-center gap-1.5">{swatch("ring-2 ring-attention")}Last backfill</li>
      {keep ? (
        <li className="flex items-center gap-1.5">
          {swatch("border border-dashed border-line opacity-50")}Older than it keeps ({keep})
        </li>
      ) : null}
    </ul>
  );
}

/**
 * The grid of cells to pick from: a row of months for each year, a row of weeks for each month, or
 * a calendar month of days. Click toggles, drag picks a run of cells, Shift with a click picks a
 * range. By keyboard (§5, "a keyboard path for every drag"; POLISH-007): arrows move, Space
 * toggles, and Shift with an arrow extends the picks from where they started.
 */
function PickGrid({
  label,
  grain,
  rows,
  stored,
  picked,
  onPick,
  lastBackfill,
  offOf,
}: {
  label: string;
  grain: Grain;
  rows: readonly PickRow[];
  stored: boolean;
  picked: ReadonlySet<string>;
  onPick: (next: Set<string>) => void;
  lastBackfill: ReadonlySet<string>;
  offOf: (starts: string) => string | undefined;
}) {
  const grid = useRef<HTMLTableElement>(null);
  const first = (() => {
    for (const [r, row] of rows.entries()) {
      const c = row.cells.findIndex((one) => one !== null && picked.has(one.starts));
      if (c >= 0) return { r, c };
    }
    // The newest cell that can be picked: in a month of days, the weeks after today cannot.
    for (let r = rows.length - 1; r >= 0; r--) {
      const c = rows[r]?.cells.findLastIndex((one) => one !== null && !one.off) ?? -1;
      if (c >= 0) return { r, c };
    }
    return { r: Math.max(0, rows.length - 1), c: 0 };
  })();
  const [active, setActive] = useState(first);
  const at = {
    r: Math.min(active.r, rows.length - 1),
    c: Math.min(active.c, (rows[Math.min(active.r, rows.length - 1)]?.cells.length ?? 1) - 1),
  };
  const anchor = useRef<string | undefined>(undefined);
  const drag = useRef<{ from: string; add: boolean; base: Set<string> } | undefined>(undefined);
  const byPointer = useRef(false);
  // It opens on the cell the keyboard is on: the first picked, or the newest that can be. When the
  // partitions came after the sheet opened, the focus still on its Close moves to that cell.
  useEffect(() => {
    const cell = grid.current?.querySelector<HTMLElement>('[tabindex="0"]');
    cell?.scrollIntoView?.({ block: "nearest" });
    const focused = document.activeElement;
    const dialog = grid.current?.closest('[role="dialog"]');
    if (cell && dialog?.contains(focused) && focused?.getAttribute("aria-label") === "Close") {
      cell.focus({ preventScroll: true });
    }
  }, []);

  // The picks from one cell to another, those that can be picked, added to or taken from `base`.
  const span = (from: string, to: string, add: boolean, base: ReadonlySet<string>) => {
    const next = new Set(base);
    for (const one of partitionsBetween(from, to, grain)) {
      if (offOf(one)) continue;
      if (add) next.add(one);
      else next.delete(one);
    }
    return next;
  };
  const toggle = (cell: PickCell, shift: boolean) => {
    if (cell.off) return;
    if (shift && anchor.current) {
      onPick(span(anchor.current, cell.starts, true, picked));
    } else {
      const next = new Set(picked);
      if (next.has(cell.starts)) next.delete(cell.starts);
      else next.add(cell.starts);
      onPick(next);
      anchor.current = cell.starts;
    }
  };

  useEffect(() => {
    const end = () => {
      drag.current = undefined;
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, []);

  const cellAt = (r: number, c: number) => rows[r]?.cells[c] ?? null;
  const focusAt = (r: number, c: number) => {
    setActive({ r, c });
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLElement>(`[data-at="${r}:${c}"]`)?.focus(),
    );
  };
  /** The next cell from (r, c) in a direction that is a day of the calendar. */
  const step = (r: number, c: number, dr: number, dc: number) => {
    let [nr, nc] = [r, c];
    for (;;) {
      if (dc !== 0) {
        nc += dc;
        // Off the end of a row: on to the next row, or back to the last.
        if (nc < 0 || nc >= (rows[nr]?.cells.length ?? 0)) {
          nr += dc;
          if (nr < 0 || nr >= rows.length) return undefined;
          nc = dc > 0 ? 0 : (rows[nr]?.cells.length ?? 1) - 1;
        }
      } else {
        nr += dr;
        if (nr < 0 || nr >= rows.length) return undefined;
        nc = Math.min(c, (rows[nr]?.cells.length ?? 1) - 1);
      }
      if (cellAt(nr, nc)) return { r: nr, c: nc };
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
    };
    const move = moves[event.key];
    // The cell the key was pressed on: the one with the focus.
    const [r, c] = (
      (event.target as HTMLElement).closest<HTMLElement>("[data-at]")?.dataset.at ??
      `${at.r}:${at.c}`
    )
      .split(":")
      .map(Number) as [number, number];
    const here = cellAt(r, c);
    if (move) {
      event.preventDefault();
      const next = step(r, c, move[0], move[1]);
      if (!next) return;
      const there = cellAt(next.r, next.c);
      if (event.shiftKey && here && there) {
        // Shift extends the picks from where they started to the cell reached.
        if (!anchor.current) anchor.current = here.starts;
        onPick(span(anchor.current, there.starts, true, picked));
      }
      focusAt(next.r, next.c);
      return;
    }
    if ((event.key === " " || event.key === "Enter") && here) {
      event.preventDefault();
      toggle(here, event.shiftKey);
    }
  };

  const onPointerDown = (
    event: PointerEvent<HTMLElement>,
    cell: PickCell,
    r: number,
    c: number,
  ) => {
    // A touch scrolls the grid; a tap picks, as a click.
    if (event.pointerType === "touch" || event.button !== 0 || cell.off) return;
    byPointer.current = true;
    setActive({ r, c });
    if (event.shiftKey && anchor.current) {
      onPick(span(anchor.current, cell.starts, true, picked));
      return;
    }
    const add = !picked.has(cell.starts);
    drag.current = { from: cell.starts, add, base: new Set(picked) };
    anchor.current = cell.starts;
    onPick(span(cell.starts, cell.starts, add, picked));
  };
  const onPointerMove = (event: PointerEvent<HTMLTableElement>) => {
    const going = drag.current;
    if (!going) return;
    const over = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-pick]")?.dataset.pick;
    if (over) onPick(span(going.from, over, going.add, going.base));
  };

  const columns = Math.max(...rows.map((row) => row.cells.length), 1);
  const labelled = rows.some((row) => row.label);
  const weekdays = grain === "day" ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] : null;
  return (
    <div className="flex flex-col select-none">
      <span id="backfill-keys" className="sr-only">
        Arrows move, Space picks or lets go, and Shift with an arrow picks every cell on the way.
      </span>
      {/* table-allowed: a grid of cells to pick from by key, as the partition grid's are */}
      <table
        ref={grid}
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a grid of cells moved through by key, as the date picker's days are
        role="grid"
        aria-label={label}
        aria-multiselectable="true"
        aria-describedby="backfill-keys"
        data-pick-grid={grain}
        onKeyDown={onKeyDown}
        onPointerMove={onPointerMove}
        className="w-full table-fixed border-separate border-spacing-1"
      >
        {weekdays ? (
          <thead>
            <tr>
              {weekdays.map((one) => (
                <th
                  key={one}
                  scope="col"
                  abbr={one}
                  className="p-0 text-center font-normal text-meta text-ink-subtle"
                >
                  <span aria-hidden="true">{one.slice(0, 1)}</span>
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.name} aria-label={row.name}>
              {labelled ? (
                <th
                  scope="row"
                  className="w-11 p-0 pe-1 text-start font-mono font-normal text-meta text-ink-muted tabular-nums"
                >
                  {row.label ? row.label : <span className="sr-only">{row.name}</span>}
                </th>
              ) : null}
              {Array.from({ length: columns }, (_, c) => {
                const cell = row.cells[c] ?? null;
                if (!cell) {
                  // biome-ignore lint/suspicious/noArrayIndexKey: an empty place in the calendar
                  return <td key={`none-${c}`} className="h-8 p-0" />;
                }
                const on = picked.has(cell.starts);
                const has = (cell.rows ?? 0) > 0;
                const ringed = lastBackfill.has(cell.starts);
                const state = cell.off
                  ? cell.off
                  : !stored
                    ? ""
                    : has
                      ? counted(cell.rows as number, "row")
                      : "no rows";
                const look = on
                  ? "border-action bg-action font-semibold text-action-ink"
                  : cell.off
                    ? "cursor-not-allowed border-dashed border-line text-ink-subtle opacity-50"
                    : !stored
                      ? "border-line text-ink hover:border-action/60"
                      : has
                        ? "border-success/40 bg-success-soft text-ink hover:border-action/60"
                        : "border-dashed border-line-strong text-ink-subtle hover:border-action/60";
                const name = `${cell.words}${cell.current ? ", so far" : ""}${state ? `: ${state}` : ""}`;
                return (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the grid takes the keys (Space picks)
                  <td
                    key={cell.starts}
                    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a cell of the grid, focused by its roving tabIndex
                    role="gridcell"
                    aria-selected={on}
                    aria-disabled={cell.off ? true : undefined}
                    aria-label={`${name}${ringed ? ", last backfill" : ""}`}
                    title={name}
                    tabIndex={at.r === r && at.c === c ? 0 : -1}
                    data-autofocus={at.r === r && at.c === c ? "" : undefined}
                    data-at={`${r}:${c}`}
                    data-pick={cell.starts}
                    data-has={stored ? String(has) : undefined}
                    onFocus={() => setActive({ r, c })}
                    onPointerDown={(event) => onPointerDown(event, cell, r, c)}
                    onClick={(event) => {
                      if (byPointer.current) {
                        byPointer.current = false;
                        return;
                      }
                      setActive({ r, c });
                      toggle(cell, event.shiftKey);
                    }}
                    className="cursor-pointer rounded-inner p-0 outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span
                      className={`flex h-8 min-w-0 items-center justify-center rounded-inner border text-meta tabular-nums ${look} ${ringed ? "ring-2 ring-attention" : ""}`}
                    >
                      {cell.label}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One line of the plan: its number, what it rewrites, and about how many rows. */
interface PlanLine {
  key: string;
  words: ReactNode;
  size?: string | undefined;
}

/**
 * What it will do: one numbered line per run of the model, oldest first, then each model that
 * reads it, named; then what a run does to the rows, once. The lines are worked out from the
 * picks at once; the check (#673) adds the models that read it, its refusals and its guide.
 */
function PlanBox({
  node,
  of,
  grain,
  stored,
  slice,
  runs,
  facts,
  today,
  downstream,
  checked,
  onRetry,
}: {
  node: PipelineNode;
  /** A backfill of this pipeline and its sub-pipelines (#797). */
  of?: string | undefined;
  grain: Grain;
  stored: boolean;
  slice: Grain;
  runs: ReturnType<typeof runsOf>;
  facts: ReadonlyMap<string, PartitionFact>;
  today: string;
  downstream: boolean;
  checked: Checked;
  onRetry: () => void;
}) {
  const plans = checked.state === "planned" ? checked.plans : undefined;
  const unit = stored ? grain : slice;
  const groups = runs.map((run, at) => {
    const plan = plans?.[at];
    const slices = stored
      ? run.starts.map((one) => ({ from: one, to: partitionLast(one, grain) }))
      : slicesOf(run.from, run.to, slice);
    // A model not stored by a grain has no rows by day to count: the last slice of the same
    // grain, when one ran, is its guide (#572).
    const last = plan?.models[0]?.last;
    const guide = !stored && last?.slice && last.grain === slice ? last.written : undefined;
    const own: PlanLine[] = slices.map((one) => {
      const fact = facts.get(one.from);
      // A pipeline's slice runs many models: one model's rows are no guide to it.
      const rows =
        of !== undefined ? undefined : stored ? (fact ? (fact.rows ?? 0) : undefined) : guide;
      const current = one.from <= today && today <= one.to;
      return {
        key: one.from,
        words: `${stored && grain === "month" ? rangeOfWords(one.from, one.from, "month") : sliceWords(one)}${current ? ", so far" : ""}`,
        size:
          rows === undefined || rows === null
            ? undefined
            : rows > 0
              ? `≈ ${counted(rows, "row")}`
              : "no rows yet",
      };
    });
    const after: PlanLine[] =
      downstream && plan && of === undefined
        ? plan.models
            .filter((one) => one.path !== node.id)
            .map((one) => ({
              key: `after:${one.path}`,
              words: (
                <>
                  <Code>{one.path}</Code>
                  {one.skips
                    ? `, not run. ${one.skips}`
                    : one.slices === null
                      ? ", once, after the last"
                      : `, the same ${counted(one.slices, unit, many(unit))}`}
                  {one.paused ? ", paused, so skipped" : ""}
                </>
              ),
            }))
        : [];
    return { run, lines: [...own, ...after], paused: plan?.models.filter((one) => one.paused) };
  });

  const by = node.incremental?.by ? <Code>{node.incremental.by}</Code> : "its column";
  // A pipeline's models each write as their own write mode says: said for all, not for the first.
  const what =
    of !== undefined ? (
      <>Each slice rewrites only its days in each model, as the model's write mode says.</>
    ) : stored ? (
      <>
        Each {grain} is rewritten whole; other {many(grain)} aren't touched.
      </>
    ) : node.writeMode === "history" ? (
      <>Each slice writes its days as history, oldest first.</>
    ) : node.writeMode === "merge" ? (
      <>
        Each slice reads the rows whose {by} is in its days and merges them on{" "}
        {listOf(node.mergeKey ?? [])}; other rows aren't touched.
      </>
    ) : (
      <>Each slice rewrites the rows whose {by} is in its days; other rows aren't touched.</>
    );
  // A pipeline's models, grouped by pipeline and sub-pipeline as a run's confirmation groups
  // them (#763): the same in each of its backfills, so said once.
  const first = plans?.[0];
  const grouped =
    of !== undefined && first
      ? runGroups(first.models, (one) => one.pipeline ?? "", first.pipelines ?? [], of)
      : undefined;
  let number = 0;
  return (
    <section
      aria-labelledby="backfill-plan"
      aria-live="polite"
      data-backfill-plan=""
      className="flex max-h-[40%] shrink-0 flex-col gap-2 overflow-y-auto rounded-panel border border-line bg-canvas px-4 py-3"
    >
      <h3 id="backfill-plan" className="m-0 text-label text-ink-subtle uppercase">
        What it will do
      </h3>
      {runs.length === 0 ? (
        <p className="m-0 text-body-sm text-ink-muted">Pick the {many(grain)} to rebuild.</p>
      ) : checked.state === "refused" ? (
        <Notice tone="danger" data-backfill-refused="">
          {checked.words}
        </Notice>
      ) : checked.state === "failed" ? (
        <Notice
          tone="danger"
          action={
            <Button size="small" onClick={onRetry}>
              Try again
            </Button>
          }
        >
          What this backfill would run could not be worked out: {checked.words}
        </Notice>
      ) : (
        <>
          {groups.map((group, at) => (
            <div key={group.run.from} className="flex flex-col gap-1.5">
              {groups.length > 1 ? (
                <span className="text-meta text-ink-muted">
                  Backfill {count(at + 1)} of {count(groups.length)}
                </span>
              ) : null}
              <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
                {group.lines.map((line) => {
                  number += 1;
                  return (
                    <li
                      key={line.key}
                      data-plan-line=""
                      className="flex min-w-0 items-center gap-3 text-body-sm"
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-track font-mono text-code-sm"
                      >
                        {number}
                      </span>
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{line.words}</span>
                      {line.size ? (
                        <span className="shrink-0 text-meta text-ink-muted">{line.size}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
          {grouped && plans ? (
            <div className="border-line border-t pt-2" data-backfill-models="">
              <PlanGroups
                groups={grouped}
                line={(one) => backfillLine(one, unit)}
                summary={backfillSummary(plans)}
              />
            </div>
          ) : null}
          {checked.state === "checking" ? (
            <span className="text-meta text-ink-muted" aria-busy="true">
              Checking…
            </span>
          ) : null}
          <p className="m-0 border-line border-t pt-1.5 text-body-sm text-ink-muted">
            {what} If one fails, the next waits, and Retry starts from it.
            {groups.length > 1
              ? ` The picks that don't follow one another are ${count(groups.length)} backfills, started in order; each waits for the one before.`
              : ""}
          </p>
        </>
      )}
    </section>
  );
}

/**
 * The deployed models a pipeline's backfill covers (#797, decision 0031 §7): each in its folder
 * and in the folders under it, its sub-pipelines, in run order.
 */
export function coveredModels(pipeline: Pipeline, path: string): PipelineNode[] {
  return pipeline.order
    .map((id) => pipeline.nodes.get(id))
    .filter(
      (one): one is PipelineNode =>
        one?.kind === "model" && one.draft !== "new" && isUnder(one.folder, path),
    );
}

/** A model of a pipeline's backfill: how often it runs, or the pause that skips it. */
function backfillLine(one: BackfillPlan["models"][number], unit: Grain): ReactNode {
  const words = one.paused
    ? one.heldBy && one.heldBy !== one.path
      ? `Paused with ${one.heldBy}, so the backfill skips it`
      : "Paused, so the backfill skips it"
    : one.slices === null
      ? "Once, after the last slice of what it reads"
      : `Each ${unit}, ${counted(one.slices, "run")}`;
  return (
    <li key={one.path} data-backfill-model={one.path}>
      <Code>{one.path}</Code> <span className="text-ink-muted">{words}.</span>
    </li>
  );
}

/**
 * What a pipeline's backfill runs, in all its backfills: the models, their runs, what a pause
 * skips, and the row limit, which holds for each model's slice.
 */
function backfillSummary(plans: readonly BackfillPlan[]): string {
  const models = plans[0]?.models ?? [];
  const skipped = models.filter((one) => one.paused).length;
  const running = models.length - skipped;
  const runs = plans.reduce(
    (sum, plan) =>
      sum +
      plan.models.filter((one) => !one.paused).reduce((all, one) => all + (one.slices ?? 1), 0),
    0,
  );
  if (running === 0) {
    return `Nothing runs: a pause holds all ${counted(models.length, "model")}. Resume the pipeline, or the models, to backfill ${models.length === 1 ? "it" : "them"}.`;
  }
  return [
    `It backfills ${counted(running, "model")} in ${counted(runs, "model run")}. Each runs after the models it reads.`,
    skipped > 0
      ? `A pause holds ${counted(skipped, "other model")}, so the backfill skips ${skipped === 1 ? "it" : "them"}.`
      : "",
    "The row limit of one run holds for each model in each slice.",
  ]
    .filter(Boolean)
    .join(" ");
}
