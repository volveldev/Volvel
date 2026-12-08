/**
 * A data source's schema kept as versions, and a change checked against what reads it (decision
 * 0026, #597). Every `describe-source` answer, and the check an extract's run makes in its
 * snapshot, is kept here: as the last description of the table (`data_source_description`, read
 * as before), and as a version when it differs from the last one. A version that breaks an extract
 * deployed here, against the version its table was built from, makes a finding: the SQL models
 * downstream are checked against stand-in tables in `pg_temp`, in a transaction always rolled
 * back, and the workspace's failure alert is sent once.
 */
import { newId, sql } from "@volvel/db";
import {
  type AnyDescribedTable,
  breaksExtract,
  type CopiedColumns,
  changesForExtract,
  compareTables,
  type FindingBreak,
  type FindingUnchecked,
  findingWords,
  isCodeModel,
  isExtractModel,
  MODEL_KIND,
  type ModelBody,
  type ModelExtract,
  modelBrokenWords,
  renameOffer,
  type SchemaChange,
  sameTable,
} from "@volvel/manifest";
import { checkQuery, extractShape } from "@volvel/sql";
import type { Db, Trx } from "../audit.js";
import { alertSourceFinding } from "../execution/alerts.js";
import { queueTask } from "../execution/tasks.js";
import type { Kernel } from "../kernel.js";
import { workspaceModelGraph } from "../models.js";
import { loadCatalog, SQL_TYPE } from "./apply.js";
import { describeSelect, directTables, fromSelect, historyColumns, SYSTEM } from "./derived.js";
import { querySchema } from "./query/view-name.js";

/** What asked a worker to read a source's table (decision 0026 §1). */
export type Asked = "deploy" | "run" | "schedule" | "person";

/** Whose read it is. */
export interface ReadBy {
  tenantId: string;
  workspaceId: string;
  source: string;
  taskId: string | null;
  asked: Asked;
  askedBy?: string | null;
}

/** What asked for a `describe-source` task, from its request: a person when it does not say. */
export function askedOf(request: Record<string, unknown>): {
  asked: Asked;
  askedBy: string | null;
} {
  const asked = ["deploy", "run", "schedule", "person"].includes(String(request.asked))
    ? (request.asked as Asked)
    : "person";
  return {
    asked,
    askedBy: typeof request.askedBy === "string" ? request.askedBy : null,
  };
}

