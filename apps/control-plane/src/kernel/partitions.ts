import { sql } from "@volvel/db";
import { keepParts, MODEL_KIND, type ModelBody } from "@volvel/manifest";
import {
  dayOf,
  firstKeptDay,
  parseDay,
  partitionEnd,
  partitionLast,
  partitionOf,
  partitionsBetween,
  rangeOf,
  type SliceGrain,
  slicesOf,
} from "./backfill.js";
import { loadCatalog, workspaceSchema } from "./data/apply.js";
import { badRequest, conflict, notFound } from "./errors.js";
import type { Kernel } from "./kernel.js";
import { workspaceModelGraph } from "./models.js";
import { type InputsFact, modelInputsChanged } from "./pipelines.js";
import { resolveResource } from "./resolve.js";

/**
 * The partitions of a model's derived table, as the grid reads them (decision 0021 §5, #529).
 * Each partition's state is its record, `model_partition`, as the runner left it, or a run of the
 * model going over it. A partition with rows and no record is "Built, no record": rows written
 * before `partition` was set, by a full refresh, or copied by a clone or an import. One with
 * neither was never run. No partition is stale (decision 0021 §6): the model says when its inputs
 * changed after its last run.
 */

/** The most partitions one request reads. */
export const PARTITIONS_MOST = 366;

export type PartitionState =
  | "succeeded"
  | "failed"
  | "tests_failed"
  | "cancelled"
  | "waiting"
  | "running"
  | "built_no_record"
  | "never_run";

export interface PartitionCell {
  /** Its first day, and its last, included. */
  starts: string;
  last: string;
  state: PartitionState;
  /** Its rows after its last successful write; for "Built, no record", as counted now. */
  rows: number | null;
  /** The last run that wrote it, or the run going over it. */
  modelRunId: string | null;
  pipelineRunId: string | null;
  succeededAt: Date | null;
  finishedAt: Date | null;
}

export interface ModelPartitions {
  model: string;
  grain: SliceGrain;
  keep: string | null;
  /** With `keep`: the first day kept. A backfill before it is refused. */
  firstKept: string | null;
  /** The partitions read: the first day of the oldest, and the last day of the newest. */
  from: string;
  to: string;
  /** The inputs that changed after the model's last run read them. */
  inputsChanged: string[];
  /** Newest first. */
  partitions: PartitionCell[];
}

/** The partitions a request reads when it gives no `from`: a month of days, two years else. */
const SPAN: Record<SliceGrain, number> = { day: 0, week: 104, month: 24 };

/** The day `n` partitions before the partition that starts on `starts`. */
function partitionsBack(starts: string, grain: SliceGrain, n: number): string {
  const at = parseDay(starts) as Date;
  if (grain === "day") return starts.slice(0, 8) + "01";
  if (grain === "week") {
    return new Date(at.getTime() - n * 7 * 86_400_000).toISOString().slice(0, 10);
  }
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - n, 1))
    .toISOString()
    .slice(0, 10);
}

const TERMINAL = new Set(["succeeded", "failed", "tests_failed", "cancelled"]);

