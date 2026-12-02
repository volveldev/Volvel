/**
 * The assistant's loop (#262, decision 0010, 9): the adapter, then the tools, then the adapter,
 * until the model ends its turn, a change waits for the person, or a limit is reached.
 *
 * - A tool whose effect runs (a read) is called at once, as the person, and its result is kept
 *   and sent back. Any other is never called here: it is kept as a pending action, and the reply
 *   ends `waiting` until the person decides it.
 * - Every input is checked against its tool's schema before anything is done with it.
 * - The reply ends when its signal does: the person's Stop, a lost connection, or the time limit.
 *   A tool already running is let finish, and its result is kept.
 */
import type {
  JSONValue,
  Message,
  Part,
  ProviderAdapter,
  ReasoningPart,
  TextPart,
  ToolCallPart,
  ToolResultPart,
  TurnError,
} from "@volvel/assistant";
import { type AssistantProvider, type AssistantStop, newId } from "@volvel/db";
import type { Db } from "../audit.js";
import { addResults, appendMessage } from "../conversations.js";
import { HttpError } from "../errors.js";
import { type AssistantTool, asks, inputProblem, summaryOf } from "./tools.js";
import { type ReplyStop, type StopDetail, stopWords } from "./words.js";

/** What the stream sends, in order (#262). */
export type ReplyEvent =
  | { type: "text"; delta: string }
  | {
      type: "tool";
      id: string;
      name: string;
      phase: "running" | "done" | "failed";
      summary: string;
    }
  | { type: "action"; id: string; tool: string; summary: string; diff?: JSONValue }
  | { type: "usage"; input: number; output: number }
  | { type: "stop"; reason: ReplyStop; message: string }
  | { type: "saved"; messageId: string };

/** The most tokens one step's reply may take. */
export const MAX_OUTPUT_TOKENS = 8192;

/**
 * About what a conversation may take before older messages are left out, in characters of its
 * JSON: roughly 100,000 tokens, within what every launch model takes with room for its reply.
 */
export const HISTORY_MAX_CHARS = 400_000;

/** How long a pending action waits for the person. */
export const ACTION_TTL_MS = 30 * 60_000;

/** Why the signal ended a reply. */
export type Ended = "stopped" | "limit";

export interface ReplySetup {
  db: Db;
  /** Writes through the route's own preference path: the person's own data, not audited. */
  keep: <T>(change: (db: Db) => Promise<T>) => Promise<T>;
  tenantId: string;
  conversationId: string;
  workspaceId: string | null;
  provider: AssistantProvider;
  adapter: ProviderAdapter;
  key: string;
  model: string;
  system: string;
  tools: AssistantTool[];
  maxSteps: number;
  /** Ends the reply: the person's Stop, a lost connection, or the time limit. */
  signal: AbortSignal;
  /** Why the signal ended it, once it has. */
  ended: () => { why: Ended; seconds: number };
  /** Whether the tenant is at or past its monthly cap, asked before each step. */
  capReached: () => Promise<boolean>;
  emit: (event: ReplyEvent) => void;
}

/**
 * A conversation's messages as they are sent, in order. A tool call left with no result (a
 * change still waiting, or one left behind) is answered as not done, so no provider is sent a
 * call without its result.
 */
export async function loadHistory(
  db: Db,
  conversationId: string,
  tenantId: string,
): Promise<Message[]> {
  const rows = await db
    .selectFrom("assistant_message")
    .select(["role", "parts"])
    .where("conversation_id", "=", conversationId)
    .where("tenant_id", "=", tenantId)
    .orderBy("seq")
    .execute();
  const messages: Message[] = [];
  /** Results owed to the calls of the assistant message just read. */
  let owed: ToolResultPart[] = [];
  for (const row of rows) {
    const parts = row.parts as Part[];
    if (row.role === "tool") {
      const answered = new Set(
        parts.flatMap((part) => (part.type === "tool_result" ? [part.callId] : [])),
      );
      messages.push({
        role: "tool",
        parts: [...parts, ...owed.filter((one) => !answered.has(one.callId))],
      });
      owed = [];
      continue;
    }
    if (owed.length > 0) messages.push({ role: "tool", parts: owed });
    owed = [];
    messages.push({ role: row.role, parts });
    if (row.role === "assistant") {
      owed = parts
        .filter((part): part is ToolCallPart => part.type === "tool_call")
        .map((call) => ({
          type: "tool_result",
          callId: call.id,
          name: call.name,
          content: "This was not done.",
          isError: true,
        }));
    }
  }
  if (owed.length > 0) messages.push({ role: "tool", parts: owed });
  return messages;
}

