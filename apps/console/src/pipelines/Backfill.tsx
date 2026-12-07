import { Button, CheckboxField, DateField, Notice, SelectField, SideSheet } from "@volvel/ui";
import { History } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { permissionTo } from "../kit/Can.tsx";
import { count, counted, listOf, roughlyCounted } from "../kit/format.ts";
import { Loading } from "../kit/LoadState.tsx";
import { ImpactPreview, type ImpactTable } from "../kit/pipelines.tsx";
import { Code } from "../kit/status.tsx";
import { navigate } from "../router.tsx";
import type { Pipeline, PipelineNode } from "./graph.ts";
import { type BackfillRange, rangeWords, sliceDays } from "./runs.ts";

/**
 * The backfill dialog (#530, decision 0019 §6): the console's twin of `volvel run <model> --from
 * --until [--slice] [--downstream] [--check]` and of `POST …/models/run` with `range`. A person
 * chooses the days and the slice, reads what the backfill would run before it starts (its
 * slices, the models, what each model's last comparable run wrote, and what happens to the rows
 * of the range), and starts it; its page then follows the slices. What it would run is the
 * instance's own answer to a check of the same request, so the dialog refuses what the start
 * would refuse, in the same words, with the limit named.
 *
 * It is the run preview's sheet, with the same impact preview (POLISH-002), started from the Run
 * section of the pipeline graph's drawer, and with `ModelBackfill` from the model editor, a derived
 * table's page and its partition grid, from a tablet's width up.
 */

export type SliceGrain = BackfillRange["slice"];

/** What a backfill opens on, when it is not the last 7 days of the model alone. */
export interface BackfillStart {
  from: string;
  to: string;
  downstream?: boolean | undefined;
}

/** What `POST …/models/run` with `check: true` answers. */
export interface BackfillPlan {
  range: BackfillRange | null;
  slices: number;
  most: number;
  modelRuns: number;
  /** The backfill in words, as the assistant's card says it, paths and days in backticks. */
  words: string | null;
  models: {
    path: string;
    slices: number | null;
    paused: boolean;
    last: {
      written: number;
      given: number;
      slice: { from: string; to: string } | null;
      grain: SliceGrain | null;
      finishedAt: string | null;
    } | null;
  }[];
}

/** A day as `YYYY-MM-DD`, in UTC: slices are cut at midnight UTC. */
const ymd = (at: Date) => at.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

/**
 * The quick picks: the last 7 days, ending yesterday (today is not over), and the last calendar
 * month. Days in UTC, as the slices are.
 */
export function quickRange(pick: "week" | "month", now = new Date()): { from: string; to: string } {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (pick === "week") {
    return { from: ymd(new Date(today - 7 * DAY_MS)), to: ymd(new Date(today - DAY_MS)) };
  }
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  return { from: ymd(first), to: ymd(last) };
}

const GRAINS: { value: SliceGrain; label: string }[] = [
  { value: "day", label: "A day" },
  { value: "week", label: "A week, Monday to Sunday" },
  { value: "month", label: "A month" },
];

/** "a day", "a week", "a month": a slice, in a sentence. */
const aGrain = (grain: SliceGrain) => `a ${grain}`;

/** What a slice of a model does to the rows of its days, said before the backfill starts. */
export function sliceWrites(node: PipelineNode, grain: SliceGrain): ReactNode {
  const by = node.incremental?.by ? <Code>{node.incremental.by}</Code> : "its column";
  if (node.partition) {
    return (
      <>
        Each slice rewrites its {node.partition} whole: the rows of those days are written again,
        and the rows outside the range are kept.
      </>
    );
  }
  switch (node.writeMode ?? "replace") {
    case "merge":
      return (
        <>
          Each slice reads the rows whose {by} is in its days and merges them on{" "}
          {(node.mergeKey ?? []).map((key, at, all) => (
            <span key={key}>
              {at === 0 ? "" : at === all.length - 1 ? " and " : ", "}
              <Code>{key}</Code>
            </span>
          ))}
          : rows outside the range are kept.
        </>
      );
    case "history":
      // A history is filled in time order (decision 0020, #512's note for this dialog).
      return (
        <>
          Each slice writes its days as history, oldest first. A slice with changes dated before the
          current versions fails, and the slices after it wait for a retry.
        </>
      );
    default:
      return (
        <>
          Each slice replaces the rows whose {by} is in its days, {aGrain(grain)} at a time: rows
          outside the range are kept.
        </>
      );
  }
}

