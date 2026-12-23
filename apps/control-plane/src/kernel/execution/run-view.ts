/**
 * How a run of a script is read: the runs list, one run with what it was given and gave, and its
 * log, each checked and masked in one place (POLISH-013). The runs API (`routes/execution.ts`)
 * and the assistant's reading tools (#264) both come through here.
 */
import { sql } from "@volvel/db";
import { isCaller, standsIn } from "../authorize.js";
import { notFound } from "../errors.js";
import { eventSchema } from "../flows/events.js";
import { findWorkspace, type RequestContext } from "../http.js";
import type { Kernel } from "../kernel.js";
import { resolveResource } from "../resolve.js";
import { markMissing, missingFrom } from "../stored-values.js";
import { payloadSchemas } from "./bundles.js";
import { redact, redactError, redactText } from "./redact.js";
import { withoutPaths } from "./rounded-input.js";
import { readPayload } from "./runs.js";
import { servedValues } from "./served.js";
import { runState } from "./state.js";

/** Who reads runs: the request's context, or the assistant's caller. */
export type RunReader = Pick<RequestContext, "principal" | "allowed" | "authorize">;

/** A workspace's place. */
export interface RunPlace {
  t: string;
  w: string;
}

export interface RunRow {
  id: string;
  script_path: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  attempt: number;
  max_attempts: number;
  trigger_type: string;
  trigger_detail: Record<string, unknown>;
  started_by_type: string;
  started_by_id: string | null;
  bundle_id: string;
  error: { message: string } | null;
  error_summary: string | null;
  tags: string[];
  trace_id?: string | null;
  created_at: Date;
  scheduled_for?: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
}

const isoOrNull = (date: Date | null) => date?.toISOString() ?? null;

/** A run as the API shows it, without what it was given and gave. */
export const toRun = (row: RunRow, bundleVersion: number) => ({
  id: row.id,
  script: row.script_path,
  status: row.status,
  state: runState(row.status, row.scheduled_for),
  attempt: row.attempt,
  maxAttempts: row.max_attempts,
  trigger: { type: row.trigger_type, ...withoutPaths(row.trigger_detail) },
  startedBy: { type: row.started_by_type, id: row.started_by_id },
  bundleId: row.bundle_id,
  bundleVersion,
  error: row.error ? { message: row.error.message } : null,
  errorSummary: row.error_summary,
  tags: row.tags,
  rerunOf:
    row.trigger_type === "rerun" && typeof row.trigger_detail.of === "string"
      ? row.trigger_detail.of
      : null,
  traceId: row.trace_id ?? null,
  createdAt: row.created_at.toISOString(),
  scheduledFor: isoOrNull(row.scheduled_for ?? null),
  startedAt: isoOrNull(row.started_at),
  finishedAt: isoOrNull(row.finished_at),
});

/** One run of a workspace, with its bundle's version, or 404. */
export async function findRun(kernel: Kernel, workspaceId: string, id: string) {
  const row = await kernel.db
    .selectFrom("run")
    .innerJoin("bundle", "bundle.id", "run.bundle_id")
    .selectAll("run")
    .select("bundle.version as bundle_version")
    .where("run.id", "=", id)
    .where("run.workspace_id", "=", workspaceId)
    .executeTakeFirst();
  if (!row) throw notFound("The run");
  return row;
}

/** Which runs of a script: its drafts' test runs, or the runs of what is deployed. */
export type RunsOf = "drafts" | "deployed";

/**
 * The runs a reader may list, of one script (by the path it has now or had then), of one status,
 * since a time, of drafts or of what is deployed. Needs `run:read` at the workspace, or at the
 * script when `script` names it. With `orOwn`, someone without it is given the runs they started
 * themselves, as they may read each of those (`readableRun`), and `own` says so.
 */
