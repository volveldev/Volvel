/**
 * What a worker last read of a data source's tables (decision 0018 §5). An extract model's derived
 * table is made from it: the control plane never reads the source to know its columns. A deploy
 * asks a worker to read them again, in a `describe-source` task, when an extract is new or names
 * another source, table or columns, or when nothing has been read of its table here, and waits a
 * while for the answer. With no worker to answer, the deploy uses what was read last, and says so.
 */
import { sql } from "@volvel/db";
import {
  type AnyDescribedTable,
  type DescribedSourceTable,
  isExtractModel,
  MODEL_KIND,
  type ModelBody,
} from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { badRequest } from "../errors.js";
import { loadUpgradedBundle } from "../execution/bundles.js";
import { onTaskEnded, queueTask, type TaskRow } from "../execution/tasks.js";
import type { Kernel } from "../kernel.js";
import { modelIssue } from "../models.js";
import { isSchemaList, schemaListEnded } from "./schema-reads.js";
import { askedOf, keepRead, type ReadBy, reviewFindings, versionOf } from "./source-versions.js";

/** How long a deploy waits for a worker to read the source tables its extracts name. */
export const DESCRIBE_WAIT_MS = 30_000;
/** The wait a deploy takes, which a test may shorten. */
export const describeWait = { ms: DESCRIBE_WAIT_MS };
/** How often the deploy looks to see whether the worker has answered. */
const POLL_MS = 250;

/** A source table, as an extract names it. */
export interface SourceTableRef {
  source: string;
  table: string;
}

/** What was last read of a source table. */
export interface LastDescription {
  /** The table, or null when the source was read and has no such table. */
  table: DescribedSourceTable | null;
  at: Date;
  /** Whether it was read for this workspace, and not borrowed from another of the tenant's. */
  here: boolean;
}

/** A source table's key in a map. */
export const refKey = (ref: SourceTableRef) => `${ref.source}\u0000${ref.table}`;

/** What a worker answered, if it is a description: names and types, of a size the platform keeps. */
export function describedTables(result: unknown): AnyDescribedTable[] | undefined {
  const tables = (result as { tables?: unknown } | null)?.tables;
  if (!Array.isArray(tables)) return undefined;
  return tables.slice(0, 500).flatMap((table) => {
    const one = describedTable(table);
    return one ? [one] : [];
  });
}

const CONNECTORS = new Set(["postgres", "mysql", "sqlserver"]);

/**
 * One table a worker described, checked, with its connector's own fields (decision 0023 §7):
 * Postgres's `shown` (decision 0026 §4), MySQL's `columnType`, `unsigned` and `charset`, SQL
 * Server's `maxLength`, `precision`, `scale` and `collation`.
 */
