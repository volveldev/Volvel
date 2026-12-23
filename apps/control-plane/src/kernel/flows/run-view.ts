/**
 * How a flow run is read: the flow runs list and one flow run with every step, each checked and
 * masked in one place (POLISH-013). The flows API (`routes/flows.ts`) and the assistant's reading
 * tools (#264) both come through here.
 */

import type { Db, Trx } from "../audit.js";
import { isCaller, standsIn } from "../authorize.js";
import { notFound } from "../errors.js";
import { shownAlert } from "../execution/alerts.js";
import { payloadSchemas } from "../execution/bundles.js";
import { type Known, redact, redactText } from "../execution/redact.js";
import { withoutPaths, withShownPaths } from "../execution/rounded-input.js";
import { flowStateSql, type RunState, stepState } from "../execution/state.js";
import { findWorkspace, type RequestContext } from "../http.js";
import type { Kernel } from "../kernel.js";
import { resolveResource } from "../resolve.js";
import { markMissing, missingFrom } from "../stored-values.js";
import { decidedVia, decidedWords } from "./decided-words.js";
import { eventSchema } from "./events.js";
import { flowKnown } from "./known.js";

/** Who reads flow runs: the request's context, or the assistant's caller. */
export type FlowRunReader = Pick<RequestContext, "principal" | "allowed" | "authorize">;

const iso = (date: Date) => date.toISOString();
const isoOrNull = (date: Date | null) => date?.toISOString() ?? null;

export interface FlowRunRow {
  id: string;
  flow_path: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  state: RunState;
  trigger_type: string;
  trigger_detail: Record<string, unknown>;
  trigger_node: string;
  started_by_type: string;
  started_by_id: string | null;
  bundle_id: string;
  bundle_version: number;
  error: { message: string } | null;
  error_summary: string | null;
  tags: string[];
  retry_of: string | null;
  parent_flow_run_id: string | null;
  trace_id?: string | null;
  alert?: Record<string, unknown> | null;
  created_at: Date;
  finished_at: Date | null;
}
export const toFlowRun = (row: FlowRunRow) => ({
  id: row.id,
  flow: row.flow_path,
  status: row.status,
  state: row.state,
  trigger: { type: row.trigger_type, ...withoutPaths(row.trigger_detail) },
  triggerNode: row.trigger_node,
  startedBy: { type: row.started_by_type, id: row.started_by_id },
  bundleId: row.bundle_id,
  bundleVersion: row.bundle_version,
  error: row.error ? { message: row.error.message } : null,
  errorSummary: row.error_summary,
  tags: row.tags,
  retryOf: row.retry_of,
  parentFlowRunId: row.parent_flow_run_id,
  traceId: row.trace_id ?? null,
  alert: shownAlert(row.alert),
  createdAt: iso(row.created_at),
  finishedAt: isoOrNull(row.finished_at),
});

/** A workspace's flow runs, with their bundle's version and their state. */
export const flowRunsOf = (db: Db | Trx, workspaceId: string) =>
  db
    .selectFrom("flow_run")
    .innerJoin("bundle", "bundle.id", "flow_run.bundle_id")
    .selectAll("flow_run")
    .select("bundle.version as bundle_version")
    .select(flowStateSql("flow_run").as("state"))
    .where("flow_run.workspace_id", "=", workspaceId);

interface StepInputRow {
  run_id: string | null;
  run_script: string | null;
  run_input: unknown;
  run_input_ref: string | null;
  child_flow_run_id: string | null;
  child_input: unknown;
  child_input_ref: string | null;
  detail: unknown;
}

/** What a step was given, from wherever its kind keeps it, masked. */
function stepInput(
  step: StepInputRow,
  schemaOf: (script: string) => Record<string, unknown> | undefined,
  known: Known,
): unknown {
  if (step.run_id) {
    if (step.run_input_ref) return { stored: step.run_input_ref };
    return redact(
      step.run_input ?? null,
      step.run_script ? schemaOf(step.run_script) : undefined,
      known,
    );
  }
  if (step.child_flow_run_id) {
    return step.child_input_ref
      ? { stored: step.child_input_ref }
      : redact(step.child_input ?? null, undefined, known);
  }
  const detail = (step.detail ?? null) as { items?: unknown; detail?: unknown } | null;
  if (detail && "items" in detail) return redact(detail.items, undefined, known);
  if (detail && "detail" in detail) return redact(detail.detail, undefined, known);
  return null;
}

/**
 * A workspace's flow runs, newest first: of one flow (by the path it has now or had then), of one
 * status, since a time. Runs started as a step of another flow are left out unless `all`. Needs
 * `flow_run:read` at the workspace, or at the flow when `flow` names it. With `orOwn`, someone
 * without it is shown the flow runs they started themselves, and `own` says so.
 */