async function readableRuns(
  kernel: Kernel,
  reader: RunReader,
  params: RunPlace,
  query: {
    script?: string | undefined;
    status?: RunRow["status"] | undefined;
    since?: Date | undefined;
    of?: RunsOf | undefined;
  },
  options: { orOwn?: boolean } = {},
) {
  const { db } = kernel;
  await findWorkspace(kernel, params.t, params.w);
  let select = db
    .selectFrom("run")
    .innerJoin("bundle", "bundle.id", "run.bundle_id")
    .where("run.workspace_id", "=", params.w);
  const script = query.script
    ? (await resolveResource(db, params.w, query.script, { kind: "script" }))?.resource
    : undefined;
  const at = {
    tenantId: params.t,
    workspaceId: params.w,
    ...(script ? { resourceId: script.id } : {}),
  };
  // Their own runs, while they stand in the tenant.
  const own =
    options.orOwn === true &&
    reader.principal.id !== null &&
    !(await reader.allowed("run:read", at)) &&
    (await standsIn(db, reader.principal, params.t));
  if (own) {
    select = select
      .where("run.started_by_type", "=", reader.principal.type)
      .where("run.started_by_id", "=", reader.principal.id as string);
  } else await reader.authorize("run:read", at);
  if (query.script) {
    // The runs of the script that has this path now, under whatever path it had then,
    // beside any run that was started under this path.
    const path = query.script;
    select = select.where((eb) =>
      script
        ? eb.or([eb("run.resource_id", "=", script.id), eb("run.script_path", "=", path)])
        : eb("run.script_path", "=", path),
    );
  }
  if (query.status) select = select.where("run.status", "=", query.status);
  if (query.since) select = select.where("run.created_at", ">=", query.since);
  // A draft's test run says so in its trigger (`draft: true`); every other run ran what was deployed.
  if (query.of) {
    const drafts = sql<boolean>`coalesce(run.trigger_detail->>'draft', 'false') = 'true'`;
    select = select.where(query.of === "drafts" ? drafts : sql<boolean>`not (${drafts})`);
  }
  return { select, own };
}

/**
 * A workspace's runs, newest first, as `readableRuns` finds them. Each has the version of its
 * script that was deployed when it started (`script_version`), when versions were kept then.
 */
export async function listRuns(
  kernel: Kernel,
  reader: RunReader,
  params: RunPlace,
  query: {
    script?: string | undefined;
    status?: RunRow["status"] | undefined;
    since?: Date | undefined;
    of?: RunsOf | undefined;
    after?: string | undefined;
    limit: number;
  },
  options: { orOwn?: boolean } = {},
) {
  const found = await readableRuns(kernel, reader, params, query, options);
  let select = found.select
    .selectAll("run")
    .select("bundle.version as bundle_version")
    .select((eb) =>
      eb
        .selectFrom("resource_version")
        .select((inner) => inner.fn.max<number>("resource_version.version").as("version"))
        .whereRef("resource_version.resource_id", "=", "run.resource_id")
        .whereRef("resource_version.created_at", "<=", "run.created_at")
        .as("script_version"),
    )
    // Who started it, by name: a person, or a service account.
    .select((eb) =>
      eb
        .selectFrom("member")
        .select("member.name")
        .whereRef("member.id", "=", "run.started_by_id")
        .where("run.started_by_type", "=", "member")
        .as("started_by_member"),
    )
    .select((eb) =>
      eb
        .selectFrom("service_account")
        .select("service_account.name")
        .whereRef("service_account.id", "=", "run.started_by_id")
        .where("run.started_by_type", "=", "service_account")
        .as("started_by_account"),
    );
  if (query.after) select = select.where("run.id", "<", query.after);
  const rows = await select
    .orderBy("run.id", "desc")
    .limit(query.limit + 1)
    .execute();
  return { rows, own: found.own };
}

/** How many runs `readableRuns` finds, and how many of them failed. */
export async function countRuns(
  kernel: Kernel,
  reader: RunReader,
  params: RunPlace,
  query: { script?: string | undefined; of?: RunsOf | undefined },
) {
  const { select } = await readableRuns(kernel, reader, params, query);
  const counted = await select
    .select((eb) => [
      eb.fn.countAll<string>().as("runs"),
      eb.fn.countAll<string>().filterWhere("run.status", "=", "failed").as("failed"),
    ])
    .executeTakeFirstOrThrow();
  return { runs: Number(counted.runs), failed: Number(counted.failed) };
}

