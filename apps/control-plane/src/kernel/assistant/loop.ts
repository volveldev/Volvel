/**
 * The assistant's loop (#262, decision 0010, 9): the adapter, then the tools, then the adapter,
 * until the model ends its turn, a change waits for the person, or a limit is reached.
 *
 * - What each call does is the gate's (`GATE`, decision 0010, 3), by the chat's mode and the
 *   tool's effect. A read is called at once, as the person, and its result is kept and sent back.
 * - In Auto (#288), what can be undone (a draft) and a flow, script or model the tenant admin
 *   listed run by themselves too (a run of several models, when each is listed: #497), each kept as an action marked `auto`, so the chat lists it and the audit
 *   says so. A draft open in an editor is still the person's: it waits for Apply.
 * - Anything else is never called here: it is kept as a pending action (a question too), and the
 *   reply ends `waiting` until the person decides it.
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
import {
  type AssistantProvider,
  type AssistantStop,
  type AssistantThinking,
  newId,
} from "@volvel/db";
import type { Db } from "../audit.js";
import { addResults, appendMessage, maskedParts } from "../conversations.js";
import { GuidedRefusal, HttpError } from "../errors.js";
import {
  joinKnown,
  type Known,
  redactKnown,
  redactText,
  streamMasker,
} from "../execution/redact.js";
import {
  addRead,
  isRefusal,
  keptBefore,
  type Masking,
  maskedBefore,
  workspaceOfCall,
  workspacesIn,
} from "./masking.js";
import { contextText } from "./system.js";
import {
  type AssistantTool,
  type ChatMode,
  gateOf,
  resolveCall,
  type Summary,
  summaryOf,
  type ToolChat,
  toolSpec,
  unlistedWords,
} from "./tools.js";
import {
  answerNotShown,
  autoSummary,
  BEGUN_NOT_KNOWN,
  DONE_NOT_KEPT,
  FAILED_ON_INSTANCE,
  failedSummary,
  LEFT_OUT_RESULT,
  leftOutSummary,
  notKnownSummary,
  type ReplyStop,
  type StopDetail,
  stopWords,
} from "./words.js";

/** What the stream sends, in order (#262). */
export type ReplyEvent =
  | { type: "text"; delta: string }
  | {
      type: "tool";
      id: string;
      name: string;
      phase: "running" | "done" | "failed";
      summary: string;
      /** While it runs, what it waits on, when the tool says more than its line (`waiting`). */
      words?: string;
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

/** The most steps Auto takes on one task, from the person's last message, unless set (#288). */
export const AUTO_STEPS = 25;

/**
 * Why the signal ended a reply: the person's Stop, the time limit, or a connection that closed
 * without a Stop, when the page was closed or reloaded or the network went (#359).
 */
export type Ended = "stopped" | "limit" | "cut_off";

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
  /** How hard the model thinks, as the tenant admin set it (#375). The provider's default when absent. */
  thinking?: AssistantThinking;
  system: string;
  tools: AssistantTool[];
  maxSteps: number;
  /** About how many tokens of tool results are sent before the oldest are trimmed (#374). */
  trimAt?: number;
  /** The chat's mode (#288). Ask first when absent. */
  mode?: ChatMode;
  /**
   * The chat's mode and the admin's list as they are now, read before each step and each change
   * Auto makes: either can be taken back while the reply is written. It also ends the turn when a
   * Stop was noted, which another replica may have taken.
   */
  now?: () => Promise<{ mode: ChatMode; listed: ReadonlySet<string> }>;
  /** In Auto: the flows and scripts the tenant admin lets the assistant run without asking. */
  listed?: ReadonlySet<string>;
  /** In Auto: the most steps one task may take, from the person's last message (#288). */
  autoSteps?: number;
  /**
   * The conversation as the tools were given it: the loop names on it the action Auto runs, so
   * what the call writes says so.
   */
  chat?: ToolChat;
  /**
   * Why a draft's change must wait for Apply, when its draft is open in an editor (#276): Auto
   * never saves behind one. Nothing when it is open nowhere.
   */
  draftOpen?: (diff: JSONValue | undefined) => string | undefined;
  /**
   * By which workspace's values what the reply reads and writes is masked (`maskingFor`): a tool's
   * answer by its own workspace's, before it is kept or sent to the provider; what the
   * conversation holds, and what the model writes, by every workspace a tool read in it. What the
   * person typed is sent as they typed it.
   */
  masking: Masking;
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
 * change still waiting, or one left behind) is answered as its action says, and as not done where
 * nothing began, so no provider is sent a call without its result. Each of the person's messages starts with its context block: the day,
 * the screen and the mode it was sent with (#369), made from what the message keeps, so a
 * message is the same bytes each time and the provider's cache holds across pages.
 */
export async function loadHistory(
  db: Db,
  conversationId: string,
  tenantId: string,
): Promise<Message[]> {
  const rows = await db
    .selectFrom("assistant_message")
    .select(["id", "role", "parts", "context", "mode", "created_at"])
    .where("conversation_id", "=", conversationId)
    .where("tenant_id", "=", tenantId)
    .orderBy("seq")
    .execute();
  // What began, for a reply that broke off (its instance was killed) before its results were kept.
  const began = new Map(
    (
      await db
        .selectFrom("assistant_action")
        .select(["message_id", "call_id", "status", "result"])
        .where("conversation_id", "=", conversationId)
        .where("status", "in", ["running", "done", "failed"])
        .execute()
    )
      // One that was refused was not done.
      .filter((one) => one.status !== "failed" || one.result === FAILED_ON_INSTANCE)
      .map((one) => [`${one.message_id} ${one.call_id}`, one.status]),
  );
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
    messages.push(
      row.role === "user"
        ? {
            role: "user",
            parts: [
              {
                type: "text",
                text: contextText({ sent: row.created_at, screen: row.context, mode: row.mode }),
              },
              ...parts,
            ],
          }
        : { role: row.role, parts },
    );
    if (row.role === "assistant") {
      owed = parts
        .filter((part): part is ToolCallPart => part.type === "tool_call")
        .map((call) => {
          const status = began.get(`${row.id} ${call.id}`);
          return {
            type: "tool_result",
            callId: call.id,
            name: call.name,
            content:
              status === "done"
                ? DONE_NOT_KEPT
                : status !== undefined
                  ? BEGUN_NOT_KNOWN
                  : "This was not done.",
            isError: status !== "done",
            workspaceId: null,
          };
        });
    }
  }
  if (owed.length > 0) messages.push({ role: "tool", parts: owed });
  return messages;
}

