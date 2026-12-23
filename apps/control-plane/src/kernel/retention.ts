import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { sql } from "@volvel/db";
import type { RetentionDays } from "../config.js";
import { namedFiles } from "./data/files.js";
import { pruneVersions } from "./data/source-versions.js";
import type { Kernel } from "./kernel.js";
import { removeObjects, removeObjectsLater } from "./object-removal.js";

/** How long one tenant's history is kept, in days, each kind already resolved. */
export type Policy = RetentionDays;

/** What one pass removed. */
export interface Pruned {
  runs: number;
  flowRuns: number;
  /** Pipeline runs, each with its model runs (#401). */
  pipelineRuns: number;
  events: number;
  refusals: number;
  figures: number;
  payloads: number;
  files: number;
  tasks: number;
  /** Whole conversations with the assistant, with their messages. */
  conversations: number;
  /** Versions of data sources' tables past their keeping (decision 0026 §1). */
  sourceVersions: number;
  auditMonths: string[];
}

const TERMINAL = ["succeeded", "failed", "cancelled"];
/** Rows deleted in one statement. Small enough that no statement holds its locks for long. */
const BATCH = 500;
/** One pass stops starting new batches after this long, and the next pass carries on. */
const BUDGET_MS = 30_000;
/** Rows in one exported part of an audit month. */
const AUDIT_PART_ROWS = 50_000;
/** Months of audit partitions made ahead of time. */
const AUDIT_MONTHS_AHEAD = 3;
/** Days a finished task is kept: long enough to read what it found, no longer. */
const TASK_DAYS = 7;
/** Days a finished `read-source` task is kept (decision 0024 §5). */
const READ_TASK_DAYS = 1;
/** The one lock that lets a single replica prune at a time. */
const LOCK = "retention";

/** One tenant's policy: its own days where it set them, the instance's elsewhere. */
export async function effectivePolicy(kernel: Kernel, tenantId: string): Promise<Policy> {
  const row = await kernel.db
    .selectFrom("tenant_retention")
    .selectAll()
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  return resolve(kernel.config.retention, row);
}

function resolve(
  defaults: Policy,
  row:
    | {
        runs_days: number | null;
        events_days: number | null;
        refusals_days: number | null;
        audit_days: number | null;
        figures_days: number | null;
        assistant_days: number | null;
      }
    | undefined
    | null,
): Policy {
  return {
    runsDays: row?.runs_days ?? defaults.runsDays,
    eventsDays: row?.events_days ?? defaults.eventsDays,
    refusalsDays: row?.refusals_days ?? defaults.refusalsDays,
    auditDays: row?.audit_days ?? defaults.auditDays,
    figuresDays: row?.figures_days ?? defaults.figuresDays,
    assistantDays: row?.assistant_days ?? defaults.assistantDays,
  };
}

/** Every tenant's policy. */
export async function policies(kernel: Kernel): Promise<Map<string, Policy>> {
  const rows = await kernel.db
    .selectFrom("tenant")
    .leftJoin("tenant_retention", "tenant_retention.tenant_id", "tenant.id")
    .select([
      "tenant.id",
      "tenant_retention.runs_days",
      "tenant_retention.events_days",
      "tenant_retention.refusals_days",
      "tenant_retention.audit_days",
      "tenant_retention.figures_days",
      "tenant_retention.assistant_days",
    ])
    .execute();
  return new Map(rows.map((row) => [row.id, resolve(kernel.config.retention, row)]));
}

/** Makes the audit log's monthly partitions from `from`'s month through `to`'s. */
export async function ensureAuditPartitions(kernel: Kernel, from: Date, to: Date): Promise<void> {
  const month = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  const last = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1);
  while (month.getTime() <= last) {
    await sql`select audit_partition(${month.toISOString()}::timestamptz)`.execute(kernel.db);
    month.setUTCMonth(month.getUTCMonth() + 1);
  }
}

/**
 * Removes what is older than each tenant's policy: finished runs and whole
 * finished flow runs with their logs, steps and stored payloads; events; and
 * refused requests. Months of the audit log past every tenant's policy are
 * exported to the object store, then dropped. Only one replica prunes at a
 * time; another that tries is told `busy`.
 */
