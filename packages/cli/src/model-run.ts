import { parseArgs } from "node:util";
import { runTitleText } from "@volvel/manifest";
import { trimSlashes } from "@volvel/markup/slashes";
import {
  type ApiReply,
  type Io,
  loadSettings,
  locate,
  refusal,
  request,
  type Settings,
} from "./cli.js";
import { CliError, Stopped, Unfinished } from "./errors.js";
import { EXIT, followCommand, goesOn, interruptible, lookPatiently } from "./follow.js";

interface ModelRun {
  id: string;
  path: string;
  /** In a backfill, the slice it read: its first and last days, both included. */
  slice?: { at: number; from: string; to: string } | null;
  status: string;
  /** Null counts when nothing was kept: its tests failed and the write was rolled back. */
  rows: { inserted: number | null; updated: number | null; deleted: number | null } | null;
  /** For an incremental model: the column it read by, its window, and the highest value kept. */
  window?: { by: string; from: string | null; to: string | null; watermark: string | null } | null;
  writeMode?: string;
  /** How it read and wrote, as its model said when it started (#625). Null before 0.12. */
  reads?: { key: string[]; by: string | null; lookback: string | number | null } | null;
  /** For an extract: the source table its worker read, and the snapshot it read it in. */
  snapshot?: {
    source: string;
    table: string;
    at: string | null;
    rows: number | null;
    /** SQL Server's: whether the read was one moment, or row by row (decision 0023 §5). */
    isolation?: string;
    /** What a read that was not one moment says. */
    note?: string;
  } | null;
  error: { code: string; message: string } | null;
  /** How its tests went: null or empty when none ran. */
  tests?: TestResult[] | null;
}

/** One test of a model run, as the instance records it. */
interface TestResult {
  test: { type: string; name?: string; description?: string };
  passed: boolean;
  failing: number;
  sample: Record<string, unknown>[];
  /** A SQL test's columns, in the order its SELECT gives them. */
  columns?: string[];
}

/**
 * The rows that broke each failed SQL test of a run (#629): its name, what it means, how many,
 * and the first ones, a line each, as `name=value` in the order the test's SELECT gives them.
 */
export function failedRuleLines(tests: readonly TestResult[] | null | undefined): string[] {
  return (tests ?? []).flatMap((one) => {
    if (one.passed || one.test.type !== "sql") return [];
    const rows = one.failing === 1 ? "1 row" : `${one.failing.toLocaleString("en-US")} rows`;
    const shown = one.sample.length < one.failing ? ` The first ${one.sample.length}:` : "";
    const columns = one.columns ?? [...new Set(one.sample.flatMap((row) => Object.keys(row)))];
    return [
      `  ${one.test.name}: ${rows} break it.${one.test.description ? ` ${one.test.description}` : ""}${shown}`,
      ...one.sample.map(
        (row) =>
          `    ${columns
            .map((name) => {
              const value = row[name];
              const said =
                value === null || value === undefined
                  ? "empty"
                  : typeof value === "object"
                    ? JSON.stringify(value)
                    : String(value);
              return `${name}=${said}`;
            })
            .join("  ")}`,
      ),
    ];
  });
}

/** A backfill's range: its first and last days, both included, and its slice. */
interface Range {
  from: string;
  to: string;
  slice: "day" | "week" | "month";
}

interface PipelineRun {
  id: string;
  status: string;
  fullRefresh?: boolean;
  range?: Range | null;
  model: string;
  models: string[];
  /** A run of a whole pipeline: its folder (#673). Absent from an older instance. */
  pipeline?: string | null;
  /** That pipeline's title when the run started (#812). Absent from an older instance. */
  pipelineTitle?: string | null;
  upstream?: boolean;
  /** Null while a model of it still runs, also in one that was canceled. */
  finishedAt?: string | null;
  error: string | null;
}

const ENDED_MODEL = new Set([
  "succeeded",
  "failed",
  "tests_failed",
  "blocked",
  "skipped",
  "cancelled",
]);

