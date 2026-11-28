import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { sql } from "@volvel/db";
import { derivedToolName, type FlowBody } from "@volvel/manifest";
import { Type } from "typebox";
import { boundInside, check, checkMany } from "../kernel/authorize.js";
import { forbidden, HttpError, notFound } from "../kernel/errors.js";
import { payloadSchemas } from "../kernel/execution/bundles.js";
import { type Known, redact, redactText } from "../kernel/execution/redact.js";
import { startRun } from "../kernel/execution/runs.js";
import { servedValues } from "../kernel/execution/served.js";
import { approvalDetail, approvalTitle } from "../kernel/flows/approval-detail.js";
import {
  approversOf,
  approverTitles,
  describeApprovers,
  isApprover,
} from "../kernel/flows/approvers.js";
import { decideApproval, deciderOf, kickFlow, startFlowRun } from "../kernel/flows/engine.js";
import { flowKnown } from "../kernel/flows/known.js";
import { tenantHealth } from "../kernel/health.js";
import { access, findWorkspace, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { figuresFor, TenantHealthAnswer } from "./figures.js";
import { Id } from "./shared.js";

/**
 * The Model Context Protocol over the API, for an agent.
 *
 * An agent connects with a service account's API key and is offered one tool
 * per script and per flow that account may start, with the script's own input
 * schema, and tools to read a run and to decide an approval. Every call goes
 * through the same authorization check and the same audit log as the API
 * route that does the same thing. There is nothing here an API client could
 * not do: this is the API in the shape agents speak.
 */

/** How long a tool call waits for a run to end before it answers with the run's ID. */
const WAIT_MS = 25_000;
/** The most hours back `get_figures` reads: 30 days. */
const FIGURES_MAX_HOURS = 24 * 30;
/** The most scripts and flows offered as tools. An agent is not helped by more. */
const MAX_TOOLS = 200;

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** What the tool answers, as structured content alongside the text. */
  outputSchema?: Record<string, unknown>;
  call: (input: Record<string, unknown>) => Promise<unknown>;
  /** Whether an answer reports a failure: a run that failed or was canceled. */
  failed?: (answer: unknown) => boolean;
}

/** A tool name from a path. Kept under this name for those who import it from here. */
export const toolName = derivedToolName;

const objectSchema = (schema: unknown): Record<string, unknown> => {
  const given = (schema ?? {}) as Record<string, unknown>;
  return given.type === "object" ? given : { type: "object", additionalProperties: true };
};

/**
 * A schema as an agent is best given it: without `$schema`, and without a
 * `pattern` that only restates the `format` beside it, which zod writes out as
 * a long regular expression, and without the bounds zod gives every integer,
 * which say only that it is a safe integer. Validation still uses the schema as declared.
 */
export function leanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(leanSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const given = schema as Record<string, unknown>;
  const restated = typeof given.format === "string" && typeof given.pattern === "string";
  return Object.fromEntries(
    Object.entries(given)
      .filter(
        ([key, value]) =>
          !(key === "$schema" && typeof value === "string") &&
          !(key === "pattern" && restated) &&
          !(
            (key === "maximum" || key === "minimum") &&
            Math.abs(value as number) === Number.MAX_SAFE_INTEGER
          ),
      )
      .map(([key, value]) => [key, leanSchema(value)]),
  );
}

/** Whether a schema refers to definitions elsewhere in its document, which do not travel. */
const refers = (schema: unknown): boolean =>
  Array.isArray(schema)
    ? schema.some(refers)
    : schema !== null &&
      typeof schema === "object" &&
      Object.entries(schema).some(([key, value]) => key === "$ref" || refers(value));

/**
 * A name for the idempotency key argument that the tool's own input does not
 * use: `idempotencyKey`, or that with underscores before it.
 */
function keyArgument(schema: Record<string, unknown>): string {
  const taken = Object.keys((schema.properties ?? {}) as Record<string, unknown>);
  let name = "idempotencyKey";
  while (taken.includes(name)) name = `_${name}`;
  return name;
}

/** Adds the idempotency key argument to a tool's input schema. */
function withKey(schema: Record<string, unknown>, name: string): Record<string, unknown> {
  return {
    ...schema,
    properties: {
      ...((schema.properties ?? {}) as Record<string, unknown>),
      [name]: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description:
          "Optional. Calling again with the same key answers with the first run instead of starting another. Use one per request you are carrying out, so a retry cannot do it twice.",
      },
    },
  };
}

