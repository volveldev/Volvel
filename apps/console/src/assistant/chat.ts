import { useSyncExternalStore } from "react";
import { ApiError, api, apiFetch, invalidatePrefix, read, setRead } from "../api.ts";
import { noteAssistantActivity, setConversation } from "../help/store.ts";
import { fetchStream } from "../kit/fetchStream.ts";
import type { AssistantContext } from "./context.ts";

/**
 * The assistant's replies as they are written (#268), kept outside the panel so a reply goes on
 * while the slot is closed or shows the help, and the panel, opened again, shows where it is.
 * The control plane's stream (#262) says what happens: `text`, `tool`, `action`, `usage`,
 * `saved` and, last, `stop`.
 */

/** A part of a kept message, as `GET …/conversations/:id` reads it (#261). */
export type Part =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; callId: string; name: string; content: unknown; isError: boolean };

export type StopReason =
  | "end"
  | "tool"
  | "length"
  | "refusal"
  | "error"
  | "waiting"
  | "rate_limited"
  | "cap_reached"
  | "limit"
  | "stopped"
  | "cut_off";

export interface Message {
  id: string;
  seq: number;
  role: "user" | "assistant" | "tool";
  parts: Part[];
  stop: StopReason | null;
  stopMessage: string | null;
  createdAt: string;
}

export interface Action {
  id: string;
  messageId: string;
  tool: string;
  summary: string;
  status: "pending" | "running" | "done" | "declined" | "failed" | "expired";
  /** What it changes, when the tool says: for a draft, the change Apply lays on its editor. */
  diff?: unknown;
  /** The tool call it stands for: its result is the `tool_result` part with this `callId`. */
  callId?: string;
  /** What it is given, each value in words, a secret-named one hidden by the server. */
  inputs?: { name: string; value: string }[];
  /** Where it acts. */
  workspace?: { id: string; slug: string; name: string; type: "dev" | "production" } | null;
  /** Declined because the person wrote again while it waited. */
  wroteAgain?: boolean;
  createdAt?: string;
  /** When it stops waiting: Do it after this is refused as expired. */
  expiresAt?: string;
  decidedAt?: string | null;
  /** Auto did it by itself, with no card (#288): listed quietly, with Undo for a draft. */
  auto?: boolean;
  /** When the person undid a draft Auto saved. */
  undoneAt?: string | null;
}

/** How a chat runs the assistant's tools (#288). */
export type ChatMode = "ask_first" | "auto";

/** Why Do it or Apply on one card was not taken, said on that card (#269). */
export interface Refusal {
  /** `draft_open` and `changed` leave the card waiting; anything else is final. */
  code: string;
  words: string;
}

export interface Conversation {
  id: string;
  title: string | null;
  /** Ask first, or Auto (#288). */
  mode?: ChatMode;
  workspace: { id: string; slug: string; name: string } | null;
  messages: Message[];
  actions: Action[];
}

/** A tool as it runs, in the stream's words. */
export interface ToolLine {
  id: string;
  name: string;
  phase: "running" | "done" | "failed";
  summary: string;
  /** While it runs, what it waits on, when the tool says (a worker of a source's pool, #601). */
  words?: string;
}

/** The reply being written, from the person's message (or decision) to its end. */
export interface Turn {
  /** What the person wrote. None for a decision on a change, which has no message of its own. */
  text: string | null;
  reply: string;
  tools: ToolLine[];
  actions: { id: string; tool: string; summary: string }[];
  /**
   * `sending` until the first word; `streaming` while it is written; `reconnecting` when the
   * connection dropped partway and the conversation is read again until the reply's end is kept;
   * `ending` from its stop until the kept conversation is read back.
   */
  phase: "sending" | "streaming" | "reconnecting" | "ending";
  stop?: { reason: StopReason; message: string } | undefined;
  /** How many messages were kept before it: the panel draws those, then this turn. */
  before: number;
}