export function describedTable(table: unknown): AnyDescribedTable | undefined {
  // A name is at most 63 bytes in Postgres, 64 characters in MySQL, 128 in SQL Server.
  const text = (value: unknown, most = 128): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= most;
  const whole = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= -1 && value <= 2 ** 31;
  const { name, columns, key, connector, engine, rows } = (table ?? {}) as Record<string, unknown>;
  // SQL Server's names run to 128 characters, MySQL's to 64, Postgres's to 63.
  if (!text(name) || !Array.isArray(columns) || columns.length > 1600) return undefined;
  const kept = columns.flatMap((column) => {
    const one = (column ?? {}) as Record<string, unknown>;
    if (!text(one.name) || !text(one.type)) return [];
    // A column of another engine keeps its tag, or takes its table's: its half of the type map
    // answers it (MySQL's reads `columnType`, #590; SQL Server's its length and scale, #591).
    const engine = one.connector ?? connector;
    const tagged =
      engine === "mysql"
        ? ("mysql" as const)
        : engine === "sqlserver"
          ? ("sqlserver" as const)
          : undefined;
    return [
      {
        name: one.name,
        type: one.type,
        ...(tagged ? { connector: tagged } : {}),
        typtype: text(one.typtype, 1) ? one.typtype : "b",
        category: text(one.category, 1) ? one.category : "U",
        ...(text(one.domain) ? { domain: one.domain } : {}),
        ...(text(one.shown, 200) ? { shown: one.shown } : {}),
        ...(text(one.columnType, 200) ? { columnType: one.columnType } : {}),
        ...(typeof one.unsigned === "boolean" ? { unsigned: one.unsigned } : {}),
        ...(text(one.charset) ? { charset: one.charset } : {}),
        ...(whole(one.maxLength) ? { maxLength: one.maxLength } : {}),
        ...(whole(one.precision) ? { precision: one.precision } : {}),
        ...(whole(one.scale) ? { scale: one.scale } : {}),
        ...(text(one.collation) ? { collation: one.collation } : {}),
        nullable: one.nullable !== false,
        ...(one.onUpdate === true ? { onUpdate: true } : {}),
      },
    ];
  });
  return {
    ...(typeof connector === "string" && CONNECTORS.has(connector) && connector !== "postgres"
      ? { connector: connector as AnyDescribedTable["connector"] }
      : {}),
    name,
    columns: kept,
    key: text(key) ? key : null,
    // A MySQL table that keeps no snapshot (MyISAM): its extract's review says so (#590).
    ...(text(engine) ? { engine } : {}),
    // About how many rows it holds (#672): kept as said, null for none. A worker older than
    // 0.12.2 says nothing, and nothing is kept: no count is shown, never a false zero.
    ...(rows === null
      ? { rows: null }
      : typeof rows === "number" && Number.isFinite(rows) && rows >= 0
        ? { rows: Math.round(rows) }
        : {}),
  };
}

// A worker's answer is kept as the last description of each table it was asked about, and as a
// version of it when it changed (decision 0026 §1): a table it was asked about and did not find is
// kept as missing, so that the check can say so. Once committed, a change is checked against the
// extracts that copy the table.
onTaskEnded("describe-source", async (kernel, task, outcome, db) => {
  const source = task.request.source;
  if (typeof source !== "string") return;
  const by: ReadBy = {
    tenantId: task.tenant_id,
    workspaceId: task.workspace_id,
    source,
    taskId: task.id,
    ...askedOf(task.request),
  };
  const changed: string[] = [];
  const review = () => reviewFindings(kernel, by, source, changed);
  // A whole schema's read lists its tables first, then reads them in parts (#607).
  if (isSchemaList(task) && (await schemaListEnded(task, outcome, db, by, changed))) {
    return review;
  }
  if (!("result" in outcome)) return;
  const tables = describedTables(outcome.result);
  if (!tables) return;
  const asked = Array.isArray(task.request.tables)
    ? (task.request.tables as unknown[]).filter((one): one is string => typeof one === "string")
    : tables.map((table) => table.name);
  const at = new Date();
  for (const name of asked) {
    const table = tables.find((one) => one.name === name) ?? null;
    if (await keepRead(db, by, name, table, at)) changed.push(name);
  }
  // Asked for the whole schema by a worker that does not list it in parts: a table read before
  // and not found now is gone from the source, and kept as missing, so the check says so. A
  // schema of more tables than a description holds says nothing of the ones past it.
  if (!Array.isArray(task.request.tables) && tables.length < 500) {
    const gone = await db
      .selectFrom("data_source_description")
      .select("table_name")
      .where("workspace_id", "=", task.workspace_id)
      .where("source", "=", source)
      .where("description", "is not", null)
      .$if(asked.length > 0, (query) => query.where("table_name", "not in", asked))
      .execute();
    for (const row of gone) {
      if (await keepRead(db, by, row.table_name, null, at)) changed.push(row.table_name);
    }
  }
  return review;
});

/** A source table as a worker last read it, for the extract editor's list of a source's tables. */
export interface ReadSourceTable {
  name: string;
  /** Null when the source was read and no longer has it. */
  table: DescribedSourceTable | null;
  at: Date;
}

/**
 * Every table of a source a worker has read, in this workspace, or else in another of the
 * tenant's (a clone, or a workspace promoted from), whose source should have the same tables.
 */