type LastRun = BackfillPlan["models"][number]["last"];

/** The last run, when it is a slice of this grain: the only guide to what a slice writes (#572). */
function sameGrain(last: LastRun, grain: SliceGrain) {
  return last?.slice && last.grain === grain ? { written: last.written, slice: last.slice } : null;
}

/**
 * About how many rows a backfill's slices write: what the last slice of the same grain wrote, once
 * for each slice. Null when no slice of that grain has run: never the table's size, nor what a
 * whole run wrote (#572).
 */
export function guideRows(last: LastRun, slices: number, grain: SliceGrain): number | null {
  const one = sameGrain(last, grain);
  return one ? one.written * slices : null;
}

/**
 * What the last slice of the same grain wrote, as a guide, and about how many rows the range's
 * slices write. Null, so nothing is said, when no slice of that grain has run (#572).
 */
export function guideWords(last: LastRun, slices: number, grain: SliceGrain): string | null {
  const one = sameGrain(last, grain);
  if (!one) return null;
  const wrote = `Its last slice by ${grain}, ${sliceDays(one.slice)}, wrote ${counted(one.written, "row")}.`;
  return slices > 1 && one.written > 0
    ? `${wrote} As a guide, ${counted(slices, "slice")} like it write ${roughlyCounted(one.written * slices, "row")}.`
    : wrote;
}

/** Words with `code` in backticks, as the instance writes them: each set as code. */
export function Backticked({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, at) =>
        at % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, in order
          <Code key={at}>{part}</Code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** What the sheet is checking or was told. */
type Checked =
  | { state: "idle"; problem?: string }
  | { state: "checking" }
  | { state: "planned"; plan: BackfillPlan }
  | { state: "refused"; words: string }
  | { state: "failed"; words: string };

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
  /** Counts each opening: each starts from the days it is given, not from the last one's. */
  opening?: number;
  open: boolean;
  onClose: () => void;
  /** The impact of a run of these models, as the run preview says it (POLISH-002). */
  impactOf: (paths: string[]) => ImpactTable[];
  /** The graph shows drafts: a backfill runs what is deployed. */
  drafts: boolean;
  mayRun: boolean;
  /**
   * Days to open on, and whether what reads it runs too: the partition grid's cells (#529). Left
   * out, the last 7 days, the model alone.
   */
  initial?: BackfillStart | undefined;
}) {
  const node = model ? rest.pipeline.nodes.get(model) : undefined;
  if (!node) return null;
  return <BackfillForm key={`${node.id}:${opening}`} node={node} {...rest} />;
}

export const MAY_NOT_RUN_BACKFILL = `Starting a backfill takes ${permissionTo("model_run:write")} in this workspace. Ask whoever manages roles in this tenant.`;