export async function pruneOnce(
  kernel: Kernel,
  options: { budgetMs?: number; batch?: number } = {},
): Promise<Pruned | "busy"> {
  return kernel.db.connection().execute(async (db) => {
    const locked = await sql<{ locked: boolean }>`
      select pg_try_advisory_lock(hashtext(${LOCK})) as locked
    `.execute(db);
    if (!locked.rows[0]?.locked) return "busy" as const;
    try {
      const deadline = Date.now() + (options.budgetMs ?? BUDGET_MS);
      const batch = options.batch ?? BATCH;
      const pruned: Pruned = {
        runs: 0,
        flowRuns: 0,
        pipelineRuns: 0,
        events: 0,
        refusals: 0,
        figures: 0,
        payloads: 0,
        files: 0,
        tasks: 0,
        conversations: 0,
        sourceVersions: 0,
        auditMonths: [],
      };
      const all = await policies(kernel);
      for (const [tenantId, policy] of all) {
        if (Date.now() > deadline) break;
        await pruneTenant(kernel, tenantId, policy, batch, deadline, pruned);
      }
      // Refused SCIM pushes for no tenant in particular follow the instance's policy.
      pruned.refusals += await prune(
        kernel,
        sql`select id from scim_refusal where tenant_id is null
          and occurred_at < now() - make_interval(days => ${kernel.config.retention.refusalsDays})
          order by occurred_at limit ${batch}`,
        "scim_refusal",
        deadline,
      );
      pruned.tasks += await prune(
        kernel,
        // A read of a source for a person is kept a day (decision 0024 §5): what it found is gone.
        sql`select id from task where finished_at < now() - make_interval(days => ${TASK_DAYS})
            or (kind = 'read-source' and finished_at < now() - make_interval(days => ${READ_TASK_DAYS}))
          order by finished_at limit ${batch}`,
        "task",
        deadline,
      );
      // A data source's versions: the last 400 days, and at least the last 20 of each table.
      while (Date.now() <= deadline) {
        const removed = await pruneVersions(kernel.db, batch);
        pruned.sourceVersions += removed;
        if (removed === 0) break;
      }
      const longest = Math.max(
        kernel.config.retention.auditDays,
        ...[...all.values()].map((policy) => policy.auditDays),
      );
      pruned.auditMonths = await pruneAudit(kernel, longest);
      return pruned;
    } finally {
      await sql`select pg_advisory_unlock(hashtext(${LOCK}))`.execute(db);
    }
  });
}

/** Deletes the rows a query selects by `id`, a batch at a time, until none are left or time is up. */
async function prune(
  kernel: Kernel,
  select: ReturnType<typeof sql>,
  table:
    | "event"
    | "webhook_refusal"
    | "scim_refusal"
    | "task"
    | "assistant_conversation"
    | "pipeline_run"
    | "model_freshness",
  deadline: number,
): Promise<number> {
  let total = 0;
  while (Date.now() <= deadline) {
    const result = await sql`delete from ${sql.table(table)} where id in (${select})`.execute(
      kernel.db,
    );
    const count = Number(result.numAffectedRows ?? 0n);
    total += count;
    if (count === 0) break;
  }
  return total;
}