export async function listFlowRuns(
  kernel: Kernel,
  reader: FlowRunReader,
  params: { t: string; w: string },
  query: {
    flow?: string | undefined;
    status?: FlowRunRow["status"] | undefined;
    all?: boolean | undefined;
    since?: Date | undefined;
    after?: string | undefined;
    limit: number;
  },
  options: { orOwn?: boolean } = {},
) {
  const { db } = kernel;
  await findWorkspace(kernel, params.t, params.w);
  const named = query.flow
    ? (await resolveResource(db, params.w, query.flow, { kind: "flow" }))?.resource
    : undefined;
  const at = {
    tenantId: params.t,
    workspaceId: params.w,
    ...(named ? { resourceId: named.id } : {}),
  };
  // Their own flow runs, while they stand in the tenant.
  const own =
    options.orOwn === true &&
    reader.principal.id !== null &&
    !(await reader.allowed("flow_run:read", at)) &&
    (await standsIn(db, reader.principal, params.t));
  let select = flowRunsOf(db, params.w);
  if (own) {
    select = select
      .where("flow_run.started_by_type", "=", reader.principal.type)
      .where("flow_run.started_by_id", "=", reader.principal.id as string);
  } else await reader.authorize("flow_run:read", at);
  if (query.flow) {
    // The runs of the flow that has this path now, under whatever path it had then.
    const path = query.flow;
    const flow = named;
    select = select.where((eb) =>
      flow
        ? eb.or([eb("flow_run.resource_id", "=", flow.id), eb("flow_run.flow_path", "=", path)])
        : eb("flow_run.flow_path", "=", path),
    );
  }
  if (query.status) select = select.where("flow_run.status", "=", query.status);
  if (!query.all) select = select.where("flow_run.parent_flow_run_id", "is", null);
  if (query.since) select = select.where("flow_run.created_at", ">=", query.since);
  if (query.after) select = select.where("flow_run.id", "<", query.after);
  const rows = await select
    .orderBy("flow_run.id", "desc")
    .limit(query.limit + 1)
    .execute();
  return { rows, own };
}

/**
 * One flow run with every step, masked, to someone with `flow_run:read` in the workspace or on
 * its flow. Whoever started it, while they stand in the tenant, reads how it ended and what it gave, without its steps:
 * what each step produced is the flow's own business.
 */