/** Say "canceled" in what is printed: the instance's status word is "cancelled". */
const said = (status: string) => (status === "cancelled" ? "canceled" : status.replace("_", " "));

/**
 * What an incremental model's run read, as Postgres wrote its bounds, with the lookback and the
 * key the run kept (#625): "Read changed_at from … to …, looking back 1 day. Merged on visit_no."
 * A run made before 0.12 kept neither, and says neither.
 */
export function windowLine(
  window: NonNullable<ModelRun["window"]>,
  full: boolean,
  run: Pick<ModelRun, "reads" | "writeMode"> = {},
): string {
  const lookback =
    run.reads?.by && window.from !== null
      ? `, looking back ${run.reads.lookback === null ? "1 day" : typeof run.reads.lookback === "number" ? run.reads.lookback.toLocaleString("en-US") : run.reads.lookback}`
      : "";
  const read =
    window.from === null
      ? full
        ? "Read every row: a full refresh."
        : `Read every row: its table held no ${window.by} to start from.`
      : window.to === null
        ? `Read ${window.by} from ${window.from} on${lookback}.`
        : `Read ${window.by} from ${window.from} to ${window.to}${lookback}.`;
  const key = run.reads?.key ?? [];
  const keyed =
    key.length === 0
      ? ""
      : run.writeMode === "merge"
        ? ` Merged on ${key.join(", ")}.`
        : run.writeMode === "history"
          ? ` Kept each version by ${key.join(", ")}.`
          : "";
  const said = `${read}${keyed}`;
  return window.watermark === null ? said : `${said} Highest kept: ${window.watermark}.`;
}

/** What an extract's run read of its source: "Read 1,204 rows of old-records.visit at …." */
export function snapshotLine(snapshot: NonNullable<ModelRun["snapshot"]>): string {
  const rows = snapshot.rows ?? 0;
  const read = `Read ${rows.toLocaleString("en-US")} ${rows === 1 ? "row" : "rows"} of ${snapshot.source}.${snapshot.table} as it was at ${snapshot.at}.`;
  return snapshot.note ? `${read} ${snapshot.note}` : read;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A day for a person: "1 March 2026". */
const dayWords = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  return `${day} ${MONTHS[(month as number) - 1]} ${year}`;
};

/** A backfill's range, as the run log says it: "1 to 31 March 2026, by day". */
export function rangeLine(range: Range): string {
  const [fromYear, fromMonth] = range.from.split("-");
  const [toYear, toMonth] = range.to.split("-");
  const days =
    range.from === range.to
      ? dayWords(range.to)
      : fromYear === toYear && fromMonth === toMonth
        ? `${Number(range.from.slice(8))} to ${dayWords(range.to)}`
        : fromYear === toYear
          ? `${dayWords(range.from).replace(` ${fromYear}`, "")} to ${dayWords(range.to)}`
          : `${dayWords(range.from)} to ${dayWords(range.to)}`;
  return `${days}, by ${range.slice}`;
}

/** A model run's name in what is printed: its path, and in a backfill its slice's days. */
const runName = (run: ModelRun) =>
  run.slice
    ? `${run.path} ${run.slice.from === run.slice.to ? run.slice.from : `${run.slice.from} to ${run.slice.to}`}`
    : run.path;

function modelRunLine(run: ModelRun, full: boolean): string {
  const status = said(run.status);
  const name = runName(run);
  if (!ENDED_MODEL.has(run.status)) return `${name}: ${status}`;
  // A slice's window is its days, which its name says already.
  const window = `${run.snapshot?.at ? ` ${snapshotLine(run.snapshot)}` : ""}${run.window && !run.slice ? ` ${windowLine(run.window, full, run)}` : ""}`;
  if (run.error) return `${name}: ${status}. ${run.error.message}${window}`;
  if (run.rows) {
    const { inserted, updated, deleted } = run.rows;
    if (inserted === null) return `${name}: ${status}. Nothing was kept.${window}`;
    return `${name}: ${status}. ${inserted} inserted, ${updated} updated, ${deleted} deleted.${window}`;
  }
  return `${name}: ${status}.${window}`;
}