export async function readSourceTables(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string },
  source: string,
): Promise<ReadSourceTable[]> {
  const rows = await db
    .selectFrom("data_source_description")
    .select(["workspace_id", "table_name", "description", "described_at"])
    .where("tenant_id", "=", at.tenantId)
    .where("source", "=", source)
    .execute();
  const here = rows.some((row) => row.workspace_id === at.workspaceId);
  const found = new Map<string, ReadSourceTable>();
  for (const row of rows) {
    if (here && row.workspace_id !== at.workspaceId) continue;
    const was = found.get(row.table_name);
    if (was && was.at.getTime() >= row.described_at.getTime()) continue;
    found.set(row.table_name, {
      name: row.table_name,
      table: (row.description as DescribedSourceTable | null) ?? null,
      at: row.described_at,
    });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** How long the editor's read of a source waits for a worker before it is given up as unanswered. */
export const EDITOR_READ_WAIT_MS = 30_000;
/** The wait the editor's reads take, which a test may shorten. */
export const editorReadWait = { ms: EDITOR_READ_WAIT_MS };

/** What the editor says when no worker took its read of a source in time. */
export const noWorkerForSource = (source: string, pool: string | null) =>
  `No worker of the ${pool ? `"${pool}"` : "default"} pool answered in ${EDITOR_READ_WAIT_MS / 1000} seconds to read the data source "${source}". Start a worker for it, then try again.`;

/**
 * What was last read of each source table: in this workspace, or else in another of the tenant's
 * (a clone, or a workspace promoted from), whose source should have the same tables.
 */
export async function lastDescriptions(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string },
  refs: readonly SourceTableRef[],
): Promise<Map<string, LastDescription>> {
  const found = new Map<string, LastDescription>();
  if (refs.length === 0) return found;
  const rows = await db
    .selectFrom("data_source_description")
    .select(["workspace_id", "source", "table_name", "description", "described_at"])
    .where("tenant_id", "=", at.tenantId)
    .where(
      "source",
      "in",
      refs.map((ref) => ref.source),
    )
    .where(
      "table_name",
      "in",
      refs.map((ref) => ref.table),
    )
    .execute();
  // This workspace's first, then the newest.
  rows.sort(
    (a, b) =>
      Number(b.workspace_id === at.workspaceId) - Number(a.workspace_id === at.workspaceId) ||
      b.described_at.getTime() - a.described_at.getTime(),
  );
  for (const row of rows) {
    const key = refKey({ source: row.source, table: row.table_name });
    if (found.has(key)) continue;
    found.set(key, {
      table: (row.description as DescribedSourceTable | null) ?? null,
      at: row.described_at,
      here: row.workspace_id === at.workspaceId,
    });
  }
  return found;
}

/**
 * Why an extract's source is not set up, as a deploy says it (#574): a warning in a dev workspace,
 * and in production the refusal, whose detail says to set each one up, then deploy or promote
 * again. The model check says the same, in production.
 */
export const unsetSourceWords = (source: string) =>
  `the data source "${source}" is not set up in this workspace: a worker has nothing to read. Set up its connection under Data, Data sources`;

/** Whether the data source at `path` is bound in the workspace. */
export async function sourceBound(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string },
  path: string,
): Promise<boolean> {
  const bound = await db
    .selectFrom("data_source_binding")
    .select("id")
    .where("workspace_id", "=", at.workspaceId)
    .where("tenant_id", "=", at.tenantId)
    .where("path", "=", path)
    .executeTakeFirst();
  return bound !== undefined;
}

/**
 * An extract's source table for its deploy: what a worker last read of it, here or in another of
 * the tenant's workspaces. Refused, in the words of the model check, when the source has no such
 * table, or when the source is set up here and no worker has ever answered for it. Undefined when
 * the source is not set up here and nothing was ever read of the table (#574): the extract is
 * deployed without its table, which a deploy once the source is set up makes. The deploy says so
 * as a warning in a dev workspace, and production refuses it (`missingBindings`).
 */
