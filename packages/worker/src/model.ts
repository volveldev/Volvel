/**
 * A code model's work in the runner (decision 0017 §4, §6, §8): the model's rows from its code,
 * each checked against its declared output, then landed for a run or returned for a preview. A
 * run and a preview share everything up to the rows; they differ only in what they do with them.
 */

import type { ScriptContext, TableClient } from "@volvel/sdk";
import { type LandingTransport, landRows } from "./landing.js";

/** What a code model exports, as `defineModel` and a console code model make it. */
export interface CodeModelExport {
  /** The schema of one row: a zod object, of the zod the bundle was built with. */
  output?: { safeParse?: (value: unknown) => ParseResult };
  rows?: (ctx: ScriptContext) => AsyncIterable<unknown>;
}

interface ParseResult {
  success: boolean;
  data?: unknown;
  error?: { issues?: { path?: PropertyKey[]; message?: string }[]; message?: string };
}

/** What a preview gives back at most (decision 0017 §8). */
export interface PreviewCaps {
  rows: number;
  bytes: number;
}

/** What a preview returns as its run's output. */
export interface PreviewOutput {
  rows: Record<string, unknown>[];
  /** Why it stopped before the code ended: at the most rows, or at the most bytes. */
  stopped: "rows" | "bytes" | null;
}

/** The export of the entry, or why it is not a code model. */
export function codeModelOf(
  exports: Record<string, unknown>,
  entry: string,
): Required<CodeModelExport> {
  const found = exports[entry] as CodeModelExport | undefined;
  if (typeof found?.rows !== "function") {
    throw new Error(`The bundle does not export a model named "${entry}".`);
  }
  if (typeof found.output?.safeParse !== "function") {
    throw new Error(`The model "${entry}" declares no \`output\`: export a z.object of one row.`);
  }
  return found as Required<CodeModelExport>;
}

/** A field's path as zod gives it, said as code names it. */
const fieldOf = (path: readonly PropertyKey[] | undefined) =>
  !path || path.length === 0
    ? "the row"
    : `\`${path
        .map((part) => (typeof part === "number" ? `[${part}]` : String(part)))
        .join(".")
        .replaceAll(".[", "[")}\``;

/**
 * The code's rows, each checked against the declared output with the zod it was built with
 * (decision 0017 §6). The first that does not match stops them, saying its number, its field and
 * zod's words. Each row is given as zod parsed it: fields the output does not declare are left out.
 */
export async function* checkedRows(
  model: Required<CodeModelExport>,
  ctx: ScriptContext,
): AsyncGenerator<Record<string, unknown>> {
  const parse = model.output.safeParse as (value: unknown) => ParseResult;
  let number = 0;
  for await (const row of model.rows(ctx)) {
    number += 1;
    const parsed = parse.call(model.output, row);
    if (!parsed.success) {
      const issue = parsed.error?.issues?.[0];
      throw new Error(
        `Row ${number} does not match the model's output: ${fieldOf(issue?.path)} ${issue?.message ?? parsed.error?.message ?? "is not what the output declares"}.`.replace(
          /\.\.$/,
          ".",
        ),
      );
    }
    yield parsed.data as Record<string, unknown>;
  }
}

const refused = (what: string) => () => {
  throw new Error(what);
};

const NO_WRITE =
  "A model's code reads tables and never writes them: its rows reach its table by being returned.";

/** A table client that reads only: a model's code never writes a table, nor acts as a person. */
function readOnly<Row, Insert>(client: TableClient<Row, Insert>): TableClient<Row, Insert> {
  return {
    find: client.find,
    get: client.get,
    aggregate: client.aggregate,
    insert: refused(NO_WRITE),
    insertMany: refused(NO_WRITE),
    update: refused(NO_WRITE),
    delete: refused(NO_WRITE),
    as: refused(
      "A model's code reads every row, as the workspace: it does not act as a person.",
    ) as TableClient<Row, Insert>["as"],
  };
}

/**
 * A script's context made a model's (decision 0017 §3): tables and data sources read only, and no
 * events or files. The worker and the control plane refuse them as well; this says so first.
 */
export function modelContext(ctx: ScriptContext): ScriptContext {
  return {
    ...ctx,
    table: ((table: Parameters<ScriptContext["table"]>[0]) =>
      readOnly(ctx.table(table))) as ScriptContext["table"],
    source: (source) => {
      const tables = ctx.source(source);
      return { table: (name) => readOnly(tables.table(name)) };
    },
    events: {
      publish: refused("A model's code publishes no events: a script or a flow does."),
    },
    files: {
      put: refused("A model's code stores no files: a script or a flow does."),
      get: refused("A model's code reads no files: a script or a flow does."),
    },
  } as ScriptContext;
}

/** A run: every checked row landed, then committed (decision 0016). The write is then queued. */
export async function landModel(
  model: Required<CodeModelExport>,
  ctx: ScriptContext,
  landing: LandingTransport,
  signal?: AbortSignal,
): Promise<{ chunks: number; rows: number }> {
  return landRows(landing, checkedRows(model, modelContext(ctx)), signal ? { signal } : {});
}

/**
 * A preview: the same rows, checked the same way, collected up to the caps and returned. At the
 * cap the code's iterator is ended (`return()`), so its `finally` blocks run. Nothing is landed.
 */
export async function previewModel(
  model: Required<CodeModelExport>,
  ctx: ScriptContext,
  caps: PreviewCaps,
): Promise<PreviewOutput> {
  const rows: Record<string, unknown>[] = [];
  // As JSON: `[` and `]`, and a comma between rows.
  let bytes = 2;
  let stopped: PreviewOutput["stopped"] = null;
  for await (const row of checkedRows(model, modelContext(ctx))) {
    const plain = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
    const size = Buffer.byteLength(JSON.stringify(plain)) + (rows.length > 0 ? 1 : 0);
    if (bytes + size > caps.bytes) {
      stopped = "bytes";
      break;
    }
    rows.push(plain);
    bytes += size;
    if (rows.length >= caps.rows) {
      stopped = "rows";
      break;
    }
  }
  return { rows, stopped };
}