/** The names `--to` carries: repeated, or separated by commas. */
export function toModels(given: string[] | undefined): string[] {
  return (given ?? [])
    .flatMap((one) => one.split(","))
    .map((one) => one.trim())
    .filter((one) => one !== "");
}

/** What a check answers: what the run would run, with nothing started. */
interface Plan {
  range: Range | null;
  slices: number;
  most: number;
  modelRuns: number;
  models: {
    path: string;
    slices: number | null;
    /** The pipeline it is in: its folder (#763). Absent from an older instance. */
    pipeline?: string;
    paused: boolean;
    /** Why the run leaves it out (#1340). Absent from an older instance. */
    skips?: string | null;
    /** What a run of it now would read, and so rewrite (#673). Absent from an older instance. */
    window?: { by: string; from: string; to: string | null } | null;
    whole?: boolean;
    running?: { pipelineRunId: string; since: string } | null;
    last: { written: number; slice: { from: string; to: string } | null } | null;
    /** For a full refresh of a model that adds rows: the rows its table has, all replaced. */
    rowsReplaced?: number | null;
  }[];
  /** The pipelines the models are in, with their titles (#763). Absent from an older instance. */
  pipelines?: { path: string; title: string | null }[];
}

/** What a run of a model now would rewrite, as a check says it (#673). */
function rewrites(one: Plan["models"][number]): string {
  if (one.window) {
    const { by, from, to } = one.window;
    return to === null
      ? ` Rewrites ${by} from ${from} on.`
      : ` Rewrites ${by} from ${from} to ${to}.`;
  }
  if (one.whole) return " Rewrites its table whole.";
  return one.window === null && one.slices === null ? " Reads every row." : "";
}

/**
 * A pipeline and the sub-pipelines the paths are in (decision 0031 §7): "the pipeline Revenue
 * (revenue) and its sub-pipeline revenue/forecast". A run or a backfill of a pipeline covers its
 * sub-pipelines. The pipeline is named by its title and path, as every place names its run (#812).
 */
export function pipelineWords(
  pipeline: string,
  paths: readonly string[],
  title?: string | null,
): string {
  const subs = [
    ...new Set(
      paths
        .map((one) => (one.includes("/") ? one.slice(0, one.lastIndexOf("/")) : ""))
        .filter((folder) => folder.startsWith(`${pipeline}/`)),
    ),
  ].sort();
  const named = runTitleText({ model: pipeline, pipeline, pipelineTitle: title ?? null });
  if (subs.length === 0) return `the pipeline ${named}`;
  return `the pipeline ${named} and its ${subs.length === 1 ? "sub-pipeline" : "sub-pipelines"} ${subs.join(", ")}`;
}

/** A check's answer, a line for the run and one for each model. */
export function planLines(plan: Plan, pipeline?: string): string[] {
  const runs = plan.modelRuns === 1 ? "1 model run" : `${plan.modelRuns} model runs`;
  const of = pipeline
    ? pipelineWords(
        pipeline,
        plan.models.map((one) => one.path),
        plan.pipelines?.find((one) => one.path === pipeline)?.title,
      )
    : undefined;
  const head = plan.range
    ? `Would backfill${of ? ` ${of},` : ""} ${rangeLine(plan.range)}: ${plan.slices === 1 ? "1 slice" : `${plan.slices} slices`} (at most ${plan.most}), ${runs}. Nothing was started.`
    : `Would run${of ? ` ${of}:` : ""} ${runs}. Nothing was started.`;
  return [
    head,
    ...plan.models.map((one) => {
      if (one.skips && !one.paused) return `  ${one.path}: not run. ${one.skips}`;
      const how =
        one.slices === null
          ? "once, after what it reads"
          : `${one.slices === 1 ? "1 slice" : `${one.slices} slices`}`;
      const last = one.last
        ? ` Its last ${one.last.slice ? `slice, ${one.last.slice.from === one.last.slice.to ? one.last.slice.from : `${one.last.slice.from} to ${one.last.slice.to}`},` : "run"} wrote ${one.last.written} ${one.last.written === 1 ? "row" : "rows"}.`
        : "";
      const running = one.running
        ? ` A run of it is running since ${one.running.since} (pipeline run ${one.running.pipelineRunId}): this one would wait for it.`
        : "";
      return `  ${one.path}: ${how}${one.paused ? ", paused, so skipped" : ""}.${one.paused ? "" : rewrites(one)}${last}${running}`;
    }),
  ];
}