export async function describedForDeploy(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string },
  path: string,
  extract: SourceTableRef,
): Promise<{ table: DescribedSourceTable; at: Date } | undefined> {
  const last = (await lastDescriptions(db, at, [extract])).get(refKey(extract));
  const refuse = (field: string, message: string) =>
    badRequest(`The model "${path}" cannot build its table.`, [
      modelIssue({ model: path, field, message }),
    ]);
  if (last?.table) return { table: last.table, at: last.at };
  if (last) {
    throw refuse(
      "/body/extract/table",
      `There is no table "${extract.table}" in the data source "${extract.source}", as a worker last read it.`,
    );
  }
  if (!(await sourceBound(db, at, extract.source))) return undefined;
  const pool = await poolOf(db, at.workspaceId, extract.source);
  throw refuse(
    "/body/extract",
    `No worker answered to read the columns of ${extract.source}.${extract.table}. ${pool ? `Start a worker for the pool "${pool}"` : "Start a worker for this workspace"}, or deploy again when one is running.`,
  );
}

/**
 * Keeps the description an extract's table was just built from, for its runs (#606): they read
 * the source as this deploy read it, whatever a worker reads of the table before the next one.
 */
export async function keepBuiltFrom(
  db: Db | Trx,
  resource: { id: string; tenantId: string; workspaceId: string },
  extract: SourceTableRef,
  described: { table: DescribedSourceTable; at: Date },
): Promise<void> {
  const values = {
    source: extract.source,
    table_name: extract.table,
    description: JSON.stringify(described.table),
    described_at: described.at,
    built_at: new Date(),
    // The version it is, when it is this workspace's newest (decision 0026 §1): kept while named.
    version_id: await versionOf(
      db,
      resource.workspaceId,
      extract.source,
      extract.table,
      described.table,
    ),
  };
  await db
    .insertInto("extract_built_from")
    .values({
      tenant_id: resource.tenantId,
      workspace_id: resource.workspaceId,
      resource_id: resource.id,
      ...values,
    })
    .onConflict((conflict) => conflict.column("resource_id").doUpdateSet(values))
    .execute();
}

/**
 * The description of its source table an extract's table was built from at its last deploy, for
 * its run (#606). Undefined for one built before it was kept (0.11), or restored from an export:
 * that run reads what was last read of the table, until a deploy builds the table again.
 */
export async function builtFrom(
  db: Db | Trx,
  resourceId: string,
  extract: SourceTableRef,
): Promise<DescribedSourceTable | undefined> {
  const row = await db
    .selectFrom("extract_built_from")
    .select("description")
    .where("resource_id", "=", resourceId)
    .where("source", "=", extract.source)
    .where("table_name", "=", extract.table)
    .executeTakeFirst();
  return (row?.description as DescribedSourceTable | undefined) ?? undefined;
}

/**
 * The pool of workers that reads a data source in a workspace (decision 0024 §2): its binding's
 * here, else its definition's `worker:`, else the default pool (null). Also the pool an extract's
 * run asks (#521), for the source its deployed model names at that path.
 */
export async function poolOf(
  db: Db | Trx,
  workspaceId: string,
  source: string,
): Promise<string | null> {
  return (await poolSaid(db, workspaceId, source)).pool;
}

/**
 * The pool that reads a data source here, and who names it: its binding, its deployed definition
 * (`worker:`), or neither (the default pool). `declared` is the definition's own, for a review
 * that says the binding names another.
 */
export async function poolSaid(
  db: Db | Trx,
  workspaceId: string,
  source: string,
): Promise<{
  pool: string | null;
  by: "binding" | "definition" | "default";
  declared: string | null;
}> {
  // The definition at this exact path, as deployed now: the deploy being refused names it at this
  // path, so a source renamed away is not followed (#520).
  const found = await sql<{ bound: string | null; declared: string | null }>`
    select
      (select pool from data_source_binding
        where workspace_id = ${workspaceId} and path = ${source}) as bound,
      (select body->>'worker' from resource
        where workspace_id = ${workspaceId} and kind = 'data_source' and path = ${source}) as declared
  `.execute(db);
  const { bound = null, declared = null } = found.rows[0] ?? {};
  if (bound) return { pool: bound, by: "binding", declared };
  if (declared) return { pool: declared, by: "definition", declared };
  return { pool: null, by: "default", declared: null };
}

