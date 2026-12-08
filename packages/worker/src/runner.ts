/**
 * Runs one attempt of one script, or one task, in a process of its own that the
 * worker can end at any moment. It holds no credential: every call to the
 * control plane is asked of the worker over IPC, and the worker makes it only
 * for this run. A task asks for nothing: what it needs, it is given at start.
 */

import { pathToFileURL } from "node:url";
import { format } from "node:util";
import type { BundleManifest } from "@volvel/manifest";
import type { ScriptContext } from "@volvel/sdk";
import {
  type Bound,
  buildContext,
  connectorFor,
  type Job,
  type Loaded,
  type LogEntry,
  type TaskJob,
} from "./context.js";
import {
  ipcLanding,
  type LandingCall,
  type LandingReply,
  type LandingTransport,
} from "./landing.js";
import { codeModelOf, landModel, previewModel } from "./model.js";
import type {
  ReadColumn,
  ServedSource,
  SourceAllowance,
  SourceRow,
  SourceTable,
} from "./source.js";

/** What the worker sends. */
export type ToRunner =
  | { t: "start"; job: Job; bundleFile: string; manifests: BundleManifest[] }
  | {
      t: "task";
      job: TaskJob;
      bundleFile?: string;
      manifests?: BundleManifest[];
      /** The connection the task is about, read by the worker. */
      bound?: Bound;
      /** The data source an `extract`, `describe-source` or `read-source` task reads, read by the worker. */
      source?: ServedSource;
      /** What private addresses the source may be at, for a managed worker. */
      sourceAllowance?: SourceAllowance;
    }
  | { t: "reply"; id: number; result?: unknown; error?: string }
  /** The answer to a landing call (decision 0016 §8). */
  | { t: "landed"; id: number; reply: LandingReply }
  | { t: "abort"; message: string };

/** What the runner sends back. */
export type FromRunner =
  | { t: "call"; id: number; method: "GET" | "POST"; path: string; body?: unknown }
  /** A landing call: a chunk's bytes travel as a buffer, not as JSON. */
  | { t: "land"; id: number; call: LandingCall }
  | { t: "log"; entry: LogEntry }
  | { t: "done"; output: unknown }
  | { t: "failed"; error: { message: string; stack?: string; described?: unknown } };

/**
 * What crosses to the worker is what JSON would carry, as before the channel took buffers: a
 * call's body and a log line's fields are made plain here, so a Date is its text and a class's
 * `toJSON` is used. Only a landing call's chunk is sent as bytes.
 */
const plain = (value: unknown) =>
  value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as unknown);

const send = (message: FromRunner) =>
  new Promise<void>((resolve) => {
    if (!process.send) return resolve();
    let made = message;
    if (message.t === "call" && message.body !== undefined) {
      made = { ...message, body: plain(message.body) };
    } else if (message.t === "log") {
      made = { ...message, entry: plain(message.entry) as LogEntry };
    }
    process.send(made, undefined, {}, () => resolve());
  });

const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (e: Error) => void }
>();
let next = 0;
const landingCalls = new Map<number, (reply: LandingReply) => void>();

/**
 * The landing of the job in this process (decision 0016 §8), through its worker. A task that
 * lands a model run's rows (an extract's, #521) or a code model's run (#517) writes its rows
 * with `Lander` or `landRows` over it.
 */
export function runnerLanding(): LandingTransport {
  return ipcLanding(
    (call) =>
      new Promise<LandingReply>((resolve) => {
        next += 1;
        landingCalls.set(next, resolve);
        void send({ t: "land", id: next, call });
      }),
  );
}
const abort = new AbortController();
let finished = false;

async function finish(message: FromRunner) {
  if (finished) return;
  finished = true;
  await send(message);
}