/**
 * The conversation with every known value masked in what it holds (`maskedParts`), but for what
 * the person typed, which is theirs.
 */
function maskedHistory(messages: Message[], known: Known): Message[] {
  if (known.length === 0) return messages;
  return messages.map((message) =>
    message.role === "user" ? message : { ...message, parts: maskedParts(message.parts, known) },
  );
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

/** About how many tokens the tool results sent may take before the oldest are trimmed (#374). */
export const TRIM_AT_TOKENS = 40_000;

/** Characters of JSON to a token, roughly, for every launch provider. */
const CHARS_PER_TOKEN = 4;

/** The steps whose results are never trimmed: the last few, which the model is working from. */
export const TRIM_KEEP_STEPS = 3;

/** A result smaller than this, in characters, is kept whole: its note would save little. */
export const TRIM_MIN_CHARS = 1_000;

/** What a trimmed result is sent as, in place of what the tool said. Always the same words. */
export const trimNote = (name: string, step: number) =>
  `Left out to save room: what ${name} answered at step ${step} of this chat. Call ${name} again to see it now.`;

/**
 * The messages sent, with the oldest tool results trimmed to a one-line note once they grow past
 * `at` tokens (#374). What is kept and shown to the person is never changed: only what is sent.
 *
 * Rewriting an old message spoils the provider's prompt cache from that message on, so the cut
 * moves only in large steps. Each time the results, counted from the start of the conversation,
 * pass another half of `at` beyond `at` (a crossing), the cut moves to half of `at` behind it, so
 * about half of `at` is left whole. Every crossing is found from the history alone, as it was when
 * it was crossed, so between two crossings the messages sent are the same bytes at every step.
 *
 * - Never trimmed: the results of the last `TRIM_KEEP_STEPS` steps at the crossing, and, with
 *   `onlyCurrentReasoning` (Anthropic), every result after the person's last message at the
 *   crossing, which the reasoning sent back was made with (#353).
 * - A call keeps its result's place, so no call is ever parted from its (trimmed) result.
 * - A trimmed result stays trimmed: the cut only moves on. A read after it sends the whole answer.
 */
export function trimResults(
  messages: Message[],
  options: { at?: number; onlyCurrentReasoning?: boolean } = {},
): { messages: Message[]; trimmed: number } {
  const at = (options.at ?? TRIM_AT_TOKENS) * CHARS_PER_TOKEN;
  const half = Math.max(1, Math.floor(at / 2));
  interface Result {
    message: number;
    part: number;
    /** The results' size so far, this one included. */
    upTo: number;
    /** The conversation's step it answers: its assistant message, counted from one. */
    step: number;
    big: boolean;
  }
  const results: Result[] = [];
  /** Where each step starts and each of the person's messages is, by message. */
  const steps: number[] = [];
  const asked: number[] = [];
  let total = 0;
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") steps.push(index);
    else if (message.role === "user") asked.push(index);
    else {
      for (const [part, one] of message.parts.entries()) {
        if (one.type !== "tool_result") continue;
        const size = JSON.stringify(one.content ?? null).length;
        total += size;
        results.push({
          message: index,
          part,
          upTo: total,
          step: steps.length,
          big: size >= TRIM_MIN_CHARS,
        });
      }
    }
  }
  if (total <= at) return { messages, trimmed: 0 };
  // The last crossing: the results first passed `at + (crossings - 1) * half` there.
  const crossings = Math.ceil((total - at) / half);
  const passed = at + (crossings - 1) * half;
  const crossedAt = results.find((one) => one.upTo > passed);
  if (!crossedAt) return { messages, trimmed: 0 };
  const cutTo = crossings * half;
  // What was never trimmed at the crossing, from the history as it was then.
  const stepsBefore = steps.filter((index) => index <= crossedAt.message);
  let keepFrom = stepsBefore[Math.max(0, stepsBefore.length - TRIM_KEEP_STEPS)] ?? 0;
  if (options.onlyCurrentReasoning) {
    const lastAsked = asked.filter((index) => index < crossedAt.message).at(-1) ?? 0;
    keepFrom = Math.min(keepFrom, lastAsked);
  }
  const trim = results.filter((one) => one.big && one.upTo <= cutTo && one.message < keepFrom);
  if (trim.length === 0) return { messages, trimmed: 0 };
  const out = messages.slice();
  for (const one of trim) {
    const message = out[one.message] as Message;
    const parts = message.parts.slice();
    const part = parts[one.part] as ToolResultPart;
    parts[one.part] = { ...part, content: trimNote(part.name, one.step) };
    out[one.message] = { ...message, parts };
  }
  return { messages: out, trimmed: trim.length };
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
      // For the model alone: the tool line shows `error` (#641).
      ...(error instanceof GuidedRefusal ? { guidance: error.guidance } : {}),
    },
    words: error.message,
  };
}