/** The extracts among models, each with the source table it names. */
export function extractsOf(
  models: readonly { kind?: string; path: string; body: unknown }[],
): { path: string; body: ModelBody & { extract: NonNullable<ModelBody["extract"]> } }[] {
  return models.flatMap((one) => {
    if (one.kind !== undefined && one.kind !== MODEL_KIND) return [];
    const body = one.body as ModelBody;
    return isExtractModel(body) ? [{ path: one.path, body }] : [];
  });
}

/** The fields of an extract whose change asks the source to be read again. */
const readOf = (body: ModelBody | undefined) =>
  body?.extract
    ? JSON.stringify([body.extract.source, body.extract.table, body.extract.columns ?? null])
    : undefined;

/**
 * Asks a worker to read the source tables the extracts name, where that is needed, and waits up
 * to `waitMs` for the answers. Needed: an extract that is new, or names another source, table or
 * columns than the one deployed, or whose table nothing has been read of in this workspace, or
 * whose last run failed on its table having changed since the deploy (#606), or that has an open
 * finding (decision 0026 §2). A
 * source not bound in the workspace is not asked: there is nothing a worker could read.
 *
 * The tasks are queued and committed on their own, before the deploy's transaction, so that a
 * worker can take them while the deploy waits. A task no worker takes in time stays queued for
 * its kind's wait (10 minutes): a worker that starts then reads the table, for the next deploy.
 */
