import { CompiledQuery, sql } from "@volvel/db";
import {
  type CheckedQuery,
  checkQuery,
  holdQuery,
  QueryRefused,
  type ToCheckAgain,
} from "@volvel/sql";
import { readJson } from "@volvel/widgets/internal/json";
import { badRequest, HttpError } from "../../errors.js";
import type { Kernel } from "../../kernel.js";
import type { AnyDb } from "../dialect.js";
import { type DataScope, withData } from "../rows.js";
import { viewName } from "./view-name.js";
import { ensureQueryViews, type QueryTables, queryTables } from "./views.js";

/**
 * Runs a query that was checked and written again by `checkQuery` (Decision
 * 0003). It runs as a row read does: on the connection of the role that owns
 * nothing, told who is asking by a claim it cannot forge, in a transaction
 * that can only read, with a time limit and a cap on what comes back.
 *
 * Two things follow from reading each row as JSON. Two columns of one name
 * are one column in the result: the second is the one kept, so a join names
 * its columns apart with AS. And a result with no rows has no columns to
 * name, since the names are read from the rows.
 */

export const QUERY_ROWS = { default: 1000, most: 10_000 } as const;
/** The most a result may weigh, as JSON. Past it the result is cut short and says so. */
export const QUERY_BYTES = 5 * 1024 * 1024;

export interface QueryResult {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  /** There was more than was returned. */
  truncated: boolean;
  /** The tables it read. */
  tables: string[];
  /** The query as it ran: written again from what was read of it. */
  sql: string;
}

export interface QueryRequest {
  tenantId: string;
  workspaceId: string;
  /** Who is asking, as a row read would be told. */
  scope: DataScope;
  /** Checked whole here before it runs: a tenant's text, or `ToCheckAgain`. */
  text: string | ToCheckAgain;
  parameters?: unknown[];
  limit?: number;
  /** Rows to skip, to read a page after the first. */
  offset?: number;
  /** Refuses, by throwing, when the caller may not read this table. Called for each one the query names. */
  mayRead(table: { name: string; resourceId: string | null }): Promise<void>;
}

/** What a value is, said the way a column's type is: for showing, not for trusting. */
function typeOf(value: unknown): string {
  if (value === null || value === undefined) return "unknown";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "list";
  if (typeof value === "object") return "json";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return "timestamp";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return "date";
  return "text";
}

/**
 * The columns of a row Postgres wrote as one JSON object, in the order it wrote them, with their
 * values. Keys that repeat are kept, and a whole number a double cannot hold is kept as text.
 */
export function readColumns(text: string): [string, unknown][] {
  const out: [string, unknown][] = [];
  let at = text.indexOf("{") + 1;
  const end = text.lastIndexOf("}");
  const skipSpace = () => {
    while (at < end && /\s/.test(text[at] as string)) at++;
  };
  /** The end of the string that starts at `from`, which holds a quote. */
  const closeString = (from: number) => {
    let i = from + 1;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    return i + 1;
  };
  while (at < end) {
    skipSpace();
    if (text[at] === ",") {
      at++;
      continue;
    }
    if (at >= end) break;
    const keyEnd = closeString(at);
    const name = JSON.parse(text.slice(at, keyEnd)) as string;
    at = keyEnd;
    skipSpace();
    at++; // the colon
    skipSpace();
    const start = at;
    let depth = 0;
    while (at < end) {
      const char = text[at] as string;
      if (char === '"') {
        at = closeString(at);
        continue;
      }
      if (char === "{" || char === "[") depth++;
      else if (char === "}" || char === "]") depth--;
      else if (char === "," && depth === 0) break;
      at++;
    }
    const raw = text.slice(start, at).trim();
    out.push([
      name,
      /^-?\d+$/.test(raw) && !Number.isSafeInteger(Number(raw)) ? raw : readJson(raw),
    ]);
  }
  return out;
}

const plain = (value: unknown): unknown => (value === undefined ? null : value);

/**
 * What Postgres says of a query that parsed and still cannot run: a column
 * that is not there, a value that will not cast, a division by zero. These are
 * the author's to fix, so they are answered as a bad request with the
 * database's own words.
 */
async function reading<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const code = String((error as { code?: unknown }).code ?? "");
    // Syntax and names (42), data (22), cardinality (21), and what a read-only transaction refuses (25).
    if (/^(42|22|21|25|2F|54)/.test(code) && code !== "42501") {
      throw badRequest("The query cannot be run.", [
        { path: "/sql", message: (error as Error).message },
      ]);
    }
    throw error;
  }
}

