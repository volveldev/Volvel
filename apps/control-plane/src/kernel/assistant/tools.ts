/**
 * The assistant's tools (#262, decision 0010): where they come from, which of them wait for the
 * person, and the `Caller` they run with. The tools are the ones MCP offers, from the one shared
 * list (#265), plus the assistant's own (#263, #264, #266), each added here as a source.
 */
import type { JSONValue, ToolEffect } from "@volvel/assistant";
import { validateJson } from "@volvel/manifest";
import { type Caller, mayStartHere, toolsFor } from "../../routes/mcp.js";
import type { Tool } from "../../routes/mcp-server.js";
import { boundInside } from "../authorize.js";
import { isSecretKey, REDACTED } from "../execution/redact.js";
import type { RequestContext, WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { docsAndScreenTools } from "./docs-tools.js";

export type { Caller };

/** A tool as the assistant is given it. */
export interface AssistantTool extends Tool {
  /**
   * What a call will do, in the platform's words, for the card the person confirms. Written by
   * each tool that does not only read (#265, #266); `summaryOf` says it plainly otherwise.
   */
  describe?: (input: Record<string, unknown>) => { summary: string; diff?: JSONValue };
}

/** How a chat runs its tools. #288 adds `auto`. */
export type ChatMode = "ask_first";

/** What a call of each effect does in each mode: the one table every gate reads (decision 0010, 3). */
export const GATE: Record<ChatMode, Record<ToolEffect, "runs" | "asks">> = {
  ask_first: { read: "runs", draft: "asks", operate: "asks", decide: "asks", remove: "asks" },
};

/** Whether a call of `tool` waits for the person. A tool with no effect it knows waits. */
export const asks = (tool: Pick<Tool, "effect">, mode: ChatMode = "ask_first"): boolean =>
  GATE[mode][tool.effect] !== "runs";

/** The conversation a reply is in, for the tools that read what it keeps (#263's `where_am_i`). */
export interface ToolChat {
  conversationId: string;
  tenantId: string;
}

/** One place the assistant's tools come from, for a person in a workspace (or none). */
export type ToolSource = (
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef | undefined,
  chat?: ToolChat,
) => Promise<AssistantTool[]>;

/**
 * The workspace's tools, as MCP offers them, to someone who could connect to its MCP endpoint:
 * someone who reads the workspace, starts something in it, or holds a grant inside it.
 */
const workspaceTools: ToolSource = async (kernel, caller, workspace) => {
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
  return reachable ? toolsFor(kernel, caller, workspace) : [];
};

/** Where the assistant's tools come from. The tools of #263 to #266 are added here; tests add their own. */
export const TOOL_SOURCES: ToolSource[] = [workspaceTools, docsAndScreenTools];

/** The person's tools now: the first of each name, from every source. */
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
  return all.filter((tool) => !seen.has(tool.name) && seen.add(tool.name));
}

/**
 * The `Caller` the tools run with: the person's own request context, so every check is theirs.
 * Every audit entry a tool writes says it was done through the assistant, in which conversation,
 * and for which confirmed action (decision 0010, 1).
 */
export function assistantCaller(
  ctx: RequestContext,
  at: { conversationId: string; actionId?: string },
): Caller {
  return {
    principal: ctx.principal,
    allowed: (permission, target) => ctx.allowed(permission, target),
    allowedMany: (permission, targets) => ctx.allowedMany(permission, targets),
    authorize: (permission, target) => ctx.authorize(permission, target),
    mutate: (change) =>
      ctx.mutate((trx, audit) =>
        change(trx, (input) =>
          audit({
            ...input,
            details: {
              ...input.details,
              via: "assistant",
              conversationId: at.conversationId,
              ...(at.actionId ? { actionId: at.actionId } : {}),
            },
          }),
        ),
      ),
  };
}

/** The longest an input's value is shown in a summary. The whole input is kept on the action. */
const SHOWN_MAX = 80;

const shorten = (text: string) =>
  [...text].length <= SHOWN_MAX ? text : `${[...text].slice(0, SHOWN_MAX - 1).join("")}…`;

const shown = (key: string, value: unknown): string => {
  if (isSecretKey(key)) return REDACTED;
  if (typeof value === "string") return shorten(value);
  return shorten(JSON.stringify(value) ?? "null");
};

/**
 * What a call will do, for the person's card: the tool's own words, or plainly which tool with
 * what, each value cut to 80 characters and a secret-named one hidden.
 */
export function summaryOf(
  tool: AssistantTool,
  input: Record<string, unknown>,
): { summary: string; diff?: JSONValue } {
  const own = tool.describe?.(input);
  if (own) return own;
  const given = Object.entries(input).map(([key, value]) => `${key} ${shown(key, value)}`);
  return {
    summary: `Use \`${tool.name}\`${given.length > 0 ? ` with ${given.join(", ")}` : ""}.`,
  };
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