/** Takes the idempotency key out of a call's arguments, leaving the input for the script or flow. */
function splitKey(
  input: Record<string, unknown>,
  name: string,
): { key: string | undefined; rest: Record<string, unknown> } {
  const { [name]: given, ...rest } = input;
  if (given === undefined) return { key: undefined, rest };
  if (typeof given !== "string" || given.length === 0 || given.length > 200) {
    throw new HttpError(
      400,
      "validation_failed",
      `${name} must be a string of 1 to 200 characters.`,
    );
  }
  return { key: given, rest };
}

const RUN_ENDED_BADLY = ["failed", "cancelled"];
const endedBadly = (answer: unknown) =>
  RUN_ENDED_BADLY.includes(String((answer as { status?: unknown }).status));

/** What a script's tool answers. `output` is the script's declared output. */
const runAnswerSchema = (output: unknown): Record<string, unknown> => {
  const declared = output && !refers(output) ? (leanSchema(output) as object) : {};
  return {
    type: "object",
    properties: {
      runId: { type: "string" },
      script: { type: "string" },
      status: { type: "string", enum: ["queued", "running", "succeeded", "failed", "cancelled"] },
      output: {
        description:
          "What the script returned, once it succeeded. A large output is stored and referred to.",
        anyOf: [
          declared,
          { type: "object", properties: { stored: { type: "string" } }, required: ["stored"] },
          { type: "null" },
        ],
      },
      error: { type: "string" },
      note: { type: "string" },
    },
    required: ["runId", "script", "status"],
  };
};
const FLOW_ANSWER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    flowRunId: { type: "string" },
    flow: { type: "string" },
    status: { type: "string", enum: ["running", "succeeded", "failed", "cancelled"] },
    output: { description: "Each step's output by step, once the flow succeeded." },
    error: { type: "string" },
    note: { type: "string" },
  },
  required: ["flowRunId", "flow", "status"],
};

/** What working out the tools needs of a caller: who they are, and what they may do. */
type Caller = Pick<
  RequestContext,
  "principal" | "allowed" | "allowedMany" | "authorize" | "mutate"
>;

