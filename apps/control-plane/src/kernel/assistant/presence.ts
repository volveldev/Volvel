import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import type { Caller, ToolChat } from "./tools.js";

/**
 * Says in a draft's editor what the assistant does with it (#276, decision 0010, 4): `reading`
 * while it reads it, `preparing` while it prepares a change. Shown to whoever has the draft open
 * and may read it, as "The assistant is reading this flow". The reply's end says it is over
 * (`assistantDone`), and a replica that stops is forgotten after the expiry.
 *
 * Presence is never in the way: a failure here leaves the tool to go on.
 */
export async function sayAssistantIn(
  kernel: Kernel,
  caller: Pick<Caller, "principal">,
  chat: ToolChat | undefined,
  workspace: Pick<WorkspaceRef, "tenantId" | "id">,
  path: string,
  state: "reading" | "preparing",
): Promise<void> {
  const { principal } = caller;
  if (!chat || principal.type !== "member" || principal.id === null) return;
  try {
    const person = await kernel.db
      .selectFrom("member")
      .select("name")
      .where("id", "=", principal.id)
      .executeTakeFirst();
    await kernel.stream.presence.assistant(
      { tenantId: workspace.tenantId, workspaceId: workspace.id, path },
      {
        conversationId: chat.conversationId,
        who: `member:${principal.id}`,
        name: person?.name ?? "Someone",
      },
      state,
    );
  } catch {
    // Who is in a draft is a courtesy: the tool's work goes on without it.
  }
}