/**
 * What a full refresh replaces: each model that adds rows and whose table has some. Such a table can
 * hold rows its inputs no longer do. None when no such model runs. The console asks from the same check.
 */
function replacedLines(plan: Plan): string[] {
  const full = plan.models.flatMap((one) =>
    one.rowsReplaced ? [{ path: one.path, rows: one.rowsReplaced }] : [],
  );
  if (full.length === 0) return [];
  const it = full.length === 1;
  return [
    `This full refresh replaces every row of ${it ? "a model that adds" : `${full.length} models that add`} rows on each run:`,
    ...full.map(({ path, rows }) => {
      // The instance estimates the rows of a large table.
      const count = `${rows >= 10_000 ? "about " : ""}${rows.toLocaleString("en-US")}`;
      return `  ${path}: ${count} ${rows === 1 ? "row" : "rows"} now`;
    }),
    `Rows that ${it ? "the model no longer gives" : "the models no longer give"} are deleted, and you cannot get them back.`,
  ];
}

/** The slices a backfill may be cut into. */
const SLICES = ["day", "week", "month"];

/**
 * `run <model> --tenant <slug> --workspace <slug>`: starts a run of a deployed model, and of what
 * it asks for, then follows the pipeline run until it ends. `run --pipeline <path>` runs each
 * model of a pipeline (#673). With `--from` and `--until` days, a
 * backfill of that range in slices (decision 0019 §6). A full refresh that replaces the rows of a
 * model that adds rows asks first, at a terminal and without `--yes`. Exits 0 when it succeeded, 1 when it
 * failed, 3 when it was canceled.
 */