/**
 * The messages sent, within `HISTORY_MAX_CHARS`: cut from the oldest end, only where a person's
 * message starts, so a tool call is never parted from its result.
 */
export function fitHistory(
  messages: Message[],
  max = HISTORY_MAX_CHARS,
): { messages: Message[]; cut: boolean } {
  const sizes = messages.map((message) => JSON.stringify(message).length);
  let total = sizes.reduce((sum, size) => sum + size, 0);
  if (total <= max) return { messages, cut: false };
  const starts = messages.flatMap((message, index) => (message.role === "user" ? [index] : []));
  let from = 0;
  for (const start of starts) {
    if (start === 0) continue;
    total -= sizes.slice(from, start).reduce((sum, size) => sum + size, 0);
    from = start;
    if (total <= max) break;
  }
  return { messages: messages.slice(from), cut: from > 0 };
}

interface Step {
  parts: (TextPart | ReasoningPart | ToolCallPart)[];
  /** The text so far, for a step cut short before its parts were whole. */
  text: string;
  usage?: { input: number; output: number; cached?: number };
  stop?: { reason: string; error?: TurnError | undefined };
}

/** A refusal under 500, as a tool's result for the model and its words for the person. */
function refusalOf(error: HttpError): { content: JSONValue; words: string } {
  return {
    content: {
      error: error.message,
      ...(error.issues?.length ? { problems: error.issues as unknown as JSONValue } : {}),
    },
    words: error.message,
  };
}

/** What a tool said, as its result for the model. A refusal under 500 is its answer, in words. */
export async function callTool(
  tool: AssistantTool,
  input: Record<string, unknown>,
  options?: { idempotencyKey?: string; proposal?: unknown },
): Promise<{ content: JSONValue; isError: boolean; words?: string }> {
  try {
    const answer = (await tool.call(input, options)) as JSONValue;
    return { content: answer ?? null, isError: tool.failed?.(answer) ?? false };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      return { ...refusalOf(error), isError: true };
    }
    throw error;
  }
}

/** A tool's line in the stream, in plain words: never its arguments. */
const toolLine = (name: string, phase: "running" | "done" | "failed", words?: string) =>
  phase === "running"
    ? `Using ${name}…`
    : phase === "done"
      ? `Used ${name}.`
      : `${name} did not work${words ? `: ${words}` : "."}`;

/**
 * Runs the reply from the conversation as it is kept, until it ends. Never throws for what a
 * provider or a tool did: every end is a `stop` event, and what was written is kept.
 */