/** A refusal as the API answers it: what is wrong, and where in the text. */
export function refusal(error: QueryRefused) {
  return badRequest("The query cannot be run.", [
    {
      path: error.line ? `/sql/${error.line}:${error.column}` : "/sql",
      message: error.message,
    },
  ]);
}

/**
 * Checks a query against a workspace's tables without running it, and without making their
 * views, which only a run needs. Throws `QueryRefused`.
 */
export async function checkFor(
  kernel: Kernel,
  tenantId: string,
  workspaceId: string,
  text: string | ToCheckAgain,
): Promise<
  CheckedQuery & { resources: Map<string, { resourceId: string | null }>; views: QueryTables }
> {
  const store = await kernel.data.forTenant(tenantId);
  const views = await queryTables(store.owner, workspaceId);
  // A table is read by its view's name, which is its path unless that is too long for Postgres
  // to keep whole. What is said of the tables read, and each one's permission, goes by path.
  const byView = new Map([...views.tables.keys()].map((path) => [viewName(path), path]));
  const checked = await checkQuery(text, { schema: views.schema, tables: new Set(byView.keys()) });
  return {
    ...checked,
    tables: checked.tables.map((name) => byView.get(name) ?? name).sort(),
    resources: views.tables,
    views,
  };
}

/**
 * Checks a query for whoever asks: that it may be run, that they may read each table it names, and
 * that it is given the parameters it takes. Makes the views it reads.
 */
async function ready(kernel: Kernel, request: QueryRequest) {
  let checked: Awaited<ReturnType<typeof checkFor>>;
  try {
    checked = await checkFor(kernel, request.tenantId, request.workspaceId, request.text);
  } catch (error) {
    if (error instanceof QueryRefused) throw refusal(error);
    throw error;
  }
  // The database's grants do not know that a permission can be held at one table.
  for (const name of checked.tables) {
    await request.mayRead({ name, resourceId: checked.resources.get(name)?.resourceId ?? null });
  }
  const given = request.parameters ?? [];
  if (given.length !== checked.parameters) {
    throw badRequest(
      checked.parameters === 0
        ? "The query takes no parameters, and some were given."
        : `The query takes ${checked.parameters} parameter${checked.parameters === 1 ? "" : "s"}, $1 to $${checked.parameters}, and ${given.length} ${given.length === 1 ? "was" : "were"} given.`,
    );
  }
  // The views of the tables it reads are made as those tables are now: they may have changed
  // since the last query. A reader holding one of them for long is answered 503, try again.
  const store = await kernel.data.forTenant(request.tenantId);
  await ensureQueryViews(
    store.owner,
    store.role,
    request.workspaceId,
    checked.views,
    checked.tables.map(viewName),
  );
  return { checked, given };
}

/** Runs a read as the caller, where nothing can write and a name means Postgres's own. */
const readOnly = <T>(kernel: Kernel, request: QueryRequest, read: (trx: AnyDb) => Promise<T>) =>
  reading(() =>
    withData(
      kernel,
      { tenantId: request.tenantId, workspaceId: request.workspaceId },
      request.scope,
      async (trx) => {
        // Nothing here can write, whatever got this far; and a name means Postgres's own, nobody else's.
        await sql`set transaction read only`.execute(trx);
        await sql`select set_config('search_path', 'pg_catalog', true)`.execute(trx);
        return read(trx);
      },
      { timeoutMs: kernel.config.limits.sqlStatementTimeoutMs },
    ),
  );

/** A checked query held whole in another (`holdQuery`), refused as a bad request when it cannot be. */
const held = (checked: { sql: string }, around: (query: string) => string) =>
  holdQuery(checked.sql, around).catch((error) => {
    throw error instanceof QueryRefused ? refusal(error) : error;
  });

/** The numbers Postgres knows its types by, the same in every database. */
const [DATE, TIMESTAMP, TIMESTAMPTZ] = [1082, 1114, 1184];

/** One row of nothing with a query's columns (`vx_q`), and no row of the query read. */
const NO_ROW = (query: string) => `(select 1) as vx_one left join (${query}) as vx_q on false`;

/** What a query's columns hold, of those that are compared with a day. */
export interface DayColumns {
  /** Moments (`timestamptz`): only there does a day begin at a different moment for each reader. */
  moments: ReadonlySet<string>;
  /** Neither a date nor a time, such as text that `to_char` made: a day is compared as it is written. */
  written: ReadonlySet<string>;
}

/**
 * What the named columns of a query hold. A date, or a time with no zone, is in neither set.
 * Postgres says what each column is, and reads no row for it.
 */