async function toolsFor(kernel: Kernel, ctx: Caller, workspace: WorkspaceRef): Promise<Tool[]> {
  const { db } = kernel;
  const target = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const tools: Tool[] = [];
  const resources = await db
    .selectFrom("resource")
    .select(["id", "kind", "path", "body", "meta"])
    .where("workspace_id", "=", workspace.id)
    .where("kind", "in", ["script", "flow"])
    .orderBy("path")
    .execute();

  const ended = async <Row extends { status: string }>(read: () => Promise<Row>): Promise<Row> => {
    const deadline = Date.now() + WAIT_MS;
    let pause = 150;
    for (;;) {
      const row = await read();
      if (!["queued", "running"].includes(row.status) || Date.now() > deadline) return row;
      await sleep(pause);
      pause = Math.min(pause * 1.5, 1500);
    }
  };
  const readRun = async (id: string) => {
    const run = await db
      .selectFrom("run")
      .selectAll()
      .where("id", "=", id)
      .where("workspace_id", "=", workspace.id)
      .executeTakeFirst();
    if (!run) throw new HttpError(404, "not_found", "The run was not found.");
    return run;
  };
  const readFlowRun = async (id: string) => {
    const run = await db
      .selectFrom("flow_run")
      .select(["id", "flow_path", "status", "output", "error", "started_by_id"])
      .where("id", "=", id)
      .where("workspace_id", "=", workspace.id)
      .executeTakeFirst();
    if (!run) throw new HttpError(404, "not_found", "The flow run was not found.");
    return run;
  };
  /**
   * What a call shows of a run. The caller's own run is the answer to what they asked and is
   * given as it is; another person's is shown as it is on screen, masked (decision D13).
   */
  const showRun = async (run: Awaited<ReturnType<typeof readRun>>, shielded: boolean) => {
    let output: unknown = run.output_ref ? { stored: run.output_ref } : (run.output ?? null);
    let error = run.error?.message;
    if (shielded) {
      const known = await servedValues(kernel, db, run);
      const schemas = await payloadSchemas(kernel, run.bundle_id, run.script_path);
      output = redact(output, schemas.output, known);
      if (error !== undefined) error = redactText(error, known);
    }
    return shownRun(run, output, error);
  };
  const shownRun = (
    run: Awaited<ReturnType<typeof readRun>>,
    output: unknown,
    error: string | undefined,
  ) => ({
    runId: run.id,
    script: run.script_path,
    status: run.status,
    ...(run.status === "succeeded" ? { output } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(["queued", "running"].includes(run.status)
      ? { note: "Still running. Call get_run with this runId to see how it ends." }
      : {}),
  });
  const showFlowRun = async (run: Awaited<ReturnType<typeof readFlowRun>>, shielded: boolean) => {
    const known = shielded ? await flowKnown(kernel, db, run.id) : undefined;
    const error = run.error ? (run.error as { message: string }).message : undefined;
    return {
      flowRunId: run.id,
      flow: run.flow_path,
      status: run.status,
      ...(run.status === "succeeded"
        ? { output: shielded ? redact(run.output ?? null, undefined, known) : (run.output ?? null) }
        : {}),
      ...(error !== undefined ? { error: shielded ? redactText(error, known) : error } : {}),
      ...(run.status === "running"
        ? {
            note: "Still running. It may be waiting for an approval or a delay. Call get_flow_run with this flowRunId later.",
          }
        : {}),
    };
  };

  /** The tool each resource got, to give it again under the names it had before a rename. */
  const named = new Map<string, { prefix: string; name: string }>();
  // Who may start each, asked once for all the scripts and once for all the flows: a list of
  // tools is not a statement or two for each of them.
  const mayStart = new Map<string, boolean>();
  for (const [kind, permission] of [
    ["script", "run:write"],
    ["flow", "flow_run:write"],
  ] as const) {
    const these = resources.filter((one) => one.kind === kind);
    const answers = await ctx.allowedMany(
      permission,
      these.map((one) => ({ ...target, resourceId: one.id })),
    );
    for (const [index, one] of these.entries()) mayStart.set(one.id, answers[index] === true);
  }
  for (const resource of resources) {
    if (tools.length >= MAX_TOOLS) break;
    const scope = { ...target, resourceId: resource.id };
    if (resource.kind === "script") {
      if (mayStart.get(resource.id) !== true) continue;
      const body = resource.body as { description?: string; input?: unknown; output?: unknown };
      const declared = objectSchema(body.input);
      const keyName = keyArgument(declared);
      named.set(resource.id, {
        prefix: "run",
        name: resource.meta.mcp?.name ?? toolName("run", resource.path),
      });
      tools.push({
        name: resource.meta.mcp?.name ?? toolName("run", resource.path),
        description:
          `Runs the script ${resource.path}. ${body.description ?? ""} Waits a short while for it to end. Pass ${keyName} to make a retry safe.`
            .replace(/\s+/g, " ")
            .trim(),
        inputSchema: withKey(leanSchema(declared) as Record<string, unknown>, keyName),
        outputSchema: runAnswerSchema(body.output),
        failed: endedBadly,
        call: async (args) => {
          await ctx.authorize("run:write", scope);
          const { key, rest: input } = splitKey(args, keyName);
          const idempotencyKey = key ? `mcp:${ctx.principal.id}:${key}` : undefined;
          // A repeat with the same key answers with the first run and changes nothing.
          const earlier = idempotencyKey
            ? await db
                .selectFrom("run")
                .select("id")
                .where("workspace_id", "=", workspace.id)
                .where("script_path", "=", resource.path)
                .where("idempotency_key", "=", idempotencyKey)
                .executeTakeFirst()
            : undefined;
          if (earlier) return showRun(await ended(() => readRun(earlier.id)), false);
          const started = await ctx.mutate(async (trx, audit) => {
            const result = await startRun(kernel, trx, {
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              script: resource.path,
              input,
              trigger: { type: "manual", detail: { via: "mcp" } },
              startedBy: { type: ctx.principal.type, id: ctx.principal.id },
              ...(idempotencyKey ? { idempotencyKey } : {}),
            });
            await audit({
              action: "run.started",
              targetType: "run",
              targetId: result.run.id,
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              details: { script: resource.path, via: "mcp" },
            });
            return result;
          });
          return showRun(await ended(() => readRun(started.run.id)), false);
        },
      });
    } else {
      const body = resource.body as unknown as FlowBody & { description?: string };
      const manual = Object.values(body.nodes ?? {}).some(
        (node) => node.type === "trigger" && node.trigger.type === "manual",
      );
      if (!manual || mayStart.get(resource.id) !== true) continue;
      // The manual trigger may declare what it takes. The first one is the one started.
      const first = Object.values(body.nodes ?? {}).find(
        (node) => node.type === "trigger" && node.trigger.type === "manual",
      ) as { trigger: { input?: unknown } } | undefined;
      const declared = first?.trigger.input
        ? objectSchema(first.trigger.input)
        : { type: "object", additionalProperties: true };
      const keyName = keyArgument(declared);
      named.set(resource.id, {
        prefix: "start",
        name: resource.meta.mcp?.name ?? toolName("start", resource.path),
      });
      tools.push({
        name: resource.meta.mcp?.name ?? toolName("start", resource.path),
        description:
          `Starts the flow ${resource.path} and waits a short while for it to end. ${body.description ?? ""} Pass ${keyName} to make a retry safe.`
            .replace(/\s+/g, " ")
            .trim(),
        inputSchema: withKey(leanSchema(declared) as Record<string, unknown>, keyName),
        outputSchema: FLOW_ANSWER_SCHEMA,
        failed: endedBadly,
        call: async (args) => {
          await ctx.authorize("flow_run:write", scope);
          const { key, rest: input } = splitKey(args, keyName);
          const idempotencyKey = key ? `mcp:${ctx.principal.id}:${key}` : undefined;
          const earlier = idempotencyKey
            ? await db
                .selectFrom("flow_run")
                .select("id")
                .where("workspace_id", "=", workspace.id)
                .where("flow_path", "=", resource.path)
                .where("idempotency_key", "=", idempotencyKey)
                .executeTakeFirst()
            : undefined;
          if (earlier) return showFlowRun(await ended(() => readFlowRun(earlier.id)), false);
          const started = await ctx.mutate(async (trx, audit) => {
            const result = await startFlowRun(kernel, trx, {
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              flow: resource.path,
              input,
              trigger: { type: "manual", detail: { via: "mcp" } },
              startedBy: { type: ctx.principal.type, id: ctx.principal.id },
              ...(idempotencyKey ? { idempotencyKey } : {}),
            });
            await audit({
              action: "flow_run.started",
              targetType: "flow_run",
              targetId: result.flowRun.id,
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              details: { flow: resource.path, via: "mcp" },
            });
            return result;
          });
          kickFlow(kernel, started.flowRun.id);
          return showFlowRun(await ended(() => readFlowRun(started.flowRun.id)), false);
        },
      });
    }
  }

  // A tool's name follows its path. After a rename the name it had still answers, while the
  // alias of the path lasts, and says in its description what to call instead.
  if (named.size > 0) {
    const aliases = await db
      .selectFrom("resource_alias")
      .select(["resource_id", "path", "expires_at"])
      .where("workspace_id", "=", workspace.id)
      .where("resource_id", "in", [...named.keys()])
      .where("expires_at", ">", new Date())
      .orderBy("path")
      .execute();
    for (const alias of aliases) {
      const now = named.get(alias.resource_id);
      if (!now || tools.length >= MAX_TOOLS) continue;
      const current = tools.find((tool) => tool.name === now.name);
      const name = toolName(now.prefix, alias.path);
      if (!current || tools.some((tool) => tool.name === name)) continue;
      tools.push({
        ...current,
        name,
        description: `Renamed: call ${current.name} instead. This name stops working on ${alias.expires_at.toISOString().slice(0, 10)}. ${current.description}`,
      });
    }
  }

  const mine = (startedById: string | null) =>
    ctx.principal.id !== null && startedById === ctx.principal.id;
  tools.push({
    name: "get_run",
    description: "Reads a run of a script: its status, and its output or error once it has ended.",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string", description: "The runId a run tool returned." } },
      required: ["runId"],
      additionalProperties: false,
    },
    call: async (input) => {
      const run = await readRun(String(input.runId));
      const own = mine(run.started_by_id);
      if (!own) await ctx.authorize("run:read", target);
      return showRun(run, !own);
    },
  });
  tools.push({
    name: "get_flow_run",
    description:
      "Reads a flow run: its status, and its output or error once it has ended. A flow can wait a long time for an approval.",
    inputSchema: {
      type: "object",
      properties: { flowRunId: { type: "string" } },
      required: ["flowRunId"],
      additionalProperties: false,
    },
    call: async (input) => {
      const run = await readFlowRun(String(input.flowRunId));
      const own = mine(run.started_by_id);
      if (!own) await ctx.authorize("flow_run:read", target);
      return showFlowRun(run, !own);
    },
  });

  if (await ctx.allowed("approval:read", target)) {
    tools.push({
      name: "list_approvals",
      description: "Lists what is waiting for a person's approval in this workspace.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      call: async () => {
        const rows = await db
          .selectFrom("step_run")
          .innerJoin("flow_run", "flow_run.id", "step_run.flow_run_id")
          .select([
            "step_run.flow_run_id",
            "step_run.node_id",
            "step_run.detail",
            "step_run.started_at",
            "flow_run.flow_path",
          ])
          .where("flow_run.workspace_id", "=", workspace.id)
          .where("flow_run.status", "=", "running")
          .where("step_run.status", "=", "waiting")
          .where(sql<boolean>`step_run.detail ? 'title'`)
          .orderBy("step_run.started_at")
          .limit(100)
          .execute();
        // A step that names its approvers is shown only to them, as in the console.
        const memberId = ctx.principal.type === "member" ? ctx.principal.id : null;
        const cache = new Map<string, Promise<Known>>();
        const mine = [];
        for (const row of rows) {
          const named = approversOf(row.detail as Record<string, unknown>);
          if (named && !(await isApprover(db, target, memberId, named))) continue;
          mine.push(row);
        }
        return {
          approvals: await Promise.all(
            mine.map(async (row) => ({
              flowRunId: row.flow_run_id,
              node: row.node_id,
              flow: row.flow_path,
              title: approvalTitle(
                (row.detail as { title?: string }).title,
                await flowKnown(kernel, db, row.flow_run_id, cache),
              ),
              detail: approvalDetail(
                (row.detail as { detail?: unknown }).detail,
                await flowKnown(kernel, db, row.flow_run_id, cache),
              ),
              waitingSince: row.started_at.toISOString(),
            })),
          ),
        };
      },
    });
  }
  if (await ctx.allowed("approval:write", target)) {
    tools.push({
      name: "decide_approval",
      description:
        "Approves or rejects a waiting approval. Approving lets the flow go on. Rejecting fails the step: the flow takes its error path, or fails if it has none. A rejection needs a comment that says why.",
      inputSchema: {
        type: "object",
        properties: {
          flowRunId: { type: "string" },
          node: { type: "string" },
          decision: { enum: ["approve", "reject"] },
          comment: { type: "string", maxLength: 2000 },
        },
        required: ["flowRunId", "node", "decision"],
        additionalProperties: false,
      },
      call: async (input) => {
        await ctx.authorize("approval:write", target);
        const flowRunId = String(input.flowRunId);
        const approve = input.decision === "approve";
        const comment = typeof input.comment === "string" ? input.comment : undefined;
        // The step's approvers are checked here as the API route checks them.
        const waiting = await db
          .selectFrom("step_run")
          .innerJoin("flow_run", "flow_run.id", "step_run.flow_run_id")
          .select("step_run.detail")
          .where("step_run.flow_run_id", "=", flowRunId)
          .where("step_run.node_id", "=", String(input.node))
          .where("step_run.item_key", "=", "")
          .where("flow_run.workspace_id", "=", workspace.id)
          .executeTakeFirst();
        const named = waiting ? approversOf(waiting.detail as Record<string, unknown>) : undefined;
        const memberId = ctx.principal.type === "member" ? ctx.principal.id : null;
        if (!(await isApprover(db, target, memberId, named))) {
          throw new HttpError(
            403,
            "not_an_approver",
            `Only ${describeApprovers(named, await approverTitles(db, named))} may decide this approval.`,
          );
        }
        const decided = await ctx.mutate(async (trx, audit) => {
          const result = await decideApproval(trx, {
            workspaceId: workspace.id,
            flowRunId,
            node: String(input.node),
            approve,
            comment,
            decidedBy: deciderOf(ctx.principal),
            via: "mcp",
          });
          await audit({
            action: approve ? "approval.approved" : "approval.rejected",
            targetType: "flow_run",
            targetId: flowRunId,
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
            details: {
              flow: result.flow,
              node: String(input.node),
              title: result.title,
              comment: comment ?? null,
              via: "mcp",
            },
          });
          return result;
        });
        kickFlow(kernel, flowRunId);
        return {
          decided: approve ? "approved" : "rejected",
          flow: decided.flow,
          title: decided.title,
        };
      },
    });
  }
  // The tenant's figures and health: counts and times, never a row, an input or an output.
  if (await ctx.allowed("figures:read", target)) {
    tools.push({
      name: "get_health",
      description:
        "Reads the health of this workspace's tenant now: runs due and not taken, the oldest one's wait, the workers connected, and over the last 15 minutes the runs that ended, how many failed and why runs waited. `status` is ok, waiting or failing, and `reasons` says in words what to do about it.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      outputSchema: leanSchema(TenantHealthAnswer) as Record<string, unknown>,
      call: async () => {
        await ctx.authorize("figures:read", target);
        return tenantHealth(kernel, workspace.tenantId);
      },
    });
    tools.push({
      name: "get_figures",
      description:
        "Reads the tenant's figures: how runs, requests and refusals went, and why runs waited, in periods, counted every five minutes. Name the figures to read; each is explained in the answer.",
      inputSchema: {
        type: "object",
        properties: {
          names: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            maxItems: 50,
            description:
              "Figures to read, such as runs.ended, runs.failed_share, queue_wait.avg_ms, wait.slots, refused.count. An unknown name is answered with the list.",
          },
          every: {
            enum: ["5m", "hour", "day", "all"],
            description:
              "The length of each period, or all for one figure over the whole span. Default: hour.",
          },
          hours: {
            type: "integer",
            minimum: 1,
            maximum: FIGURES_MAX_HOURS,
            description: `How many hours back to read, up to ${FIGURES_MAX_HOURS} (30 days). Default: 24.`,
          },
          by: {
            enum: ["workspace"],
            description: "Give a row for each workspace in each period.",
          },
        },
        required: ["names"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          every: { type: "string" },
          figures: { type: "object", additionalProperties: { type: "string" } },
          items: { type: "array", items: { type: "object", additionalProperties: true } },
        },
        required: ["from", "to", "every", "figures", "items"],
      },
      call: async (input) => {
        await ctx.authorize("figures:read", target);
        if (!Array.isArray(input.names) || input.names.some((one) => typeof one !== "string")) {
          throw new HttpError(400, "validation_failed", "names must be a list of figure names.");
        }
        const hours = input.hours === undefined ? 24 : Number(input.hours);
        if (!Number.isInteger(hours) || hours < 1 || hours > FIGURES_MAX_HOURS) {
          throw new HttpError(
            400,
            "validation_failed",
            `hours must be a whole number from 1 to ${FIGURES_MAX_HOURS}.`,
          );
        }
        const every = input.every as "5m" | "hour" | "day" | "all" | undefined;
        const to = new Date();
        return figuresFor(kernel, workspace.tenantId, {
          names: input.names.join(","),
          from: new Date(to.getTime() - hours * 3_600_000).toISOString(),
          to: to.toISOString(),
          ...(every ? { every } : {}),
          ...(input.by === "workspace" ? { by: "workspace" as const } : {}),
        });
      },
    });
  }
  return tools;
}