export async function runModel(args: string[], io: Io): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tenant: { type: "string" },
      workspace: { type: "string" },
      downstream: { type: "boolean" },
      upstream: { type: "boolean" },
      pipeline: { type: "string" },
      to: { type: "string", multiple: true },
      "no-wait": { type: "boolean" },
      json: { type: "boolean" },
      "full-refresh": { type: "boolean" },
      from: { type: "string" },
      until: { type: "string" },
      slice: { type: "string" },
      check: { type: "boolean" },
      yes: { type: "boolean" },
    },
  });
  const [model, ...extra] = positionals;
  const pipeline = values.pipeline === undefined ? undefined : trimSlashes(values.pipeline.trim());
  if (values.pipeline !== undefined && !pipeline) {
    throw new CliError("--pipeline needs the pipeline's path: its folder, such as revenue.");
  }
  if (pipeline && model) {
    throw new CliError(
      `Run a model or a pipeline, not both: volvel run ${model}, or volvel run --pipeline ${pipeline}.`,
    );
  }
  if (!model && !pipeline) {
    throw new CliError(
      "Say which model: volvel run <model> --tenant <slug> --workspace <slug> [--downstream | --upstream | --to <model>], or which pipeline: volvel run --pipeline <path>.",
    );
  }
  if (extra.length > 0) throw new CliError("Run one model at a time: volvel run <model>.");
  const what = pipeline ? `the pipeline ${pipeline}` : (model as string);
  // A backfill: `--from` and `--until` are its range's first and last days. `--to` names models.
  const range =
    values.from !== undefined || values.until !== undefined ? backfillRange(values) : undefined;
  if (!range && values.slice !== undefined) {
    throw new CliError(
      "--slice is for a backfill: give its range with --from <day> --until <day>.",
    );
  }
  const to = toModels(values.to);
  if (values.to !== undefined && to.length === 0) throw new CliError("--to needs a model.");
  if (range && to.length > 0) {
    throw new CliError(
      "--to and --from cannot be used together. A backfill runs this model, and with --downstream what reads it, over its range.",
    );
  }
  if (values.downstream && to.length > 0) {
    throw new CliError(
      "--downstream and --to cannot be used together. --downstream runs every model that reads this one; --to runs from this model to the models named.",
    );
  }
  if (values.upstream && to.length > 0) {
    throw new CliError(
      "--upstream and --to cannot be used together. --upstream runs every model this one reads, then it; --to runs from this model to the models named.",
    );
  }
  if (values.upstream && range) {
    throw new CliError(
      "--upstream and --from cannot be used together. A backfill runs this model, and with --downstream what reads it, over its range: run what it reads first, then backfill it.",
    );
  }
  // With --from and --until, a pipeline is backfilled whole, its sub-pipelines too (#797).
  if (pipeline && (values.upstream || to.length > 0)) {
    throw new CliError(
      values.upstream
        ? "--pipeline and --upstream cannot be used together. A pipeline's run reads the tables its models read outside it as they are; run one of its models with --upstream instead."
        : "--pipeline and --to cannot be used together. A pipeline runs whole, or with --downstream what reads it.",
    );
  }
  const settings = await loadSettings(io.env);
  const { base } = await locate(settings, values.tenant, values.workspace);
  /** Sends the run, or with `check` asks what it would do, which starts nothing. */
  const send = async (check: boolean): Promise<ApiReply> => {
    const reply = await request(settings.url, `${base}/models/run`, settings.token, {
      method: "POST",
      ...(check
        ? { changes: false }
        : { look: "The console's Runs page, under Operate, shows whether the run was started." }),
      body: {
        ...(pipeline ? { pipeline } : { model }),
        ...(values.downstream ? { downstream: true } : {}),
        ...(values.upstream ? { upstream: true } : {}),
        ...(to.length > 0 ? { to } : {}),
        // Left out, the instance cuts a partitioned model by its partitions, any other by day.
        ...(range ? { range: { from: range.from, to: range.to } } : {}),
        ...(range && values.slice !== undefined ? { slice: range.slice } : {}),
        ...(values["full-refresh"] ? { full: true } : {}),
        ...(check ? { check: true } : {}),
      },
    });
    if (reply.status === 404 && reply.body?.code === "not_found") {
      // The model the instance did not find: the one run, or one named by --to.
      const missing = /The model "([^"]+)"/.exec(String(reply.body?.detail ?? ""))?.[1] ?? model;
      throw new CliError(
        `There is no deployed model "${missing}" in ${values.workspace}. Deploy it first, or check its path.`,
      );
    }
    if (reply.status >= 300) throw refusal(reply, `run ${what}`);
    return reply;
  };
  if (values["full-refresh"] && !values.check && !values.yes) {
    const replaced = replacedLines((await send(true)).body.plan as Plan);
    for (const line of replaced) io.err(line);
    // With no terminal to ask at, such as in CI, the list is a warning and the run starts.
    if (replaced.length > 0 && io.confirm && !(await io.confirm("Run the full refresh?"))) {
      io.err("Nothing was started.");
      return 1;
    }
  }
  const started = await send(values.check === true);
  // A check starts nothing: it says what the run would run, as the console's dialog does (#530).
  if (values.check) {
    const plan = started.body.plan as Plan;
    if (values.json) io.out(JSON.stringify({ plan }));
    else for (const line of planLines(plan, pipeline)) io.out(line);
    return 0;
  }
  const first = started.body.pipelineRun as PipelineRun;
  const again = followCommand(first.id, values);
  if (!values.json) {
    // What it runs: the models asked for, and with `--downstream` or `--to`, the others too.
    const path = `${base}/pipeline-runs/${first.id}`;
    // With --no-wait the command is done: what it runs is said when it can be, and not waited for.
    const detail = values["no-wait"]
      ? await request(settings.url, path, settings.token).catch(() => undefined)
      : await lookPatiently(settings, io, { again })(path);
    const runs =
      detail && detail.status < 300
        ? (detail.body.modelRuns as ModelRun[])
        : first.models.map((path) => ({ path }) as ModelRun);
    const paths = [...new Set(runs.map((one) => one.path))];
    const models = `${paths.length === 1 ? "1 model" : `${paths.length} models`}: ${paths.join(", ")}`;
    // A pipeline's run or backfill names the sub-pipelines it covers (#763, #797).
    const of = pipeline ? pipelineWords(pipeline, paths, first.pipelineTitle) : undefined;
    io.out(
      first.range
        ? `Pipeline run ${first.id}: a backfill${of ? ` of ${of}` : ""}, ${rangeLine(first.range)}: ${models}, ${runs.length === 1 ? "1 run" : `${runs.length} runs`}.`
        : of
          ? `Pipeline run ${first.id}: ${of}, ${models}.`
          : `Pipeline run ${first.id}: ${models}.`,
    );
  }
  if (values["no-wait"]) {
    if (values.json) io.out(JSON.stringify({ pipelineRun: first }));
    return 0;
  }
  const watch = interruptible();
  try {
    const status = await followPipelineRun(settings, base, first.id, io, {
      signal: watch.signal,
      again,
      started: true,
      json: values.json === true,
    });
    return pipelineExit(status as string);
  } finally {
    watch.done();
  }
}