function BackfillForm({
  root,
  link,
  pipeline,
  node,
  open,
  impactOf,
  drafts,
  mayRun,
  initial,
  onClose,
}: {
  root: string;
  link: string;
  pipeline: Pipeline;
  node: PipelineNode;
  open: boolean;
  impactOf: (paths: string[]) => ImpactTable[];
  drafts: boolean;
  mayRun: boolean;
  initial?: BackfillStart | undefined;
  onClose: () => void;
}) {
  const start = initial ?? quickRange("week");
  const [from, setFrom] = useState(start.from);
  const [to, setTo] = useState(start.to);
  // A partitioned model's slice is its grain, and no other is offered (decision 0021 §3).
  const [slice, setSlice] = useState<SliceGrain>(node.partition ?? "day");
  const [downstream, setDownstream] = useState(initial?.downstream === true);
  const [checked, setChecked] = useState<Checked>({ state: "idle" });
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string>();
  const [again, setAgain] = useState(0);
  const readers = node.readBy.length;

  const request = {
    model: node.id,
    range: { from, to },
    ...(node.partition ? {} : { slice }),
    ...(downstream ? { downstream: true } : {}),
  };
  const key = JSON.stringify(request);
  const asked = useRef(0);
  // Checked again a moment after each change: what the instance would run, or why it would not.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the request; `again` asks once more
  useEffect(() => {
    setRefused(undefined);
    if (!open) return;
    if (!from || !to) {
      setChecked({ state: "idle", problem: "Choose the first and the last day." });
      return;
    }
    setChecked({ state: "checking" });
    const mine = ++asked.current;
    const timer = setTimeout(() => {
      api
        .post<{ plan: BackfillPlan }>(`${root}/models/run`, { ...request, check: true })
        .then(({ plan }) => {
          if (mine === asked.current) setChecked({ state: "planned", plan });
        })
        .catch((caught: unknown) => {
          if (mine !== asked.current) return;
          // The instance's refusal, in its words: a range past the limit, a model that cannot be
          // backfilled, a range before what a partitioned model keeps.
          const refusal = caught instanceof ApiError && caught.status >= 400 && caught.status < 500;
          setChecked({ state: refusal ? "refused" : "failed", words: failureText(caught) });
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [key, root, again, open]);

  const plan = checked.state === "planned" ? checked.plan : undefined;
  const paths = plan?.models.map((one) => one.path) ?? [];
  const startBackfill = async () => {
    setStarting(true);
    setRefused(undefined);
    try {
      const { pipelineRun } = await api.post<{ pipelineRun: { id: string } }>(
        `${root}/models/run`,
        request,
      );
      onClose();
      notify.success(
        plan ? `Started a backfill of ${counted(plan.slices, "slice")}.` : "Started a backfill.",
      );
      // Its page follows the slices as they end.
      navigate(`${link}/pipeline-runs/${pipelineRun.id}`);
    } catch (caught) {
      // Said where the person is looking; what was typed stays (POLISH-012).
      setRefused(failureText(caught));
    } finally {
      setStarting(false);
    }
  };

  const widened =
    plan?.range && (plan.range.from !== from || plan.range.to !== to) ? plan.range : undefined;

  const footer = (
    <div className="flex flex-col gap-2">
      {drafts ? (
        <p className="m-0 text-meta text-ink-muted">
          A backfill runs what is deployed, not what a draft changes.
        </p>
      ) : null}
      {refused ? (
        <Notice tone="danger" data-backfill-start-refused="">
          {refused}
        </Notice>
      ) : null}
      {mayRun ? null : (
        <p className="m-0 text-meta text-ink-muted" id="backfill-unavailable">
          {MAY_NOT_RUN_BACKFILL}
        </p>
      )}
      <span className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={!mayRun || starting || !plan}
          {...(mayRun ? {} : { "aria-describedby": "backfill-unavailable" })}
          onClick={() => void startBackfill()}
        >
          <History size={14} aria-hidden />
          {starting ? "Starting…" : plan ? `Backfill ${counted(plan.slices, "slice")}` : "Backfill"}
        </Button>
        <Button onClick={onClose}>Close</Button>
      </span>
    </div>
  );

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={`Backfill ${node.id}`}
      description="Runs the model over the days chosen, a slice at a time."
      size="wide"
      footer={footer}
    >
      <div className="flex min-w-0 flex-col gap-5" data-backfill="">
        <form
          aria-label="The range"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (plan && mayRun && !starting) void startBackfill();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <DateField label="From" name="from" value={from} onChange={setFrom} required max={to} />
            <DateField
              label="To, included"
              name="to"
              value={to}
              onChange={setTo}
              required
              min={from}
            />
          </div>
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-meta text-ink-muted">Quick picks:</span>
            <Button
              size="small"
              onClick={() => {
                const range = quickRange("week");
                setFrom(range.from);
                setTo(range.to);
              }}
            >
              Last 7 days
            </Button>
            <Button
              size="small"
              onClick={() => {
                const range = quickRange("month");
                setFrom(range.from);
                setTo(range.to);
              }}
            >
              Last month
            </Button>
          </span>
          <p className="m-0 text-meta text-ink-muted">
            Both days are included. Days start at midnight UTC.
          </p>
          {node.partition ? (
            <p className="m-0 text-body-sm" data-backfill-grain={node.partition}>
              It is partitioned by {node.partition}, so it is backfilled {aGrain(node.partition)} at
              a time, and the range is widened to whole {node.partition}s.
            </p>
          ) : (
            <SelectField
              name="slice"
              label="Slice"
              hint="Each slice is a model run that reads and writes only its days."
              value={slice}
              onChange={(value) => setSlice(value as SliceGrain)}
              options={GRAINS}
            />
          )}
          <CheckboxField
            name="downstream"
            label="With what reads it"
            checked={downstream}
            disabled={readers === 0}
            onChange={setDownstream}
            hint={
              readers === 0
                ? "No model reads it, so it is backfilled alone."
                : `An incremental model that reads it runs the same slices; any other runs once, after the last. ${counted(readers, "model")} ${readers === 1 ? "reads" : "read"} it directly.`
            }
          />
        </form>

        <section aria-label="What it would run" aria-live="polite" className="flex flex-col gap-3">
          {checked.state === "idle" ? (
            <p className="m-0 text-ink-muted">{checked.problem}</p>
          ) : checked.state === "checking" ? (
            <Loading what="what this backfill would run" lines={2} />
          ) : checked.state === "refused" ? (
            <Notice tone="danger" data-backfill-refused="">
              {checked.words}
            </Notice>
          ) : checked.state === "failed" ? (
            <Notice
              tone="danger"
              action={
                <Button size="small" onClick={() => setAgain((n) => n + 1)}>
                  Try again
                </Button>
              }
            >
              What this backfill would run could not be worked out: {checked.words}
            </Notice>
          ) : plan?.range ? (
            <>
              <p className="m-0" data-backfill-summary="">
                {/* The assistant's card says the same words (`backfillWords`, #531). */}
                {plan.words ? <Backticked text={plan.words} /> : null} A slice that does not succeed
                stops the slices after it, and a retry runs only those.
              </p>
              {widened ? (
                <Notice tone="info">
                  Widened to whole {widened.slice}s: {rangeWords(widened)}.
                </Notice>
              ) : null}
              <p className="m-0 text-meta text-ink-muted">
                At most {count(plan.most)} slices in one backfill, on this instance.
              </p>
              {plan.models.some((one) => one.paused) ? (
                <Notice tone="attention">
                  {listOf(plan.models.filter((one) => one.paused).map((one) => one.path))}{" "}
                  {plan.models.filter((one) => one.paused).length === 1 ? "is" : "are"} paused, so
                  skipped: the models after it read the rows it has.
                </Notice>
              ) : null}
              <ImpactPreview
                action="backfill"
                link={link}
                tables={impactOf(paths).map((table) => {
                  const one = plan.models.find((each) => each.path === table.path);
                  const model = pipeline.nodes.get(table.path);
                  // What a table holds is not what a backfill writes: a sliced model's rows are its
                  // slices' guide, and a model that runs once says none (#572).
                  if (!one || !model) return { ...table, rows: null };
                  if (one.slices === null) {
                    // Not cut into slices: one run of it, as any run of it, after the last slice.
                    return {
                      ...table,
                      rows: null,
                      about: (
                        <span className="flex flex-col gap-1" data-backfill-model={table.path}>
                          <span>Runs once, after the last slice of what it reads.</span>
                          {table.about}
                        </span>
                      ),
                    };
                  }
                  // A slice keeps the rows outside its days: nothing is rebuilt from scratch.
                  const grain = plan.range?.slice ?? slice;
                  const guide = guideWords(one.last, one.slices, grain);
                  return {
                    ...table,
                    rows: guideRows(one.last, one.slices, grain),
                    fromScratch: false,
                    why: undefined,
                    about: (
                      <span className="flex flex-col gap-1" data-backfill-model={table.path}>
                        <span>
                          {counted(one.slices, "slice")}. {sliceWrites(model, grain)}
                        </span>
                        {guide ? <span className="text-ink-muted">{guide}</span> : null}
                      </span>
                    ),
                  };
                })}
              />
            </>
          ) : null}
        </section>
      </div>
    </SideSheet>
  );
}
