/**
 * A script's `uses.sources` read of a source only workers reach (decision 0024 §9, #595). The
 * control plane's proxy answers it as it answers every read of such a source: the row layer
 * compiles the statement here, in the source's dialect, against the table as a worker last
 * described it; a `read-source` task (`op: "select"`) on a worker of the source's pool runs it
 * read-only and answers text; and the text becomes the row layer's values, so that the script
 * gets the same rows it would from a source the instance reaches, and cannot tell.
 *
 * The script's own process is never given the source: tenant code holding the password could
 * connect and write, and read-only would be a promise. A script on any pool reads it the same way.
 */
import { type RelayedEngine, type RelayedStatement, relayedDb } from "@volvel/db";
import {
  type DescribedSourceTable,
  type SourceConfig,
  type SourceConnectorName,
  sourceChanged,
  sourceSchema,
} from "@volvel/manifest";
import { readJsonValue } from "@volvel/widgets/internal/json";
import { HttpError, notFound } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { dialectOf } from "./dialect.js";
import { type ColumnMeta, findRows, getRow, type RowTarget } from "./rows.js";
import { poolOf, readSourceTables } from "./source-descriptions.js";
import {
  bindingReach,
  poolWords,
  READ_ONLY_TABLE,
  readThroughWorker,
  type SourceAt,
} from "./source-reach.js";
import { sourceColumnMeta } from "./sources.js";
import { mysqlSourceType } from "./sources-mysql.js";

/** The most rows a script's `find` is given from such a source at once (decision 0024 §3). */
export const SCRIPT_FIND_MOST = 200;
/** The most bytes of rows one answer carries, as JSON: under a task result's 256 KB. */
export const SCRIPT_READ_BYTES = 240 * 1024;
/** Past this, a read still unanswered is said in the run's log: what it waits for. */
const WAIT_SAID_MS = 1000;

/** What a script asks of a source's table. */
export interface ScriptRead {
  source: string;
  table: string;
  op: string;
  args: { filter?: unknown; sort?: string[]; limit?: number; offset?: number; id?: string };
  /** The run that asks, and its script: said in the audit of each serve. */
  run: { id: string; script: string };
}

/** The words for a table or a column gone since a worker last read the source's tables. */
export const changedSinceRead = (source: string, table: string) =>
  `The table ${table} of the data source "${source}", or one of its columns, is gone or changed since a worker last read its tables. Read them again under Data, Data sources.`;

/** A table a worker described, as the row layer reads it: every column read-only (decision 0024 §4). */
export function describedRowTarget(
  table: DescribedSourceTable,
  connector: SourceConnectorName,
  schema: string,
): RowTarget {
  return {
    name: table.name,
    schema,
    table: table.name,
    key: table.key,
    columns: table.columns.map((column): ColumnMeta => {
      // Mapped by the source's own half of the one type map, whatever the column is tagged with.
      const meta = sourceColumnMeta({ ...column, connector } as typeof column);
      return {
        name: column.name,
        physicalName: column.name,
        type: meta.type,
        ...(meta.conversion ? { conversion: meta.conversion } : {}),
        // SQL Server's row layer writes a value as text by its type (`sqlserverTextSql`).
        ...(connector === "sqlserver" ? { sourceType: column.type } : {}),
        ...(column.collation ? { collation: column.collation } : {}),
        ...(connector === "mysql" ? mysqlSourceType(column.type) : {}),
        // MySQL writes a `float` with six digits.
        ...(connector === "mysql" && column.type === "float" ? { single: true as const } : {}),
        required: !column.nullable,
        hasDefault: false,
        writable: false,
      };
    }),
    managed: false,
    policy: { type: "open" },
    resourceId: null,
    writes: { insert: false, update: false, delete: false },
    readOnly: READ_ONLY_TABLE,
    connector,
  };
}

/** A day, month or year of 0: MySQL's zero date, which no moment is. */
const ZERO = /^0000-|-00(?:[- ]|$)/;
/** A moment as Postgres and MySQL write it: a date, a time, maybe its fraction and its offset. */
const MOMENT = /^(\d{4,}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d(?::?\d\d)?)?$/;

/**
 * A moment's text as ISO 8601: one written with no offset is UTC, as both engines' sessions are
 * and as a time without a zone is read (decision 0018 §6). One no date holds (`infinity`) stays
 * the word it is.
 */
function moment(text: string): string | null {
  if (ZERO.test(text)) return null;
  const found = MOMENT.exec(text);
  if (!found) return text;
  const [, day, time, offset] = found;
  const zone =
    offset === undefined || offset === "Z"
      ? "Z"
      : /^[+-]\d\d$/.test(offset)
        ? `${offset}:00`
        : offset.length === 5
          ? `${offset.slice(0, 3)}:${offset.slice(3)}`
          : offset;
  return `${day}T${time}${zone}`;
}

/**
 * A value a worker read as text, as the engine's own driver gives it to the row layer on the
 * control plane: a boolean, parsed JSON, a moment, a date as its text, a MySQL zero date as empty,
 * every number as its text. The row layer shapes it from there, as it shapes a direct read.
 */