export async function dayColumns(
  kernel: Kernel,
  request: QueryRequest,
  names: readonly string[],
): Promise<DayColumns> {
  if (names.length === 0) return { moments: new Set(), written: new Set() };
  const { checked, given } = await ready(kernel, request);
  const types = names.map((name) => `pg_typeof(vx_q."${name.replaceAll('"', '""')}")::oid::int`);
  const text = await held(
    checked,
    (query) => `select array[${types.join(", ")}] as types from ${NO_ROW(query)}`,
  );
  const found = await readOnly(kernel, request, (trx) =>
    trx.executeQuery<{ types: number[] }>(CompiledQuery.raw(text, given)),
  );
  const holding = (test: (type: number) => boolean) =>
    new Set(names.filter((_, at) => test(found.rows[0]?.types[at] as number)));
  return {
    moments: holding((type) => type === TIMESTAMPTZ),
    written: holding((type) => type !== DATE && type !== TIMESTAMP && type !== TIMESTAMPTZ),
  };
}

export async function runQuery(kernel: Kernel, request: QueryRequest): Promise<QueryResult> {
  const { checked, given } = await ready(kernel, request);
  const limit = Math.min(Math.max(request.limit ?? QUERY_ROWS.default, 1), QUERY_ROWS.most);
  const offset = Math.max(Math.trunc(request.offset ?? 0), 0);
  // Each row comes back as JSON text written by Postgres, which keeps the columns in order (and
  // those of one name), and says a number as a number and a date as text. The text is read here,
  // not by the driver, which would make an object of it and reorder its keys. One row more than
  // is wanted is read, to know whether there were more. The database adds up the rows' sizes as
  // it goes and sends nothing of a row once what came before it has reached the most a result may
  // weigh (QUERY_BYTES), so the control plane never holds more than that of one result. With no
  // rows there is still a result with columns: one row of nothing (`shape`) says which. Each is
  // read again before it runs, to hold the checked query whole in its place (`holdQuery`).
  const rowsText = await held(
    checked,
    (query) =>
      `select case when vx_c <= ${QUERY_BYTES} then vx_t end as r, vx_c > ${QUERY_BYTES} as over from (select vx_t, vx_n, sum(octet_length(vx_t)) over (order by vx_n rows between unbounded preceding and current row) as vx_c from (select row_to_json(vx_q)::text as vx_t, row_number() over () as vx_n from (${query}) as vx_q offset ${offset} limit ${limit + 1}) as vx_a) as vx_b order by vx_n`,
  );
  const shapeText = await held(
    checked,
    (query) =>
      `select row_to_json(vx_a)::text as r from (select vx_q.* from ${NO_ROW(query)}) as vx_a limit 1`,
  );

  const found = await readOnly(kernel, request, async (trx) => {
    const fetched = await trx.executeQuery<{ r: string | null; over: boolean }>(
      CompiledQuery.raw(rowsText, given),
    );
    if (fetched.rows[0]?.over) {
      throw new HttpError(
        422,
        "validation_failed",
        `A single row of this result is over ${QUERY_BYTES / 1024 / 1024} MB, which is too large to return. Select fewer or shorter columns, or cut long values with left() or substr().`,
      );
    }
    const cut = fetched.rows.some((row) => row.over);
    const rows = fetched.rows.filter((row) => !row.over).map((row) => readColumns(row.r as string));
    if (rows.length > 0) return { rows, names: undefined, cut };
    const shape = await trx.executeQuery<{ r: string }>(CompiledQuery.raw(shapeText, given));
    return {
      rows,
      cut,
      names: shape.rows[0] ? readColumns(shape.rows[0].r).map(([name]) => name) : [],
    };
  });

  const truncatedByCount = found.rows.length > limit;
  const kept = truncatedByCount ? found.rows.slice(0, limit) : found.rows;
  const names = kept[0] ? kept[0].map(([name]) => name) : (found.names ?? []);
  const rows: unknown[][] = [];
  let weight = 0;
  let truncatedBySize = found.cut;
  for (const row of kept) {
    const values = row.map(([, value]) => plain(value));
    weight += JSON.stringify(values).length;
    if (weight > QUERY_BYTES) {
      truncatedBySize = true;
      break;
    }
    rows.push(values);
  }
  return {
    columns: names.map((name, at) => ({
      name,
      type: typeOf(rows.find((row) => row[at] !== null)?.[at]),
    })),
    rows,
    truncated: truncatedByCount || truncatedBySize,
    tables: checked.tables,
    sql: checked.sql,
  };
}