async function pruneTenant(
  kernel: Kernel,
  tenantId: string,
  policy: Policy,
  batch: number,
  deadline: number,
  pruned: Pruned,
) {
  // Script runs that are not part of a flow run. A flow's runs go with their flow.
  while (Date.now() <= deadline) {
    const { runs, refs } = await kernel.db.transaction().execute(async (trx) => {
      const gone = await sql<{ input_ref: string | null; output_ref: string | null }>`
        delete from run where id in (
          select id from run
          where tenant_id = ${tenantId} and flow_run_id is null
            and finished_at < now() - make_interval(days => ${policy.runsDays})
            and status in (${sql.join(TERMINAL)})
          order by finished_at
          limit ${batch}
        )
        returning input_ref, output_ref
      `.execute(trx);
      const refs = keysOf(gone.rows.flatMap((row) => [row.input_ref, row.output_ref]));
      await removeObjectsLater(trx, refs);
      return { runs: gone.rows.length, refs };
    });
    pruned.runs += runs;
    pruned.payloads += await removeObjects(kernel, refs);
    if (runs < batch) break;
  }

  // Flow runs, each with everything it started, once the whole of it has finished. A tree
  // with anything still going is passed over, and looked at again on the next pass.
  let after: { finishedAt: Date; id: string } | null = null;
  while (Date.now() <= deadline) {
    const roots = await sql<{ id: string; finished_at: Date }>`
      select id, finished_at from flow_run
      where tenant_id = ${tenantId} and parent_flow_run_id is null
        and finished_at < now() - make_interval(days => ${policy.runsDays})
        and status in (${sql.join(TERMINAL)})
        ${after ? sql`and (finished_at, id) > (${after.finishedAt}::timestamptz, ${after.id}::uuid)` : sql``}
      order by finished_at, id
      limit ${batch}
    `.execute(kernel.db);
    if (roots.rows.length === 0) break;
    const lastRoot = roots.rows[roots.rows.length - 1] as { id: string; finished_at: Date };
    after = { finishedAt: lastRoot.finished_at, id: lastRoot.id };
    const removed = await removeFlowTrees(
      kernel,
      roots.rows.map((row) => row.id),
    );
    pruned.flowRuns += removed.flowRuns;
    pruned.runs += removed.runs;
    pruned.payloads += removed.payloads;
    if (roots.rows.length < batch) break;
  }

  // Pipeline runs that ended, kept as long as runs are; their model runs go with them. The runs that
  // say how a model of today stands stay: its last good run that read all its rows, which says what
  // it read of its inputs, its last good run of any kind, and the last that ended. Without them an
  // append model would run again though nothing changed, and add its rows a second time (#1182).
  pruned.pipelineRuns += await prune(
    kernel,
    sql`select id from pipeline_run where tenant_id = ${tenantId}
      and finished_at < now() - make_interval(days => ${policy.runsDays})
      and id <> all(array(
        select last.pipeline_run_id from resource r cross join lateral (
          (select m.pipeline_run_id from model_run m where m.resource_id = r.id
            and m.status = 'succeeded' and m.slice is null order by m.finished_at desc limit 1)
          union all
          (select m.pipeline_run_id from model_run m where m.resource_id = r.id
            and m.status = 'succeeded' order by m.finished_at desc limit 1)
          union all
          (select m.pipeline_run_id from model_run m where m.resource_id = r.id
            and m.finished_at is not null and m.status <> 'skipped' order by m.id desc limit 1)
        ) last
        where r.tenant_id = ${tenantId} and r.kind = 'model' and last.pipeline_run_id is not null
      ))
      order by finished_at limit ${batch}`,
    "pipeline_run",
    deadline,
  );
  // Times a table was stale, once it is fresh again.
  await prune(
    kernel,
    sql`select id from model_freshness where tenant_id = ${tenantId}
      and fresh_at < now() - make_interval(days => ${policy.runsDays})
      order by fresh_at limit ${batch}`,
    "model_freshness",
    deadline,
  );

  pruned.files += await pruneFileHistory(kernel, tenantId, policy.auditDays, batch, deadline);

  pruned.events += await prune(
    kernel,
    sql`select id from event where tenant_id = ${tenantId}
      and occurred_at < now() - make_interval(days => ${policy.eventsDays})
      order by occurred_at limit ${batch}`,
    "event",
    deadline,
  );
  for (const table of ["webhook_refusal", "scim_refusal"] as const) {
    pruned.refusals += await prune(
      kernel,
      sql`select id from ${sql.table(table)} where tenant_id = ${tenantId}
        and occurred_at < now() - make_interval(days => ${policy.refusalsDays})
        order by occurred_at limit ${batch}`,
      table,
      deadline,
    );
  }
  pruned.figures += await pruneFigures(kernel, tenantId, policy.figuresDays, batch, deadline);
  // Whole conversations, by their last message: a conversation still going keeps its start.
  pruned.conversations += await prune(
    kernel,
    sql`select id from assistant_conversation where tenant_id = ${tenantId}
      and last_message_at < now() - make_interval(days => ${policy.assistantDays})
      order by last_message_at limit ${batch}`,
    "assistant_conversation",
    deadline,
  );
  // What each person used each month is kept 13 months after the month ends, whatever the
  // conversations' retention: it is what the tenant spent, and the cap and the usage read it.
  await sql`delete from assistant_usage where tenant_id = ${tenantId}
    and month < to_char((now() at time zone 'UTC') - interval '13 months', 'YYYY-MM')`.execute(
    kernel.db,
  );
}

