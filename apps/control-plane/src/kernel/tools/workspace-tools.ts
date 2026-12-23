/**
 * The tools of one workspace for one caller, built in one place (#265, POLISH-013): what MCP
 * offers an outside agent, and what the assistant is given (decision 0010, 1). Both get the same
 * list with the same checks, so the assistant can never do something MCP cannot, and the other
 * way around. Where a call came from (`via`), and how much of a run it shows (`mask`), are the
 * caller's to say.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { type JSONValue, leanSchema, modelSchema, refers } from "@volvel/assistant";
import { sql } from "@volvel/db";
import { derivedToolName, type FlowBody, validateJson } from "@volvel/manifest";
import { trimSlashes } from "@volvel/markup/slashes";
import { editAnswer, inRepository, type Needs, standingIn } from "../assistant/may.js";
import { isCaller, standsIn } from "../authorize.js";
import { HttpError } from "../errors.js";
import { payloadSchemas } from "../execution/bundles.js";
import { type Known, redact, redactText } from "../execution/redact.js";
import { ranBefore, startRun } from "../execution/runs.js";
import { servedValues } from "../execution/served.js";
import { figuresFor } from "../figures-for.js";
import { approvalDetail, approvalTitle } from "../flows/approval-detail.js";
import { approversOf, approverTitles, describeApprovers, isApprover } from "../flows/approvers.js";
import { decideApproval, deciderOf, kickFlow, startFlowRun } from "../flows/engine.js";
import { flowKnown } from "../flows/known.js";
import { tenantHealth } from "../health.js";
import { TenantHealthAnswer } from "../health-answer.js";
import type { RequestContext, WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { rowsInWords } from "./row-words.js";
import { modelRunner } from "./run-models.js";
import type { Tool } from "./tool.js";
import { codeSpan, inputWords, literal, shortened } from "./words.js";

/** How long a tool call waits for a run to end before it answers with the run's ID. */
const WAIT_MS = 25_000;
/** The most hours back `get_figures` reads: 30 days. */
const FIGURES_MAX_HOURS = 24 * 30;
/** The most scripts and flows offered as tools. An agent is not helped by more. */
const MAX_TOOLS = 200;
/**
 * Scripts the assistant is not offered to run (#370): the built-in step scripts a flow's steps
 * call (`core/table-read`), which `list_resources` does not list either, and a repository's seed
 * scripts (`setup/seed-demo`). MCP still offers them.
 */
const UNOFFERED = ["core/", "setup/"];

const toolName = derivedToolName;

const objectSchema = (schema: unknown): Record<string, unknown> => {
  const given = (schema ?? {}) as Record<string, unknown>;
  return given.type === "object" ? given : { type: "object", additionalProperties: true };
};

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
export type Caller = Pick<
  RequestContext,
  "principal" | "allowed" | "allowedMany" | "authorize" | "mutate"
>;

/** Who is calling the tools, and so how they are marked and what they show. */
export interface WorkspaceToolOptions {
  /**
   * Where a call comes from: written into a run's trigger detail, the audit details, an approval
   * decision, and the idempotency key's prefix.
   */
  via: "mcp" | "assistant";
  /**
   * Whose runs are masked: another's only (`others`, MCP's rule D13), or every one, the caller's
   * own included (`always`), because what the assistant reads is sent to a provider and a secret
   * never is (decision 0010, 5).
   */
  mask: "others" | "always";
  /**
   * For the assistant: the conversation, the action, and `mode: "auto"` for what Auto runs by
   * itself (#288), added to what a call writes. Read when the call writes.
   */
  context?:
    | { conversationId: string; actionId?: string | undefined; mode?: "auto" | undefined }
    | undefined;
}

/**
 * The tools of one workspace for one caller: what MCP offers an agent, and what the assistant is
 * given (#262, #265). Each call is checked as the caller, as the API route that does the same
 * thing checks it.
 */