export async function runReply(setup: ReplySetup): Promise<void> {
  const { emit } = setup;
  let messages = await loadHistory(setup.db, setup.conversationId, setup.tenantId);
  /** The last message this reply kept, which its stop is written on. */
  let lastKept: string | undefined;
  let steps = 0;
  let cut = false;

  const keepMessage = (
    role: Message["role"],
    parts: Part[],
    extra: {
      usage?: Step["usage"];
      stop?: AssistantStop;
      stopMessage?: string | null;
    } = {},
  ) =>
    setup.keep(async (db) => {
      const kept = await appendMessage(db, {
        conversationId: setup.conversationId,
        tenantId: setup.tenantId,
        role,
        parts,
        ...(role === "assistant" ? { provider: setup.provider, model: setup.model } : {}),
        ...(extra.usage ? { usage: extra.usage } : {}),
        ...(extra.stop ? { stop: extra.stop } : {}),
        ...(extra.stopMessage ? { stopMessage: extra.stopMessage } : {}),
      });
      return kept.id;
    });

  /** Ends the reply: its stop on the last message kept, or on an empty one when none was. */
  const finish = async (reason: ReplyStop, detail: StopDetail = {}) => {
    const message = stopWords(reason, { provider: setup.provider, cut, ...detail });
    if (lastKept) {
      const id = lastKept;
      await setup.keep((db) =>
        db
          .updateTable("assistant_message")
          .set({ stop: reason, stop_message: message || null })
          .where("id", "=", id)
          .execute(),
      );
    } else {
      lastKept = await keepMessage("assistant", [], { stop: reason, stopMessage: message || null });
    }
    emit({ type: "saved", messageId: lastKept });
    emit({ type: "stop", reason, message });
  };

  const endedWords = (): [ReplyStop, StopDetail] => {
    const { why, seconds } = setup.ended();
    return why === "limit" ? ["limit", { limit: { kind: "time", seconds } }] : ["stopped", {}];
  };

  const specs = setup.tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
  const byName = new Map(setup.tools.map((tool) => [tool.name, tool]));

  try {
    for (;;) {
      if (setup.signal.aborted) return await finish(...endedWords());
      if (steps >= setup.maxSteps) {
        return await finish("limit", { limit: { kind: "steps", steps: setup.maxSteps } });
      }
      if (await setup.capReached()) return await finish("cap_reached");
      steps += 1;
      const fitted = fitHistory(messages);
      cut ||= fitted.cut;
      const step: Step = { parts: [], text: "" };
      for await (const event of setup.adapter.stream(
        {
          key: setup.key,
          model: setup.model,
          system: setup.system,
          messages: fitted.messages,
          tools: specs,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
        setup.signal,
      )) {
        switch (event.type) {
          case "text":
            step.text += event.delta;
            emit({ type: "text", delta: event.delta });
            break;
          case "part":
            step.parts.push(event.part);
            break;
          case "tool_call":
            step.parts.push(event.call);
            break;
          case "usage":
            step.usage = {
              input: event.input,
              output: event.output,
              ...(event.cached !== undefined ? { cached: event.cached } : {}),
            };
            emit({ type: "usage", input: event.input, output: event.output });
            break;
          case "stop":
            step.stop = { reason: event.reason, error: event.error };
            break;
        }
      }
      const stop = step.stop ?? { reason: "error" };

      // Cut short by the signal: what was written so far is kept, without a call it never finished.
      if (setup.signal.aborted || (stop.reason === "error" && stop.error?.kind === "canceled")) {
        if (step.text !== "" || step.usage) {
          lastKept = await keepMessage(
            "assistant",
            step.text !== "" ? [{ type: "text", text: step.text }] : [],
            { usage: step.usage },
          );
        }
        return await finish(...endedWords());
      }

      const calls = step.parts.filter((part): part is ToolCallPart => part.type === "tool_call");
      if (stop.reason !== "tool" || calls.length === 0) {
        // A step that failed before it was whole keeps the text it streamed.
        const parts =
          step.parts.length > 0 || step.text === ""
            ? step.parts.filter((part) => part.type !== "tool_call")
            : [{ type: "text" as const, text: step.text }];
        if (parts.length > 0 || step.usage) {
          lastKept = await keepMessage("assistant", parts, { usage: step.usage });
        }
        switch (stop.reason) {
          case "end":
          case "tool":
            return await finish("end");
          case "length":
            return await finish("length");
          case "refusal":
            return await finish("refusal");
          default:
            return await finish(stop.error?.kind === "rate_limited" ? "rate_limited" : "error", {
              error: stop.error,
            });
        }
      }

      // The step asked for tools. Each input is checked; reads run; the rest wait for the person.
      const decided = calls.map((call) => {
        const tool = byName.get(call.name);
        if (!tool) {
          return {
            call,
            result: {
              content: `There is no tool ${call.name}, or the person may not use it.`,
              isError: true,
            },
          } as const;
        }
        const problem = inputProblem(tool, call.input);
        if (problem) return { call, tool, result: { content: problem, isError: true } } as const;
        return { call, tool, input: call.input as Record<string, unknown> } as const;
      });
      const asking = decided.filter(
        (
          one,
        ): one is (typeof decided)[number] & {
          tool: AssistantTool;
          input: Record<string, unknown>;
        } => "input" in one && one.tool !== undefined && asks(one.tool),
      );
      // What each change will do, for its card. A tool may refuse here, before anything is
      // proposed (a draft in a production workspace, a body that is not a flow): the model is
      // told why, in the editor's words, and no card is drawn (#266).
      const proposed = await Promise.all(
        asking.map(async (one) => {
          try {
            return { one, summary: await summaryOf(one.tool, one.input) };
          } catch (error) {
            if (error instanceof HttpError && error.statusCode < 500) {
              return { one, refused: refusalOf(error) };
            }
            throw error;
          }
        }),
      );
      const refusedBefore = new Map(
        proposed.flatMap((each) => ("refused" in each ? [[each.one.call.id, each.refused]] : [])),
      );
      const waiting = proposed.flatMap((each) =>
        "summary" in each && each.summary ? [{ ...each.one, summary: each.summary }] : [],
      );
      const assistantId = await keepMessage("assistant", step.parts, {
        usage: step.usage,
        stop: waiting.length > 0 ? "waiting" : "tool",
      });
      lastKept = assistantId;
      messages = [...messages, { role: "assistant", parts: step.parts }];

      const results: ToolResultPart[] = [];
      for (const one of decided) {
        if ("result" in one && one.result) {
          results.push({
            type: "tool_result",
            callId: one.call.id,
            name: one.call.name,
            content: one.result.content,
            isError: true,
          });
          continue;
        }
        const refused = refusedBefore.get(one.call.id);
        if (refused) {
          emit({
            type: "tool",
            id: one.call.id,
            name: one.call.name,
            phase: "failed",
            summary: toolLine(one.call.name, "failed", refused.words),
          });
          results.push({
            type: "tool_result",
            callId: one.call.id,
            name: one.call.name,
            content: refused.content,
            isError: true,
          });
          continue;
        }
        if (!("input" in one) || !one.tool || asks(one.tool)) continue;
        emit({
          type: "tool",
          id: one.call.id,
          name: one.tool.name,
          phase: "running",
          summary: toolLine(one.tool.name, "running"),
        });
        const answer = await callTool(one.tool, one.input);
        emit({
          type: "tool",
          id: one.call.id,
          name: one.tool.name,
          phase: answer.isError ? "failed" : "done",
          summary: toolLine(one.tool.name, answer.isError ? "failed" : "done", answer.words),
        });
        results.push({
          type: "tool_result",
          callId: one.call.id,
          name: one.tool.name,
          content: answer.content,
          isError: answer.isError,
        });
      }
      await keepMessage("tool", results);
      messages = [...messages, { role: "tool", parts: results }];

      if (waiting.length > 0) {
        const actions = waiting.map((one, position) => {
          const { summary, diff } = one.summary;
          return {
            id: newId(),
            tenant_id: setup.tenantId,
            conversation_id: setup.conversationId,
            message_id: assistantId,
            call_id: one.call.id,
            position,
            workspace_id: setup.workspaceId,
            tool: one.tool.name,
            input: JSON.stringify(one.input),
            permission: one.tool.permission ?? null,
            summary,
            diff: diff === undefined ? null : JSON.stringify(diff),
          };
        });
        await setup.keep((db) => db.insertInto("assistant_action").values(actions).execute());
        for (const action of actions) {
          emit({
            type: "action",
            id: action.id,
            tool: action.tool,
            summary: action.summary,
            ...(action.diff !== null ? { diff: JSON.parse(action.diff) as JSONValue } : {}),
          });
        }
        return await finish("waiting", { waiting: actions.length });
      }
    }
  } catch (error) {
    // A tool that failed on the instance, or anything else: the reply ends, saying so.
    try {
      await finish("error");
    } catch {
      // The stream is closed or the database is gone: nothing more can be said.
    }
    throw error;
  }
}

/** The `tool` message that holds the results of an assistant message's calls. */
export async function resultMessageOf(
  db: Db,
  conversationId: string,
  assistantMessageId: string,
): Promise<string | undefined> {
  const asked = await db
    .selectFrom("assistant_message")
    .select("seq")
    .where("id", "=", assistantMessageId)
    .executeTakeFirst();
  if (!asked) return undefined;
  const row = await db
    .selectFrom("assistant_message")
    .select("id")
    .where("conversation_id", "=", conversationId)
    .where("seq", "=", asked.seq + 1)
    .where("role", "=", "tool")
    .executeTakeFirst();
  return row?.id;
}

/** Answers a waiting call in the kept conversation. */
export async function answerCall(
  db: Db,
  conversationId: string,
  action: { message_id: string; call_id: string; tool: string },
  content: JSONValue,
  isError: boolean,
): Promise<void> {
  const messageId = await resultMessageOf(db, conversationId, action.message_id);
  if (!messageId) return;
  await addResults(db, messageId, [
    { type: "tool_result", callId: action.call_id, name: action.tool, content, isError },
  ]);
}