/** What a tool said, as its result for the model. A refusal under 500 is its answer, in words. */
export async function callTool(
  tool: AssistantTool,
  input: Record<string, unknown>,
  options?: { idempotencyKey?: string; proposal?: unknown; secret?: string },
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

/** The result part a call's masked answer is kept and sent as. */
const resultPart = (
  one: { call: { id: string }; tool: { name: string } },
  answer: { content: JSONValue; isError: boolean; workspaceId: string | null },
): ToolResultPart => ({
  type: "tool_result",
  callId: one.call.id,
  name: one.tool.name,
  content: answer.content,
  isError: answer.isError,
  workspaceId: answer.workspaceId,
});

/** The answer of a call that the reply never began. */
const NOT_BEGUN = { content: LEFT_OUT_RESULT, isError: true, workspaceId: null };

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
  const began: ChatMode = setup.mode ?? "ask_first";
  let listed: ReadonlySet<string> = setup.listed ?? new Set<string>();
  /** Goes from Auto to Ask first when the person turns Auto off, and never back in one reply. */
  let mode = began;
  const readNow = async () => {
    const now = await setup.now?.();
    if (!now) return;
    if (mode === "auto") mode = now.mode;
    listed = now.listed;
  };
  /**
   * The error that a step ran into between or after its changes: nothing more is done, the results
   * so far are kept, so the model is never told that a change that was made was not, and the reply
   * ends.
   */
  let broke: { error: unknown } | undefined;
  /** Reads what holds now in the middle of a step, whose results so far must be kept. */
  const lookAgain = async () => {
    if (setup.signal.aborted || broke) return;
    try {
      await readNow();
    } catch (error) {
      broke = { error };
    }
  };
  const loaded = await loadHistory(setup.db, setup.conversationId, setup.tenantId);
  /** The workspaces a tool read in the conversation, by ID. */
  const read = workspacesIn(loaded.flatMap((message) => message.parts));
  /** The values of every workspace a result of the conversation names. */
  const conversationKnown = () => setup.masking.ofRead(read);
  /**
   * The values what the model writes in this step, and a refusal, are masked by, before they are
   * shown or kept: never every workspace for a result that does not say which it read.
   */
  let stepKnown: Known = await conversationKnown();
  // What was kept before a value was masked, or before it was a secret, is sent masked. The
  // messages kept before results said which workspace they read, by every workspace.
  const old = keptBefore(loaded);
  const tenantKnown = old > 0 ? joinKnown(stepKnown, await setup.masking.ofTenant()) : [];
  let messages = [
    ...loaded
      .slice(0, old)
      .map((message) =>
        message.role === "user"
          ? message
          : { ...message, parts: maskedBefore(message.parts, tenantKnown, stepKnown) },
      ),
    ...maskedHistory(loaded.slice(old), stepKnown),
  ];
  /**
   * A tool's answer as it is kept and sent: masked by the values of the workspace it read, whose
   * ID it keeps. A refusal read nothing: its words, which may repeat the call, are masked as what
   * the model writes, by the workspaces a tool read before. Never by the workspace the call
   * names, whose check may be what failed: what the model typed is shown as typed there.
   */
  const masked = async <
    T extends { content: JSONValue; isError?: boolean; words?: string | undefined },
  >(
    answer: T,
    input: JSONValue | Record<string, unknown>,
  ): Promise<T & { workspaceId: string | null }> => {
    const named = workspaceOfCall(input);
    const refused = isRefusal({ content: answer.content, isError: answer.isError ?? true });
    const workspaceId = refused ? null : ((await setup.masking.idOf(named)) ?? null);
    const known = refused
      ? stepKnown
      : workspaceId
        ? await setup.masking.of({ id: workspaceId })
        : [];
    return {
      ...answer,
      content: redactKnown(answer.content, known),
      ...(answer.words !== undefined ? { words: redactText(answer.words, known) } : {}),
      workspaceId,
    };
  };
  /**
   * A proposed call as its action is kept and shown: its input, words and diff masked as what the
   * model writes, and by the workspace the call names (its summary reads it). `masked` says the
   * input was changed so, for Do it. In Auto, what runs is the call as the model made it.
   */
  const keptAction = async (one: {
    call: ToolCallPart;
    summary: { summary: string; diff?: JSONValue | undefined };
  }) => {
    const known = joinKnown(stepKnown, await setup.masking.of(workspaceOfCall(one.call.input)));
    const input = redactKnown(one.call.input, known);
    return {
      input: JSON.stringify(input),
      masked: JSON.stringify(input) !== JSON.stringify(one.call.input),
      summary: redactText(one.summary.summary, known),
      diff:
        one.summary.diff === undefined
          ? null
          : JSON.stringify(redactKnown(one.summary.diff, known)),
    };
  };
  /** The changes this reply asked for and never began, because it was ended first. */
  const leftOut: { summary: string }[] = [];
  /** How a change of Auto ended, where writing it on its action failed: written again at the end. */
  const unsettled: (() => Promise<unknown>)[] = [];
  /** The last message this reply kept, which its stop is written on. */
  let lastKept: string | undefined;
  let steps = 0;
  let cut = false;
  // In Auto, the steps are the task's: counted from the person's last message, across replies.
  const lastSaid = messages.map((one) => one.role).lastIndexOf("user");
  let taskSteps = messages.slice(lastSaid + 1).filter((one) => one.role === "assistant").length;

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
        // What the model wrote, and the inputs of its calls, are kept masked.
        parts: role === "assistant" ? maskedParts(parts, stepKnown) : parts,
        ...(role === "assistant"
          ? { provider: setup.provider, model: setup.model, thinking: setup.thinking ?? null }
          : {}),
        ...(extra.usage ? { usage: extra.usage } : {}),
        ...(extra.stop ? { stop: extra.stop } : {}),
        ...(extra.stopMessage ? { stopMessage: extra.stopMessage } : {}),
      });
      return kept.id;
    });

  /** Ends the reply: its stop on the last message kept, or on an empty one when none was. */
  const finish = async (reason: ReplyStop, detail: StopDetail = {}) => {
    // Auto sums up what it did by itself, once the task ends (#288) or is ended early, and what
    // it did not do any more.
    const sums =
      ["end", "stopped", "cut_off"].includes(reason) ||
      detail.limit?.kind === "time" ||
      detail.autoOff === true ||
      broke !== undefined ||
      leftOut.length > 0;
    for (const settle of unsettled.splice(0)) await settle().catch(() => undefined);
    const { done, failed, notKnown } =
      began === "auto" && sums ? await autoDone() : { done: [], failed: [], notKnown: [] };
    const words = stopWords(reason, { provider: setup.provider, cut, ...detail });
    const early = reason !== "end" && reason !== "waiting";
    const message = [
      ...(early ? [words, autoSummary(done)] : [autoSummary(done), words]),
      failedSummary(failed),
      notKnownSummary(notKnown),
      leftOutSummary(leftOut),
    ]
      .filter(Boolean)
      .join(" ");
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

  /**
   * What Auto did by itself since the person's last message, and was not undone, and what it tried
   * and did not do at a later try either.
   */
  const autoDone = async () => {
    const since = await setup.db
      .selectFrom("assistant_message")
      .select((eb) => eb.fn.max("seq").as("seq"))
      .where("conversation_id", "=", setup.conversationId)
      .where("role", "=", "user")
      .executeTakeFirst();
    const tried = await setup.db
      .selectFrom("assistant_action as a")
      .innerJoin("assistant_message as m", "m.id", "a.message_id")
      .select(["a.summary", "a.status", "a.result"])
      .where("a.conversation_id", "=", setup.conversationId)
      .where("a.auto", "=", true)
      .where("a.status", "in", ["done", "failed"])
      .where("a.undone_at", "is", null)
      .where("m.seq", ">", Number(since?.seq ?? 0))
      .orderBy("m.seq")
      .orderBy("a.position")
      .execute();
    const done = tried.filter((one) => one.status === "done");
    const made = new Set(done.map((one) => one.summary));
    const failed = tried.filter((one) => one.status === "failed" && !made.has(one.summary));
    const maybeMade = (one: { result: unknown }) => one.result === FAILED_ON_INSTANCE;
    return {
      done,
      failed: failed.filter((one) => !maybeMade(one)),
      notKnown: failed.filter(maybeMade),
    };
  };

  const endedWords = (): [ReplyStop, StopDetail] => {
    const { why, seconds } = setup.ended();
    return why === "limit" ? ["limit", { limit: { kind: "time", seconds } }] : [why, {}];
  };

  const specs = setup.tools.map(toolSpec);
  const byName = new Map(setup.tools.map((tool) => [tool.name, tool]));

  try {
    for (;;) {
      if (!setup.signal.aborted) await readNow();
      if (setup.signal.aborted) return await finish(...endedWords());
      if (mode === "auto") {
        // Auto's own limit is the task's, and stands in for the reply's (#288).
        const most = setup.autoSteps ?? AUTO_STEPS;
        if (taskSteps >= most)
          return await finish("limit", { limit: { kind: "auto", steps: most } });
      } else if (steps >= setup.maxSteps) {
        return await finish("limit", { limit: { kind: "steps", steps: setup.maxSteps } });
      }
      if (await setup.capReached()) return await finish("cap_reached");
      steps += 1;
      taskSteps += 1;
      stepKnown = await conversationKnown();
      const shown = streamMasker(stepKnown);
      // The oldest results trimmed first, from the whole history so a note's step is the same
      // each time; then the oldest messages left out, if it is still too long.
      const fitted = fitHistory(
        trimResults(messages, {
          at: setup.trimAt ?? TRIM_AT_TOKENS,
          onlyCurrentReasoning: setup.adapter.onlyCurrentReasoning ?? false,
        }).messages,
      );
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
          ...(setup.thinking ? { thinking: setup.thinking } : {}),
        },
        setup.signal,
      )) {
        switch (event.type) {
          case "text": {
            step.text += event.delta;
            // Shown masked: the end that could start a value waits for the next piece.
            const delta = shown.push(event.delta);
            if (delta !== "") emit({ type: "text", delta });
            break;
          }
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
      const rest = shown.end();
      if (rest !== "") emit({ type: "text", delta: rest });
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
      // `run` and `start` are resolved to the script's or flow's own tool, which every gate reads
      // from here on: its card, its permission, and Auto's list by path (#371).
      const decided = await Promise.all(
        calls.map(async (call) => {
          const called = byName.get(call.name);
          if (!called) {
            return {
              call,
              result: {
                content: `There is no tool ${call.name}, or the person may not use it.`,
                isError: true,
              },
            } as const;
          }
          const resolved = await resolveCall(called, call.input);
          if ("problem" in resolved) {
            return {
              call,
              tool: called,
              result: { content: resolved.problem, isError: true },
            } as const;
          }
          return { call, tool: resolved.tool, input: resolved.input } as const;
        }),
      );
      type Valid = (typeof decided)[number] & {
        tool: AssistantTool;
        input: Record<string, unknown>;
      };
      const valid = (one: (typeof decided)[number]): one is Valid =>
        "input" in one && one.tool !== undefined;
      // What the gate says of each: a read runs now; in Auto, a draft or a listed run runs by
      // itself once its card's words are written; anything else waits on a card.
      const reads = new Set(
        decided
          .filter(valid)
          .flatMap((one) =>
            one.tool.effect === "read" && gateOf(one.tool, mode, listed) === "runs"
              ? [one.call.id]
              : [],
          ),
      );
      const asking = decided.filter(valid).filter((one) => !reads.has(one.call.id));
      // What each change will do, for its card or Auto's list. A tool may refuse here, before
      // anything is proposed (a draft in a production workspace, a body that is not a flow): the
      // model is told why, in the editor's words, and no card is drawn (#266).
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
      type Proposed = Valid & { summary: Summary; auto: boolean };
      await readNow();
      /** The change as it waits on a card. A run of models says which are not listed (#497). */
      const carded = (one: Valid & { summary: Summary }): Proposed => {
        const unlisted = unlistedWords(one.tool, mode, listed);
        const { summary } = one;
        return {
          ...one,
          summary: unlisted ? { ...summary, summary: `${summary.summary} ${unlisted}` } : summary,
          auto: false,
        };
      };
      const ready: Proposed[] = proposed.flatMap((each) => {
        if (!("summary" in each) || !each.summary) return [];
        const { one, summary } = each;
        // A draft open in an editor waits for Apply there, in Auto too (#276, decision 0010, 3).
        const auto =
          gateOf(one.tool, mode, listed) === "runs" &&
          !(one.tool.effect === "draft" && setup.draftOpen?.(summary.diff));
        return [auto ? { ...one, summary, auto } : carded({ ...one, summary })];
      });
      const waiting = ready.filter((one) => !one.auto);
      const byItself = ready.filter((one) => one.auto);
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
            workspaceId: null,
          });
          continue;
        }
        const before = refusedBefore.get(one.call.id);
        const refused = before
          ? await masked({ content: before.content, words: before.words }, one.call.input)
          : undefined;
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
            workspaceId: refused.workspaceId,
          });
          continue;
        }
        if (!("input" in one) || !one.tool || !reads.has(one.call.id)) continue;
        if (setup.signal.aborted) {
          results.push(resultPart(one, NOT_BEGUN));
          continue;
        }
        // A read that waits on a worker says so while it waits (POLISH-001, decision 0024 §6).
        const words = await one.tool.waiting?.(one.input).catch(() => undefined);
        emit({
          type: "tool",
          id: one.call.id,
          name: one.tool.name,
          phase: "running",
          summary: toolLine(one.tool.name, "running"),
          ...(words ? { words } : {}),
        });
        const answer = await masked(await callTool(one.tool, one.input), one.call.input);
        emit({
          type: "tool",
          id: one.call.id,
          name: one.tool.name,
          phase: answer.isError ? "failed" : "done",
          summary: toolLine(one.tool.name, answer.isError ? "failed" : "done", answer.words),
        });
        results.push(resultPart(one, answer));
      }
      // What Auto runs by itself: each kept as an action marked `auto`, named on the call so
      // what it writes says so, and run as the person with the action's id as its key (#288).
      // A change that has begun is finished. Before each one: a reply that was ended makes no
      // more of them, and one that Auto may no longer make waits on a card.
      for (const one of byItself) {
        await lookAgain();
        if (setup.signal.aborted || broke || gateOf(one.tool, mode, listed) !== "runs") {
          waiting.push(carded(one));
          continue;
        }
        const { diff } = one.summary;
        const id = newId();
        const position = calls.indexOf(one.call);
        let summary: string;
        try {
          const shownAction = await keptAction(one);
          summary = shownAction.summary;
          await setup.keep((db) =>
            db
              .insertInto("assistant_action")
              .values({
                id,
                tenant_id: setup.tenantId,
                conversation_id: setup.conversationId,
                message_id: assistantId,
                call_id: one.call.id,
                position,
                workspace_id: setup.workspaceId,
                tool: one.tool.name,
                input: shownAction.input,
                permission: one.tool.permission ?? null,
                summary,
                diff: shownAction.diff,
                masked: shownAction.masked,
                status: "running",
                auto: true,
              })
              .execute(),
          );
        } catch (error) {
          // It has not begun.
          broke = { error };
          waiting.push(carded(one));
          continue;
        }
        emit({
          type: "tool",
          id: one.call.id,
          name: one.tool.name,
          phase: "running",
          summary: `Doing it by itself: ${summary}`,
        });
        const settle = (status: "done" | "failed", content: JSONValue) =>
          setup.keep((db) =>
            db
              .updateTable("assistant_action")
              .set({ status, result: JSON.stringify(content), decided_at: new Date() })
              .where("id", "=", id)
              .execute(),
          );
        if (setup.chat) {
          setup.chat.actionId = id;
          setup.chat.mode = "auto";
        }
        let answer: Awaited<ReturnType<typeof callTool>> & { workspaceId: string | null };
        /** The tool ran: what fails after it is its answer being masked, not the change. */
        let ran: Awaited<ReturnType<typeof callTool>> | undefined;
        try {
          ran = await callTool(one.tool, one.input, {
            idempotencyKey: id,
            ...(diff !== undefined && diff !== null ? { proposal: diff } : {}),
          });
          answer = await masked(ran, one.call.input);
        } catch (error) {
          const isError = ran ? ran.isError : true;
          const content = ran ? answerNotShown(isError) : FAILED_ON_INSTANCE;
          results.push(resultPart(one, { content, isError, workspaceId: null }));
          broke = { error };
          const settled = () => settle(isError ? "failed" : "done", content);
          await settled().catch(() => unsettled.push(settled));
          emit({
            type: "tool",
            id: one.call.id,
            name: one.tool.name,
            phase: isError ? "failed" : "done",
            summary: isError ? `${one.tool.name} did not work.` : `Done by itself: ${summary}`,
          });
          continue;
        } finally {
          if (setup.chat) {
            setup.chat.actionId = undefined;
            setup.chat.mode = undefined;
          }
        }
        results.push(resultPart(one, answer));
        const settled = () => settle(answer.isError ? "failed" : "done", answer.content);
        try {
          await settled();
        } catch (error) {
          broke = { error };
          unsettled.push(settled);
        }
        emit({
          type: "tool",
          id: one.call.id,
          name: one.tool.name,
          phase: answer.isError ? "failed" : "done",
          summary: answer.isError
            ? `${one.tool.name} did not work${answer.words ? `: ${answer.words}` : "."}`
            : `Done by itself: ${summary}`,
        });
      }
      waiting.sort((a, b) => calls.indexOf(a.call) - calls.indexOf(b.call));
      // No card is shown for a reply that was ended while its reads and changes ran.
      if (waiting.length > 0) await lookAgain();
      const ended = setup.signal.aborted || broke !== undefined;
      if (ended) results.push(...waiting.map((one) => resultPart(one, NOT_BEGUN)));
      await keepMessage("tool", results);
      if (ended) {
        for (const one of waiting) {
          // A question is no change.
          if (one.tool.effect === "ask") continue;
          // What cannot be masked is not shown: the tool's name stands for it.
          leftOut.push(await keptAction(one).catch(() => ({ summary: one.tool.name })));
        }
        if (setup.signal.aborted) return await finish(...endedWords());
        throw broke?.error;
      }
      messages = [...messages, { role: "tool", parts: results }];
      // What the model writes from now on is masked by the workspaces these calls read too.
      addRead(read, results);

      if (waiting.length > 0) {
        const actions: {
          id: string;
          tenant_id: string;
          conversation_id: string;
          message_id: string;
          call_id: string;
          position: number;
          workspace_id: string | null;
          tool: string;
          input: string;
          permission: string | null;
          summary: string;
          diff: string | null;
          masked: boolean;
        }[] = [];
        for (const one of waiting) {
          const { summary, input, diff, masked: changed } = await keptAction(one);
          actions.push({
            id: newId(),
            tenant_id: setup.tenantId,
            conversation_id: setup.conversationId,
            message_id: assistantId,
            call_id: one.call.id,
            position: calls.indexOf(one.call),
            workspace_id: setup.workspaceId,
            tool: one.tool.name,
            input,
            permission: one.tool.permission ?? null,
            summary,
            diff,
            masked: changed,
          });
        }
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
        return await finish("waiting", {
          waiting: actions.length,
          questions: waiting.filter((one) => one.tool.effect === "ask").length,
          // Said only of what Auto would have done by itself.
          autoOff:
            mode !== began && waiting.some((one) => gateOf(one.tool, began, listed) === "runs"),
        });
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

/**
 * Answers a waiting call in the kept conversation. `workspaceId` is the workspace the call read,
 * by ID, or null where it read none (a person's answer, a refusal).
 */
export async function answerCall(
  db: Db,
  conversationId: string,
  action: { message_id: string; call_id: string; tool: string },
  content: JSONValue,
  isError: boolean,
  workspaceId: string | null,
): Promise<void> {
  const messageId = await resultMessageOf(db, conversationId, action.message_id);
  if (!messageId) return;
  await addResults(db, messageId, [
    {
      type: "tool_result",
      callId: action.call_id,
      name: action.tool,
      content,
      isError,
      workspaceId,
    },
  ]);
}