/** Why the person's message was not taken, in words, with what the panel does about it. */
export interface Failure {
  kind: "refused" | "offline" | "gone" | "cap" | "no_permission" | "off" | "not_set_up" | "busy";
  words: string;
  /** The server's code and its own words, when it answered. */
  code?: string | undefined;
  detail?: string | undefined;
}

interface Chat {
  turn?: Turn | undefined;
  failure?: Failure | undefined;
  /** What was refused on each card, by the action's id, until the conversation moves on. */
  refusals?: Record<string, Refusal> | undefined;
}

/** A conversation's key: its id, or `new` for the chat not made yet, in its tenant. */
const keyOf = (tenantId: string, conversation: string | undefined) =>
  `${tenantId}:${conversation ?? "new"}`;

const chats = new Map<string, Chat>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();
/** Bumped when everything is forgotten (a test's end): a reading-again still going then stops. */
let epoch = 0;
const EMPTY: Chat = {};

function put(key: string, change: (chat: Chat) => Chat) {
  chats.set(key, change(chats.get(key) ?? EMPTY));
  for (const listener of listeners) listener();
}

const editTurn = (key: string, change: (turn: Turn) => Turn) =>
  put(key, (chat) => (chat.turn ? { ...chat, turn: change(chat.turn) } : chat));

/** The reply being written in this conversation, and why the last message was not taken. */
export function useChat(tenantId: string, conversation: string | undefined): Chat {
  const key = keyOf(tenantId, conversation);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => chats.get(key) ?? EMPTY,
    () => chats.get(key) ?? EMPTY,
  );
}

export const conversationPath = (tenantId: string, id: string) =>
  `/tenants/${tenantId}/assistant/conversations/${id}`;

/** What a refusal before the stream opened means for the panel. */
export function failureOf(error: unknown): Failure {
  if (error instanceof ApiError) {
    return { ...kindOf(error), code: error.code, detail: error.message };
  }
  return typeof navigator !== "undefined" && navigator.onLine === false
    ? { kind: "offline", words: "Offline. Your message is kept." }
    : {
        kind: "offline",
        words: "The instance could not be reached. Your message is kept: send it again.",
      };
}

function kindOf(error: ApiError): Failure {
  if (error.status === 403) {
    return {
      kind: "no_permission",
      words: "You don't have the assistant. A tenant admin can give it to you.",
    };
  }
  // The instance's words, the same before a reply and during one (#270).
  if (error.code === "cap_reached") return { kind: "cap", words: error.message };
  if (error.code === "assistant_off") return { kind: "off", words: error.message };
  if (error.code === "assistant_not_set_up") return { kind: "not_set_up", words: error.message };
  if (error.status === 404) {
    return { kind: "gone", words: "This conversation was deleted or is not yours." };
  }
  if (error.code === "conversation_busy" || error.code === "too_many_streams") {
    return { kind: "busy", words: error.message };
  }
  return { kind: "refused", words: error.message };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the conversation, as kept, holds the end of a reply begun after its first `before` messages. */
const ended = (conversation: Conversation, before: number) =>
  conversation.messages
    .slice(before)
    .some((one) => one.role === "assistant" && one.stop !== null && one.stop !== "tool");

/**
 * Reads the conversation again until the reply's end is kept, then lets the panel draw it from
 * there. `once`: the stream said its stop, which the control plane sends after keeping the reply.
 * `brief`: after Stop, while the control plane keeps what was written, for a few seconds at most.
 * `patient`: the connection dropped, so it keeps asking, waiting while the browser is offline.
 */
async function settle(
  tenantId: string,
  id: string,
  key: string,
  mode: "once" | "brief" | "patient",
) {
  const path = conversationPath(tenantId, id);
  const before = chats.get(key)?.turn?.before ?? 0;
  let kept: Conversation | undefined;
  const started = epoch;
  for (let attempt = 0; ; attempt += 1) {
    if (epoch !== started) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      await new Promise((resolve) => addEventListener("online", resolve, { once: true }));
    }
    kept = await api.get<Conversation>(path).catch(() => undefined);
    if (kept && (mode === "once" || ended(kept, before))) break;
    if (mode !== "patient" && attempt >= 8) break;
    await wait(Math.min(5000, 300 * 2 ** Math.min(attempt, 4)));
  }
  // The kept messages take the turn's place in one step, so the reply is never drawn twice or not at all.
  if (kept) setRead(path, kept);
  else invalidatePrefix(path);
  put(key, (chat) => ({ ...chat, turn: undefined }));
}