/** Deletes a tenant's figures older than `keepDays`, a batch at a time. */
async function pruneFigures(
  kernel: Kernel,
  tenantId: string,
  keepDays: number,
  batch: number,
  deadline: number,
): Promise<number> {
  let total = 0;
  while (Date.now() <= deadline) {
    const result = await sql`
      delete from figure where ctid in (
        select ctid from figure
        where tenant_id = ${tenantId}
          and bucket < now() - make_interval(days => ${keepDays})
        order by bucket limit ${batch}
      )
    `.execute(kernel.db);
    const count = Number(result.numAffectedRows ?? 0n);
    total += count;
    if (count < batch) break;
  }
  return total;
}

/**
 * Removes the notes of files that rows no longer name once they are older than the tenant's
 * history of changes, and then each file no note names any more, its bytes with it. A file a
 * note still names stays: the row's history can still be asked for it.
 */
async function pruneFileHistory(
  kernel: Kernel,
  tenantId: string,
  keepDays: number,
  batch: number,
  deadline: number,
): Promise<number> {
  let removed = 0;
  while (Date.now() <= deadline) {
    const notes = await sql<{ id: string; file_id: string }>`
      select id, file_id from row_file_history
      where tenant_id = ${tenantId}
        and replaced_at < now() - make_interval(days => ${keepDays})
      order by replaced_at limit ${batch}
    `.execute(kernel.db);
    if (notes.rows.length === 0) break;
    // The rows are asked before a note goes. When the tenant's own database does not answer,
    // nothing is known: every note and file stays, and the next pass asks again.
    let named: Set<string>;
    try {
      named = await namedFiles(kernel, tenantId, [
        ...new Set(notes.rows.map((row) => row.file_id)),
      ]);
    } catch (error) {
      kernel.log.warn({ err: error, tenantId }, "a tenant's files could not be cleaned up");
      break;
    }
    // A note that went meanwhile is of a file a row names again, so only what is deleted here counts.
    const dropped = await sql<{ file_id: string }>`
      delete from row_file_history where id in (${sql.join(notes.rows.map((row) => row.id))})
      returning file_id
    `.execute(kernel.db);
    // A file a row names stays, whatever its notes say: its notes are gone, and a row that
    // lets go of it notes it again.
    const free = [...new Set(dropped.rows.map((row) => row.file_id))].filter(
      (id) => !named.has(id),
    );
    const gone =
      free.length === 0
        ? []
        : await kernel.db.transaction().execute(async (trx) => {
            const files = await sql<{ storage_key: string }>`
              delete from file where id in (${sql.join(free)})
                and not exists (select 1 from row_file_history h where h.file_id = file.id)
              returning storage_key
            `.execute(trx);
            const keys = files.rows.map((row) => row.storage_key);
            await removeObjectsLater(trx, keys);
            return keys;
          });
    removed += await removeObjects(kernel, gone);
    if (notes.rows.length < batch) break;
  }
  return removed;
}

