import type { Message, Part } from "@volvel/assistant";
import { type AssistantStop, type AssistantThinking, newId, sql } from "@volvel/db";
import type { Db, Trx } from "./audit.js";
import { badRequest } from "./errors.js";
import { type Known, redactJoined, redactKnown } from "./execution/redact.js";
import { storableJson } from "./storable.js";
import { cutUtf8 } from "./utf8-cut.js";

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
  const kept = cutUtf8(text, TOOL_RESULT_MAX_BYTES - 1_000).text;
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
  /** The chat's mode as a person's message was sent (#369). */
  mode?: "ask_first" | "auto" | null;
  provider?: string | null;
  model?: string | null;
  /** The thinking setting the assistant's step was written with (#375). */
  thinking?: AssistantThinking | null;
  usage?: Usage | null;
  stop?: AssistantStop | null;
  /** What the person was told when the reply ended. */
  stopMessage?: string | null;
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
  return db.transaction().execute((trx) => appendMessageIn(trx, message));
}

/**
 * Appends a message on a transaction the caller already opened. Use this, not `appendMessage`,
 * when the append is one of several writes that must commit or roll back together: a second
 * `db.transaction()` would take another connection of the pool and could not nest.
 */
export async function appendMessageIn(
  trx: Trx,
  message: NewMessage,
): Promise<{ id: string; seq: number }> {
  const parts = boundParts(message.role, message.parts);
  const conversation = await trx
    .selectFrom("assistant_conversation")
    .select(["id", "title", "member_id"])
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
  const cached = message.usage?.cached ?? null;
  await trx
    .insertInto("assistant_message")
    .values({
      id,
      conversation_id: message.conversationId,
      tenant_id: message.tenantId,
      seq,
      role: message.role,
      parts: storableJson(parts),
      context: message.context ? storableJson(message.context) : null,
      mode: message.mode ?? null,
      provider: message.provider ?? null,
      model: message.model ?? null,
      input_tokens: input,
      output_tokens: output,
      cached_tokens: cached,
      thinking: message.thinking ?? null,
      stop: message.stop ?? null,
      stop_message: message.stopMessage ?? null,
    })
    .execute();
  if (input !== null || output !== null) {
    await addUsage(
      trx,
      message.tenantId,
      conversation.member_id,
      { input: input ?? 0, output: output ?? 0, ...(cached !== null ? { cached } : {}) },
      new Date(),
      message.thinking,
    );
  }
  const title =
    conversation.title === null && message.role === "user" ? titleFrom(textOf(parts)) : null;
  await trx
    .updateTable("assistant_conversation")
    .set({
      last_message_at: new Date(),
      input_tokens: sql`input_tokens + ${input ?? 0}`,
      output_tokens: sql`output_tokens + ${output ?? 0}`,
      ...(cached !== null ? { cached_tokens: sql`coalesce(cached_tokens, 0) + ${cached}` } : {}),
      ...(title ? { title } : {}),
    })
    .where("id", "=", message.conversationId)
    .execute();
  return { id, seq };
}

/** A part as a person reads it: no reasoning, and nothing a provider asked to have sent back. */
export type ReadablePart =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; callId: string; name: string; content: unknown; isError: boolean };

/** What the browser is sent of a stored message's parts. Provider-private data never is. */
/**
 * Parts with every known value masked (`redactKnown`): a text, a call's input, a result. What is
 * stored or sent to the provider is masked so, and so is what was stored before. The text parts
 * are masked as the one text they are read as, so a value written across two is masked too.
 * Reasoning is sent back as the provider wrote it, which it checks; it is never shown.
 */
export function maskedParts<T extends Part>(parts: T[], known: Known | undefined): T[] {
  if (!known || known.length === 0) return parts;
  const texts: string[] = [];
  for (const part of parts) if (part.type === "text") texts.push(part.text);
  const masked = redactJoined(texts, known);
  let next = 0;
  return parts.map((part) => {
    switch (part.type) {
      case "text":
        return { ...part, text: masked[next++] as string };
      case "tool_call":
        return { ...part, input: redactKnown(part.input, known) };
      case "tool_result":
        return { ...part, content: redactKnown(part.content, known) };
      default:
        return part;
    }
  });
}