export async function modelPartitions(
  kernel: Kernel,
  workspace: { id: string; tenantId: string },
  path: string,
  asked: { from?: string | undefined; to?: string | undefined },
  today = new Date(),
): Promise<ModelPartitions> {
  const found = await resolveResource(kernel.db, workspace.id, path, { kind: MODEL_KIND });
  if (!found) throw notFound(`The model "${path}"`);
  const resource = found.resource;
  const body = resource.body as unknown as ModelBody;
  const grain = body.partition;
  if (!grain || !body.incremental) {
    throw conflict(
      `"${resource.path}" is not partitioned, so it has no partitions to show. Give it \`partition: day\`, \`week\` or \`month\` on its \`incremental.by\`.`,
    );
  }
  for (const [name, value] of [
    ["from", asked.from],
    ["to", asked.to],
  ] as const) {
    if (value !== undefined && !parseDay(value)) {
      throw badRequest(`${name} must be a day written YYYY-MM-DD: "${value}" is not.`);
    }
  }
  const newest = partitionOf(asked.to ?? today.toISOString().slice(0, 10), grain);
  const oldest = partitionOf(asked.from ?? partitionsBack(newest, grain, SPAN[grain] - 1), grain);
  if (newest < oldest) {
    throw badRequest(
      `to, ${asked.to ?? newest}, is before from, ${asked.from ?? oldest}. Give the first day as from and the last as to.`,
    );
  }
  const starts = partitionsBetween(oldest, newest, grain, PARTITIONS_MOST);
  if (starts.length > PARTITIONS_MOST) {
    throw badRequest(
      `From ${oldest} to ${partitionLast(newest, grain)} is more than ${PARTITIONS_MOST} partitions by ${grain}, the most one request reads. Ask for a shorter range.`,
    );
  }
  const end = partitionEnd(newest, grain);

  // Each partition's record, with the run it names: one left running by a run that has since
  // ended (its replica stopped) says how that run ended.
  const records = await kernel.db
    .selectFrom("model_partition as p")
    .leftJoin("model_run as m", "m.id", "p.model_run_id")
    .select([
      "p.starts",
      "p.status",
      "p.rows",
      "p.model_run_id",
      "p.pipeline_run_id",
      "p.succeeded_at",
      "p.finished_at",
      "m.status as run_status",
      "m.finished_at as run_finished_at",
    ])
    .where("p.resource_id", "=", resource.id)
    .where("p.grain", "=", grain)
    .where("p.starts", ">=", oldest)
    .where("p.starts", "<", end)
    .execute();
  const recorded = new Map(records.map((one) => [dayOf(one.starts), one]));

  // The runs of the model going now. A backfill's slice is known before it starts: it waits.
  const going = await kernel.db
    .selectFrom("model_run as m")
    .innerJoin("pipeline_run as p", "p.id", "m.pipeline_run_id")
    .select([
      "m.id",
      "m.pipeline_run_id",
      "m.status",
      "m.slice",
      "p.range_from",
      "p.range_to",
      "p.slice as grain",
    ])
    .where("m.resource_id", "=", resource.id)
    .where("m.status", "in", ["waiting", "queued", "running"])
    .where("m.slice", "is not", null)
    .execute();
  const live = new Map<string, { id: string; pipelineRunId: string | null; running: boolean }>();
  for (const run of going) {
    const range = rangeOf({ range_from: run.range_from, range_to: run.range_to, slice: run.grain });
    const slice = range ? slicesOf(range)[run.slice as number] : undefined;
    if (!slice) continue;
    const last = new Date((parseDay(slice.to) as Date).getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    for (const one of partitionsBetween(slice.from, last, grain)) {
      const running = run.status === "running";
      if (live.get(one)?.running && !running) continue;
      live.set(one, { id: run.id, pipelineRunId: run.pipeline_run_id, running });
    }
  }

  // Rows of the partitions with no record, counted from the table through the index on `by`.
  const counted = new Map<string, number>();
  if (starts.some((one) => !recorded.has(one))) {
    const store = await kernel.data.forTenant(workspace.tenantId);
    const catalog = await loadCatalog(store.owner, workspace.id);
    const table = catalog.find(
      (one) => one.status === "active" && one.builtBy && one.name === resource.path,
    );
    const by = table?.columns.find(
      (column) => column.name === body.incremental?.by && column.status === "active",
    );
    if (table && by && (by.type === "date" || by.type === "timestamp")) {
      const type = sql.raw(by.type === "date" ? "date" : "timestamptz");
      const column = sql.id(by.physicalName);
      const rows = await sql<{ starts: string; n: string }>`
        select to_char(date_trunc(${grain}, ${column}::timestamp), 'YYYY-MM-DD') as starts,
          count(*) as n
        from ${sql.id(workspaceSchema(workspace.id), table.physicalName)}
        where ${column} >= ${oldest}::date::${type} and ${column} < ${end}::date::${type}
        group by 1
      `.execute(store.owner);
      for (const row of rows.rows) counted.set(row.starts, Number(row.n));
    }
  }

  const graph = await workspaceModelGraph(kernel.db, workspace.id);
  const node = graph.models.find((one) => one.path === resource.path);
  const changed = node
    ? await modelInputsChanged(kernel, workspace.id, workspace.tenantId, [
        {
          id: resource.id,
          path: resource.path,
          inputs: node.inputs.map((read) => read.name),
          appends: body.writeMode === "append",
        },
      ]).catch(() => new Map<string, Pick<InputsFact, "changed">>())
    : new Map<string, Pick<InputsFact, "changed">>();
  const kept = body.keep ? keepParts(body.keep) : undefined;

  const cells = starts.map((one): PartitionCell => {
    const record = recorded.get(one);
    const run = live.get(one);
    const cell = {
      starts: one,
      last: partitionLast(one, grain),
      rows: record?.rows === null || record?.rows === undefined ? null : Number(record.rows),
      modelRunId: record?.model_run_id ?? null,
      pipelineRunId: record?.pipeline_run_id ?? null,
      succeededAt: record?.succeeded_at ?? null,
      finishedAt: record?.finished_at ?? null,
    };
    if (run) {
      return {
        ...cell,
        state: run.running ? "running" : "waiting",
        modelRunId: run.id,
        pipelineRunId: run.pipelineRunId,
      };
    }
    if (record) {
      let state = record.status as PartitionState;
      if (state === "running" && record.run_status !== "running") {
        // Its run ended without recording it, or is gone with its history.
        state = (
          record.run_status && TERMINAL.has(record.run_status) ? record.run_status : "failed"
        ) as PartitionState;
        return { ...cell, state, finishedAt: record.run_finished_at ?? cell.finishedAt };
      }
      return { ...cell, state };
    }
    const rows = counted.get(one) ?? 0;
    return rows > 0
      ? { ...cell, state: "built_no_record", rows }
      : { ...cell, state: "never_run", rows: null };
  });
  return {
    model: resource.path,
    grain,
    keep: body.keep ?? null,
    firstKept: kept ? firstKeptDay(kept, grain, today) : null,
    from: oldest,
    to: partitionLast(newest, grain),
    inputsChanged: changed.get(resource.id)?.changed ?? [],
    partitions: cells.reverse(),
  };
}