export async function workspaceTools(
  kernel: Kernel,
  ctx: Caller,
  workspace: WorkspaceRef,
  options: WorkspaceToolOptions,
): Promise<Tool[]> {
  const { db } = kernel;
  const { via, mask } = options;
  /** What a call writes of the assistant's conversation, as it is when the call writes. */
  const contextNow = () =>
    options.context
      ? {
          conversationId: options.context.conversationId,
          ...(options.context.actionId ? { actionId: options.context.actionId } : {}),
          ...(options.context.mode ? { mode: options.context.mode } : {}),
        }
      : {};
  // An outside agent may pass its own key for a safe retry. The assistant's model is not offered
  // one: a confirmed action's id is its key.
  const ownKey = via === "mcp";
  const retry = (keyName: string) => (ownKey ? ` Pass ${keyName} to make a retry safe.` : "");
  const keyed = (schema: Record<string, unknown>, keyName: string) =>
    ownKey ? withKey(schema, keyName) : schema;
  /** What a run or a start will be given, in words, without the retry key. */
  const target = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const given = async (args: Record<string, unknown>, keyName: string, schema: unknown) => {
    const { [keyName]: _key, ...input } = args;
    return inputWords(await rowsInWords(kernel, ctx, workspace, schema, input));
  };
  const tools: Tool[] = [];
  const resources = (
    await db
      .selectFrom("resource")
      .select(["id", "kind", "path", "body", "meta", "ownership"])
      .where("workspace_id", "=", workspace.id)
      .where("kind", "in", ["script", "flow"])
      .orderBy("path")
      .execute()
  ).filter((one) => via === "mcp" || !UNOFFERED.some((prefix) => one.path.startsWith(prefix)));
  /** What a still-running run's answer says to call next: the assistant reads it as it lists it. */
  const readsRun = via === "mcp" ? "get_run" : "read_run";
  const readsFlowRun = via === "mcp" ? "get_flow_run" : "read_flow_run";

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
      .select(["id", "flow_path", "status", "output", "error", "started_by_type", "started_by_id"])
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
      ? { note: `Still running. Call ${readsRun} with this runId to see how it ends.` }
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
            note: `Still running. It may be waiting for an approval or a delay. Call ${readsFlowRun} with this flowRunId later.`,
          }
        : {}),
    };
  };

  /** The tool each resource got, to give it again under the names it had before a rename. */
  const named = new Map<string, { prefix: string; name: string }>();
  /**
   * The tool that runs or starts each script and flow the caller may run or start, by the
   * resource's id: MCP lists each, the assistant reaches each through `run` and `start` (#371).
   */
  const byResource = new Map<string, Tool>();
  const mayStart = await startable(ctx, target, resources);
  for (const resource of resources) {
    const scope = { ...target, resourceId: resource.id };
    if (resource.kind === "script") {
      if (!mayStart.has(resource.id)) continue;
      const body = resource.body as { description?: string; input?: unknown; output?: unknown };
      const declared = objectSchema(body.input);
      const keyName = keyArgument(declared);
      named.set(resource.id, {
        prefix: "run",
        name: resource.meta.mcp?.name ?? toolName("run", resource.path),
      });
      byResource.set(resource.id, {
        name: resource.meta.mcp?.name ?? toolName("run", resource.path),
        description:
          `Runs the script ${resource.path}. ${body.description ?? ""} Waits a short while for it to end.${retry(keyName)}`
            .replace(/\s+/g, " ")
            .trim(),
        inputSchema: keyed(leanSchema(declared) as Record<string, unknown>, keyName),
        outputSchema: runAnswerSchema(body.output),
        failed: endedBadly,
        effect: "operate",
        resourceId: resource.id,
        permission: "run:write",
        describe: async (args) => ({
          summary: `Run \`${resource.path}\`${await given(args, keyName, declared)}.`,
        }),
        call: async (args, options) => {
          await ctx.authorize("run:write", scope);
          const { key: given, rest: input } = splitKey(args, keyName);
          const key = options?.idempotencyKey ?? given;
          const idempotencyKey = key ? `${via}:${ctx.principal.id}:${key}` : undefined;
          // A repeat with the same key answers with the first run and changes nothing.
          const earlier = idempotencyKey
            ? await db
                .selectFrom("run")
                .select("id")
                .where("workspace_id", "=", workspace.id)
                .where("idempotency_key", "=", idempotencyKey)
                .where(ranBefore("run", idempotencyKey, resource.id, [resource.path]))
                .orderBy("id")
                .executeTakeFirst()
            : undefined;
          if (earlier) return showRun(await ended(() => readRun(earlier.id)), mask === "always");
          const started = await ctx.mutate(async (trx, audit) => {
            const result = await startRun(kernel, trx, {
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              script: resource.path,
              input,
              trigger: { type: "manual", detail: { via, ...contextNow() } },
              startedBy: { type: ctx.principal.type, id: ctx.principal.id },
              ...(idempotencyKey ? { idempotencyKey } : {}),
            });
            await audit({
              action: "run.started",
              targetType: "run",
              targetId: result.run.id,
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              details: {
                script: resource.path,
                via,
                ...contextNow(),
                ...(result.created ? {} : { repeated: true }),
              },
            });
            return result;
          });
          return showRun(await ended(() => readRun(started.run.id)), mask === "always");
        },
      });
    } else {
      const body = resource.body as unknown as FlowBody & { description?: string };
      if (!mayStart.has(resource.id)) continue;
      // The manual trigger may declare what it takes. The first one is the one started.
      const declared = inputOf(resource);
      const keyName = keyArgument(declared);
      named.set(resource.id, {
        prefix: "start",
        name: resource.meta.mcp?.name ?? toolName("start", resource.path),
      });
      byResource.set(resource.id, {
        name: resource.meta.mcp?.name ?? toolName("start", resource.path),
        description:
          `Starts the flow ${resource.path} and waits a short while for it to end. ${body.description ?? ""}${retry(keyName)}`
            .replace(/\s+/g, " ")
            .trim(),
        inputSchema: keyed(leanSchema(declared) as Record<string, unknown>, keyName),
        outputSchema: FLOW_ANSWER_SCHEMA,
        failed: endedBadly,
        effect: "operate",
        resourceId: resource.id,
        permission: "flow_run:write",
        describe: async (args) => ({
          summary: `Start \`${resource.path}\`${await given(args, keyName, declared)}.`,
        }),
        call: async (args, options) => {
          await ctx.authorize("flow_run:write", scope);
          const { key: given, rest: input } = splitKey(args, keyName);
          const key = options?.idempotencyKey ?? given;
          const idempotencyKey = key ? `${via}:${ctx.principal.id}:${key}` : undefined;
          const earlier = idempotencyKey
            ? await db
                .selectFrom("flow_run")
                .select("id")
                .where("workspace_id", "=", workspace.id)
                .where("idempotency_key", "=", idempotencyKey)
                .where(ranBefore("flow_run", idempotencyKey, resource.id, [resource.path]))
                .orderBy("id")
                .executeTakeFirst()
            : undefined;
          if (earlier)
            return showFlowRun(await ended(() => readFlowRun(earlier.id)), mask === "always");
          const started = await ctx.mutate(async (trx, audit) => {
            const result = await startFlowRun(kernel, trx, {
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              flow: resource.path,
              input,
              trigger: { type: "manual", detail: { via, ...contextNow() } },
              startedBy: { type: ctx.principal.type, id: ctx.principal.id },
              ...(idempotencyKey ? { idempotencyKey } : {}),
            });
            await audit({
              action: "flow_run.started",
              targetType: "flow_run",
              targetId: result.flowRun.id,
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              details: {
                flow: resource.path,
                via,
                ...contextNow(),
                ...(result.created ? {} : { repeated: true }),
              },
            });
            return result;
          });
          kickFlow(kernel, started.flowRun.id);
          return showFlowRun(await ended(() => readFlowRun(started.flowRun.id)), mask === "always");
        },
      });
    }
  }

  // MCP lists a tool for each, up to MAX_TOOLS: an outside agent gets no cache, and reads each
  // tool's schema. The assistant is given three tools that take the path instead, so its list
  // stays the same size, and the same bytes, whatever the workspace holds (#371).
  if (via === "mcp") {
    tools.push(...[...byResource.values()].slice(0, MAX_TOOLS));
  } else {
    tools.push(...(await byPath(kernel, ctx, workspace, resources, byResource, contextNow)));
  }

  // A tool's name follows its path. After a rename the name it had still answers, while the
  // alias of the path lasts, and says in its description what to call instead.
  if (via === "mcp" && named.size > 0) {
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

  // Their own run, while they stand in the tenant.
  const mine = async (run: { started_by_type: string; started_by_id: string | null }) =>
    isCaller(ctx.principal, run.started_by_type, run.started_by_id) &&
    (await standsIn(db, ctx.principal, workspace.tenantId));
  // The assistant reads a run with read_run and read_flow_run, which say more: it is not offered
  // these as well (#370).
  if (via === "mcp") {
    tools.push({
      name: "get_run",
      effect: "read",
      description:
        "Reads a run of a script: its status, and its output or error once it has ended.",
      inputSchema: {
        type: "object",
        properties: { runId: { type: "string", description: "The runId a run tool returned." } },
        required: ["runId"],
        additionalProperties: false,
      },
      call: async (input) => {
        const run = await readRun(String(input.runId));
        const own = await mine(run);
        if (!own) await ctx.authorize("run:read", target);
        return showRun(run, !own || mask === "always");
      },
    });
    tools.push({
      name: "get_flow_run",
      effect: "read",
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
        const own = await mine(run);
        if (!own) await ctx.authorize("flow_run:read", target);
        return showFlowRun(run, !own || mask === "always");
      },
    });
  }

  if (await ctx.allowed("approval:read", target)) {
    tools.push({
      name: "list_approvals",
      effect: "read",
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
      effect: "decide",
      permission: "approval:write",
      description:
        "Approves or rejects a waiting approval. Approving lets the flow go on. Rejecting takes the flow down its refused path, or fails the flow if it has none. A rejection needs a comment that says why.",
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
      describe: async (input) => {
        const verb = input.decision === "reject" ? "Reject" : "Approve";
        const node = String(input.node);
        const comment =
          typeof input.comment === "string" && input.comment.trim() !== ""
            ? ` with the comment "${literal(shortened(input.comment))}"`
            : "";
        // The title, masked as the queue shows it, to whom the step lets decide it.
        const step = await db
          .selectFrom("step_run")
          .innerJoin("flow_run", "flow_run.id", "step_run.flow_run_id")
          .select(["step_run.detail", "flow_run.flow_path"])
          .where("step_run.flow_run_id", "=", String(input.flowRunId))
          .where("step_run.node_id", "=", node)
          .where("step_run.item_key", "=", "")
          .where("flow_run.workspace_id", "=", workspace.id)
          .executeTakeFirst();
        const detail = (step?.detail ?? {}) as Record<string, unknown>;
        const memberId = ctx.principal.type === "member" ? ctx.principal.id : null;
        const shown =
          step && typeof detail.title === "string"
            ? await isApprover(db, target, memberId, approversOf(detail))
            : false;
        if (!step || !shown) {
          return {
            summary: `${verb} step ${codeSpan(node)} of the flow run ${codeSpan(String(input.flowRunId))}${comment}.`,
          };
        }
        // The title may hold what a flow's input or a person wrote: shown as it is, never drawn.
        const title = literal(
          shortened(
            approvalTitle(detail.title, await flowKnown(kernel, db, String(input.flowRunId))),
          ),
        );
        return {
          summary: `${verb} "${title}" in \`${step.flow_path}\`, step ${codeSpan(node)}${comment}.`,
        };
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
            via,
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
              via,
              ...contextNow(),
            },
          });
          return result;
        });
        kickFlow(kernel, flowRunId);
        return {
          decided: approve ? "approved" : "rejected",
          flow: decided.flow,
          title:
            mask === "always"
              ? approvalTitle(decided.title, await flowKnown(kernel, db, flowRunId))
              : decided.title,
        };
      },
    });
  }
  // The tenant's figures and health: counts and times, never a row, an input or an output.
  if (await ctx.allowed("figures:read", target)) {
    tools.push({
      name: "get_health",
      effect: "read",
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
      effect: "read",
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

/** A script or flow of the workspace, as `workspaceTools` reads it. */
interface Runnable {
  id: string;
  kind: string;
  path: string;
  body: unknown;
  /** Who keeps it: the console (`ui`) or the repository's code (`code`), for `describe` (#462). */
  ownership: string;
  meta: { source?: { file?: string } } | null;
}

/** The manual trigger a flow is started by, the first one, or none. */
export function manualTrigger(body: unknown): { input?: unknown } | undefined {
  const nodes = Object.values((body as FlowBody | undefined)?.nodes ?? {});
  const first = nodes.find((node) => node.type === "trigger" && node.trigger.type === "manual") as
    | { trigger: { input?: unknown } }
    | undefined;
  return first?.trigger;
}

/** What a script or flow takes: its declared input, or anything at all when it declares none. */
function inputOf(resource: Runnable): Record<string, unknown> {
  if (resource.kind === "script") return objectSchema((resource.body as { input?: unknown }).input);
  const trigger = manualTrigger(resource.body);
  return trigger?.input
    ? objectSchema(trigger.input)
    : { type: "object", additionalProperties: true };
}

/**
 * The scripts the caller may run and the flows they may start by hand, by id: a flow needs a
 * manual trigger. Asked once for all the scripts and once for all the flows, since a list is not
 * a statement or two for each. MCP's tools, the assistant's `run` and `start`, and what
 * `list_resources` marks as runnable all read it (#371, POLISH-013).
 */
export async function startable(
  ctx: Pick<Caller, "allowedMany">,
  target: { tenantId: string; workspaceId: string },
  resources: readonly { id: string; kind: string; body: unknown }[],
): Promise<Set<string>> {
  const may = new Set<string>();
  for (const [kind, permission] of [
    ["script", "run:write"],
    ["flow", "flow_run:write"],
  ] as const) {
    const these = resources.filter(
      (one) => one.kind === kind && (kind === "script" || manualTrigger(one.body) !== undefined),
    );
    if (these.length === 0) continue;
    const answers = await ctx.allowedMany(
      permission,
      these.map((one) => ({ ...target, resourceId: one.id })),
    );
    for (const [index, one] of these.entries()) if (answers[index] === true) may.add(one.id);
  }
  return may;
}

/**
 * The assistant's `run`, `start` and `describe` (#371): one tool for every script, one for every
 * flow, each taking the path, and one that says what a path takes. A call is resolved to the
 * script's or flow's own tool, the one MCP lists, so every check, card, audit entry and run record
 * is that tool's, and a tenant admin's list of what Auto runs unasked still decides by path. A
 * path renamed while its alias lasts is followed to the resource it names now.
 */
async function byPath(
  kernel: Kernel,
  ctx: Caller,
  workspace: WorkspaceRef,
  resources: Runnable[],
  byResource: ReadonlyMap<string, Tool>,
  contextNow: () => Record<string, unknown>,
): Promise<Tool[]> {
  const target = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  // The deployed models, which `run` runs too (#409), for someone who may run them: a model run
  // is asked of the whole workspace, as its route asks it.
  const models = await modelRunner(kernel, ctx, workspace, contextNow);
  if (resources.length === 0 && !models) return [];
  const aliases =
    resources.length === 0
      ? []
      : await kernel.db
          .selectFrom("resource_alias")
          .select(["resource_id", "path"])
          .where("workspace_id", "=", workspace.id)
          .where(
            "resource_id",
            "in",
            resources.map((one) => one.id),
          )
          .where("expires_at", ">", new Date())
          .execute();
  const byId = new Map(resources.map((one) => [one.id, one]));
  const atPath = new Map(resources.map((one) => [one.path, one]));
  for (const alias of aliases) {
    const now = byId.get(alias.resource_id);
    if (now && !atPath.has(alias.path)) atPath.set(alias.path, now);
  }
  const pathOf = (input: Record<string, unknown>) =>
    typeof input.path === "string" ? trimSlashes(input.path.trim()) : "";
  const missing = (path: string) =>
    new HttpError(
      404,
      "not_found",
      `There is no ${models ? "script, flow or model" : "script or flow"} \`${path}\` in this workspace. list_resources lists them.`,
    );

  /** The tool that runs or starts `path`, named as the call was, or why there is none. */
  const resolver =
    (name: "run" | "start", kind: "script" | "flow") => async (call: Record<string, unknown>) => {
      const path = pathOf(call);
      const resource = atPath.get(path);
      // A model is run by `run`, with what reads it or to chosen models (#409), and so is a
      // pipeline, every model in a folder (#673).
      if (models && call.pipeline === true) {
        if (name !== "run") {
          throw new HttpError(400, "validation_failed", `A pipeline is run with run.`);
        }
        return models.resolve(path, call);
      }
      if (!resource && models?.has(path)) {
        if (name !== "run") {
          throw new HttpError(400, "validation_failed", `\`${path}\` is a model: run it with run.`);
        }
        return models.resolve(path, call);
      }
      if (!resource) throw missing(path);
      if (
        call.downstream !== undefined ||
        call.upstream !== undefined ||
        call.to !== undefined ||
        call.range !== undefined
      ) {
        throw new HttpError(
          400,
          "validation_failed",
          `\`${path}\` is a ${resource.kind}: downstream, upstream, to and range are for a model.`,
        );
      }
      if (resource.kind !== kind) {
        throw new HttpError(
          400,
          "validation_failed",
          resource.kind === "script"
            ? `\`${path}\` is a script: run it with run.`
            : `\`${path}\` is a flow: start it with start.`,
        );
      }
      const own = byResource.get(resource.id);
      if (!own) {
        throw new HttpError(
          403,
          "forbidden",
          kind === "flow" && !manualTrigger(resource.body)
            ? `The flow \`${resource.path}\` has no manual trigger, so it cannot be started by hand.`
            : `The person may not ${name} \`${resource.path}\`: that needs \`${kind === "script" ? "run:write" : "flow_run:write"}\`.`,
        );
      }
      const input = (call.input ?? {}) as Record<string, unknown>;
      // The input is checked as the script or trigger declares it, and every problem is said, so
      // the model can correct the call (#371).
      const issues = validateJson(inputOf(resource), input);
      if (issues.length > 0) {
        throw new HttpError(
          400,
          "validation_failed",
          `The input for \`${resource.path}\` does not fit what it takes, so nothing was ${name === "run" ? "run" : "started"}: ${issues
            .slice(0, 10)
            .map((issue) => `${issue.path} ${issue.message}`)
            .join("; ")}. describe says what it takes.`,
        );
      }
      return { tool: { ...own, name }, input };
    };

  const callSchema = (what: string): Record<string, unknown> => ({
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, maxLength: 300, description: `The ${what}'s path.` },
      input: {
        type: "object",
        description: `What the ${what} takes, as describe says. Leave it out when it takes nothing.`,
      },
    },
    required: ["path"],
    additionalProperties: false,
  });
  /** The generic tool only resolves: a call is made with the tool it resolves to. */
  const unresolved = async () => {
    throw new HttpError(
      500,
      "internal_error",
      "A run or start is made by the tool it resolves to.",
    );
  };
  const tools: Tool[] = [];
  const kinds = new Set([...byResource.keys()].map((id) => byId.get(id)?.kind));
  const scripts = kinds.has("script");
  if (scripts || models) {
    const run: Tool & { needs: Needs } = {
      name: "run",
      description: scripts
        ? "Runs a script of this workspace by its path, and waits a short while for it to end. Call describe first unless you know what it takes."
        : "",
      inputSchema: callSchema("script"),
      outputSchema: runAnswerSchema(undefined),
      failed: endedBadly,
      effect: "operate",
      permission: "run:write",
      // A grant on one script is enough; a model run is asked of the whole workspace (#390).
      needs: { any: models ? ["run:write", "model_run:write"] : ["run:write"], paths: true },
      resolve: resolver("run", "script"),
      call: unresolved,
    };
    tools.push(models ? models.extend(run, scripts) : run);
  }
  if (kinds.has("flow")) {
    tools.push({
      name: "start",
      description:
        "Starts a flow of this workspace by its path, through its manual trigger, and waits a short while for it to end. Call describe first unless you know what it takes.",
      inputSchema: callSchema("flow"),
      outputSchema: FLOW_ANSWER_SCHEMA,
      failed: endedBadly,
      effect: "operate",
      permission: "flow_run:write",
      resolve: resolver("start", "flow"),
      call: unresolved,
    });
  }
  tools.push({
    name: "describe",
    effect: "read",
    description:
      "Says what a script or flow of this workspace does, what it takes as input, and what the person may do with it.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", minLength: 1, maxLength: 300 } },
      required: ["path"],
      additionalProperties: false,
    },
    call: async (call) => {
      const path = pathOf(call);
      const resource = atPath.get(path);
      if (!resource) throw missing(path);
      const own = byResource.get(resource.id);
      // What a person may neither read nor run is not there, to them.
      if (!own && !(await ctx.allowed("resource:read", { ...target, resourceId: resource.id }))) {
        throw missing(path);
      }
      const script = resource.kind === "script";
      const verb = script ? "run" : "start";
      const body = resource.body as { description?: string };
      // Whether the person may run or start it, draft it and delete it, and why not (#390): the
      // checks `can_i` and the draft tools make.
      // One kept in the repository is changed there, and that is said before a draft is tried
      // (#462), unless a take-over waits in a draft over it.
      const [standing, drafted] = await Promise.all([
        standingIn(kernel, ctx, workspace),
        kernel.db
          .selectFrom("resource_draft")
          .select("deleted")
          .where("workspace_id", "=", workspace.id)
          .where("path", "=", resource.path)
          .executeTakeFirst(),
      ]);
      const there = {
        kind: resource.kind,
        body: resource.body,
        path: resource.path,
        inRepository: inRepository(resource),
        drafted: drafted !== undefined && !drafted.deleted,
      };
      const [draft, remove] = await Promise.all([
        editAnswer(standing, "draft", there),
        editAnswer(standing, "delete", there),
      ]);
      const mayNot: Record<string, string> = {};
      if (!own) {
        mayNot[verb] =
          !script && !manualTrigger(resource.body)
            ? "it has no manual trigger: it starts only on its own triggers"
            : `it needs \`${script ? "run:write" : "flow_run:write"}\``;
      }
      if (draft.may === "no") mayNot.draft = draft.why;
      if (remove.may === "no") mayNot.delete = remove.why;
      return {
        path: resource.path,
        kind: resource.kind,
        ...(resource.path !== path ? { renamedFrom: path } : {}),
        ...(body.description ? { description: body.description } : {}),
        managedIn: resource.ownership === "code" ? "repository" : "console",
        input: modelSchema(inputOf(resource)) as JSONValue,
        may: [
          ...(own ? [verb] : []),
          ...(draft.may === "yes" ? ["draft"] : []),
          ...(remove.may === "yes" ? ["delete"] : []),
        ],
        ...(Object.keys(mayNot).length > 0 ? { mayNot } : {}),
      };
    },
  });
  return tools;
}

/**
 * Whether the caller may start scripts or flows across the workspace, as the `agent_runner`
 * role given for the whole workspace lets it. That is enough to connect: the tools offered
 * are the ones it may start, and nothing of the workspace is read.
 */
export async function mayStartHere(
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