export async function describeExtracts(
  kernel: Kernel,
  at: { tenantId: string; workspaceId: string },
  models: readonly { kind?: string; path: string; body: unknown }[],
  options: { waitMs?: number; force?: boolean } = {},
): Promise<TaskRow[]> {
  const extracts = extractsOf(models);
  if (extracts.length === 0) return [];
  const deployed = await kernel.db
    .selectFrom("resource")
    .select(["id", "path", "body"])
    .where("workspace_id", "=", at.workspaceId)
    .where("kind", "=", MODEL_KIND)
    .where(
      "path",
      "in",
      extracts.map((one) => one.path),
    )
    .execute();
  const before = new Map(deployed.map((row) => [row.path, row.body as unknown as ModelBody]));
  const failedOn = await lastRunSourceChanged(kernel.db, at.workspaceId, deployed);
  // An extract with an open finding is read again, so that "deploy again" takes the change
  // (decision 0026 §2).
  const found = new Set(
    (
      await kernel.db
        .selectFrom("data_source_finding")
        .select("model_path")
        .where("workspace_id", "=", at.workspaceId)
        .where("closed_at", "is", null)
        .execute()
    ).map((row) => row.model_path),
  );
  const refs = extracts.map((one) => ({
    source: one.body.extract.source,
    table: one.body.extract.table,
  }));
  const last = await lastDescriptions(kernel.db, at, refs);
  const bound = new Set(
    (
      await kernel.db
        .selectFrom("data_source_binding")
        .select("path")
        .where("workspace_id", "=", at.workspaceId)
        .where("tenant_id", "=", at.tenantId)
        .execute()
    ).map((row) => row.path),
  );
  // One task for each source, naming each of its tables that needs reading.
  const wanted = new Map<string, Set<string>>();
  for (const one of extracts) {
    const { source, table } = one.body.extract;
    if (!bound.has(source)) continue;
    const changed = readOf(before.get(one.path)) !== readOf(one.body);
    const known = last.get(refKey({ source, table }));
    // Its last run found the table changed since the deploy, and said to deploy again (#606).
    if (
      !options.force &&
      !changed &&
      known?.here &&
      !failedOn.has(one.path) &&
      !found.has(one.path)
    ) {
      continue;
    }
    wanted.set(source, (wanted.get(source) ?? new Set()).add(table));
  }
  if (wanted.size === 0) return [];
  const sources = models.filter((one) => one.kind === "data_source");
  const given = new Map(
    sources.map((one) => [one.path, (one.body as { worker?: string }).worker ?? null]),
  );
  // The connector the source names in what is being deployed: else, what is deployed now.
  const connectors = new Map(
    sources.map((one) => [one.path, (one.body as { connector?: string }).connector]),
  );
  const queued: TaskRow[] = [];
  for (const [source, tables] of wanted) {
    const said = await poolSaid(kernel.db, at.workspaceId, source);
    queued.push(
      await queueTask(kernel.db, {
        tenantId: at.tenantId,
        workspaceId: at.workspaceId,
        // The pool the binding here names (decision 0024 §2), else the one the source names in
        // what is being deployed, else in what is deployed now.
        pool:
          said.by === "binding"
            ? said.pool
            : given.has(source)
              ? (given.get(source) ?? null)
              : said.pool,
        kind: "describe-source",
        subject: source,
        request: { source, tables: [...tables].sort(), asked: "deploy" },
        connector: connectors.get(source),
      }),
    );
  }
  // Waits for every task to end, or for the time to run out.
  const deadline = Date.now() + (options.waitMs ?? describeWait.ms);
  const ids = queued.map((task) => task.id);
  for (;;) {
    const open = await kernel.db
      .selectFrom("task")
      .select("id")
      .where("id", "in", ids)
      .where("status", "in", ["queued", "running"])
      .execute();
    if (open.length === 0 || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return queued;
}

/** The deployed models whose last run that ended failed on a changed source table, by path. */
async function lastRunSourceChanged(
  db: Db | Trx,
  workspaceId: string,
  models: readonly { id: string; path: string }[],
): Promise<Set<string>> {
  if (models.length === 0) return new Set();
  // By the model's index (workspace, path, newest first), the model by its resource.
  const rows = await db
    .selectFrom("model_run")
    .select(["model_path", "status", sql<string | null>`error->>'code'`.as("code")])
    .distinctOn("model_path")
    .where("workspace_id", "=", workspaceId)
    .where(
      "model_path",
      "in",
      models.map((one) => one.path),
    )
    .where(
      "resource_id",
      "in",
      models.map((one) => one.id),
    )
    .where("finished_at", "is not", null)
    .orderBy("model_path")
    .orderBy("id", "desc")
    .execute();
  return new Set(
    rows
      .filter((row) => row.status === "failed" && row.code === "source_changed")
      .map((row) => row.model_path),
  );
}

/**
 * Asks for the source tables a stored bundle's extracts name, before it is deployed: see
 * `describeExtracts`. A bundle that is not there is left for the deploy to refuse.
 */
export async function describeBundleExtracts(
  kernel: Kernel,
  at: { tenantId: string; workspaceId: string },
  bundleId: string,
  options: { waitMs?: number } = {},
): Promise<TaskRow[]> {
  const bundle = await kernel.db
    .selectFrom("bundle")
    .select(["id", "storage_key"])
    .where("id", "=", bundleId)
    .where("workspace_id", "=", at.workspaceId)
    .executeTakeFirst();
  if (!bundle) return [];
  const { manifests } = await loadUpgradedBundle(kernel, bundle);
  return describeExtracts(kernel, at, manifests, options);
}

/**
 * Why the last read of a source table is not new: the latest task asked to read it again, and
 * did not, since that description. `undefined` when the description is the latest word.
 */
export async function unansweredReads(
  db: Db | Trx,
  at: { tenantId: string; workspaceId: string },
  refs: readonly SourceTableRef[],
): Promise<Map<string, { status: string; error?: string }>> {
  const found = new Map<string, { status: string; error?: string }>();
  if (refs.length === 0) return found;
  const tasks = await db
    .selectFrom("task")
    .select(["status", "request", "error", "created_at"])
    .where("tenant_id", "=", at.tenantId)
    .where("workspace_id", "=", at.workspaceId)
    .where("kind", "=", "describe-source")
    .where("created_at", ">", sql<Date>`now() - interval '1 day'`)
    .orderBy("created_at", "desc")
    .limit(200)
    .execute();
  for (const ref of refs) {
    const key = refKey(ref);
    const latest = tasks.find((task) => {
      const request = task.request as { source?: unknown; tables?: unknown };
      return (
        request.source === ref.source &&
        Array.isArray(request.tables) &&
        request.tables.includes(ref.table)
      );
    });
    if (!latest || latest.status === "succeeded") continue;
    const error = (latest.error as { message?: string } | null)?.message;
    found.set(key, { status: latest.status, ...(error ? { error } : {}) });
  }
  return found;
}