/** Deletes whole flow-run trees under the given roots, leaving any tree not yet finished. */
async function removeFlowTrees(kernel: Kernel, roots: string[]) {
  const { refs, flowRuns, runs } = await kernel.db.transaction().execute(async (trx) => {
    const tree = await sql<{ id: string }>`
      with recursive tree as (
        select id, id as root from flow_run where id in (${sql.join(roots)})
        union all
        select child.id, tree.root from flow_run child join tree on child.parent_flow_run_id = tree.id
      ),
      unfinished as (
        select tree.root from tree join flow_run f on f.id = tree.id
        where f.status not in (${sql.join(TERMINAL)})
        union
        select tree.root from tree join run r on r.flow_run_id = tree.id
        where r.status not in (${sql.join(TERMINAL)})
      )
      select id from tree where root not in (select root from unfinished)
    `.execute(trx);
    const ids = tree.rows.map((row) => row.id);
    if (ids.length === 0) return { refs: [] as string[], flowRuns: 0, runs: 0 };
    const list = sql.join(ids);
    const stepRefs = await sql<{ ref: string | null }>`
      select output_ref as ref from step_run where flow_run_id in (${list}) and output_ref is not null
    `.execute(trx);
    const goneRuns = await sql<{ input_ref: string | null; output_ref: string | null }>`
      delete from run where flow_run_id in (${list}) returning input_ref, output_ref
    `.execute(trx);
    // Steps go with their flow run. A child and its parent go in one statement, so the
    // reference between them is checked only once both are gone.
    const goneFlows = await sql<{ input_ref: string | null }>`
      delete from flow_run where id in (${list}) returning input_ref
    `.execute(trx);
    const refs = keysOf([
      ...stepRefs.rows.map((row) => row.ref),
      ...goneRuns.rows.flatMap((row) => [row.input_ref, row.output_ref]),
      ...goneFlows.rows.map((row) => row.input_ref),
    ]);
    await removeObjectsLater(trx, refs);
    return {
      refs,
      flowRuns: goneFlows.rows.length,
      runs: goneRuns.rows.length,
    };
  });
  // Stored payloads go once the rows that point at them are gone, never before: a row that points
  // at nothing is worse than a file that goes later.
  return { flowRuns, runs, payloads: await removeObjects(kernel, refs) };
}

const keysOf = (refs: (string | null)[]) => refs.filter((ref) => ref !== null);

/** The object-store folder of one month of the audit log. */
export const auditExportFolder = (year: number, month: number) =>
  `audit/${year}-${String(month).padStart(2, "0")}`;

/**
 * Keeps the audit log's partitions ahead of time, and exports then drops every
 * month whose end is older than `keepDays`. A month is dropped only when what
 * was exported matches what it holds.
 */
async function pruneAudit(kernel: Kernel, keepDays: number): Promise<string[]> {
  const now = new Date();
  await ensureAuditPartitions(
    kernel,
    now,
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + AUDIT_MONTHS_AHEAD, 1)),
  );
  const partitions = await sql<{ name: string }>`
    select c.relname as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
    where i.inhparent = 'audit_entry'::regclass and c.relname ~ '^audit_entry_y[0-9]{4}m[0-9]{2}$'
    order by c.relname
  `.execute(kernel.db);
  const cutoff = Date.now() - keepDays * 86_400_000;
  const dropped: string[] = [];
  for (const { name } of partitions.rows) {
    const year = Number(name.slice(13, 17));
    const month = Number(name.slice(18, 20));
    const ends = Date.UTC(year, month, 1);
    if (ends > cutoff) continue;
    try {
      await exportAndDrop(kernel, name, year, month);
      dropped.push(`${year}-${String(month).padStart(2, "0")}`);
    } catch (error) {
      kernel.log.error(
        { err: error, partition: name },
        "an audit month could not be exported, and is kept",
      );
    }
  }
  return dropped;
}

interface AuditPart {
  key: string;
  rows: number;
  sha256: string;
}

/**
 * Adds a month's entries to its archive, then drops the month. A month can come back after it was
 * archived: an import brings a tenant whose log is kept longer. Nothing that the archive holds is
 * written over: new entries go in new parts, after those the manifest lists. The manifest is
 * written last, so it tells a finished part from one that a failed pass left.
 */
