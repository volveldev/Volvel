/**
 * An extract's read (decision 0018 §1, #521), in the task's own process: the worker reads one
 * table of a data source in one snapshot and lands its rows in the model run's session (decision
 * 0016), each value as Postgres's own text. The control plane writes them, and tests them, once
 * the session is committed.
 *
 * Loaded only for an `extract` task: the reader brings `pg` (and `mysql2` when it opens a MySQL
 * source), and every run starts a runner. Like
 * the reader, it imports `@volvel/manifest`'s subpaths, never its index (#611, `load.test.ts`).
 */
import { sourceChanged } from "@volvel/manifest/source-words";
import { Lander, LandingError, type LandingTransport } from "./landing.js";
import {
  type ExpectedColumn,
  openSourceReader,
  type ReadColumn,
  type ServedSource,
  type SourceAllowance,
  SourceError,
  type SourceReader,
  type SourceTable,
} from "./source.js";

/** A column the extract copies: its name in the source, its name in the table, its conversion. */
export interface ExtractColumn {
  name: string;
  as: string;
  conversion?: ReadColumn["conversion"];
}

/** What an `extract` task is asked, as the control plane queues it. */
export interface ExtractRequest {
  /** The data source, by path. */
  source: string;
  /** The model whose run this is. */
  model: string;
  /** The table, by its name in the schema the source is bound to. */
  table: string;
  columns: ExtractColumn[];
  /** The source's columns as the last deploy read them: checked in the snapshot before any row. */
  expect?: ExpectedColumn[];
  /** The columns, by their name in the source, that say which row a value is of when one is refused. */
  key?: string[];
  /**
   * For an incremental run: the rows from its window's lower bound on (decision 0019), and for a
   * backfill's slice, before its end, excluded (§6).
   */
  past?: { column: string; after: string; before?: string; zone?: string };
}

/** What an extract reports when its rows are committed. */
export interface ExtractSummary {
  /** Rows read from the source, all landed. */
  rows: number;
  /** The source's clock at the snapshot. */
  at: string;
  /** For an incremental run: the highest value of its column in the snapshot, or null for none. */
  highMark: string | null;
  /** The table as the snapshot's check read it, for the source's history (decision 0026 §3). */
  described?: SourceTable | null;
  /**
   * How the read was one moment, where the database chose: `none` for a MySQL table that keeps no
   * snapshot (MyISAM); SQL Server's `snapshot`, `read committed snapshot` or `read committed`
   * (decision 0023 §5).
   */
  isolation?: string;
}

/** How many rows back a refused value's key is still known: more than the chunks in flight. */
const KEYS_KEPT = 60_000;

/** The request as the task carries it, checked: the control plane wrote it, but not this process. */
export function extractRequest(request: Record<string, unknown>): ExtractRequest {
  const { source, table, columns } = request;
  if (typeof source !== "string" || typeof table !== "string" || !Array.isArray(columns)) {
    throw new Error("The task does not say which table of which data source to read.");
  }
  return request as unknown as ExtractRequest;
}

/**
 * Reads the table and lands every row, then commits. Throws, in the source's words when the
 * source is at fault, and leaves the session to the control plane, which drops it and fails the
 * run in those words: the table keeps the rows it had.
 */
export async function runExtract(
  request: ExtractRequest,
  source: ServedSource,
  transport: LandingTransport,
  options: { allowance?: SourceAllowance | undefined; signal?: AbortSignal } = {},
): Promise<ExtractSummary> {
  // The session first: the run is under way from here, and its columns say the order to read in.
  const lander = await Lander.open(transport, options.signal ? { signal: options.signal } : {});
  const byName = new Map(request.columns.map((column) => [column.as, column]));
  const read: ReadColumn[] = [];
  for (const column of lander.columns) {
    const found = byName.get(column.name);
    // A column the table has and the source no longer gives: what the deploy read is out of date.
    if (!found) throw new SourceError(sourceChanged(request.source, request.table));
    read.push({
      name: found.name,
      ...(found.conversion ? { conversion: found.conversion } : {}),
    });
  }
  const keyAt = (request.key ?? [])
    .map((name) => ({ name, at: read.findIndex((column) => column.name === name) }))
    .filter((one) => one.at >= 0);
  const keys: string[] = keyAt.length > 0 ? new Array(KEYS_KEPT) : [];
  let reader: SourceReader | undefined;
  let rows = 0;
  try {
    reader = openSourceReader(request.source, source, { allowance: options.allowance });
    const snapshot = reader.read(request.table, read, {
      ...(request.expect ? { expect: request.expect } : {}),
      ...(request.past
        ? {
            past: {
              column: request.past.column,
              after: request.past.after,
              ...(request.past.before ? { before: request.past.before } : {}),
              included: true,
              ...(request.past.zone ? { zone: request.past.zone } : {}),
            },
          }
        : {}),
    });
    for await (const chunk of snapshot.chunks) {
      for (const row of chunk) {
        rows += 1;
        if (keyAt.length > 0) {
          keys[rows % KEYS_KEPT] = keyAt
            .map((one) => `${one.name} ${row[one.at] === null ? "empty" : row[one.at]}`)
            .join(", ");
        }
        await lander.writeText(row);
      }
    }
    await lander.commit();
    const found = snapshot.summary();
    return {
      rows: found.rows,
      at: found.at,
      highMark: request.past ? found.highMark : null,
      ...(found.described !== undefined ? { described: found.described } : {}),
      ...(found.isolation ? { isolation: found.isolation } : {}),
    };
  } catch (error) {
    throw withKey(error, keys, rows, request);
  } finally {
    await reader?.close();
  }
}

/**
 * A value the platform refused, with the key of its row when the read still knows it: the landing
 * names the row's number and the column, and the source's rows are known by their key.
 */
/** The message without `Nothing was written.` at its end, and the white space before it. */
export function withoutNothingWritten(message: string): string {
  const END = "Nothing was written.";
  return message.endsWith(END) ? message.slice(0, -END.length).trimEnd() : message;
}

function withKey(error: unknown, keys: string[], rows: number, request: ExtractRequest): unknown {
  if (!(error instanceof LandingError) || keys.length === 0) return error;
  const numbered = /\brow ([\d,]+)/.exec(error.message);
  const row = numbered ? Number(numbered[1]?.replaceAll(",", "")) : Number.NaN;
  if (!Number.isInteger(row) || row < 1 || row > rows || rows - row >= KEYS_KEPT) return error;
  const key = keys[row % KEYS_KEPT];
  if (!key) return error;
  const stated = error.message.replace(/^[^:]*? answered \d+: /, "");
  const said = withoutNothingWritten(stated);
  return new LandingError(
    `${said} It is the row of ${request.source}.${request.table} whose ${key}. Nothing was written.`,
    error.status,
  );
}
