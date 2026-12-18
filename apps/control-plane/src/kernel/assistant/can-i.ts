/**
 * `can_i(action, path)` (#390): whether the person may read, run, start, draft or delete one path
 * of the workspace they have open, and why not, without trying it. The same checks `describe`,
 * `run`, `start` and the draft tools make (`startable`, `editAnswer`), so the answer and the
 * tool cannot part ways. What the person may not read is not said to be there.
 */
import type { JSONValue } from "@volvel/assistant";
import { trimSlashes } from "@volvel/markup/slashes";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { resolveResource } from "../resolve.js";
import { manualTrigger, startable } from "../tools/workspace-tools.js";
import { type Answer, type AtPath, editAnswer, inRepository, standingIn } from "./may.js";
import type { Caller, ToolSource } from "./tools.js";

export const CAN_I_ACTIONS = ["read", "run", "start", "draft", "delete"] as const;
export type CanIAction = (typeof CAN_I_ACTIONS)[number];

const trimmed = (value: unknown) => (typeof value === "string" ? trimSlashes(value.trim()) : "");

export const canITools: ToolSource = async (kernel, caller, workspace) => {
  if (!workspace) return [];
  return [
    {
      name: "can_i",
      effect: "read",
      description:
        "Whether the person may do an action to a path of this workspace, and why not. Nothing is tried.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...CAN_I_ACTIONS] },
          path: { type: "string", minLength: 1, maxLength: 300 },
        },
        required: ["action", "path"],
        additionalProperties: false,
      },
      call: async (input) => {
        const action = input.action as CanIAction;
        const path = trimmed(input.path);
        const one = await canI(kernel, caller, workspace, action, path);
        return {
          action,
          path,
          may: one.may === "yes",
          ...(one.may === "no" ? { why: one.why } : {}),
        } as JSONValue;
      },
    },
  ];
};

/** Whether the person may do `action` to `path`, in `workspace`. */
export async function canI(
  kernel: Kernel,
  caller: Caller,
  workspace: WorkspaceRef,
  action: CanIAction,
  path: string,
): Promise<Answer> {
  const { db } = kernel;
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  // What the path names, followed through a rename while its alias lasts, as `describe` does.
  const [found, draft, standing] = await Promise.all([
    resolveResource(db, workspace.id, path),
    db
      .selectFrom("resource_draft")
      .select(["kind", "path", "body", "deleted"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", path)
      .executeTakeFirst(),
    standingIn(kernel, caller, workspace),
  ]);
  const live = found?.resource;
  const readable = live
    ? await caller.allowed("resource:read", { ...at, resourceId: live.id })
    : await standing.holds("resource:read");

  if (action === "read") {
    if (!readable) return { may: "no", why: "it needs `resource:read`" };
    return live || (draft && !draft.deleted)
      ? { may: "yes" }
      : { may: "no", why: "there is nothing at that path" };
  }
  if (action === "run" || action === "start") {
    const kind = action === "run" ? "script" : "flow";
    const permission = action === "run" ? "run:write" : "flow_run:write";
    const may = live ? (await startable(caller, at, [live])).has(live.id) : false;
    if (may && live?.kind === kind) return { may: "yes" };
    // To someone who may neither read nor run it, it is not there: only what it would need.
    if (!readable && !may) return { may: "no", why: `it needs \`${permission}\`` };
    if (!live) {
      return {
        may: "no",
        why:
          draft && !draft.deleted
            ? `it is a draft: it can be ${action === "run" ? "run" : "started"} once it is deployed`
            : `there is no deployed ${kind} at that path`,
      };
    }
    if (live.kind !== kind) return { may: "no", why: `it is a ${live.kind}, not a ${kind}` };
    if (kind === "flow" && !manualTrigger(live.body)) {
      return { may: "no", why: "it has no manual trigger: it starts only on its own triggers" };
    }
    return { may: "no", why: `it needs \`${permission}\`` };
  }
  // Kept in the repository: changed there, and said so before any draft is tried (#462).
  const kept = { inRepository: inRepository(live), drafted: draft !== undefined && !draft.deleted };
  const there: AtPath | undefined =
    draft && !draft.deleted
      ? { kind: draft.kind, body: draft.body, path, ...kept }
      : live
        ? { kind: live.kind, body: live.body, path: live.path, ...kept }
        : undefined;
  // Nothing at the path is a new draft, for `draft`. For `delete`, nothing to delete.
  return editAnswer(standing, action, there);
}
