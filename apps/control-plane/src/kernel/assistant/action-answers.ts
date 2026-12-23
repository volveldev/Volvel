/**
 * What became of the changes the assistant made, read from their rows (`assistant_action`).
 *
 * A change's row is written before and after it is made. Its answer in the conversation is written
 * later, with the other answers of its step, so it can be missing: the step broke, or the instance
 * stopped. The row is then the truth, for the model (`loadHistory`) and for the person's screen.
 */
import type { JSONValue, ToolResultPart } from "@volvel/assistant";
import type { Db, Trx } from "../audit.js";
import { boundParts } from "../conversations.js";
import { isRefusal, type Masking, workspaceOfCall } from "./masking.js";
import { UNDONE_RESULT, unknownResult } from "./words.js";

/** The key of an answer in `actionAnswers`: a call's id is its own only within its message. */
export const answerKey = (messageId: string, callId: string) => `${messageId}:${callId}`;

/**
 * The answers the rows of a conversation's changes give, by `answerKey`: of those done, those that
 * failed, and those begun with no end kept, which may have been done. Each names the workspace it
 * read, as a kept answer does, so it is masked as one.
 */
export async function actionAnswers(
  db: Db,
  conversationId: string,
  masking: Pick<Masking, "idOf">,
): Promise<Map<string, ToolResultPart>> {
  const rows = await db
    .selectFrom("assistant_action")
    .select([
      "message_id",
      "call_id",
      "tool",
      "input",
      "status",
      "result",
      "undone_at",
      "workspace_id",
    ])
    .where("conversation_id", "=", conversationId)
    .where("status", "in", ["done", "failed", "running"])
    .execute();
  const answers = new Map<string, ToolResultPart>();
  for (const row of rows) {
    const content = (
      row.status === "running"
        ? unknownResult(row.tool)
        : row.undone_at
          ? { result: row.result, undone: UNDONE_RESULT }
          : (row.result ?? null)
    ) as JSONValue;
    const isError = row.status !== "done";
    const answer: ToolResultPart = {
      type: "tool_result",
      callId: row.call_id,
      name: row.tool,
      content,
      isError,
      workspaceId: isRefusal({ content, isError })
        ? null
        : ((await masking.idOf(workspaceOfCall(row.input as JSONValue))) ?? row.workspace_id),
    };
    // Cut as a kept answer is: a row holds the whole of what its tool answered.
    const [bounded] = boundParts("tool", [answer]) as ToolResultPart[];
    answers.set(answerKey(row.message_id, row.call_id), bounded ?? answer);
  }
  return answers;
}

/**
 * Ends the changes of a conversation that were begun and have no end, once no reply is under way
 * in it: the same proof that ends a lost reply (`closeLost`), since a change is made only within
 * one. Nobody can say whether they were done, so that is what their rows say. They no longer wait,
 * so they are never made again by a press.
 *
 * An instance that was only slow may still be making one. It then writes the true end over this.
 */
export async function endLeftActions(db: Db | Trx, conversationId: string): Promise<void> {
  const left = await db
    .selectFrom("assistant_action")
    .select(["id", "tool"])
    .where("conversation_id", "=", conversationId)
    .where("status", "=", "running")
    .execute();
  for (const { id, tool } of left) {
    await db
      .updateTable("assistant_action")
      .set({
        status: "failed",
        result: JSON.stringify(unknownResult(tool)),
        decided_at: new Date(),
      })
      .where("id", "=", id)
      .where("status", "=", "running")
      // Asked in the same statement: a reply begun since may be making it.
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("assistant_conversation as c")
            .select("c.id")
            .where("c.id", "=", conversationId)
            .where("c.replying_since", "is", null),
        ),
      )
      .execute();
  }
}
