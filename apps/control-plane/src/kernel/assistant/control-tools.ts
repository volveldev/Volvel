/**
 * The assistant cancels runs, and pauses or resumes triggers (#377, decision 0010, 3), in the
 * workspace the person has open, through the code the API routes run (`cancel-one.ts`,
 * `trigger-pauses.ts`) and with the person's own permissions.
 *
 * - `cancel_run` and `cancel_flow_run` have the effect `cancel`: they wait on a card in both
 *   modes, Auto too, because canceling cannot be undone and can leave work half done. The card
 *   says what the run has done so far.
 * - `pause_trigger` and `resume_trigger` have the effect `operate`. A pause names no flow or
 *   script a tenant admin could list, so in Auto it still waits on a card.
 *
 * Before a card is drawn (`describe`), each checks what it can without writing: the permission,
 * that the run or trigger is there, and that there is something to do. A refusal there is the
 * model's answer, and no card is drawn.
 */
import { boundInside } from "../authorize.js";
import { conflict, forbiddenBecause, HttpError, notFound } from "../errors.js";
import { cancelOneFlowRun, cancelOneRun, type RunAt, runTarget } from "../execution/cancel-one.js";
import {
  findTrigger,
  heldBy,
  pauseTrigger,
  resumeTrigger,
  type TriggerAt,
} from "../execution/trigger-pauses.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { shortened } from "../tools/words.js";
import type { AssistantTool, Caller, ToolSource } from "./tools.js";

/** What every cancel card ends with (POLISH-010): the one thing the person must know. */
export const NO_UNDO = "Canceling cannot be undone, and what it already did stays done.";

/** How long ago `from` was, in words: "40 seconds", "3 minutes", "2 hours", "5 days". */
export function sinceWords(from: Date, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - from.getTime()) / 1000));
  const [count, unit] =
    seconds < 60
      ? [seconds, "second"]
      : seconds < 3600
        ? [Math.floor(seconds / 60), "minute"]
        : seconds < 86_400
          ? [Math.floor(seconds / 3600), "hour"]
          : [Math.floor(seconds / 86_400), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** Names as code, the first `most` of them, then how many more. */
const named = (names: string[], most = 5) => {
  const shown = names.slice(0, most).map((name) => `\`${name}\``);
  const more = names.length - shown.length;
  const list = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
  return more > 0 ? `${shown.join(", ")} and ${more} more` : (list ?? "");
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** A permission refused, said in words the model can pass on. */
export async function sayingWhy<T>(words: string, check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 403) throw forbiddenBecause(words);
    throw error;
  }
}

/** A trigger in words: "the schedule `reports/nightly`", or a flow's trigger node. */
function triggerWords(at: TriggerAt, type: string): string {
  if (at.node) return `the trigger \`${at.node}\` of the flow \`${at.path}\``;
  const kind =
    { schedule: "schedule", webhook: "webhook", event: "event trigger", form: "form" }[type] ??
    "trigger";
  return `the ${kind} \`${at.path}\``;
}

/** What a pause holds back, by the kind of trigger, as the Triggers screen says it. */
const PAUSE_HOLDS: Record<string, string> = {
  schedule:
    "Nothing it would start is started until it is resumed. A time that comes due while it is paused fires once when it is resumed.",
  webhook:
    "Nothing it would start is started until it is resumed. A request that comes while it is paused is refused, and the refusal is recorded.",
};
const PAUSE_HOLDS_ANY = "Nothing it would start is started until it is resumed.";

export const controlTools: ToolSource = async (kernel, caller, workspace) => {
  if (!workspace) return [];
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const inside = () => boundInside(kernel.db, caller.principal, at.tenantId, at.workspaceId);
  const tools: AssistantTool[] = [];
  if ((await caller.allowed("run:write", at)) || (await inside())) {
    tools.push(cancelRunTool(kernel, caller, workspace));
  }
  if ((await caller.allowed("flow_run:write", at)) || (await inside())) {
    tools.push(cancelFlowRunTool(kernel, caller, workspace));
  }
  if (await caller.allowed("trigger:write", at)) {
    tools.push(...triggerTools(kernel, caller, workspace));
  }
  return tools;
};

