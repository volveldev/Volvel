/**
 * The rows of a data source only workers reach (decision 0024 §3, #594): the source page's rows, a
 * widget's or a query input's rows of a source's table, and the assistant's `read_rows`,
 * `count_rows` and `describe_table`, read through a worker of the source's pool, read-only.
 *
 * Every caller goes through `onSource`, as for a source the instance reaches: it is given a
 * database whose statements the row layer builds as it always does, compiled here in the source's
 * own dialect (decision 0023: the row layer does not move to the worker), and its tables as a
 * worker last described them. Each statement is a `read-source` task (`op: "select"`): the worker
 * runs it in a read-only transaction and answers text, which is turned back into the values a
 * direct read gives.
 *
 * Identical reads are shared for 30 seconds (decision 0024 §5): the key is the workspace, the
 * binding as it stands (its ID and `updated_at`), the statement and its values, never a person.
 * Volvel applies no row rule of its own to a source's rows (every reader asks as the binding's one
 * user), so the same statement gives the same rows to anyone allowed to ask, and each caller checks
 * that before it asks. Anything that would narrow the rows by person would be compiled into the
 * statement, and so into the key. 30 seconds after a read ends its rows are erased.
 */
import { createHash } from "node:crypto";
import {
  answerRows,
  type RelayedEngine,
  type RelayedStatement,
  relayedDb,
  sql,
  type WorkerAnswer,
  workerStatement,
} from "@volvel/db";
import { type SourceConfig, sourceConnectorTitle, sourceSchema } from "@volvel/manifest";
import { readJsonValue } from "@volvel/widgets/internal/json";
import { HttpError } from "../errors.js";
import type { TaskRow } from "../execution/tasks.js";
import type { Kernel } from "../kernel.js";
import { dialectOf } from "./dialect.js";
import { poolOf, readSourceTables } from "./source-descriptions.js";
import {
  askerLeft,
  noWorkerOnlineWords,
  poolPresence,
  readThroughWorker,
  SHARED_SECONDS,
  type SourceAt,
} from "./source-reach.js";
import { describedRowTarget } from "./source-script-reads.js";
import { tablesFrom, usableBinding } from "./sources.js";

/** What one answer may hold, asked of the worker (decision 0024 §3); it holds to its own too. */
const LIMITS = { rows: 200, bytes: 240 * 1024, value: 16 * 1024 };

/**
 * The worker's words for a table or a column gone since it was described (`sourceChanged`): a
 * person reads the tables again from the source's page, not by a deploy.
 */
const GONE = /, or one of its columns, is gone or changed since /;

/** The words for a read that names what is gone since the tables were read (decision 0024 §3). */
export const changedSinceReadWords = (source: string) =>
  `A table or a column of "${source}" is gone or changed since a worker last read its tables. Read the tables again, then try again.`;

/**
 * The table a statement reads, for the worker's words when it is gone: the row layer names it
 * first, after `from`, quoted in its dialect.
 */
export function tableOf(statement: string): string {
  const isOpen = (char: string | undefined) => char === '"' || char === "`" || char === "[";
  const isClose = (char: string | undefined) => char === '"' || char === "`" || char === "]";
  // The first closing mark at or after a place. The places asked for only grow, so the text
  // is read once whatever the number of `from`s: linear in the length of the statement.
  let close = -1;
  const closeFrom = (at: number) => {
    if (close < at) {
      close = at;
      while (close < statement.length && !isClose(statement[close])) close += 1;
    }
    return close;
  };
  // A quoted name at a place: its text and where the text after it starts.
  const quotedAt = (at: number) => {
    if (!isOpen(statement[at])) return undefined;
    const end = closeFrom(at + 1);
    if (end >= statement.length || end === at + 1) return undefined;
    return { name: statement.slice(at + 1, end), next: end + 1 };
  };
  const words = /from/gi;
  for (let found = words.exec(statement); found !== null; found = words.exec(statement)) {
    const at = found.index;
    words.lastIndex = at + 1;
    if (at > 0 && /\w/.test(statement[at - 1] as string)) continue;
    let after = at + 4;
    while (after < statement.length && /\s/.test(statement[after] as string)) after += 1;
    if (after === at + 4) continue;
    const first = quotedAt(after);
    if (!first) continue;
    // `"schema"."table"` names the table second.
    const second = statement[first.next] === "." ? quotedAt(first.next + 1) : undefined;
    return (second ?? first).name;
  }
  return "";
}

/** The key a read is shared by: the binding as it stands, the statement and its values. */
function shareKey(
  binding: { id: string; updatedAt: Date },
  workspaceId: string,
  statement: { sql: string; parameters: unknown[] },
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        workspaceId,
        binding.id,
        binding.updatedAt.toISOString(),
        statement.sql,
        statement.parameters,
      ]),
    )
    .digest("hex");
}

