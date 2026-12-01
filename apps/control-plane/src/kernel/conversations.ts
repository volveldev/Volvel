import type { Message, Part, StopReason } from "@volvel/assistant";
import { newId, sql } from "@volvel/db";
import type { Db } from "./audit.js";
import { badRequest } from "./errors.js";

/**
 * A person's conversations with the assistant (#261, decision 0010): kept per person, read by
 * no one else, under the tenant's retention and export. The loop (#262) writes their messages
 * through `appendMessage`; the routes read them back without what only a provider may see.
 */

/** The longest title a conversation has. */
export const TITLE_MAX = 80;
/** The most a person may say in one message, in characters. */
export const PERSON_TEXT_MAX = 20_000;
/** The most of one tool's result that is kept, in bytes of its JSON. */
export const TOOL_RESULT_MAX_BYTES = 100_000;

/** The first line of what a person said, cut to a title. Never asks the provider. */
export function titleFrom(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((one) => one.trim())
    .find((one) => one !== "");
  if (!line) return null;
  const chars = [...line.replace(/\s+/g, " ")];
  return chars.length <= TITLE_MAX
    ? chars.join("")
    : `${chars
        .slice(0, TITLE_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

/** A person's words in one message, all their text parts together. */
const textOf = (parts: Part[]) =>
  parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

/** A tool's result past the bound, cut, with a note that says so. */
function boundResult(content: unknown): unknown {
  const text = JSON.stringify(content) ?? "null";
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= TOOL_RESULT_MAX_BYTES) return content;
  // What is kept is the start of the result's JSON, as text, cut on a character.
  const kept = Buffer.from(text, "utf8")
    .subarray(0, TOOL_RESULT_MAX_BYTES - 1_000)
    .toString("utf8")
    .replace(/�+$/, "");
  return {
    cut: true,
    note: `This result was ${Math.round(bytes / 1000)} KB, so only its first ${Math.floor(
      (TOOL_RESULT_MAX_BYTES - 1_000) / 1000,
    )} KB were kept.`,
    start: kept,
  };
}

/** A message's parts as they are kept: a person's words within bounds, a tool's results cut. */
export function boundParts(role: Message["role"], parts: Part[]): Part[] {
  if (role === "user" && [...textOf(parts)].length > PERSON_TEXT_MAX) {
    throw badRequest(
      `A message to the assistant holds at most ${PERSON_TEXT_MAX.toLocaleString("en")} characters.`,
    );
  }
  return parts.map((part) =>
    part.type === "tool_result" ? { ...part, content: boundResult(part.content) } : part,
  ) as Part[];
}

export interface Usage {
  input: number;
  output: number;
  cached?: number;
}

export interface NewMessage {
  conversationId: string;
  tenantId: string;
  role: Message["role"];
  parts: Part[];
  context?: Record<string, unknown> | null;
  provider?: string | null;
  model?: string | null;
  usage?: Usage | null;
  stop?: StopReason | null;
}

/**
 * Keeps one message at the end of a conversation: its place, its tokens added to the
 * conversation's, and the conversation's last message moved to now. A conversation with no
 * title takes the first line of the person's first message.
 */
export async function appendMessage(
  db: Db,
  message: NewMessage,
): Promise<{ id: string; seq: number }> {
  const parts = boundParts(message.role, message.parts);
  return db.transaction().execute(async (trx) => {
    const conversation = await trx
      .selectFrom("assistant_conversation")
      .select(["id", "title"])
      .where("id", "=", message.conversationId)
      .where("tenant_id", "=", message.tenantId)
      .forUpdate()
      .executeTakeFirst();
    if (!conversation) throw new Error(`No conversation ${message.conversationId} in the tenant.`);
    const last = await trx
      .selectFrom("assistant_message")
      .select((eb) => eb.fn.max("seq").as("seq"))
      .where("conversation_id", "=", message.conversationId)
      .executeTakeFirst();
    const seq = Number(last?.seq ?? 0) + 1;
    const id = newId();
    const input = message.usage?.input ?? null;
    const output = message.usage?.output ?? null;
    await trx
      .insertInto("assistant_message")
      .values({
        id,
        conversation_id: message.conversationId,
        tenant_id: message.tenantId,
        seq,
        role: message.role,
        parts: JSON.stringify(parts),
        context: message.context ? JSON.stringify(message.context) : null,
        provider: message.provider ?? null,
        model: message.model ?? null,
        input_tokens: input,
        output_tokens: output,
        cached_tokens: message.usage?.cached ?? null,
        stop: message.stop ?? null,
      })
      .execute();
    const title =
      conversation.title === null && message.role === "user" ? titleFrom(textOf(parts)) : null;
    await trx
      .updateTable("assistant_conversation")
      .set({
        last_message_at: new Date(),
        input_tokens: sql`input_tokens + ${input ?? 0}`,
        output_tokens: sql`output_tokens + ${output ?? 0}`,
        ...(title ? { title } : {}),
      })
      .where("id", "=", message.conversationId)
      .execute();
    return { id, seq };
  });
}

/** A part as a person reads it: no reasoning, and nothing a provider asked to have sent back. */
export type ReadablePart =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; callId: string; name: string; content: unknown; isError: boolean };

/** What the browser is sent of a stored message's parts. Provider-private data never is. */
export function readableParts(parts: unknown[]): ReadablePart[] {
  const readable: ReadablePart[] = [];
  for (const part of parts as Part[]) {
    switch (part.type) {
      case "text":
        readable.push({ type: "text", text: part.text });
        break;
      case "tool_call":
        readable.push({ type: "tool_call", id: part.id, name: part.name, input: part.input });
        break;
      case "tool_result":
        readable.push({
          type: "tool_result",
          callId: part.callId,
          name: part.name,
          content: part.content,
          isError: part.isError,
        });
        break;
      // Reasoning is the provider's, kept only to be sent back to it.
      default:
        break;
    }
  }
  return readable;
}

/** The first day of a month (`YYYY-MM`, UTC) and of the month after it. */
export function monthBounds(month: string): { from: Date; to: Date } {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return {
    from: new Date(Date.UTC(year, number - 1, 1)),
    to: new Date(Date.UTC(year, number, 1)),
  };
}

/** This month, as `YYYY-MM` in UTC. */
export const thisMonth = (now = new Date()) =>
  `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