/**
 * Whether the caller may start scripts or flows across the workspace, as the `agent_runner`
 * role given for the whole workspace lets it. That is enough to connect: the tools offered
 * are the ones it may start, and nothing of the workspace is read.
 */
async function mayStartHere(
  allowed: (
    permission: string,
    target: { tenantId: string; workspaceId: string },
  ) => Promise<boolean>,
  tenantId: string,
  workspaceId: string,
): Promise<boolean> {
  const target = { tenantId, workspaceId };
  return (await allowed("run:write", target)) || (await allowed("flow_run:write", target));
}

export function mcpRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get(
      "/tenants/:t/service-accounts/:id/tools",
      {
        config: { access: access.tenant("service_account:read") },
        schema: {
          summary: "The tools an agent is offered with a service account's key",
          description:
            "What `tools/list` would answer over the Model Context Protocol in one workspace, " +
            "worked out for the service account and not for the caller. Nothing is run. " +
            "`address` is where an agent connects, with one of the account's API keys. " +
            "Connecting needs `workspace:read` in the workspace, or a binding to a script or " +
            "flow in it; without either `reachable` is false.",
          tags: ["agents"],
          params: Type.Object({ t: Id, id: Id }),
          querystring: Type.Object({ workspace: Id }),
          response: {
            200: Type.Object({
              address: Type.String(),
              reachable: Type.Boolean({
                description:
                  "Whether the account may connect to the workspace's tools at all. Without that an agent is refused.",
              }),
              tools: Type.Array(
                Type.Object({
                  name: Type.String(),
                  description: Type.String(),
                  inputSchema: Type.Object({}, { additionalProperties: true }),
                  outputSchema: Type.Optional(Type.Object({}, { additionalProperties: true })),
                }),
              ),
            }),
          },
        },
      },
      async ({ params, query }) => {
        const account = await kernel.db
          .selectFrom("service_account")
          .select(["id", "name"])
          .where("id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!account) throw notFound("The service account");
        const workspace = await findWorkspace(kernel, params.t, query.workspace);
        const principal = {
          type: "service_account" as const,
          id: account.id,
          name: account.name,
          tenantId: params.t,
        };
        const allowed = async (permission: string, target: Parameters<typeof check>[3]) =>
          (await check(kernel.db, principal, permission, target)).allowed;
        const allowedMany = async (permission: string, targets: Parameters<typeof checkMany>[3]) =>
          (await checkMany(kernel.db, principal, permission, targets)).map((one) => one.allowed);
        const never = async (): Promise<never> => {
          throw new Error("A tool is not run from its listing.");
        };
        const reachable =
          (await allowed("workspace:read", { tenantId: params.t, workspaceId: workspace.id })) ||
          (await boundInside(kernel.db, principal, params.t, workspace.id)) ||
          (await mayStartHere(allowed, params.t, workspace.id));
        const tools = reachable
          ? await toolsFor(
              kernel,
              { principal, allowed, allowedMany, authorize: never, mutate: never },
              workspace,
            )
          : [];
        return {
          address: `${kernel.config.publicUrl}/api/v1/tenants/${params.t}/workspaces/${workspace.id}/mcp`,
          reachable,
          tools: tools.map(({ name, description, inputSchema, outputSchema }) => ({
            name,
            description,
            inputSchema: inputSchema as Record<string, unknown>,
            ...(outputSchema ? { outputSchema } : {}),
          })),
        };
      },
    );

    app.post(
      "/tenants/:t/service-accounts/:id/tool-calls",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Calls one of a service account's tools, as the account",
          description:
            "What an agent's `tools/call` would do with the account's key, asked from the " +
            "console to see that it works. The call is the account's: it is refused what the " +
            "account may not do, and a script or flow it starts is started by the account. " +
            "It is real work, with the effects the tool has. The audit log records the member " +
            "who asked, with the account named.",
          tags: ["agents"],
          params: Type.Object({ t: Id, id: Id }),
          body: Type.Object({
            workspace: Id,
            tool: Type.String({ minLength: 1, maxLength: 200 }),
            arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
          }),
          response: {
            200: Type.Object({
              tool: Type.String(),
              isError: Type.Boolean({
                description:
                  "Whether the agent would be told the call failed: a refusal, or a run that failed.",
              }),
              result: Type.Unknown(),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        const account = await kernel.db
          .selectFrom("service_account")
          .select(["id", "name"])
          .where("id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!account) throw notFound("The service account");
        const workspace = await findWorkspace(kernel, params.t, body.workspace);
        const principal = {
          type: "service_account" as const,
          id: account.id,
          name: account.name,
          tenantId: params.t,
        };
        await ctx.mutate((_trx, audit) =>
          audit({
            action: "service_account.tool_tried",
            targetType: "service_account",
            targetId: account.id,
            tenantId: params.t,
            workspaceId: workspace.id,
            details: { tool: body.tool },
          }),
        );
        const allowed = async (permission: string, target: Parameters<typeof check>[3]) =>
          (await check(kernel.db, principal, permission, target)).allowed;
        const caller: Caller = {
          principal,
          allowed,
          allowedMany: async (permission, targets) =>
            (await checkMany(kernel.db, principal, permission, targets)).map((one) => one.allowed),
          authorize: async (permission, target) => {
            if (!(await allowed(permission, target))) throw forbidden(permission);
          },
          // The change is the member's to answer for, made as the account.
          mutate: (change) =>
            ctx.mutate((trx, audit) =>
              change(trx, (input) =>
                audit({
                  ...input,
                  details: { ...input.details, asServiceAccount: account.id, via: "console" },
                }),
              ),
            ),
        };
        const reachable =
          (await allowed("workspace:read", { tenantId: params.t, workspaceId: workspace.id })) ||
          (await boundInside(kernel.db, principal, params.t, workspace.id)) ||
          (await mayStartHere(allowed, params.t, workspace.id));
        const tool = reachable
          ? (await toolsFor(kernel, caller, workspace)).find((one) => one.name === body.tool)
          : undefined;
        if (!tool) {
          return {
            tool: body.tool,
            isError: true,
            result: { error: `There is no tool ${body.tool}, or the account may not use it.` },
          };
        }
        try {
          const result = await tool.call(body.arguments ?? {});
          return { tool: tool.name, isError: tool.failed?.(result) ?? false, result };
        } catch (error) {
          if (error instanceof HttpError && error.statusCode < 500) {
            return {
              tool: tool.name,
              isError: true,
              result: {
                error: error.message,
                ...(error.issues?.length ? { problems: error.issues } : {}),
              },
            };
          }
          throw error;
        }
      },
    );

    app.post(
      "/tenants/:t/workspaces/:w/mcp",
      {
        config: {
          access: access.custom(
            "Needs an API key, usually a service account's, that holds `workspace:read`. Each tool then asks for what it does.",
          ),
        },
        schema: {
          summary: "The Model Context Protocol, for an agent",
          description:
            "Streamable HTTP, with no session: each request stands alone. Authenticate with an " +
            "API key, usually a service account's. The tools offered are the scripts and flows " +
            "the caller may start, with `get_run`, `get_flow_run`, and the approval tools when " +
            "the caller may read and decide approvals. A script's tool takes the script's own " +
            "input schema, and a flow's tool the input its manual trigger declares. The caller " +
            "needs `workspace:read` in the workspace to connect, or a binding to a script or " +
            "flow in it, such as the `agent_runner` role an agent is offered one with; it is " +
            "then offered those alone.",
          tags: ["agents"],
          params: Type.Object({ t: Id, w: Id }),
          body: Type.Unknown(),
          response: {
            200: Type.Unknown({
              description: "A JSON-RPC answer, as the Model Context Protocol defines it.",
            }),
          },
        },
      },
      async (request, reply) => {
        const { ctx, params } = request;
        const workspace = await findWorkspace(kernel, params.t, params.w);
        if (ctx.principal.type === "anonymous") {
          throw new HttpError(
            401,
            "unauthenticated",
            "Send an API key to use this workspace's tools.",
          );
        }
        // Someone with nothing in this workspace is told nothing about it. Someone bound to
        // single scripts or flows in it, as an agent offered them, reaches those.
        if (
          !(await boundInside(kernel.db, ctx.principal, params.t, params.w)) &&
          !(await mayStartHere(
            (permission, target) => ctx.allowed(permission, target),
            params.t,
            params.w,
          ))
        ) {
          await ctx.authorize("workspace:read", { tenantId: params.t, workspaceId: params.w });
        }

        const server = new Server(
          { name: `volvel:${workspace.slug}`, version: kernel.version },
          { capabilities: { tools: {} } },
        );
        // Tools are worked out per request, from what the caller may do now.
        let tools: Tool[] | undefined;
        const load = async () => {
          tools ??= await toolsFor(kernel, ctx, workspace);
          return tools;
        };
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: (await load()).map(({ name, description, inputSchema, outputSchema }) => ({
            name,
            description,
            inputSchema: inputSchema as { type: "object" },
            ...(outputSchema ? { outputSchema: outputSchema as { type: "object" } } : {}),
          })),
        }));
        server.setRequestHandler(CallToolRequestSchema, async ({ params: call }) => {
          const tool = (await load()).find((one) => one.name === call.name);
          const text = (value: unknown, isError = false, structured = false) => ({
            content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
            ...(structured ? { structuredContent: value as Record<string, unknown> } : {}),
            ...(isError ? { isError: true } : {}),
          });
          if (!tool) {
            return text({ error: `There is no tool ${call.name}, or you may not use it.` }, true);
          }
          try {
            const answer = await tool.call((call.arguments ?? {}) as Record<string, unknown>);
            // A run that failed is the tool's failure, though the call itself went through.
            return text(answer, tool.failed?.(answer) ?? false, Boolean(tool.outputSchema));
          } catch (error) {
            // A refusal is the tool's answer, for the agent to read, not a protocol failure.
            if (error instanceof HttpError && error.statusCode < 500) {
              return text(
                {
                  error: error.message,
                  ...(error.issues?.length ? { problems: error.issues } : {}),
                },
                true,
              );
            }
            throw error;
          }
        });

        // No session: the library asks for that to be said with an explicit `undefined`,
        // which its own types do not allow under this project's settings.
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);
        reply.hijack();
        reply.raw.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(request.raw, reply.raw, request.body);
      },
    );
  };
}