/** Reads one stream into the turn of `key`. */
async function run(
  tenantId: string,
  id: string,
  key: string,
  path: string,
  body: unknown,
): Promise<"accepted" | Failure> {
  const controller = new AbortController();
  controllers.set(key, controller);
  let opened = false;
  let stopped = false;
  try {
    await fetchStream(path, body, {
      signal: controller.signal,
      onOpen: () => {
        opened = true;
      },
      onEvent: ({ event, data }) => {
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return;
        }
        // Something the person has not seen, while the help is what the slot shows (#385).
        if (["text", "tool", "action", "stop"].includes(event)) noteAssistantActivity();
        if (event === "text") {
          editTurn(key, (turn) => ({
            ...turn,
            phase: "streaming",
            reply: turn.reply + String(payload.delta ?? ""),
          }));
        } else if (event === "tool") {
          const line = payload as unknown as ToolLine;
          editTurn(key, (turn) => ({
            ...turn,
            phase: "streaming",
            tools: [...turn.tools.filter((one) => one.id !== line.id), line],
          }));
        } else if (event === "action") {
          const action = payload as unknown as Turn["actions"][number];
          editTurn(key, (turn) => ({ ...turn, actions: [...turn.actions, action] }));
        } else if (event === "stop") {
          stopped = true;
          editTurn(key, (turn) => ({
            ...turn,
            phase: "ending",
            stop: {
              reason: payload.reason as StopReason,
              message: String(payload.message ?? ""),
            },
          }));
        }
      },
    });
  } catch (error) {
    if (controller.signal.aborted && !opened) {
      put(key, (chat) => ({ ...chat, turn: undefined }));
      return { kind: "refused", words: "Stopped before it was sent. Your message is kept." };
    }
    if (controller.signal.aborted) {
      // Stop: what arrived stays, marked as stopped, while the control plane keeps it.
      editTurn(key, (turn) => ({
        ...turn,
        phase: "ending",
        stop: { reason: "stopped", message: "" },
      }));
      void settle(tenantId, id, key, "brief");
      return "accepted";
    }
    if (!opened) {
      // Not taken: nothing was kept, and the person's words go back where they wrote them.
      put(key, (chat) => ({ ...chat, turn: undefined }));
      return failureOf(error);
    }
  } finally {
    if (controllers.get(key) === controller) controllers.delete(key);
  }
  if (stopped) {
    void settle(tenantId, id, key, "once");
    return "accepted";
  }
  // The connection dropped partway, or ended with no stop: read the conversation until it ends.
  editTurn(key, (turn) => ({ ...turn, phase: "reconnecting" }));
  void settle(tenantId, id, key, "patient");
  return "accepted";
}

/**
 * The changes that wait behind an earlier one of the same reply (#460). The instance decides a
 * reply's changes in the order it proposed them (their `position`, which is the order it lists
 * them in), and refuses one pressed before an earlier one that still waits: only the first
 * waiting one of each reply is pressed.
 */
export function behindOf(actions: readonly Pick<Action, "id" | "messageId" | "status">[]) {
  const first = new Set<string>();
  const behind = new Set<string>();
  for (const one of actions) {
    if (one.status !== "pending") continue;
    if (first.has(one.messageId)) behind.add(one.id);
    else first.add(one.messageId);
  }
  return behind;
}