/**
 * Whether a pipeline run has ended. A canceled one ends once its models have: one whose rows were
 * being saved can still succeed. An older instance does not say when, and its status is the end.
 */
const hasEnded = (run: PipelineRun): boolean => run.status !== "running" && run.finishedAt !== null;

/** What a pipeline run's status is as an exit code. One that goes on is not a failure to show. */
export const pipelineExit = (status: string): number =>
  status === "running" ? 0 : (EXIT[status as keyof typeof EXIT] ?? 1);

/**
 * Prints each model run as it starts and ends, until the pipeline run ends, and gives its status.
 * Undefined when the ID is not a pipeline run's and this command did not start it.
 */
export async function followPipelineRun(
  settings: Settings,
  base: string,
  id: string,
  io: Io,
  options: { signal: AbortSignal; again: string; started?: boolean; json?: boolean },
): Promise<string | undefined> {
  const { signal, again, json } = options;
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const look = lookPatiently(settings, io, { again, signal });
  const said_ = new Map<string, string>();
  let known = options.started === true;
  for (;;) {
    const read: ApiReply = await look(`${base}/pipeline-runs/${id}`);
    if (read.status !== 200) {
      if (read.status === 404 && !known) return undefined;
      const why = refusal(read, "read the pipeline run");
      throw known ? new Unfinished(`${why.message}\n${goesOn(again)}`) : why;
    }
    known = true;
    const pipelineRun = read.body.pipelineRun as PipelineRun;
    const modelRuns = read.body.modelRuns as ModelRun[];
    if (!json) {
      for (const one of modelRuns) {
        if (said_.get(one.id) === one.status) continue;
        said_.set(one.id, one.status);
        // Waiting and queued are not news: the run is listed when it starts or ends.
        if (one.status === "waiting" || one.status === "queued") continue;
        io.out(modelRunLine(one, pipelineRun.fullRefresh === true));
        for (const line of failedRuleLines(one.tests)) io.out(line);
      }
    }
    if (hasEnded(pipelineRun)) {
      const status = pipelineRun.status;
      if (json) io.out(JSON.stringify({ pipelineRun, modelRuns }));
      else {
        io.out(
          status === "succeeded"
            ? "Succeeded."
            : `${said(status).replace(/^./, (c) => c.toUpperCase())}.${pipelineRun.error ? ` ${pipelineRun.error}` : ""}`,
        );
      }
      return status;
    }
    if (!signal.aborted) await sleep(1000);
    if (signal.aborted) throw new Stopped(again);
  }
}