export function readableParts(parts: unknown[], known?: Known): ReadablePart[] {
  const readable: ReadablePart[] = [];
  for (const part of maskedParts(parts as Part[], known)) {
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

/** This month, as `YYYY-MM` in UTC. */
export const thisMonth = (now = new Date()) =>
  `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

/**
 * Adds to what a person used this month, in the counter the cap and the usage read (#262). It
 * is only ever added to: deleting a conversation does not lower it.
 */
export async function addUsage(
  db: Db | Trx,
  tenantId: string,
  memberId: string,
  usage: { input: number; output: number; cached?: number },
  now = new Date(),
  thinking?: AssistantThinking | null,
): Promise<void> {
  // The tokens under the setting they were used with, added to what the month has under it.
  const had = sql`assistant_usage.by_thinking -> ${thinking ?? ""}::text`;
  const byThinking = thinking
    ? sql<string>`assistant_usage.by_thinking || jsonb_build_object(${thinking}::text, jsonb_build_object(
        'input', coalesce((${had} ->> 'input')::bigint, 0) + ${usage.input},
        'output', coalesce((${had} ->> 'output')::bigint, 0) + ${usage.output}))`
    : sql<string>`assistant_usage.by_thinking`;
  await db
    .insertInto("assistant_usage")
    .values({
      tenant_id: tenantId,
      member_id: memberId,
      month: thisMonth(now),
      input_tokens: usage.input,
      output_tokens: usage.output,
      // Of the tokens sent, those the provider read from its cache. Null until a step reports one.
      cached_tokens: usage.cached ?? null,
      ...(thinking
        ? {
            by_thinking: JSON.stringify({
              [thinking]: { input: usage.input, output: usage.output },
            }),
          }
        : {}),
    })
    .onConflict((oc) =>
      oc.columns(["tenant_id", "month", "member_id"]).doUpdateSet({
        input_tokens: sql`assistant_usage.input_tokens + ${usage.input}`,
        output_tokens: sql`assistant_usage.output_tokens + ${usage.output}`,
        by_thinking: byThinking,
        ...(usage.cached !== undefined
          ? { cached_tokens: sql`coalesce(assistant_usage.cached_tokens, 0) + ${usage.cached}` }
          : {}),
      }),
    )
    .execute();
}

/** The tokens, in and out together, a tenant used in a month (this one by default). */
async function tenantMonthTokens(
  db: Db | Trx,
  tenantId: string,
  month = thisMonth(),
): Promise<number> {
  const row = await sql<{ tokens: string | null }>`
    select sum(input_tokens + output_tokens) as tokens from assistant_usage
    where tenant_id = ${tenantId} and month = ${month}
  `.execute(db);
  return Number(row.rows[0]?.tokens ?? 0);
}

/** Whether a tenant used its monthly cap of tokens. Never without a cap. */
export const capReached = async (db: Db | Trx, tenantId: string, cap: number | null) =>
  cap !== null && (await tenantMonthTokens(db, tenantId)) >= cap;

/**
 * Adds tool results to a `tool` message already kept, as the writes of a step are decided one
 * at a time. A result for a call already answered is not added twice.
 */
export async function addResults(
  db: Db,
  messageId: string,
  results: Extract<Part, { type: "tool_result" }>[],
): Promise<void> {
  if (results.length === 0) return;
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("assistant_message")
      .select(["parts"])
      .where("id", "=", messageId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) return;
    const parts = row.parts as Part[];
    const answered = new Set(
      parts.flatMap((part) => (part.type === "tool_result" ? [part.callId] : [])),
    );
    const added = boundParts(
      "tool",
      results.filter((one) => !answered.has(one.callId)),
    );
    await trx
      .updateTable("assistant_message")
      .set({ parts: storableJson([...parts, ...added]) })
      .where("id", "=", messageId)
      .execute();
  });
}