export async function exportAndDrop(kernel: Kernel, name: string, year: number, month: number) {
  const folder = auditExportFolder(year, month);
  const manifestKey = `${folder}/manifest.json`;
  const before = await kernel.storage.find(manifestKey);
  const parts: AuditPart[] = before ? JSON.parse(before.toString("utf8")).parts : [];
  const archived = await alreadyArchived(kernel, name, parts);
  let seen = 0;
  let added = 0;
  let after: string | null = null;
  for (;;) {
    const page = await sql<{ id: string; row: { tenant_id: string | null } }>`
      select id, to_jsonb(t.*) as row from ${sql.table(name)} as t
      ${after ? sql`where id > ${after}::uuid` : sql``}
      order by id
      limit ${AUDIT_PART_ROWS}
    `.execute(kernel.db);
    if (page.rows.length === 0) break;
    const fresh = page.rows.filter((one) => !archived.has(entryKey(one.id, one.row.tenant_id)));
    if (fresh.length > 0) {
      const body = gzipSync(
        Buffer.from(`${fresh.map((one) => JSON.stringify(one.row)).join("\n")}\n`, "utf8"),
      );
      const sha256 = createHash("sha256").update(body).digest("hex");
      // The name says what is in it, so another pass at the same moment cannot replace it either.
      const number = String(parts.length + 1).padStart(4, "0");
      const key = `${folder}/part-${number}-${sha256.slice(0, 12)}.jsonl.gz`;
      await kernel.storage.put(key, body, "application/gzip");
      parts.push({ key, rows: fresh.length, sha256 });
      added += fresh.length;
    }
    seen += page.rows.length;
    after = (page.rows[page.rows.length - 1] as { id: string }).id;
    if (page.rows.length < AUDIT_PART_ROWS) break;
  }
  await kernel.db.transaction().execute(async (trx) => {
    // Nothing more may arrive while it is checked and dropped, and a second pass waits here: it
    // then finds no month, and leaves the manifest as the first wrote it. People may still read.
    await sql`lock table ${sql.table(name)} in share row exclusive mode`.execute(trx);
    const counted = await sql<{ n: string }>`select count(*) as n from ${sql.table(name)}`.execute(
      trx,
    );
    if (Number(counted.rows[0]?.n ?? 0) !== seen) {
      throw new Error(`${name} changed while it was exported; it is kept for the next pass.`);
    }
    if (added > 0 || !before) {
      // The month may have been archived, dropped and brought back since the manifest was read.
      const now = await kernel.storage.find(manifestKey);
      if (now?.toString("utf8") !== before?.toString("utf8")) {
        throw new Error(`The archive of ${name} changed; the month is kept for the next pass.`);
      }
      await kernel.storage.put(
        manifestKey,
        JSON.stringify(
          {
            partition: name,
            month: `${year}-${String(month).padStart(2, "0")}`,
            rows: parts.reduce((sum, part) => sum + part.rows, 0),
            parts,
            exportedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "application/json",
      );
    }
    await sql`alter table audit_entry detach partition ${sql.table(name)}`.execute(trx);
    await sql`drop table ${sql.table(name)}`.execute(trx);
  });
  kernel.log.info(
    { partition: name, rows: added, folder, inArchiveAlready: seen - added },
    "exported and dropped an audit month",
  );
}

/** An entry is the same one when its ID and its tenant are: an import can bring any ID. */
const entryKey = (id: string, tenantId: string | null) => `${id} ${tenantId ?? ""}`;

/** Which entries of the month the archive holds: they were archived, and came back by an import. */
async function alreadyArchived(kernel: Kernel, name: string, parts: AuditPart[]) {
  const both = new Set<string>();
  for (const part of parts) {
    const body = await kernel.storage.find(part.key);
    if (!body) {
      // Moved elsewhere by an operator. An entry may then be in the archive twice, but none is lost.
      kernel.log.warn({ partition: name, part: part.key }, "a part of an audit archive is missing");
      continue;
    }
    const ids = gunzipSync(body)
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { id: string; tenant_id: string | null });
    const here = await sql<{ id: string }>`
      select id from ${sql.table(name)} where id = any(${ids.map((one) => one.id)}::uuid[])
    `.execute(kernel.db);
    const present = new Set(here.rows.map((row) => row.id));
    for (const one of ids) if (present.has(one.id)) both.add(entryKey(one.id, one.tenant_id));
  }
  return both;
}
