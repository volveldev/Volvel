/**
 * The assistant's tools (#262, decision 0010): where they come from, which of them wait for the
 * person, and the `Caller` they run with. The tools are the ones MCP offers, from the one shared
 * list (#265), plus the assistant's own (#263, #264, #266), each added here as a source.
 */
import type { JSONValue, ToolEffect, ToolSpec } from "@volvel/assistant";
import { type AssistantMode, sql } from "@volvel/db";
import { MODEL_KIND, validateJson } from "@volvel/manifest";
import type { Db } from "../audit.js";
import { boundInside } from "../authorize.js";
import { HttpError } from "../errors.js";
import type { RequestContext, WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import type { Tool } from "../tools/tool.js";
import { inputWords } from "../tools/words.js";
import { type Caller, mayStartHere, workspaceTools } from "../tools/workspace-tools.js";
import { askTools } from "./ask.js";
import { bindingTools } from "./binding-tools.js";
import { canITools } from "./can-i.js";
import { controlTools } from "./control-tools.js";
import { dashboardTools } from "./dashboard-tools.js";
import { deleteTools } from "./delete-tools.js";
import { docsAndScreenTools } from "./docs-tools.js";
import { draftTools } from "./draft-tools.js";
import { type Needs, standingIn, usableTools } from "./may.js";
import { readTools } from "./read-tools.js";

export type { Caller };

/** A tool as the assistant is given it. */
export interface AssistantTool extends Tool {
  /**
   * What a call will do, in the platform's words, for the card the person confirms. Written by
   * each tool that does not only read (#265, #266); `summaryOf` says it plainly otherwise.
   */
  describe?: (input: Record<string, unknown>) => Summary | Promise<Summary>;
  /**
   * Properties the tool takes that its schema, as a provider is given it, leaves out, because
   * the system text says them once for every tool (#370): a reading tool's `workspace`. A call
   * that names one is still checked against the whole `inputSchema`.
   */
  unsaid?: readonly string[];
  /**
   * What the person must hold in the workspace they have open for the tool to be any use to them
   * (#390). A tool they can never use there is left out of the list, so the model never proposes
   * what will be refused. Each call is still checked. Nothing declared: always offered.
   */
  needs?: Needs;
  /**
   * A tool whose card has a secure field (#379): the person types a password or other secret
   * there, and it comes with Do it, from the browser to this instance, as the call's `secret`. It
   * is never in the input, so it is never sent to a provider, kept in the conversation, or audited.
   */
  takesSecret?: true;
  /**
   * What the turn's line says while a read runs, when it says more than the tool's own words
   * (POLISH-001): a read of a data source only workers reach asks a worker of its pool, which may
   * take a while (decision 0024 §6). Never refuses: nothing to say is `undefined`.
   */
  waiting?: (input: Record<string, unknown>) => Promise<string | undefined>;
}

/** A tool as a provider is told of it: its name, description and schema, less what is `unsaid`. */
export function toolSpec(tool: AssistantTool): ToolSpec {
  const { name, description, inputSchema, unsaid = [] } = tool;
  if (unsaid.length === 0) return { name, description, inputSchema };
  const properties = Object.fromEntries(
    Object.entries((inputSchema.properties ?? {}) as Record<string, unknown>).filter(
      ([key]) => !unsaid.includes(key),
    ),
  );
  return { name, description, inputSchema: { ...inputSchema, properties } };
}

/** What a card says a call will do, and the change it makes, for a draft (#266). */
export interface Summary {
  summary: string;
  diff?: JSONValue;
}

/**
 * The conversation a reply is in, for the tools that read what it keeps (#263's `where_am_i`),
 * and once the person pressed **Do it**, or Auto ran a call by itself, the action. A tool that
 * writes adds them to what it writes (decision 0010, 1, #265). The loop sets `actionId` and
 * `mode` for the call it runs, so the same object is read when the call writes.
 */
export interface ToolChat {
  conversationId: string;
  tenantId: string;
  actionId?: string | undefined;
  /** `auto` while Auto runs a call by itself (#288): its audit entry and run say so. */
  mode?: "auto" | undefined;
}

/** How a chat runs its tools (decision 0010, 3): every change on a card, or Auto (#288). */
export type ChatMode = AssistantMode;

/**
 * What a call of each effect does in each mode: the one table every gate reads (decision 0010, 3,
 * POLISH-013). `runs`: at once, by itself. `asks`: it waits on a card for Do it. `listed`: it runs
 * by itself when a tenant admin listed its flow, script or model (each model, for a run of several),
 * and asks otherwise. `pauses`: the
 * question waits for the person's answer.
 */
export const GATE: Record<ChatMode, Record<ToolEffect, "runs" | "asks" | "listed" | "pauses">> = {
  ask_first: {
    read: "runs",
    draft: "asks",
    code: "asks",
    operate: "asks",
    decide: "asks",
    cancel: "asks",
    share: "asks",
    remove: "asks",
    bind: "asks",
    ask: "pauses",
  },
  auto: {
    read: "runs",
    draft: "runs",
    // A draft of code is read by a worker, which runs it, once it is saved: it always asks.
    code: "asks",
    operate: "listed",
    decide: "asks",
    // Cancelling a run cannot be undone and can leave work half done: it always asks (#377).
    cancel: "asks",
    // Sharing shows the person's dashboard, and the rows it reads, to others: it always asks (#380).
    share: "asks",
    remove: "asks",
    // A binding takes a password only the person types, on the card: Auto never binds (#379).
    bind: "asks",
    ask: "pauses",
  },
};

/**
 * The resources a call of `tool` runs that are not listed: none when every one is. A call that
 * names no resource has nothing that could be listed, so it gives `undefined`.
 */
export function unlistedOf(
  tool: Pick<Tool, "resourceId" | "runs">,
  listed: ReadonlySet<string>,
): { resourceId: string; path: string }[] | undefined {
  const runs =
    tool.runs ?? (tool.resourceId !== undefined ? [{ resourceId: tool.resourceId, path: "" }] : []);
  if (runs.length === 0) return undefined;
  return runs.filter((one) => !listed.has(one.resourceId));
}

/**
 * For a card in Auto, of a run of models that waits because some are not listed (#497): which
 * ones, in a sentence after the card's own words. Nothing for a flow or script, whose card says
 * only what it runs, or outside Auto.
 */
export function unlistedWords(
  tool: Pick<Tool, "effect" | "resourceId" | "runs">,
  mode: ChatMode,
  listed: ReadonlySet<string>,
): string | undefined {
  if (GATE[mode]?.[tool.effect] !== "listed" || !tool.runs) return undefined;
  const unlisted = unlistedOf(tool, listed) ?? [];
  if (unlisted.length === 0) return undefined;
  const named = unlisted.map((one) => `\`${one.path}\``);
  const words =
    named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : named[0];
  return tool.runs.length === 1
    ? `Auto asks first: ${words} is not listed to run without asking.`
    : unlisted.length === tool.runs.length
      ? "Auto asks first: none of these models is listed to run without asking."
      : `Auto asks first: ${words} ${unlisted.length === 1 ? "is" : "are"} not listed to run without asking.`;
}

/**
 * What the loop does with a call of `tool` in `mode`: run it now, or keep it waiting for the
 * person. `listed` holds the flows, scripts and models a tenant admin lets the assistant run
 * without asking; a call that runs several models (`runs`) runs by itself only when each one is
 * listed (#497). A tool with no effect it knows waits.
 */
export function gateOf(
  tool: Pick<Tool, "effect" | "resourceId" | "runs">,
  mode: ChatMode = "ask_first",
  listed: ReadonlySet<string> = new Set(),
): "runs" | "waits" {
  const rule = GATE[mode]?.[tool.effect];
  if (rule === "runs") return "runs";
  if (rule === "listed" && unlistedOf(tool, listed)?.length === 0) return "runs";
  return "waits";
}

/**
 * What a tenant admin lets the assistant run without asking, in Auto (#288), by resource id: the
 * flows, scripts and models listed one by one, and each model deployed now under a listed model
 * folder (#497). A model is kept by its id, so a renamed one stays listed and a removed one goes.
 */
export async function unaskedRuns(db: Db, tenantId: string): Promise<Set<string>> {
  const [rows, inFolders] = await Promise.all([
    db
      .selectFrom("assistant_unasked_run")
      .select("resource_id")
      .where("tenant_id", "=", tenantId)
      .execute(),
    db
      .selectFrom("assistant_unasked_folder as f")
      .innerJoin("resource as r", (join) =>
        join
          .onRef("r.workspace_id", "=", "f.workspace_id")
          .on("r.kind", "=", MODEL_KIND)
          .on(sql<boolean>`starts_with(r.path, f.path || '/')`),
      )
      .select("r.id as resource_id")
      .where("f.tenant_id", "=", tenantId)
      .execute(),
  ]);
  return new Set([...rows, ...inFolders].map((row) => row.resource_id));
}

/** Whether a call of `tool` waits for the person, in `mode`. */
export const asks = (
  tool: Pick<Tool, "effect" | "resourceId" | "runs">,
  mode: ChatMode = "ask_first",
  listed?: ReadonlySet<string>,
): boolean => gateOf(tool, mode, listed) === "waits";

/** One place the assistant's tools come from, for a person in a workspace (or none). */
export type ToolSource = (
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef | undefined,
  chat?: ToolChat,
) => Promise<AssistantTool[]>;

/**
 * The workspace's tools, from the one list MCP offers too (#265), to someone who could connect to
 * its MCP endpoint: someone who reads the workspace, starts something in it, or holds a grant
 * inside it. Called as the assistant: every run is masked, the person's own too (decision 0010, 5).
 */
const workspaceSource: ToolSource = async (kernel, caller, workspace, chat) => {
  if (!workspace) return [];
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const reachable =
    (await caller.allowed("workspace:read", at)) ||
    (await boundInside(kernel.db, caller.principal, workspace.tenantId, workspace.id)) ||
    (await mayStartHere(
      (permission, target) => caller.allowed(permission, target),
      at.tenantId,
      at.workspaceId,
    ));
  return reachable
    ? workspaceTools(kernel, caller, workspace, { via: "assistant", mask: "always", context: chat })
    : [];
};

/** Where the assistant's tools come from. The tools of #263 to #266 are added here; tests add their own. */
export const TOOL_SOURCES: ToolSource[] = [
  workspaceSource,
  readTools,
  draftTools,
  controlTools,
  dashboardTools,
  deleteTools,
  bindingTools,
  docsAndScreenTools,
  canITools,
  askTools,
];

/**
 * The person's tools now: the first of each name, from every source, less those they can never
 * use in the workspace they have open (#390, `needs`).
 */
export async function assistantTools(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef | undefined,
  chat?: ToolChat,
): Promise<AssistantTool[]> {
  const all = (
    await Promise.all(TOOL_SOURCES.map((source) => source(kernel, caller, workspace, chat)))
  ).flat();
  const seen = new Set<string>();
  return offeredTo(
    kernel,
    caller,
    workspace,
    all.filter((tool) => !seen.has(tool.name) && seen.add(tool.name)),
  );
}

/** Of `tools`, those the person can ever use in `workspace`: what each `needs`, held (#390). */
export async function offeredTo(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef | undefined,
  tools: readonly AssistantTool[],
): Promise<AssistantTool[]> {
  return usableTools(workspace ? await standingIn(kernel, caller, workspace) : undefined, tools);
}

/**
 * The `Caller` the tools run with: the person's own request context, so every check is theirs.
 * Every audit entry a tool writes says it was done through the assistant, in which conversation,
 * for which action, and `mode: "auto"` for what Auto ran by itself (decision 0010, 1). `at` is
 * read when the call writes, so the loop can name the action it runs.
 */
export function assistantCaller(
  ctx: RequestContext,
  at: Pick<ToolChat, "conversationId" | "actionId" | "mode">,
): Caller {
  return {
    principal: ctx.principal,
    allowed: (permission, target) => ctx.allowed(permission, target),
    allowedMany: (permission, targets) => ctx.allowedMany(permission, targets),
    authorize: (permission, target) => ctx.authorize(permission, target),
    mutate: (change, first) =>
      ctx.mutate(
        (trx, audit) =>
          change(trx, (input) =>
            audit({
              ...input,
              details: {
                ...input.details,
                via: "assistant",
                conversationId: at.conversationId,
                ...(at.actionId ? { actionId: at.actionId } : {}),
                ...(at.mode ? { mode: at.mode } : {}),
              },
            }),
          ),
        first,
      ),
  };
}

/**
 * What a call will do, for the person's card: the tool's own words, or plainly which tool with
 * what, each value in words, cut to 80 characters, and a secret-named one hidden. The whole input
 * is kept on the action.
 */
export async function summaryOf(
  tool: AssistantTool,
  input: Record<string, unknown>,
): Promise<Summary> {
  const own = await tool.describe?.(input);
  if (own) return own;
  return { summary: `Use \`${tool.name}\`${inputWords(input)}.` };
}

/**
 * What is wrong with a call's input, in words for the model, or nothing. A provider may send an
 * input that is not JSON, or one cut short; it is never run.
 */
export function inputProblem(tool: AssistantTool, input: JSONValue): string | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return `The input for ${tool.name} must be a JSON object, and it was not. Nothing was run.`;
  }
  const issues = validateJson(tool.inputSchema, input);
  if (issues.length === 0) return undefined;
  return `The input for ${tool.name} does not fit its schema, so nothing was run: ${issues
    .slice(0, 10)
    .map((issue) => `${issue.path} ${issue.message}`)
    .join("; ")}.`;
}

/**
 * The tool a call is made with, and its input: the tool called, or, for `run` and `start`, the
 * script's or flow's own tool and the input it is given (#371). Every gate reads what this
 * returns. What is wrong with the call is said in words for the model, and nothing runs.
 */
export async function resolveCall(
  tool: AssistantTool,
  input: JSONValue,
): Promise<{ tool: AssistantTool; input: Record<string, unknown> } | { problem: string }> {
  const problem = inputProblem(tool, input);
  if (problem) return { problem };
  const given = input as Record<string, unknown>;
  if (!tool.resolve) return { tool, input: given };
  try {
    const resolved = await tool.resolve(given);
    return { tool: resolved.tool as AssistantTool, input: resolved.input };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) return { problem: error.message };
    throw error;
  }
}
