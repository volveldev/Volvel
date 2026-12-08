/**
 * A whole schema's read, in parts (#607). A task's result may be at most 256 KB, about 250 tables
 * of a dozen columns: a source's whole schema is not described in one task. The read is asked as
 * a list of the schema's tables by name, a part at a time; each part of the list, once a worker
 * answers it, asks for the columns of its tables in tasks small enough to answer. The first task
 * stands for the read: the others name it as `part`, and the read has ended when they all have.
 * The full list of names says which tables are gone from the source, whatever its size.
 */
import { sql } from "@volvel/db";
import type { Db, Trx } from "../audit.js";
import { queueTask, type TaskOutcome, type TaskRow } from "../execution/tasks.js";
import { keepRead, type ReadBy } from "./source-versions.js";

/** The most tables one part's description asks for. */
export const PART_TABLES = 200;
/**
 * The most bytes one part's description is, by the worker's measure of each table's: a quarter
 * under the 256 KB a result may be, for what the measure does not count (#607).
 */
export const PART_BYTES = 192 * 1024;

/** The request that starts a whole schema's read. */
export const schemaReadRequest = (source: string, askedBy?: string | null) => ({
  source,
  list: {},
  asked: "person",
  ...(askedBy ? { askedBy } : {}),
});

/** A task that lists a schema's tables by name: the read's first, or a later part of its list. */
export const isSchemaList = (task: Pick<TaskRow, "request">) =>
  typeof task.request.list === "object" && task.request.list !== null;

/** A list's answer, checked: a worker that does not know lists describes the schema instead. */
function listed(result: unknown): { names: string[]; sizes: number[]; more: boolean } | undefined {
  const found = (result ?? {}) as Record<string, unknown>;
  if (!Array.isArray(found.names) || !Array.isArray(found.sizes)) return undefined;
  const names: string[] = [];
  const sizes: number[] = [];
  found.names.forEach((name, at) => {
    if (typeof name !== "string" || name.length === 0 || name.length > 128) return;
    const size = Number((found.sizes as unknown[])[at]);
    names.push(name);
    // A table measured as nothing is counted as large: a part is never sized by a guess too small.
    sizes.push(Number.isFinite(size) && size > 0 ? size : PART_BYTES / PART_TABLES);
  });
  return { names, sizes, more: found.more === true };
}

/** Tables in parts of at most `PART_TABLES` tables and `PART_BYTES` bytes; a larger table alone. */
export function partsOf(names: readonly string[], sizes: readonly number[]): string[][] {
  const parts: string[][] = [];
  let part: string[] = [];
  let bytes = 0;
  names.forEach((name, at) => {
    const size = sizes[at] ?? PART_BYTES / PART_TABLES;
    if (part.length > 0 && (part.length >= PART_TABLES || bytes + size > PART_BYTES)) {
      parts.push(part);
      part = [];
      bytes = 0;
    }
    part.push(name);
    bytes += size;
  });
  if (part.length > 0) parts.push(part);
  return parts;
}

/**
 * When a part of the list has been answered: its tables are asked for in parts, and the list's
 * next part, if there are more. With the last, a table read before and not in the list is kept as
 * missing, so the check says so. Returns false for an answer that is not a list.
 */
export async function schemaListEnded(
  task: TaskRow,
  outcome: TaskOutcome,
  db: Trx,
  by: ReadBy,
  changed: string[],
): Promise<boolean> {
  if (!("result" in outcome)) return true;
  const found = listed(outcome.result);
  if (!found) return false;
  const source = task.request.source as string;
  const head = typeof task.request.part === "string" ? task.request.part : task.id;
  const queue = (request: Record<string, unknown>) =>
    queueTask(db, {
      tenantId: task.tenant_id,
      workspaceId: task.workspace_id,
      pool: task.pool,
      kind: "describe-source",
      subject: task.subject ?? source,
      // What asked for the read asks for its parts (decision 0026 §1).
      request: {
        source,
        ...request,
        part: head,
        asked: by.asked,
        ...(by.askedBy ? { askedBy: by.askedBy } : {}),
      },
    });
  for (const tables of partsOf(found.names, found.sizes)) await queue({ tables });
  const last = found.names.at(-1);
  if (found.more && last !== undefined) {
    await queue({ list: { after: last } });
    return true;
  }
  // The last part of the list: every name in the schema is known.
  const lists = await db
    .selectFrom("task")
    .select(["id", "result"])
    .where("workspace_id", "=", task.workspace_id)
    .where("kind", "=", "describe-source")
    .where((where) =>
      where.or([where("id", "=", head), where(sql<string>`request->>'part'`, "=", head)]),
    )
    .where(sql<boolean>`request ? 'list'`)
    .execute();
  const names = lists.flatMap((one) =>
    one.id === task.id ? found.names : (listed(one.result)?.names ?? []),
  );
  const gone = await db
    .selectFrom("data_source_description")
    .select("table_name")
    .where("workspace_id", "=", task.workspace_id)
    .where("source", "=", source)
    .where("description", "is not", null)
    .where(sql<boolean>`not (table_name = any(${names}::text[]))`)
    .execute();
  const at = new Date();
  for (const row of gone) {
    if (await keepRead(db, by, row.table_name, null, at)) changed.push(row.table_name);
  }
  return true;
}

/** The tasks a whole schema's read asked after its first: the list's later parts, and the descriptions. */
export async function schemaReadParts(db: Db | Trx, head: TaskRow) {
  return (await db
    .selectFrom("task")
    .selectAll()
    .where("workspace_id", "=", head.workspace_id)
    .where("kind", "=", "describe-source")
    .where(sql<string>`request->>'part'`, "=", head.id)
    .orderBy("created_at")
    .orderBy("id")
    .execute()) as TaskRow[];
}