/**
 * `runs <id>` for a pipeline run: what it ran and how each model ended. Gives its status
 * (`running` until it has ended), or undefined when the ID is not a pipeline run's.
 */
export async function showPipelineRun(
  settings: Settings,
  base: string,
  id: string,
  json: boolean,
  io: Io,
): Promise<string | undefined> {
  const read = await request(settings.url, `${base}/pipeline-runs/${id}`, settings.token);
  if (read.status === 404) return undefined;
  if (read.status !== 200) throw refusal(read, "read the pipeline run");
  const pipelineRun = read.body.pipelineRun as PipelineRun;
  const modelRuns = read.body.modelRuns as ModelRun[];
  if (json) {
    io.out(JSON.stringify({ pipelineRun, modelRuns }));
    return pipelineRun.status;
  }
  const ended = hasEnded(pipelineRun);
  const kind = pipelineRun.fullRefresh
    ? ", a full refresh"
    : pipelineRun.range
      ? `, a backfill, ${rangeLine(pipelineRun.range)}`
      : "";
  io.out(
    `Pipeline run of ${pipelineRun.pipeline ? `the pipeline ${runTitleText(pipelineRun)}` : pipelineRun.model}${kind}: ${said(pipelineRun.status)}${pipelineRun.error ? `. ${pipelineRun.error}` : ""}${ended || pipelineRun.status === "running" ? "" : ". Not all of its models have ended yet."}`,
  );
  for (const one of modelRuns) {
    io.out(`  ${modelRunLine(one, pipelineRun.fullRefresh === true)}`);
    for (const line of failedRuleLines(one.tests)) io.out(`  ${line}`);
  }
  return ended ? pipelineRun.status : "running";
}

/** A backfill's range from `--from`, `--until` and `--slice`, checked before anything is sent. */
function backfillRange(values: {
  from?: string | undefined;
  until?: string | undefined;
  slice?: string | undefined;
  "full-refresh"?: boolean | undefined;
}): Range {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (values.from === undefined) {
    throw new CliError(
      "A backfill needs its first day too: --from <day>, written YYYY-MM-DD. Both days are included.",
    );
  }
  const from = values.from;
  if (!day.test(from))
    throw new CliError(`--from takes a day, written YYYY-MM-DD: "${from}" is not.`);
  if (values.until === undefined) {
    throw new CliError(
      "A backfill needs its last day too: --until <day>, written YYYY-MM-DD. Both days are included.",
    );
  }
  const until = values.until;
  if (!day.test(until)) {
    throw new CliError(`--until takes a day, written YYYY-MM-DD: "${until}" is not.`);
  }
  const slice = values.slice ?? "day";
  if (!SLICES.includes(slice)) {
    throw new CliError(`--slice is day, week or month: "${slice}" is not.`);
  }
  if (values["full-refresh"]) {
    throw new CliError(
      "--full-refresh and --from cannot be used together. A backfill reads each slice of its range; a full refresh reads every row.",
    );
  }
  return { from, to: until, slice: slice as Range["slice"] };
}

/** Whether `run`'s flags are those of a model run on the instance, not of a script run on this machine. */
export function isModelRun(args: string[]): boolean {
  return args.some((arg) =>
    /^--(tenant|workspace|downstream|upstream|pipeline|to|from|until|slice|no-wait|full-refresh)(=|$)/.test(
      arg,
    ),
  );
}