function failure(error: unknown) {
  const caught = error instanceof Error ? error : new Error(String(error));
  // An extract's check that found its table changed says what it read (decision 0026 §3).
  const described = (caught as { described?: unknown }).described;
  return {
    message: caught.message,
    ...(caught.stack ? { stack: caught.stack } : {}),
    ...(described !== undefined ? { described: JSON.parse(JSON.stringify(described)) } : {}),
  };
}

/**
 * `console.log` and its kin write to the run's log, where the control plane masks what the
 * run was given before it is kept or shown. Nothing goes to the process's own output.
 */
function routeConsole(write: (entry: LogEntry) => void) {
  const levels = {
    log: "info",
    info: "info",
    debug: "debug",
    warn: "warn",
    error: "error",
    trace: "debug",
  } as const;
  for (const [method, level] of Object.entries(levels)) {
    (console as unknown as Record<string, unknown>)[method] = (...args: unknown[]) =>
      write({ time: new Date().toISOString(), level, message: format(...args) });
  }
}

async function run(job: Job, bundleFile: string, manifests: BundleManifest[]) {
  try {
    routeConsole((entry) => {
      void send({ t: "log", entry });
    });
    const exports = (await import(pathToFileURL(bundleFile).href)) as Record<string, unknown>;
    if (job.model) {
      await runModel(job, exports, manifests);
      return;
    }
    const script = exports[job.script.entry] as
      | { execute?: (input: unknown, ctx: ScriptContext) => Promise<unknown> }
      | undefined;
    if (typeof script?.execute !== "function") {
      throw new Error(`The bundle does not export a script named "${job.script.entry}".`);
    }
    const output = await script.execute(job.input, contextOf(job, exports, manifests));
    // What crosses back is what the control plane would store: JSON.
    await finish({
      t: "done",
      output: output === undefined ? undefined : JSON.parse(JSON.stringify(output)),
    });
  } catch (error) {
    await finish({ t: "failed", error: failure(error) });
  }
}

/** The context a run's code is handed: every reach outside goes through its worker. */
function contextOf(job: Job, exports: Record<string, unknown>, manifests: BundleManifest[]) {
  return buildContext({
    job,
    loaded: { exports, manifests },
    signal: abort.signal,
    write: (entry) => {
      void send({ t: "log", entry });
    },
    call: <T>(method: "GET" | "POST", path: string, body?: unknown) =>
      new Promise<T>((resolve, reject) => {
        next += 1;
        waiting.set(next, { resolve: resolve as (value: unknown) => void, reject });
        void send({ t: "call", id: next, method, path, ...(body === undefined ? {} : { body }) });
      }),
  });
}

/**
 * A code model's run, or a preview of its draft (decision 0017 §4, §8): the same import, the same
 * `rows(ctx)` and the same check of each row; a run lands the rows, a preview returns them.
 */
async function runModel(job: Job, exports: Record<string, unknown>, manifests: BundleManifest[]) {
  const model = codeModelOf(exports, job.script.entry);
  const ctx = contextOf(job, exports, manifests);
  const output = job.preview
    ? await previewModel(model, ctx, job.preview)
    : await landModel(model, ctx, runnerLanding(), abort.signal);
  await finish({ t: "done", output: JSON.parse(JSON.stringify(output)) });
}

/** What `describe` finds in code that declares nothing. */
const NOTHING_DECLARED = {};