/** The refusal the instance answers a change pressed before an earlier one with (#460). */
export const NOT_IN_ORDER = "not_in_order";

/** Whether a reply is being written in this conversation now. */
export const isBusy = (tenantId: string, conversation: string | undefined) =>
  chats.get(keyOf(tenantId, conversation))?.turn !== undefined;

/**
 * Sends the person's message, making the conversation first when it is a new chat. Resolves with
 * `accepted`, or with the failure when nothing was taken, so the panel puts the words back.
 */
export async function send(options: {
  tenantId: string;
  conversation: string | undefined;
  text: string;
  context: AssistantContext;
  workspaceId: string | undefined;
  /** How many messages the conversation holds now. */
  before: number;
  /** For a new chat: Auto, when the person turned it on before their first message (#288). */
  mode?: ChatMode | undefined;
}): Promise<"accepted" | Failure> {
  const { tenantId, text, context } = options;
  let id = options.conversation;
  const newKey = keyOf(tenantId, undefined);
  if (!id) {
    put(newKey, () => ({}));
    try {
      const response = await apiFetch(`/tenants/${tenantId}/assistant/conversations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
          ...(options.mode === "auto" ? { mode: "auto" } : {}),
        }),
      });
      id = (await read<{ id: string }>(response)).id;
    } catch (error) {
      const failure = failureOf(error);
      put(newKey, () => ({ failure }));
      return failure;
    }
  }
  const key = keyOf(tenantId, id);
  put(key, () => ({
    turn: { text, reply: "", tools: [], actions: [], phase: "sending", before: options.before },
  }));
  // The new chat is this conversation now: the panel, and the address, follow it.
  if (!options.conversation) setConversation(id);
  const answer = await run(tenantId, id, key, `${conversationPath(tenantId, id)}/messages`, {
    text,
    context,
  });
  if (answer !== "accepted") put(key, () => ({ failure: answer }));
  return answer;
}

/** Does, or declines, a change the assistant proposed, and reads the reply that follows. */
export async function decide(options: {
  tenantId: string;
  conversation: string;
  action: string;
  /**
   * `applied`: a draft's change the person applied in its open editor, which saves it. `answer`:
   * the person's answer to a question the assistant asked (#288), in `answer`.
   */
  decision: "do" | "decline" | "applied" | "answer";
  answer?: string;
  /**
   * What the person typed in a binding card's secure field (#379). It goes with Do it, in this
   * request's body, from the browser to the instance only, and is kept nowhere here.
   */
  secret?: string;
  before: number;
}): Promise<"accepted" | Failure> {
  const { tenantId, conversation } = options;
  const key = keyOf(tenantId, conversation);
  const turn: Turn = {
    text: null,
    reply: "",
    tools: [],
    actions: [],
    phase: "sending",
    before: options.before,
  };
  put(key, (chat) => ({ ...(chat.refusals ? { refusals: chat.refusals } : {}), turn }));
  let answer: "accepted" | Failure;
  try {
    answer = await run(
      tenantId,
      conversation,
      key,
      `${conversationPath(tenantId, conversation)}/actions/${options.action}`,
      {
        decision: options.decision,
        ...(options.decision === "answer" ? { answer: options.answer } : {}),
        ...(options.decision === "do" && options.secret ? { secret: options.secret } : {}),
      },
    );
  } catch (error) {
    answer = failureOf(error);
  }
  if (answer !== "accepted") {
    // A refused decision never leaves a reply in the making (#460): the turn this began goes,
    // whatever refused it, so the other cards and the message box are as they were.
    put(key, (chat) => (chat.turn === turn ? { ...chat, turn: undefined } : chat));
    // Said on the card it was pressed on, not under the composer. One that is no longer waiting
    // (decided in another tab, expired, declined) is read again and drawn as it is now, as is one
    // pressed before an earlier one: read again, it says "After the one above." (#460).
    if (answer.code !== "action_closed" && answer.code !== NOT_IN_ORDER) {
      refuse(tenantId, conversation, options.action, {
        code: answer.code ?? answer.kind,
        // Not reached: a decision has no message to keep, so it says what holds for the change.
        words:
          answer.detail ??
          (answer.kind === "offline"
            ? "The instance could not be reached, so nothing was done."
            : answer.words),
      });
    }
    invalidatePrefix(conversationPath(tenantId, conversation));
  } else if (options.decision === "do") {
    // What Do it changed is read again by the screen behind the panel: the Deploy screen's
    // drafts and the drafts count after a delete or a discard (#381), a run's list, a trigger.
    invalidatePrefix(`/tenants/${tenantId}/workspaces`);
  }
  return answer;
}

/**
 * Turns Auto on or off for one chat (#288). The conversation is read again, so every tab shows
 * what holds. Resolves with the refusal's words, if it was refused.
 */
export async function setMode(
  tenantId: string,
  conversation: string,
  mode: ChatMode,
): Promise<string | undefined> {
  const path = conversationPath(tenantId, conversation);
  try {
    await api.patch(path, { mode });
    return undefined;
  } catch (error) {
    return error instanceof ApiError ? error.message : "It could not be changed. Try again.";
  } finally {
    invalidatePrefix(path);
  }
}

/**
 * Undoes a draft Auto saved by itself (#288): the draft goes back as it was. Resolves with the
 * refusal, said on its line, if it was refused.
 */
export async function undo(
  tenantId: string,
  conversation: string,
  action: string,
): Promise<Refusal | undefined> {
  const path = conversationPath(tenantId, conversation);
  try {
    await api.post(`${path}/actions/${action}/undo`, {});
    return undefined;
  } catch (error) {
    return error instanceof ApiError
      ? { code: error.code ?? "refused", words: error.message }
      : { code: "offline", words: "The instance could not be reached. Try again." };
  } finally {
    invalidatePrefix(path);
  }
}

/** Says on a card why it was not taken. */
export function refuse(tenantId: string, conversation: string, action: string, refusal: Refusal) {
  put(keyOf(tenantId, conversation), (chat) => ({
    ...chat,
    refusals: { ...chat.refusals, [action]: refusal },
  }));
}

/** Takes back what was said on a card, as Do it or Apply is pressed again. */
export function clearRefusal(tenantId: string, conversation: string, action: string) {
  put(keyOf(tenantId, conversation), (chat) => {
    if (!chat.refusals?.[action]) return chat;
    const { [action]: _gone, ...rest } = chat.refusals;
    return { ...chat, refusals: rest };
  });
}

/**
 * Stop: ends the reply being written in this conversation. The instance is told first, so the reply
 * is kept as stopped, not as cut off by a closed page (#359); it ends here whether that arrives or not.
 */
export function stop(tenantId: string, conversation: string | undefined) {
  const controller = controllers.get(keyOf(tenantId, conversation));
  if (!controller) return;
  if (!conversation) {
    controller.abort();
    return;
  }
  const told = api.post(`${conversationPath(tenantId, conversation)}/stop`, {}).catch(() => {});
  void Promise.race([told, wait(STOP_TELL_MS)]).then(() => controller.abort());
}

/** How long Stop waits for the instance to note it before the reply is ended anyway. */
const STOP_TELL_MS = 2000;

/** Puts away the line that said why the last message was not taken. */
export function dismissFailure(tenantId: string, conversation: string | undefined) {
  put(keyOf(tenantId, conversation), (chat) => ({ ...chat, failure: undefined }));
}

/** For tests: nothing being written, nothing failed. */
export function resetChats() {
  epoch += 1;
  for (const controller of controllers.values()) controller.abort();
  controllers.clear();
  chats.clear();
  for (const listener of listeners) listener();
}
