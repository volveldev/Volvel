import type { ToolEffect } from "@volvel/assistant";

/**
 * A tool, as the assistant and the MCP server both serve it. The kernel defines the tools; the
 * MCP route (`routes/mcp-server.ts`) and the assistant only serve them (#439: the kernel does not
 * depend on the routes).
 */
export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** What the tool answers, as structured content alongside the text. */
  outputSchema?: Record<string, unknown>;
  /**
   * `idempotencyKey` makes a repeat answer with the first call's work, when the input names no
   * key of its own: the assistant passes a confirmed action's id (#262). `proposal` is the change
   * the person confirmed, as `describe` wrote it: a draft tool saves over the revision it read
   * then (#266). `secret` is what the person typed in the card's secure field (#379): it comes from
   * the browser with Do it, is never part of the input, and is never kept, returned or logged.
   */
  call: (
    input: Record<string, unknown>,
    options?: { idempotencyKey?: string; proposal?: unknown; secret?: string },
  ) => Promise<unknown>;
  /** Whether an answer reports a failure: a run that failed or was canceled. */
  failed?: (answer: unknown) => boolean;
  /**
   * What a call does (decision 0010, 3), which every gate of the assistant reads: a `read` runs
   * at once, anything else waits for the person. MCP does not read it.
   */
  effect: ToolEffect;
  /**
   * The flow or script a call runs, for an `operate` tool: a tenant admin may list it as one the
   * assistant runs without asking, in Auto (#288). MCP does not read it.
   */
  resourceId?: string;
  /**
   * Every resource an `operate` call runs, when it runs more than its own: a model's run with what
   * reads it (#497). In Auto it runs without asking only when each is listed; the card names those
   * that are not. MCP does not read it.
   */
  runs?: readonly { resourceId: string; path: string }[];
  /** The permission a call needs, named when a confirmed call is refused for the want of it. */
  permission?: string;
  /**
   * What a call will do, in the platform's words, for the card the person confirms in the
   * assistant: "Start `inventory/reorder` with sku SKU-118, quantity 40." Written by every tool
   * whose effect is not `read` (#265). MCP does not read it.
   */
  describe?: (input: Record<string, unknown>) => { summary: string } | Promise<{ summary: string }>;
  /**
   * For a tool that takes the path of what it runs, the assistant's `run` and `start` (#371): the
   * script's or flow's own tool, named as the call was, and the input it is given, checked against
   * its schema. Every gate reads what this returns: the card, the permission, and whether Auto
   * runs it unasked. It throws, in words for the model, when the path is not one the caller may
   * run, or the input does not fit. MCP does not read it.
   */
  resolve?: (
    input: Record<string, unknown>,
  ) => Promise<{ tool: Tool; input: Record<string, unknown> }>;
}