async function task(message: Extract<ToRunner, { t: "task" }>) {
  try {
    const { job, bound } = message;
    const loaded: Loaded | undefined = message.bundleFile
      ? {
          exports: (await import(pathToFileURL(message.bundleFile).href)) as Record<
            string,
            unknown
          >,
          manifests: message.manifests ?? [],
        }
      : undefined;
    let result: unknown;
    if (job.kind === "describe-source") {
      result = await describeSource(message);
    } else if (job.kind === "read-source") {
      if (!message.source) throw new Error("The task names no data source.");
      // Loaded only here, as the reader is: every run starts a runner.
      const { readSource } = await import("./read-source.js");
      result = await readSource(job.request, message.source, {
        allowance: message.sourceAllowance,
      });
    } else if (job.kind === "extract") {
      if (!message.source) throw new Error("The task names no data source.");
      // Loaded only here, as the reader is: every run starts a runner.
      const { extractRequest, runExtract } = await import("./extract.js");
      result = await runExtract(extractRequest(job.request), message.source, runnerLanding(), {
        allowance: message.sourceAllowance,
        signal: abort.signal,
      });
    } else if (job.kind === "describe") {
      // The bundle's own helper turns the script's `input` and `output` into JSON Schema,
      // with the zod it was built with.
      const describe = loaded?.exports.__vx_describe;
      result =
        typeof describe === "function"
          ? await (describe as (entry: string) => unknown)(String(job.request.entry))
          : NOTHING_DECLARED;
    } else {
      if (!bound) throw new Error("The task names no connection.");
      const connector = connectorFor(loaded, bound.connector);
      if (job.kind === "deliver") {
        if (bound.connector !== "http") {
          throw new Error(
            `A notification goes through an http connection, not a ${bound.connector} one.`,
          );
        }
        const client = connector.create(bound.config, bound.credential, abort.signal) as {
          post(path: string, json: unknown): Promise<{ status: number }>;
        };
        const response = await client.post("", job.request.payload);
        result = { status: response.status };
      } else {
        const started = performance.now();
        const latency = () => Math.round(performance.now() - started);
        try {
          let found: { status?: number; message?: string };
          if (connector.test) {
            found = await connector.test(bound.config, bound.credential, abort.signal);
          } else {
            connector.create(bound.config, bound.credential, abort.signal);
            found = { message: "The connector has no test of its own. Its client was made." };
          }
          result = { ok: true, ...found, latencyMs: latency() };
        } catch (error) {
          const status = (error as { status?: unknown }).status;
          result = {
            ok: false,
            ...(typeof status === "number" ? { status } : {}),
            // A connector's own words are shown. A fault in it is not: it is not a finding about the connection.
            message:
              error instanceof TypeError || error instanceof RangeError
                ? `The ${bound.connector} connector could not read this connection's settings, so it was not tried. Check them and try again.`
                : ((error as Error).message ?? String(error)),
            latencyMs: latency(),
          };
        }
      }
    }
    await finish({
      t: "done",
      output: result === undefined ? null : JSON.parse(JSON.stringify(result)),
    });
  } catch (error) {
    await finish({ t: "failed", error: failure(error) });
  }
}

/** What a `describe-source` task finds: the tables it named, as the source has them now. */
export interface SourceDescription {
  tables: SourceTable[];
  /** When they were read. */
  at: string;
  /**
   * For the extract editor's preview (#527): a few rows of one table, read with the columns and
   * conversions the task names, or why they could not be. A sample that fails leaves the
   * description good, so a column gone since is said and the table's columns are read anew.
   */
  sample?: { table: string; rows: SourceRow[] } | { table: string; error: string };
}

/** The most rows a preview's sample holds. */
const MOST_SAMPLE_ROWS = 100;

/** The sample a `describe-source` task is asked for, checked: the control plane wrote it, not this process. */
export function sampleAsked(
  request: Record<string, unknown>,
): { table: string; columns: ReadColumn[]; rows: number } | undefined {
  const sample = request.sample as Record<string, unknown> | undefined;
  if (!sample || typeof sample.table !== "string" || !Array.isArray(sample.columns))
    return undefined;
  const columns = sample.columns.flatMap((column): ReadColumn[] => {
    const one = (column ?? {}) as Record<string, unknown>;
    if (typeof one.name !== "string") return [];
    const conversion = one.conversion as ReadColumn["conversion"] | undefined;
    return [{ name: one.name, ...(conversion ? { conversion } : {}) }];
  });
  if (columns.length === 0) return undefined;
  const rows = Number(sample.rows);
  return {
    table: sample.table,
    columns,
    rows: Number.isInteger(rows) && rows > 0 ? Math.min(rows, MOST_SAMPLE_ROWS) : 20,
  };
}