/** What the worker found: the rows, or its refusal in the words a direct read gives. */
function answerOf(source: string, task: TaskRow): WorkerAnswer {
  if (task.status === "failed") {
    const said = task.error?.message ?? `The worker could not read "${source}".`;
    if (GONE.test(said)) throw new HttpError(409, "source_changed", changedSinceReadWords(source));
    throw new HttpError(502, "source_refused", said);
  }
  const result = (task.result ?? {}) as Partial<WorkerAnswer>;
  if (!Array.isArray(result.columns) || !Array.isArray(result.rows)) {
    // Its rows erased (30 seconds after it ended) before this asker took them: asked again.
    throw new HttpError(502, "source_refused", `The worker's answer for "${source}" was not rows.`);
  }
  return result as WorkerAnswer;
}

/**
 * A source only workers reach, opened for the row layer: its database, its schema, and its
 * connector. Nothing is connected to; each statement is a task of the source's pool.
 */
export async function openThroughWorkers(
  kernel: Kernel,
  at: SourceAt,
  path: string,
  options: { gone?: () => boolean } = {},
) {
  const binding = await kernel.db
    .selectFrom("data_source_binding")
    .select(["id", "config", "connector", "updated_at"])
    .where("workspace_id", "=", at.workspaceId)
    .where("tenant_id", "=", at.tenantId)
    .where("path", "=", path)
    .executeTakeFirstOrThrow();
  const connector = await usableBinding(kernel.db, at.workspaceId, path, binding);
  // Compiled here, in its dialect: a kind this version has none for is not read.
  try {
    dialectOf({ connector });
  } catch {
    throw new HttpError(
      409,
      "source_unsupported",
      `This version of Volvel does not read ${sourceConnectorTitle(connector)} data sources. "${path}" is set up, and is read once the instance is updated to a version that reads ${sourceConnectorTitle(connector)}.`,
    );
  }
  const engine = connector as RelayedEngine;
  const schema = sourceSchema(connector, binding.config as unknown as SourceConfig);
  const stamp = { id: binding.id, updatedAt: binding.updated_at };
  const relay = async (relayed: RelayedStatement) => {
    const statement = workerStatement(relayed);
    const request = {
      op: "select",
      ...statement,
      table: tableOf(statement.sql),
      rows: LIMITS.rows,
      bytes: LIMITS.bytes,
      value: LIMITS.value,
    };
    const share = shareKey(stamp, at.workspaceId, statement);
    let task = await readThroughWorker(kernel, at, path, request, { ...options, share });
    // A read shared with someone who went away before a worker took it is asked again, as often as
    // that happens: each time, one who asked has left.
    while (askerLeft(task)) {
      task = await readThroughWorker(kernel, at, path, request, { ...options, share });
    }
    return answerRows(engine, answerOf(path, task), readJsonValue);
  };
  const db = relayedDb(engine, relay);
  // Its tables are what a worker last read of them, kept until read again (decision 0024 §5).
  tablesFrom(db, async () => {
    const read = await readSourceTables(kernel.db, at, path);
    if (read.length === 0) {
      // None read yet, and no worker online to read them: said as every other read is (§6),
      // not as a table that is not there.
      const pool = await poolOf(kernel.db, at.workspaceId, path);
      const presence = await poolPresence(kernel, at, pool);
      if (!presence.online) {
        throw new HttpError(503, "no_worker", noWorkerOnlineWords(path, pool, presence.lastSeenAt));
      }
    }
    return read.flatMap((one) =>
      one.table ? [describedRowTarget(one.table, connector, schema)] : [],
    );
  });
  return { db, schema, connector };
}

/** When the sweep last erased, so that each looks only at the reads that ended since. */
let erasedUpTo: Date | undefined;

/**
 * Erases the rows of each read of a source that ended over 30 seconds ago (decision 0024 §5): its
 * result becomes how many rows it had. Looks at the reads that ended since the last sweep (a day
 * back on the first), by tenant and end.
 */
export async function eraseReadRows(kernel: Kernel): Promise<number> {
  const since = erasedUpTo ?? new Date(Date.now() - 24 * 60 * 60_000);
  const upTo = new Date(Date.now() - SHARED_SECONDS * 1000);
  const erased = await sql<{ id: string }>`
    update task set result = jsonb_build_object('rows', jsonb_array_length(task.result->'rows'), 'erased', true)
    from tenant
    where task.tenant_id = tenant.id
      and task.finished_at >= ${new Date(since.getTime() - 60_000)} and task.finished_at < ${upTo}
      and task.kind = 'read-source' and jsonb_typeof(task.result->'rows') = 'array'
    returning task.id
  `.execute(kernel.db);
  erasedUpTo = upTo;
  return erased.rows.length;
}