export function fromWorkerText(
  type: string | undefined,
  connector: SourceConnectorName,
  text: string | null,
): unknown {
  if (text === null) return null;
  switch (type) {
    case "boolean":
      // Postgres writes `t`; MySQL a `tinyint(1)` as its digit, a `bit(1)` as its byte; SQL
      // Server's worker a `bit` as `1` or `0`.
      return connector === "mysql"
        ? !(text === "0" || text === "\u0000" || text === "")
        : connector === "sqlserver"
          ? text === "1"
          : text === "t";
    case "json":
      try {
        return readJsonValue(text);
      } catch {
        return text;
      }
    case "timestamp":
      return moment(text);
    case "date":
      return connector === "mysql" && ZERO.test(text) ? null : text;
    default:
      return text;
  }
}

/** What a worker answered a `select` with: its rows as text, in the order of `columns`. */
export interface SelectAnswer {
  columns: string[];
  rows: (string | null)[][];
  more: boolean;
}

/**
 * A worker's answer as rows by column name, each value as the engine's driver gives it on the
 * control plane, for the row layer to shape. A column the table does not have (a page's sort
 * text) stays text.
 */
export function rowsOfAnswer(
  answer: Pick<SelectAnswer, "columns" | "rows">,
  target: RowTarget,
): Record<string, unknown>[] {
  const connector = target.connector ?? "postgres";
  const types = new Map(target.columns.map((column) => [column.name, column.type]));
  return answer.rows.map((row) =>
    Object.fromEntries(
      answer.columns.map((name, index) => [
        name,
        fromWorkerText(types.get(name), connector, row[index] ?? null),
      ]),
    ),
  );
}

/**
 * Reads a source only workers reach for a script, through a worker of its pool (decision 0024
 * §9): `find` and `get`, as for any source. Writes are refused before this is reached (§4).
 * `onWait` is called once if the answer takes more than a second, so the run can say what it
 * waits for.
 */
export async function scriptReadThroughWorker(
  kernel: Kernel,
  at: SourceAt,
  read: ScriptRead,
  options: { onWait?: (words: string) => void } = {},
): Promise<unknown> {
  const { source, table } = read;
  if (read.op !== "find" && read.op !== "get") {
    throw new HttpError(
      409,
      "source_reached_by_workers",
      `Totals of the data source "${source}" are not worked out through a worker: read its rows with find, and total them in the script.`,
    );
  }
  const binding = await bindingReach(kernel.db, at, source);
  if (binding?.reach !== "workers") throw notFound(`A binding for the data source ${source}`);
  const connector = binding.connector as SourceConnectorName;
  // A kind of database this version does not read is refused here, in the row layer's words.
  dialectOf({ connector });
  const described = await readSourceTables(kernel.db, at, source);
  if (described.length === 0) {
    throw new HttpError(
      409,
      "source_reached_by_workers",
      `No worker has read the tables of the data source "${source}" yet, so its rows cannot be read. Read its tables under Data, Data sources, then try again.`,
    );
  }
  const found = described.find((one) => one.name === table)?.table;
  if (!found) throw notFound(`The table ${table} in the data source ${source}`);
  const config = await kernel.db
    .selectFrom("data_source_binding")
    .select("config")
    .where("id", "=", binding.id)
    .executeTakeFirstOrThrow();
  const target = describedRowTarget(
    found,
    connector,
    sourceSchema(connector, config.config as unknown as SourceConfig),
  );

  const relay = async (statement: RelayedStatement) => {
    const task = await readThroughWorker(kernel, at, source, {
      op: "select",
      table,
      sql: statement.sql,
      parameters: [...statement.parameters],
      rows: SCRIPT_FIND_MOST + 1,
      bytes: SCRIPT_READ_BYTES,
      run: read.run.id,
      script: read.run.script,
    });
    if (task.status === "failed") {
      // In the source's words, redacted of its password when the task failed. A table changed
      // since a worker described it is read again from the source's page, not by a deploy.
      const said = task.error?.message ?? `The worker could not read "${source}".`;
      throw new HttpError(
        502,
        "source_refused",
        said === sourceChanged(source, table).message ? changedSinceRead(source, table) : said,
      );
    }
    const answer = task.result as unknown as SelectAnswer;
    // The rows are the source's: the task keeps only how many it read.
    await kernel.db
      .updateTable("task")
      .set({ result: JSON.stringify({ count: answer.rows.length, more: answer.more }) })
      .where("id", "=", task.id)
      .execute();
    if (answer.more) {
      throw new HttpError(
        413,
        "payload_too_large",
        `The rows asked of the data source "${source}" are more than a worker sends at once (${SCRIPT_READ_BYTES / 1024} KB). Ask for fewer with limit.`,
      );
    }
    return rowsOfAnswer(answer, target);
  };
  const db = relayedDb(connector as RelayedEngine, relay);

  let waiting: NodeJS.Timeout | undefined;
  if (options.onWait) {
    const onWait = options.onWait;
    const pool = await poolOf(kernel.db, at.workspaceId, source);
    waiting = setTimeout(
      () => onWait(`Waiting for a worker of ${poolWords(pool)} to read "${source}".`),
      WAIT_SAID_MS,
    );
  }
  try {
    if (read.op === "get") {
      return await getRow(db, target, String(read.args.id)).catch((error) => {
        if (error instanceof HttpError && error.statusCode === 404) return null;
        throw error;
      });
    }
    return await findRows(db, target, {
      ...read.args,
      limit: Math.min(Math.max(read.args.limit ?? 50, 1), SCRIPT_FIND_MOST),
    });
  } finally {
    clearTimeout(waiting);
  }
}