/**
 * One run, as its reader may see it: `run:read` in the workspace or on the run's script, or the
 * run is their own. To someone who may not read runs, a run that is not theirs does not exist.
 */
export async function readableRun(
  kernel: Kernel,
  reader: RunReader,
  params: RunPlace & { id: string },
) {
  await findWorkspace(kernel, params.t, params.w);
  const found = await findRun(kernel, params.w, params.id).catch(() => undefined);
  // At the workspace, or on the run's script.
  const at = {
    tenantId: params.t,
    workspaceId: params.w,
    ...(found?.resource_id ? { resourceId: found.resource_id } : {}),
  };
  const mayReadAll = await reader.allowed("run:read", at);
  const row = mayReadAll ? await findRun(kernel, params.w, params.id) : found;
  // Their own, while they stand in the tenant.
  const own =
    !mayReadAll &&
    row !== undefined &&
    isCaller(reader.principal, row.started_by_type, row.started_by_id) &&
    (await standsIn(kernel.db, reader.principal, params.t));
  if (!mayReadAll && !own) await reader.authorize("run:read", at);
  if (!row) throw notFound("The run");
  return { row, mayReadAll };
}

/**
 * What a run was given and gave, and its error, as they are shown: secret-looking values masked,
 * and every value the run was given masked wherever it turns up. Workers and re-runs read the
 * real ones.
 */
export async function shownPayloads(kernel: Kernel, row: Awaited<ReturnType<typeof findRun>>) {
  const { db } = kernel;
  const known = await servedValues(kernel, db, row);
  const schemas = await payloadSchemas(kernel, row.bundle_id, row.script_path);
  // A file that is gone is said to be, and does not keep the rest from being shown.
  const missing = await missingFrom(kernel, [row.input_ref, row.output_ref]);
  const read = async (inline: unknown, ref: string | null, schema: typeof schemas.input) =>
    ref !== null && missing.has(ref)
      ? markMissing({ stored: ref }, missing)
      : redact(await readPayload(kernel, inline, ref), schema, known);
  return {
    ...(row.error ? { error: redactError({ message: row.error.message }, known) } : {}),
    input: redact(
      await read(row.input, row.input_ref, schemas.input),
      // An event's input is held to the event's schema too: it is its payload.
      typeof row.trigger_detail?.event === "string"
        ? await eventSchema(db, row.workspace_id, row.trigger_detail.event)
        : undefined,
    ),
    output: await read(row.output, row.output_ref, schemas.output),
  };
}

/**
 * A run's log lines, oldest first: after a line, or the `last` ones. Lines are stored masked; a
 * value the run was given since is masked on the way out too.
 */
export async function runLogLines(
  kernel: Kernel,
  run: Awaited<ReturnType<typeof findRun>>,
  query: { after?: number | undefined; limit: number; last?: boolean },
) {
  const { db } = kernel;
  let select = db
    .selectFrom("run_log")
    .selectAll()
    .where("run_id", "=", run.id)
    .where("seq", ">", String(query.after ?? 0));
  select = query.last ? select.orderBy("seq", "desc") : select.orderBy("seq");
  const read = await select.limit(query.limit).execute();
  const rows = query.last ? read.reverse() : read;
  const known = rows.length > 0 ? await servedValues(kernel, db, run) : [];
  return {
    items: rows.map((row) => ({
      seq: Number(row.seq),
      attempt: row.attempt,
      time: row.logged_at.toISOString(),
      level: row.level,
      message: redactText(row.message, known),
      fields: redact(row.fields, undefined, known) as Record<string, unknown>,
    })),
    done: run.status !== "queued" && run.status !== "running" && rows.length < query.limit,
  };
}