/** The most tables one description holds. */
const MOST_TABLES = 500;

/**
 * The most names one list of a schema's tables holds (#607): 3,000 names of 63 bytes, with their
 * column counts, are under the 256 KB a task's result may be.
 */
const MOST_LISTED = 3_000;

/** What a `describe-source` task asked for a list finds: a part of the schema's tables, by name. */
export interface SourceList {
  /** The tables' names, in order, past the one the task named. */
  names: string[];
  /** About how many bytes each one's description is, in the same order. */
  sizes: number[];
  /** Whether the schema has more tables past the last one listed. */
  more: boolean;
  at: string;
}

/** The list a `describe-source` task asks for, checked: the tables past `after`, if it names one. */
export function listAsked(request: Record<string, unknown>): { after?: string } | undefined {
  const list = request.list as Record<string, unknown> | undefined;
  if (!list || typeof list !== "object") return undefined;
  return typeof list.after === "string" ? { after: list.after } : {};
}

/**
 * Reads the columns of a source's tables (decision 0018 §5): the ones the task names, or all of
 * the source's schema. The one type map is the control plane's to apply: what is sent is what the
 * source's catalog says.
 */
async function describeSource(message: Extract<ToRunner, { t: "task" }>) {
  const { job, source } = message;
  const path = job.request.source;
  if (!source || typeof path !== "string") throw new Error("The task names no data source.");
  const named = Array.isArray(job.request.tables)
    ? job.request.tables.filter((table): table is string => typeof table === "string")
    : undefined;
  // Loaded only here: every run starts a runner, and only this task reads a source.
  const { openSourceReader } = await import("./source.js");
  const reader = openSourceReader(path, source, { allowance: message.sourceAllowance });
  try {
    const list = listAsked(job.request);
    if (list) {
      // One more than a part holds says whether there are more.
      const found = await reader.list({ ...list, most: MOST_LISTED + 1 });
      const part = found.slice(0, MOST_LISTED);
      return {
        names: part.map((table) => table.name),
        sizes: part.map((table) => table.size),
        more: found.length > MOST_LISTED,
        at: new Date().toISOString(),
      } satisfies SourceList;
    }
    const tables = await reader.describe(named);
    const asked = sampleAsked(job.request);
    let sample: SourceDescription["sample"];
    if (asked) {
      try {
        sample = {
          table: asked.table,
          rows: await reader.sample(asked.table, asked.columns, asked.rows),
        };
      } catch (error) {
        // In the source's words: a column gone since, a table its user may not read.
        sample = { table: asked.table, error: (error as Error).message ?? String(error) };
      }
    }
    return {
      tables: tables.slice(0, MOST_TABLES),
      at: new Date().toISOString(),
      ...(sample ? { sample } : {}),
    } satisfies SourceDescription;
  } finally {
    await reader.close();
  }
}

process.on("message", (message: ToRunner) => {
  if (message.t === "start") {
    void run(message.job, message.bundleFile, message.manifests);
  } else if (message.t === "task") {
    void task(message);
  } else if (message.t === "reply") {
    const pending = waiting.get(message.id);
    if (!pending) return;
    waiting.delete(message.id);
    if (message.error !== undefined) pending.reject(new Error(message.error));
    else pending.resolve(message.result);
  } else if (message.t === "landed") {
    const pending = landingCalls.get(message.id);
    if (!pending) return;
    landingCalls.delete(message.id);
    pending(message.reply);
  } else if (message.t === "abort") {
    abort.abort(new Error(message.message));
  }
});

// A script's stray failure ends its own attempt, and nothing else.
process.on("uncaughtException", (error) => {
  void finish({ t: "failed", error: failure(error) });
});
process.on("unhandledRejection", (error) => {
  void finish({ t: "failed", error: failure(error) });
});
// Without its worker there is no one to report to.
process.on("disconnect", () => process.exit(1));