const RUN_ID = { type: "string", minLength: 1, maxLength: 64 };

function cancelRunTool(kernel: Kernel, caller: Caller, workspace: WorkspaceRef): AssistantTool {
  const { db } = kernel;
  const runAt = (input: Record<string, unknown>): RunAt => ({
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    id: String(input.runId),
  });
  /** The run, once the person may cancel it, or why not: as the route asks it, and in words. */
  const allowedRun = async (input: Record<string, unknown>) => {
    const one = runAt(input);
    await sayingWhy(
      `You may not cancel the run \`${one.id}\`: that needs \`run:write\`.`,
      async () => caller.authorize("run:write", await runTarget(db, "run", one)),
    );
    const run = await db
      .selectFrom("run")
      .select([
        "id",
        "script_path",
        "status",
        "attempt",
        "max_attempts",
        "created_at",
        "started_at",
        "flow_run_id",
        "step_node",
      ])
      .where("id", "=", one.id)
      .where("workspace_id", "=", workspace.id)
      .executeTakeFirst();
    if (!run) throw notFound(`The run \`${one.id}\` in \`${workspace.slug}\``);
    if (run.status !== "queued" && run.status !== "running") {
      throw conflict(
        `The run \`${one.id}\` already ${run.status === "cancelled" ? "was canceled" : run.status}, so there is nothing to cancel.`,
      );
    }
    return run;
  };
  return {
    name: "cancel_run",
    effect: "cancel",
    permission: "run:write",
    description:
      "Cancels a run of a script that is queued or running, in the workspace the person has open. It always asks the person first. A running script stops at its next heartbeat; what it already did stays done.",
    inputSchema: {
      type: "object",
      properties: { runId: RUN_ID },
      required: ["runId"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const run = await allowedRun(input);
      let sofar: string;
      if (run.status === "queued") {
        sofar = `It has not started: it has waited in the queue for ${sinceWords(run.created_at)}.`;
      } else {
        const lines = await db
          .selectFrom("run_log")
          .select((eb) => eb.fn.countAll<string>().as("count"))
          .where("run_id", "=", run.id)
          .executeTakeFirst();
        const attempt =
          run.max_attempts > 1 ? `, attempt ${run.attempt} of ${run.max_attempts}` : "";
        sofar = `It has been running for ${sinceWords(run.started_at ?? run.created_at)}${attempt}, and has written ${plural(Number(lines?.count ?? 0), "log line")}.`;
      }
      const step = run.flow_run_id
        ? ` It is the step \`${run.step_node ?? "?"}\` of the flow run \`${run.flow_run_id}\`.`
        : "";
      return {
        summary: `Cancel the run \`${run.id}\` of \`${run.script_path}\`. ${sofar}${step} ${NO_UNDO}`,
      };
    },
    call: async (input) => {
      await allowedRun(input);
      const run = await cancelOneRun(kernel, caller, runAt(input));
      return { runId: run.id, script: run.script_path, status: "cancelled" };
    },
  };
}

function cancelFlowRunTool(kernel: Kernel, caller: Caller, workspace: WorkspaceRef): AssistantTool {
  const { db } = kernel;
  const runAt = (input: Record<string, unknown>): RunAt => ({
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    id: String(input.flowRunId),
  });
  const allowedRun = async (input: Record<string, unknown>) => {
    const one = runAt(input);
    await sayingWhy(
      `You may not cancel the flow run \`${one.id}\`: that needs \`flow_run:write\`.`,
      async () => caller.authorize("flow_run:write", await runTarget(db, "flow_run", one)),
    );
    const run = await db
      .selectFrom("flow_run")
      .select(["id", "flow_path", "status", "created_at"])
      .where("id", "=", one.id)
      .where("workspace_id", "=", workspace.id)
      .executeTakeFirst();
    if (!run) throw notFound(`The flow run \`${one.id}\` in \`${workspace.slug}\``);
    if (run.status !== "running") {
      throw conflict(
        `The flow run \`${one.id}\` already ${run.status === "cancelled" ? "was canceled" : run.status}, so there is nothing to cancel.`,
      );
    }
    return run;
  };
  return {
    name: "cancel_flow_run",
    effect: "cancel",
    permission: "flow_run:write",
    description:
      "Cancels a flow run that is in progress, with the steps it has going, in the workspace the person has open. It always asks the person first. What the steps that ended did stays done.",
    inputSchema: {
      type: "object",
      properties: { flowRunId: RUN_ID },
      required: ["flowRunId"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const run = await allowedRun(input);
      const steps = await db
        .selectFrom("step_run")
        .select(["node_id", "status", "detail"])
        .where("flow_run_id", "=", run.id)
        .orderBy("started_at")
        .execute();
      /** Each step once, by its node, for a step that ran over many items. */
      const nodes = (status: string[]) => [
        ...new Set(steps.filter((one) => status.includes(one.status)).map((one) => one.node_id)),
      ];
      const ended = nodes(["succeeded", "failed", "skipped"]);
      const approvals = nodes(["waiting"]).filter((node) =>
        steps.some(
          (one) =>
            one.node_id === node &&
            typeof (one.detail as Record<string, unknown> | null)?.title === "string",
        ),
      );
      const waiting = nodes(["waiting"]).filter((node) => !approvals.includes(node));
      const going = nodes(["running"]);
      const parts = [
        ended.length > 0
          ? `${plural(ended.length, "step")} ended (${named(ended)})`
          : "no step has ended yet",
        ...(going.length > 0 ? [`${named(going)} ${going.length === 1 ? "is" : "are"} going`] : []),
        ...(approvals.length > 0
          ? [`${named(approvals)} ${approvals.length === 1 ? "waits" : "wait"} for an approval`]
          : []),
        ...(waiting.length > 0
          ? [`${named(waiting)} ${waiting.length === 1 ? "waits" : "wait"}`]
          : []),
      ];
      const sofar =
        parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
      const withIt =
        going.length + approvals.length + waiting.length > 0
          ? " The steps in progress are canceled with it."
          : "";
      return {
        summary: `Cancel the flow run \`${run.id}\` of \`${run.flow_path}\`. It started ${sinceWords(run.created_at)} ago; so far ${sofar}.${withIt} ${NO_UNDO}`,
      };
    },
    call: async (input) => {
      await allowedRun(input);
      const run = await cancelOneFlowRun(kernel, caller, runAt(input));
      return { flowRunId: run.id, flow: run.flow_path, status: "cancelled" };
    },
  };
}

const TRIGGER_INPUT = {
  path: { type: "string", minLength: 1, maxLength: 500, description: "The trigger's path." },
  node: {
    type: "string",
    maxLength: 200,
    description: "For a trigger inside a flow: its node. The path is then the flow's.",
  },
};

function triggerTools(kernel: Kernel, caller: Caller, workspace: WorkspaceRef): AssistantTool[] {
  const triggerAt = (input: Record<string, unknown>): TriggerAt => ({
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    path: String(input.path),
    node: typeof input.node === "string" ? input.node : "",
  });
  const where = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  /** The trigger, once the person may pause it, or why not. */
  const allowedTrigger = async (one: TriggerAt) => {
    await sayingWhy(
      `You may not pause or resume triggers in \`${workspace.slug}\`: that needs \`trigger:write\`.`,
      () => caller.authorize("trigger:write", where),
    );
    try {
      return await findTrigger(kernel.db, one);
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404) {
        throw new HttpError(
          404,
          "not_found",
          `There is no trigger \`${one.path}\`${one.node ? ` with the node \`${one.node}\`` : ""} deployed in \`${workspace.slug}\`.`,
        );
      }
      throw error;
    }
  };
  /** What the trigger page is, for the done card's link. */
  const answer = (one: TriggerAt, paused: boolean, held?: string | null) => ({
    trigger: one.path,
    ...(one.node ? { node: one.node } : {}),
    paused,
    ...(held ? { stillHeldBy: held } : {}),
  });
  const pause: AssistantTool = {
    name: "pause_trigger",
    effect: "operate",
    permission: "trigger:write",
    description:
      "Pauses one schedule, webhook, event trigger or form, or a flow's trigger node, in the workspace the person has open, so it starts nothing until it is resumed. It asks the person first. The pause outlives deploys.",
    inputSchema: {
      type: "object",
      properties: {
        ...TRIGGER_INPUT,
        reason: {
          type: "string",
          maxLength: 500,
          description: "Why, shown to everyone in the workspace.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const one = triggerAt(input);
      const found = await allowedTrigger(one);
      const words = triggerWords(one, found.type);
      if (found.paused_at) {
        throw conflict(
          `${words[0]?.toUpperCase()}${words.slice(1)} is already paused, since ${sinceWords(found.paused_at)} ago.`,
        );
      }
      const why =
        typeof input.reason === "string" && input.reason.trim() !== ""
          ? ` Why, shown to everyone here: "${shortened(input.reason)}"${/[.!?]$/.test(shortened(input.reason)) ? "" : "."}`
          : "";
      const held = await heldBy(kernel, workspace.id);
      const already =
        held === "instance"
          ? " Every trigger of the instance is paused already: this pause still holds it once that is lifted."
          : held === "workspace"
            ? " The workspace's triggers are paused already: this pause still holds it once they are resumed."
            : "";
      return {
        summary: `Pause ${words}, which starts \`${found.target_path}\`. ${PAUSE_HOLDS[found.type] ?? PAUSE_HOLDS_ANY}${already}${why}`,
      };
    },
    call: async (input) => {
      const one = triggerAt(input);
      await allowedTrigger(one);
      const reason = typeof input.reason === "string" ? input.reason : undefined;
      await pauseTrigger(kernel, caller, one, reason);
      return answer(one, true);
    },
  };
  const resume: AssistantTool = {
    name: "resume_trigger",
    effect: "operate",
    permission: "trigger:write",
    description:
      "Resumes one trigger that was paused by itself, in the workspace the person has open. It asks the person first. A pause on the whole workspace or the instance stays.",
    inputSchema: {
      type: "object",
      properties: TRIGGER_INPUT,
      required: ["path"],
      additionalProperties: false,
    },
    describe: async (input) => {
      const one = triggerAt(input);
      const found = await allowedTrigger(one);
      const words = triggerWords(one, found.type);
      if (!found.paused_at) {
        throw conflict(
          `${words[0]?.toUpperCase()}${words.slice(1)} is not paused by itself, so there is nothing to resume.`,
        );
      }
      const held = await heldBy(kernel, workspace.id);
      const after =
        held === "instance"
          ? " The instance's pause on every trigger stays, so it still starts nothing until an operator lifts it."
          : held === "workspace"
            ? " The workspace's pause stays, so it still starts nothing until that is lifted too."
            : found.type === "schedule"
              ? " A time that came due while it was paused fires once now."
              : "";
      return {
        summary: `Resume ${words}, which starts \`${found.target_path}\`, paused ${sinceWords(found.paused_at)} ago.${after}`,
      };
    },
    call: async (input) => {
      const one = triggerAt(input);
      await allowedTrigger(one);
      await resumeTrigger(caller, one);
      return answer(one, false, await heldBy(kernel, workspace.id));
    },
  };
  return [pause, resume];
}