/** The newest version of a table. */
async function lastVersion(db: Db | Trx, workspaceId: string, source: string, table: string) {
  return db
    .selectFrom("data_source_version")
    .select(["id", "description", "first_seen_at"])
    .where("workspace_id", "=", workspaceId)
    .where("source", "=", source)
    .where("table_name", "=", table)
    .orderBy("first_seen_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
}

/**
 * Keeps what a read found of one table: its last description, as before, and a version when it is
 * not as the last version has it. A read that finds it unchanged moves only `last_seen_at`. A
 * table never seen and not found keeps nothing. Returns whether a new version was kept.
 */
export async function keepRead(
  db: Trx,
  by: ReadBy,
  name: string,
  table: AnyDescribedTable | null,
  at: Date,
): Promise<boolean> {
  const description = table === null ? null : JSON.stringify(table);
  await db
    .insertInto("data_source_description")
    .values({
      tenant_id: by.tenantId,
      workspace_id: by.workspaceId,
      source: by.source,
      table_name: name,
      description,
      described_at: at,
      task_id: by.taskId,
    })
    .onConflict((conflict) =>
      conflict.columns(["workspace_id", "source", "table_name"]).doUpdateSet({
        description,
        described_at: at,
        task_id: by.taskId,
      }),
    )
    .execute();
  // One read of a table at a time: two answers at once keep one version, not two.
  await sql`select pg_advisory_xact_lock(hashtext(${`source-version:${by.workspaceId}:${by.source}:${name}`}))`.execute(
    db,
  );
  const last = await lastVersion(db, by.workspaceId, by.source, name);
  const was = (last?.description ?? null) as AnyDescribedTable | null;
  if (!last && table === null) return false;
  if (last && sameTable(was, table)) {
    await db
      .updateTable("data_source_version")
      .set({
        last_seen_at: at,
        // A Postgres column read before 0.12 gains its type as written, which is not a change.
        ...(description !== null && description !== JSON.stringify(was) ? { description } : {}),
      })
      .where("id", "=", last.id)
      .execute();
    return false;
  }
  // A table back is compared with the last version that had it.
  const before =
    was ??
    (last
      ? (((
          await db
            .selectFrom("data_source_version")
            .select("description")
            .where("workspace_id", "=", by.workspaceId)
            .where("source", "=", by.source)
            .where("table_name", "=", name)
            .where("description", "is not", null)
            .orderBy("first_seen_at", "desc")
            .limit(1)
            .executeTakeFirst()
        )?.description ?? null) as AnyDescribedTable | null)
      : null);
  const changes = !last
    ? compareTables(null, table)
    : table === null
      ? compareTables(was, null)
      : before === null
        ? [{ change: "back", weight: "note" } as SchemaChange]
        : compareTables(before, table, was === null);
  await db
    .insertInto("data_source_version")
    .values({
      id: newId(),
      tenant_id: by.tenantId,
      workspace_id: by.workspaceId,
      source: by.source,
      table_name: name,
      description,
      changes: JSON.stringify(changes),
      first_seen_at: at,
      last_seen_at: at,
      task_id: by.taskId,
      asked: by.asked,
      asked_by: by.askedBy ?? null,
    })
    .execute();
  return true;
}

/** What an extract copies of the description its table was built from. */
export function copiedBy(extract: ModelExtract, built: AnyDescribedTable): CopiedColumns {
  const shape = extractShape(extract, built);
  return {
    names: new Map(shape.columns.map((column) => [column.source, column.name])),
    listed: extract.columns !== undefined,
  };
}

/** A deployed extract that copies a table of a source here. */
interface DeployedExtract {
  id: string;
  path: string;
  body: ModelBody & { extract: ModelExtract };
}

async function extractsCopying(
  db: Db | Trx,
  workspaceId: string,
  source: string,
  tables?: readonly string[],
): Promise<DeployedExtract[]> {
  const rows = await db
    .selectFrom("resource")
    .select(["id", "path", "body"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", MODEL_KIND)
    .where(sql<string>`body->'extract'->>'source'`, "=", source)
    .$if(tables !== undefined, (query) =>
      query.where(sql<string>`body->'extract'->>'table'`, "in", [...(tables ?? []), ""]),
    )
    .execute();
  return rows.flatMap((row) => {
    const body = row.body as unknown as ModelBody;
    return isExtractModel(body) ? [{ id: row.id, path: row.path, body }] : [];
  });
}

/** What a finding holds, before it is kept. */
interface Found {
  changes: SchemaChange[];
  breaks: FindingBreak[];
  unchecked: FindingUnchecked[];
}

/**
 * After reads of a source's tables were kept: each extract that copies one of them is compared
 * with the version its table was built from. A change that breaks it makes a finding (once per
 * version), with the models downstream checked; one that no longer breaks it closes its finding.
 * Run once the reads are committed, outside their transaction.
 */
export async function reviewFindings(
  kernel: Kernel,
  at: { tenantId: string; workspaceId: string },
  source: string,
  tables: readonly string[],
): Promise<void> {
  if (tables.length === 0) return;
  const extracts = await extractsCopying(kernel.db, at.workspaceId, source, tables);
  for (const extract of extracts) {
    try {
      await reviewExtract(kernel, at, extract);
    } catch (error) {
      kernel.log.error(
        { err: error, model: extract.path, source },
        "a change in a data source could not be checked against what reads it",
      );
    }
  }
}

async function reviewExtract(
  kernel: Kernel,
  at: { tenantId: string; workspaceId: string },
  extract: DeployedExtract,
): Promise<void> {
  const { source, table } = extract.body.extract;
  const built = await kernel.db
    .selectFrom("extract_built_from")
    .select(["description", "version_id"])
    .where("resource_id", "=", extract.id)
    .where("source", "=", source)
    .where("table_name", "=", table)
    .executeTakeFirst();
  // A table built before what it was built from was kept (0.11): nothing to compare with yet.
  if (!built) return;
  const now = await lastVersion(kernel.db, at.workspaceId, source, table);
  if (!now) return;
  const builtFrom = built.description as AnyDescribedTable;
  const changes = changesForExtract(
    compareTables(builtFrom, (now.description ?? null) as AnyDescribedTable | null),
    copiedBy(extract.body.extract, builtFrom),
  );
  const open = await kernel.db
    .selectFrom("data_source_finding")
    .select(["id", "version_id"])
    .where("workspace_id", "=", at.workspaceId)
    .where("model_path", "=", extract.path)
    .where("closed_at", "is", null)
    .executeTakeFirst();
  if (!breaksExtract(changes)) {
    // Changed back, or to a shape its table holds: what was found no longer stands.
    if (open) await closeFinding(kernel.db, open.id, "changed back");
    return;
  }
  if (open?.version_id === now.id) return;
  const found: Found = {
    changes,
    ...(now.description === null
      ? { breaks: [], unchecked: [] }
      : await checkDownstream(kernel, at, extract, now.description as AnyDescribedTable)),
  };
  const id = newId();
  const kept = await kernel.db.transaction().execute(async (trx) => {
    if (open) await closeFinding(trx, open.id, "replaced");
    return trx
      .insertInto("data_source_finding")
      .values({
        id,
        tenant_id: at.tenantId,
        workspace_id: at.workspaceId,
        model_path: extract.path,
        resource_id: extract.id,
        source,
        table_name: table,
        version_id: now.id,
        changes: JSON.stringify(found.changes),
        breaks: JSON.stringify(found.breaks),
        unchecked: JSON.stringify(found.unchecked),
      })
      .onConflict((conflict) =>
        conflict.columns(["workspace_id", "model_path"]).where("closed_at", "is", null).doNothing(),
      )
      .returning(["id", "found_at"])
      .executeTakeFirst();
  });
  // Another replica found it first: its alert stands.
  if (!kept) return;
  const words = findingWords({
    source,
    table,
    extract: extract.path,
    foundAt: kept.found_at,
    changes: found.changes,
    breaks: found.breaks,
    unchecked: found.unchecked,
    listed: extract.body.extract.columns !== undefined,
    rename: renameOffer(found.changes, copiedBy(extract.body.extract, builtFrom)),
  });
  await alertSourceFinding(kernel, {
    id: kept.id,
    tenant_id: at.tenantId,
    workspace_id: at.workspaceId,
    model_path: extract.path,
    message: words.text,
  });
}

/** Closes a finding, saying why. */
export async function closeFinding(
  db: Db | Trx,
  id: string,
  why: "deployed" | "changed back" | "removed" | "unbound" | "replaced",
): Promise<void> {
  await db
    .updateTable("data_source_finding")
    .set({ closed_at: new Date(), closed_why: why })
    .where("id", "=", id)
    .where("closed_at", "is", null)
    .execute();
}

/** Thrown to roll the check's transaction back, always. */
class RolledBack extends Error {}

/**
 * The SQL models downstream of an extract, checked against its table as a deploy would make it
 * from the new description (decision 0026 §5): in one transaction on the tenant's data store,
 * always rolled back, the extract's table is a temporary table; each SQL model downstream, in the
 * graph's order, has its SELECT rebuilt to read the stand-ins and is described by Postgres, as a
 * deploy describes it; one that is described leaves a stand-in of its own for the models after it.
 * No real table is changed or locked beyond a read's lock.
 */
export async function checkDownstream(
  kernel: Kernel,
  at: { tenantId: string; workspaceId: string },
  extract: { path: string; body: ModelBody & { extract: ModelExtract } },
  description: AnyDescribedTable,
): Promise<{ breaks: FindingBreak[]; unchecked: FindingUnchecked[] }> {
  const graph = await workspaceModelGraph(kernel.db, at.workspaceId);
  const readers = new Map<string, string[]>();
  for (const edge of graph.edges) {
    readers.set(edge.from, [...(readers.get(edge.from) ?? []), edge.to]);
  }
  // Every model downstream, through SQL models: a code model's table is its declared output's,
  // which a change upstream does not change.
  const below = new Set<string>();
  const bodies = new Map<string, ModelBody>();
  const deployed = await kernel.db
    .selectFrom("resource")
    .select(["path", "body"])
    .where("workspace_id", "=", at.workspaceId)
    .where("kind", "=", MODEL_KIND)
    .execute();
  for (const row of deployed) bodies.set(row.path, row.body as unknown as ModelBody);
  const walk = [extract.path];
  while (walk.length > 0) {
    const at_ = walk.shift() as string;
    for (const next of readers.get(at_) ?? []) {
      if (below.has(next)) continue;
      below.add(next);
      const body = bodies.get(next);
      if (body && !isCodeModel(body)) walk.push(next);
    }
  }
  const breaks: FindingBreak[] = [];
  const unchecked: FindingUnchecked[] = [];
  if (below.size === 0) return { breaks, unchecked };
  const store = await kernel.data.forTenant(at.tenantId);
  try {
    await store.owner.transaction().execute(async (trx) => {
      await sql`set local lock_timeout = '3s'`.execute(trx);
      await sql`set local statement_timeout = '30s'`.execute(trx);
      const catalog = await loadCatalog(trx, at.workspaceId);
      const direct = directTables(catalog, at.workspaceId);
      const tableOf = (path: string) =>
        catalog.find(
          (table) => table.status === "active" && (table.builtBy === path || table.name === path),
        )?.name ?? path;
      let stands = 0;
      /** A stand-in table of these columns, read under `name` by the models after it. */
      const standIn = async (
        name: string,
        columns: { name: string; type: string }[],
        history: boolean,
      ) => {
        stands += 1;
        const physical = `vx_stand_${stands}`;
        const all = [
          { name: "id", type: "uuid" },
          { name: "created_at", type: "timestamptz" },
          { name: "updated_at", type: "timestamptz" },
          ...columns.filter((column) => !SYSTEM.includes(column.name)),
          ...(history
            ? Object.entries(historyColumns()).map(([column, def]) => ({
                name: column,
                type: SQL_TYPE[def.type],
              }))
            : []),
        ];
        // DDL takes no bound parameter: each type is one the platform's map gives (`SQL_TYPE`) or
        // Postgres's catalog names (`describeSelect`), never a request's text.
        await sql`create temporary table ${sql.id(physical)} (${sql.join(
          all.map((column) => sql`${sql.id(column.name)} ${sql.raw(column.type)}`),
        )}) on commit drop`.execute(trx);
        direct.set(name, {
          schema: "pg_temp",
          table: physical,
          columns: all.map((column) => ({ name: column.name, physical: column.name })),
        });
      };
      const shape = extractShape(extract.body.extract, description);
      await standIn(
        tableOf(extract.path),
        shape.columns.map((column) => ({ name: column.name, type: SQL_TYPE[column.type] })),
        extract.body.writeMode === "history",
      );
      const broken = new Set<string>();
      for (const path of graph.order) {
        if (!below.has(path)) continue;
        const body = bodies.get(path);
        if (!body) continue;
        const reads = graph.edges.filter((edge) => edge.to === path).map((edge) => edge.from);
        const via = reads.find((one) => broken.has(one));
        if (via) {
          broken.add(path);
          unchecked.push({ model: path, why: "reads a model that breaks", via });
          continue;
        }
        if (isCodeModel(body) || body.sql === undefined) {
          unchecked.push({ model: path, why: "code model" });
          continue;
        }
        await sql`savepoint vx_model`.execute(trx);
        try {
          const select = await checkQuery(body.sql, {
            schema: querySchema(at.workspaceId),
            tables: new Set(direct.keys()),
            direct,
          });
          const typed = (await describeSelect(trx, select.sql)).map(fromSelect);
          const unheld = typed.find((column) => !column.type);
          if (unheld) throw new Error(unheld.unheld ?? `${unheld.name} has no type`);
          await standIn(
            tableOf(path),
            typed.map((column) => ({
              name: column.name,
              type: SQL_TYPE[column.type as keyof typeof SQL_TYPE],
            })),
            body.writeMode === "history",
          );
          await sql`release savepoint vx_model`.execute(trx);
        } catch (error) {
          await sql`rollback to savepoint vx_model`.execute(trx);
          broken.add(path);
          breaks.push({
            model: path,
            error: ((error as Error).message ?? String(error)).replace(/\.$/, ""),
          });
        }
      }
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
  return { breaks, unchecked };
}

/** A finding as the API, the graph and the deploy review give it. */
export interface SourceFinding {
  id: string;
  extract: string;
  source: string;
  table: string;
  foundAt: string;
  changes: SchemaChange[];
  breaks: FindingBreak[];
  unchecked: FindingUnchecked[];
  alert: Record<string, unknown> | null;
  closedAt: string | null;
  closedWhy: string | null;
  /** In the words every place says it (decision 0026 §6). */
  words: ReturnType<typeof findingWords>;
}

/** The open findings of a workspace, or of one of its sources. */
export async function openFindings(
  db: Db | Trx,
  workspaceId: string,
  source?: string,
): Promise<SourceFinding[]> {
  const rows = await db
    .selectFrom("data_source_finding as f")
    .leftJoin("resource as r", (join) =>
      join.onRef("r.workspace_id", "=", "f.workspace_id").onRef("r.path", "=", "f.model_path"),
    )
    .leftJoin("extract_built_from as b", "b.resource_id", "r.id")
    .select([
      "f.id",
      "f.model_path",
      "f.source",
      "f.table_name",
      "f.found_at",
      "f.changes",
      "f.breaks",
      "f.unchecked",
      "f.alert",
      "f.closed_at",
      "f.closed_why",
      "r.body",
      "b.description as built",
    ])
    .where("f.workspace_id", "=", workspaceId)
    .where("f.closed_at", "is", null)
    .$if(source !== undefined, (query) => query.where("f.source", "=", source as string))
    .orderBy("f.found_at", "desc")
    .execute();
  return rows.map((row) => {
    const changes = row.changes as SchemaChange[];
    const breaks = row.breaks as FindingBreak[];
    const unchecked = row.unchecked as FindingUnchecked[];
    const body = row.body as unknown as ModelBody | null;
    const extract = body && isExtractModel(body) ? body.extract : undefined;
    const copied =
      extract && row.built ? copiedBy(extract, row.built as AnyDescribedTable) : undefined;
    return {
      id: row.id,
      extract: row.model_path,
      source: row.source,
      table: row.table_name,
      foundAt: row.found_at.toISOString(),
      changes,
      breaks,
      unchecked,
      alert: row.alert,
      closedAt: row.closed_at ? row.closed_at.toISOString() : null,
      closedWhy: row.closed_why,
      words: findingWords({
        source: row.source,
        table: row.table_name,
        extract: row.model_path,
        foundAt: row.found_at,
        changes,
        breaks,
        unchecked,
        listed: extract?.columns !== undefined,
        rename: copied ? renameOffer(changes, copied) : undefined,
      }),
    };
  });
}

/**
 * After a deploy, in its transaction: a finding whose extract is no longer deployed closes as
 * removed; one whose extract's table was built from a version that no longer breaks it closes as
 * deployed (decision 0026 §6).
 */
export async function settleFindings(db: Trx, workspaceId: string): Promise<void> {
  const open = await db
    .selectFrom("data_source_finding")
    .select(["id", "model_path", "source", "table_name"])
    .where("workspace_id", "=", workspaceId)
    .where("closed_at", "is", null)
    .execute();
  for (const finding of open) {
    const state = await findingState(db, workspaceId, {
      extract: finding.model_path,
      source: finding.source,
      table: finding.table_name,
    });
    if (state !== "open") await closeFinding(db, finding.id, state);
  }
}

/**
 * Whether a finding still stands once its extract is deployed as it is now: `removed` when the
 * extract is gone or copies another table, `deployed` when its table was built from a version
 * that no longer breaks it, else `open`.
 */
export async function findingState(
  db: Db | Trx,
  workspaceId: string,
  finding: { extract: string; source: string; table: string },
): Promise<"open" | "removed" | "deployed"> {
  const resource = await db
    .selectFrom("resource")
    .select(["id", "body"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", MODEL_KIND)
    // By the exact path: a rename carries the finding's path (`PATH_STATE`), so one no longer
    // there was removed.
    .where("path", "=", finding.extract)
    .executeTakeFirst();
  const body = resource?.body as unknown as ModelBody | undefined;
  if (
    !resource ||
    !body ||
    !isExtractModel(body) ||
    body.extract.source !== finding.source ||
    body.extract.table !== finding.table
  ) {
    return "removed";
  }
  const built = await db
    .selectFrom("extract_built_from")
    .select("description")
    .where("resource_id", "=", resource.id)
    .executeTakeFirst();
  const now = await lastVersion(db, workspaceId, finding.source, finding.table);
  if (!built || !now) return "open";
  const changes = changesForExtract(
    compareTables(
      built.description as AnyDescribedTable,
      (now.description ?? null) as AnyDescribedTable | null,
    ),
    copiedBy(body.extract, built.description as AnyDescribedTable),
  );
  return breaksExtract(changes) ? "open" : "deployed";
}

/** Closes the open findings of a source that is no longer set up in the workspace. */
export async function closeUnboundFindings(
  db: Db | Trx,
  workspaceId: string,
  source: string,
): Promise<void> {
  await db
    .updateTable("data_source_finding")
    .set({ closed_at: new Date(), closed_why: "unbound" })
    .where("workspace_id", "=", workspaceId)
    .where("source", "=", source)
    .where("closed_at", "is", null)
    .execute();
}

/** The version of a table a deploy is building from: the newest, when it is that description. */
export async function versionOf(
  db: Db | Trx,
  workspaceId: string,
  source: string,
  table: string,
  description: AnyDescribedTable,
): Promise<string | null> {
  const last = await lastVersion(db, workspaceId, source, table);
  return last && sameTable((last.description ?? null) as AnyDescribedTable | null, description)
    ? last.id
    : null;
}

/**
 * Asks a worker to read again, every `SOURCE_SCHEMA_READ_HOURS`, the tables the extracts deployed
 * in a workspace copy (decision 0026 §3): one task per source naming all of them, on the source's
 * pool, a few sources at a time. A source with a read queued or running is not asked again, so a
 * pool with no worker online holds one waiting task per source.
 */
export async function readDueSchemas(kernel: Kernel, limit = 10): Promise<number> {
  const hours = kernel.config.limits.sourceSchemaReadHours;
  const due = await sql<{
    tenant_id: string;
    workspace_id: string;
    path: string;
    pool: string | null;
    tables: string[];
  }>`
    select b.tenant_id, b.workspace_id, b.path,
      -- The binding's pool first, then its definition's (decision 0024 §2).
      coalesce(b.pool, (select d.body->>'worker' from resource d
        where d.workspace_id = b.workspace_id and d.kind = 'data_source' and d.path = b.path)) as pool,
      array_agg(distinct r.body->'extract'->>'table' order by r.body->'extract'->>'table') as tables
    from data_source_binding b
    join resource r on r.workspace_id = b.workspace_id and r.kind = ${MODEL_KIND}
      and r.body->'extract'->>'source' = b.path
    where not exists (
      select 1 from task t
      where t.workspace_id = b.workspace_id and t.kind = 'describe-source' and t.subject = b.path
        and (t.status in ('queued', 'running')
          or (t.request->>'asked' = 'schedule'
            and t.created_at > now() - make_interval(hours => ${hours})))
    )
    group by b.tenant_id, b.workspace_id, b.path, b.pool
    limit ${limit}
  `.execute(kernel.db);
  for (const row of due.rows) {
    await queueTask(kernel.db, {
      tenantId: row.tenant_id,
      workspaceId: row.workspace_id,
      pool: row.pool,
      kind: "describe-source",
      subject: row.path,
      request: { source: row.path, tables: row.tables, asked: "schedule" },
    });
  }
  return due.rows.length;
}

/** The most days a version is kept, and the fewest versions of a table kept whatever their age. */
export const VERSIONS_KEPT = { days: 400, least: 20 } as const;

/**
 * Trims the versions past their keeping (decision 0026 §1): older than 400 days and not among the
 * last 20 of their table, never one an extract's table was built from or an open finding names.
 */
export async function pruneVersions(db: Db, batch = 1000): Promise<number> {
  const result = await sql`
    delete from data_source_version where id in (
      select id from (
        select v.id, v.last_seen_at,
          row_number() over (partition by v.workspace_id, v.source, v.table_name
            order by v.first_seen_at desc) as newest
        from data_source_version v
      ) ranked
      where newest > ${VERSIONS_KEPT.least}
        and last_seen_at < now() - make_interval(days => ${VERSIONS_KEPT.days})
        and id not in (select version_id from extract_built_from where version_id is not null)
        and id not in (select version_id from data_source_finding where closed_at is null)
      limit ${batch}
    )
  `.execute(db);
  return Number(result.numAffectedRows ?? 0n);
}

/** A model a finding is about, as the graph and the editors mark it (decision 0026 §6). */
export interface FindingMark {
  /** The finding. */
  id: string;
  source: string;
  table: string;
  /** The extract it breaks. */
  extract: string;
  /** `extract`: the extract it breaks; `breaks`: a SQL model downstream Postgres refuses. */
  is: "extract" | "breaks";
  /** The finding's headline, for a mark's label. */
  headline: string;
  /** What to say on this model, in the words every place says it. */
  text: string;
}

/** The models the open findings of a workspace mark, by path. */
export async function findingMarks(
  db: Db | Trx,
  workspaceId: string,
): Promise<Map<string, FindingMark>> {
  const marks = new Map<string, FindingMark>();
  for (const finding of await openFindings(db, workspaceId)) {
    const base = {
      id: finding.id,
      source: finding.source,
      table: finding.table,
      extract: finding.extract,
      headline: finding.words.headline,
    };
    marks.set(finding.extract, { ...base, is: "extract", text: finding.words.text });
    for (const broken of finding.breaks) {
      if (marks.has(broken.model)) continue;
      marks.set(broken.model, {
        ...base,
        is: "breaks",
        text: modelBrokenWords(finding.source, broken.error),
      });
    }
  }
  return marks;
}