export async function flowRunDetail(
  kernel: Kernel,
  ctx: FlowRunReader,
  params: { t: string; w: string; id: string },
) {
  const { db } = kernel;
  const flowRuns = (workspaceId: string, from: Db | Trx = db) => flowRunsOf(from, workspaceId);
  await findWorkspace(kernel, params.t, params.w);
  const row = await flowRuns(params.w).where("flow_run.id", "=", params.id).executeTakeFirst();
  // At the workspace, or on the run's flow.
  const at = {
    tenantId: params.t,
    workspaceId: params.w,
    ...(row?.resource_id ? { resourceId: row.resource_id } : {}),
  };
  const mayReadAll = await ctx.allowed("flow_run:read", at);
  // Their own, while they stand in the tenant.
  const own =
    !mayReadAll &&
    row !== undefined &&
    isCaller(ctx.principal, row.started_by_type, row.started_by_id) &&
    (await standsIn(db, ctx.principal, params.t));
  // To someone who may not read flow runs, one that is not theirs does not exist.
  if (!mayReadAll && !own) await ctx.authorize("flow_run:read", at);
  if (!row) throw notFound("The flow run");
  const known = await flowKnown(kernel, db, params.id);
  const shownRun = (one: typeof row) => {
    const plain = toFlowRun(one);
    return {
      ...plain,
      error: plain.error ? { message: redactText(plain.error.message, known) } : null,
      errorSummary: plain.errorSummary ? redactText(plain.errorSummary, known) : null,
    };
  };
  if (!mayReadAll) {
    const missing = await missingFrom(kernel, [row.input_ref, row.output_ref]);
    const input = redact(
      row.input_ref ? { stored: row.input_ref } : (row.input ?? null),
      undefined,
      known,
    );
    const run = shownRun(row);
    return {
      ...run,
      trigger: withShownPaths(run.trigger, row.trigger_detail, input),
      input: markMissing(input, missing),
      output: markMissing(redact(row.output ?? null, undefined, known), missing),
      steps: [],
      retries: [],
    };
  }
  // The run, whose state is worked out from its steps, and the steps are read from one
  // snapshot: read apart, a step that began to wait between the two reads would show
  // as waiting for approval under a run that says it is only running.
  const { run, steps, retries } = await db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute(async (trx) => ({
      run:
        (await flowRuns(params.w, trx).where("flow_run.id", "=", params.id).executeTakeFirst()) ??
        row,
      steps: await trx
        .selectFrom("step_run")
        .leftJoin("run", "run.id", "step_run.run_id")
        .leftJoin("flow_run as child", "child.id", "step_run.child_flow_run_id")
        .leftJoin("member as decider", (join) =>
          join
            .onRef("decider.id", "=", "step_run.decided_by")
            .on("step_run.decided_by_type", "=", "member"),
        )
        .leftJoin("service_account as decider_account", (join) =>
          join
            .onRef("decider_account.id", "=", "step_run.decided_by")
            .on("step_run.decided_by_type", "=", "service_account"),
        )
        .selectAll("step_run")
        .select([
          "decider.name as decider_name",
          "decider.email as decider_email",
          "decider_account.name as decider_service",
          "run.output as run_output",
          "run.output_ref as run_output_ref",
          "run.started_at as run_started_at",
          "run.script_path as run_script",
          "run.input as run_input",
          "run.input_ref as run_input_ref",
          "child.input as child_input",
          "child.input_ref as child_input_ref",
        ])
        .where("step_run.flow_run_id", "=", params.id)
        .orderBy("step_run.started_at")
        .orderBy("step_run.node_id")
        .execute(),
      retries: await flowRuns(params.w, trx)
        .where("flow_run.retry_of", "=", params.id)
        .orderBy("flow_run.id", "desc")
        .limit(20)
        .execute(),
    }));
  // A code step's output is masked by its script's schema; everything else by its keys.
  const scriptSchemas = new Map<string, Awaited<ReturnType<typeof payloadSchemas>>>();
  for (const script of new Set(
    steps.flatMap((step) => (step.run_script ? [step.run_script] : [])),
  )) {
    scriptSchemas.set(script, await payloadSchemas(kernel, run.bundle_id, script));
  }
  // What an event started the flow with is held to the event's schema, as the events list is.
  const eventName = (run.trigger_detail as { event?: unknown } | null)?.event;
  const triggerSchema =
    typeof eventName === "string" ? await eventSchema(db, params.w, eventName) : undefined;
  // What a run that is going stored is there. The storage is asked about one that ended.
  const missing =
    run.status === "running"
      ? new Set<string>()
      : await missingFrom(kernel, [
          run.input_ref,
          run.output_ref,
          ...steps.flatMap((step) => [
            step.input_ref,
            step.output_ref,
            step.run_input_ref,
            step.run_output_ref,
            step.child_input_ref,
          ]),
        ]);
  const shown = (value: unknown) => markMissing(value, missing);
  const input = redact(
    run.input_ref ? { stored: run.input_ref } : (run.input ?? null),
    triggerSchema,
    known,
  );
  const said = shownRun(run);
  return {
    ...said,
    trigger: withShownPaths(said.trigger, run.trigger_detail, input),
    input: shown(input),
    output: shown(redact(run.output ?? null, undefined, known)),
    retries: retries.map((one) => ({
      id: one.id,
      state: one.state,
      createdAt: iso(one.created_at),
    })),
    steps: steps.map((step) => ({
      node: step.node_id,
      item: step.item_key,
      status: step.status,
      state: stepState(step),
      outputName: step.output_name,
      // What the step was given: a code step's run input, a sub-flow's input, the items
      // of a foreach, the detail an approval showed. Masked as payloads are.
      // One that was kept with the step comes first; a step from before they were kept
      // reports what it did.
      input: shown(
        step.input_ref
          ? { stored: step.input_ref }
          : step.input !== null && step.input !== undefined
            ? redact(step.input, undefined, known)
            : stepInput(step, (script) => scriptSchemas.get(script)?.input, known),
      ),
      // A code step's output is its run's. Something large is named, not sent.
      output: shown(
        step.run_id
          ? step.run_output_ref
            ? { stored: step.run_output_ref }
            : redact(
                step.run_output ?? null,
                step.run_script ? scriptSchemas.get(step.run_script)?.output : undefined,
                known,
              )
          : step.output_ref
            ? { stored: step.output_ref }
            : redact(
                step.output ?? null,
                step.node_id === run.trigger_node ? triggerSchema : undefined,
                known,
              ),
      ),
      error: step.error ? { message: redactText(step.error.message, known) } : null,
      handled: step.status === "failed" && step.handled,
      runId: step.run_id,
      childFlowRunId: step.child_flow_run_id,
      wakeAt: isoOrNull(step.wake_at),
      // A foreach keeps its items here. They are shown through its item steps instead.
      detail: redact(
        Object.fromEntries(
          Object.entries(step.detail).filter(([name]) => name !== "items" && name !== "copiedFrom"),
        ),
        undefined,
        known,
      ) as Record<string, unknown>,
      copiedFrom:
        (step.detail.copiedFrom as
          | { flowRunId: string; runId?: string; childFlowRunId?: string }
          | undefined) ?? null,
      // Who decided an approval, and how, in the words every list of decisions uses.
      decided: step.decided_by
        ? decidedWords(
            {
              type: step.decided_by_type,
              name:
                step.decided_by_type === "service_account"
                  ? step.decider_service
                  : step.decider_name,
              email: step.decider_email,
            },
            decidedVia(step),
          )
        : null,
      startedAt: iso(step.started_at),
      pickedUpAt: isoOrNull(step.run_started_at),
      finishedAt: isoOrNull(step.finished_at),
    })),
  };
}
