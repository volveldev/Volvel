import { parse, renderText } from "@volvel/markup";
import { Button, IconButton, iconClassesOf, Notice, Skeleton } from "@volvel/ui";
import { ArrowDown, ArrowLeft, History, SquarePen, X } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type ApiError, useLoadOf } from "../api.ts";
import { useKeptScroll } from "../help/scroll.ts";
import {
  closeHelp,
  focusOnSlotTabs,
  openAssistant,
  openedByRestore,
  useHelp,
} from "../help/store.ts";
import { useCan } from "../kit/Can.tsx";
import { reducedMotion } from "../kit/motion.ts";
import { Reconnecting } from "../kit/Reconnecting.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import { ActionCard, type ActionResult, announcement, cardState } from "./ActionCard.tsx";
import { AssistantChats } from "./AssistantChats.tsx";
import { AutoLine, AutoSwitch, QuestionCard } from "./Auto.tsx";
import type { AssistantAccess } from "./access.ts";
import { assistantShowing, markSeen, useReplies } from "./attention.ts";
import {
  type Action,
  attach,
  behindOf,
  type ChatMode,
  type Conversation,
  clearRefusal,
  conversationPath,
  decide,
  dismissFailure,
  type Failure,
  isMaking,
  type Message,
  refuse,
  type StopReason,
  send,
  setMode,
  stop,
  type Turn,
  undo,
  useChat,
} from "./chat.ts";
import { assistantContext } from "./context.ts";
import { draftKey, readDraft, writeDraft } from "./drafts.ts";
import { ReplyText } from "./Reply.tsx";
import { secretsIn, withoutSecrets } from "./secrets.ts";
import { type ToolCall, ToolLines } from "./Tool.tsx";
import { toolWords } from "./toolWords.ts";

/** The composer's hint while a change waits: sending declines what waits (#269, #460). */
const WROTE_AGAIN_HINT = "assistant-wrote-again";
/** Why Send waits while a new chat is made (#1166). */
const MAKING_HINT = "assistant-making";
const MAKING_WORDS =
  "Your first message is starting this chat. When it has started, you can send this one.";

/** How long a second press on the same place is taken as part of the first. */
const DOUBLE_PRESS_MS = 500;

/**
 * **Send** and **Stop** take each other's place under the pointer, so the second click of a
 * double-click would do the other one: send the next message, or stop the reply just asked for.
 * After a Stop, Send waits a moment. A double-click that began on Send does not press Stop.
 */
function useDoublePress(busy: boolean) {
  const stopPressed = useRef(false);
  const busySince = useRef(0);
  const [justStopped, setJustStopped] = useState(false);
  useLayoutEffect(() => {
    if (busy) busySince.current = Date.now();
    if (busy || !stopPressed.current) return;
    stopPressed.current = false;
    setJustStopped(true);
    const timer = setTimeout(() => setJustStopped(false), DOUBLE_PRESS_MS);
    return () => {
      clearTimeout(timer);
      setJustStopped(false);
    };
  }, [busy]);
  /** Whether this click presses Stop. `clicks`: 2 for the second click of a double-click. */
  const pressesStop = (clicks: number) => {
    if (clicks > 1 && Date.now() - busySince.current < DOUBLE_PRESS_MS) return false;
    stopPressed.current = true;
    return true;
  };
  return { justStopped, pressesStop };
}

/** The composer's words for this conversation, kept in the tab's storage as they are typed. */
function useDraft(key: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => readDraft(key));
  const shown = useRef(key);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    setText(readDraft(key));
  }, [key]);
  return [
    text,
    (next: string) => {
      setText(next);
      writeDraft(shown.current, next);
    },
  ];
}

/** What the person reads when a reply ends other than plainly (#262's words, when it sent some). */
export function stopWords(reason: StopReason, message: string | null): string {
  if (message) return message;
  // The instance's own words (kernel/assistant/words.ts), for a reply kept without them (#270).
  switch (reason) {
    case "stopped":
      return "Stopped. What was written so far is kept, and nothing more was asked of the provider.";
    case "cut_off":
      return "Cut off: the instance stopped while it wrote this reply. What was written so far is kept. Ask it to go on.";
    case "length":
      return "The reply reached the most the model may write at once, and was cut. Ask it to go on, or ask for less at a time.";
    case "refusal":
      return "The model declined to answer this. Ask in other words, or start a new chat.";
    case "rate_limited":
      return "The provider is busy. Try again in a minute.";
    case "error":
      return "Something went wrong on the instance while the assistant answered. Try again; if it goes on, an operator can find what happened in the instance's logs.";
    case "limit":
      return "The reply took the most steps or time one reply may take, and was stopped. Ask it to go on, or ask for less at a time.";
    case "waiting":
      return "The assistant proposed a change, and nothing is done yet. Press Do it to make it (Apply, when its draft is open here), or Don't.";
    default:
      return "";
  }
}

const FAILING: readonly StopReason[] = ["error", "rate_limited", "refusal", "cap_reached"];

/** The line under a reply that did not simply end, with Continue when it was cut at the limit. */
function StopLine({
  reason,
  message,
  onContinue,
}: {
  reason: StopReason;
  message: string | null;
  onContinue?: (() => void) | undefined;
}) {
  const words = stopWords(reason, message);
  if (!words) return null;
  return (
    <div
      data-stop={reason}
      className={`flex flex-wrap items-center gap-2 text-meta ${FAILING.includes(reason) ? "text-danger" : "text-ink-muted"}`}
    >
      <span>{words}</span>
      {(reason === "length" || reason === "cut_off") && onContinue ? (
        <Button size="small" onClick={onContinue}>
          Continue
        </Button>
      ) : null}
    </div>
  );
}

/** What the tools answered, by their call's id, from the conversation as it is kept. */
function resultsOf(messages: Message[]): Map<string, ActionResult> {
  const results = new Map<string, ActionResult>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "tool_result") {
        results.set(part.callId, { content: part.content, isError: part.isError });
      }
    }
  }
  return results;
}

/** The words a person asks again with, for a change that expired or changed under it. */
const askAgainText = (action: Pick<Action, "summary">) =>
  `Propose this again, from what is there now: ${action.summary}`;

/**
 * Says each card to a screen reader once as it arrives, and once as it is decided. What was
 * already there when the conversation opened is not said.
 */
function useCardAnnouncements(
  conversation: string | undefined,
  actions: Action[],
  results: Map<string, ActionResult>,
  loaded: boolean,
  behind: Set<string>,
): string {
  const [said, setSaid] = useState("");
  const seen = useRef<{ conversation: string | undefined; states: Map<string, string> } | null>(
    null,
  );
  const states = actions.map(
    (one) =>
      [
        one,
        cardState(one, {
          now: Date.now(),
          ...(results.get(one.callId ?? "") ? { result: results.get(one.callId ?? "") } : {}),
        }),
      ] as const,
  );
  const key = states.map(([one, state]) => `${one.id}:${state}`).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is what the states are
  useEffect(() => {
    const now = new Map(states.map(([one, state]) => [one.id, state]));
    if (!loaded) return;
    if (seen.current === null || seen.current.conversation !== conversation) {
      seen.current = { conversation, states: now };
      return;
    }
    const before = seen.current.states;
    seen.current = { conversation, states: now };
    const changed = states.filter(
      ([one, state]) => before.get(one.id) !== state && state !== "working",
    );
    // Several cards of one reply arriving: the one to decide first is said (#460).
    const last =
      changed.find(([one, state]) => state === "waiting" && !behind.has(one.id)) ?? changed.at(-1);
    if (last) setSaid(announcement(last[0], last[1]));
  }, [key, conversation, loaded]);
  return said;
}

/** What the person wrote, on the right. */
function Said({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="m-0 max-w-[85%] rounded-panel bg-action-soft px-3 py-2 text-ink text-body-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
        <span className="sr-only">You: </span>
        {text}
      </p>
    </div>
  );
}

const textOf = (message: Message) =>
  message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n\n");

/** Says a streaming reply to a screen reader once a paragraph is whole, never word by word. */
function useParagraphs(turn: Turn | undefined): string {
  const [said, setSaid] = useState("");
  const told = useRef(0);
  const reply = turn?.reply ?? "";
  const ending = turn?.phase === "ending";
  useEffect(() => {
    if (reply.length < told.current) told.current = 0;
    const whole = ending ? reply.length : reply.lastIndexOf("\n\n");
    if (whole <= told.current) return;
    const next = renderText(parse(reply.slice(told.current, whole))).trim();
    told.current = whole;
    if (next) setSaid(next);
  }, [reply, ending]);
  useEffect(() => {
    if (!turn) told.current = 0;
  }, [turn]);
  return said;
}

/** On a phone, how far the on-screen keyboard reaches up, so the composer stays above it. */
function useKeyboardInset(on: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!on || !viewport) return;
    const update = () =>
      setInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [on]);
  return inset;
}

/**
 * The assistant's tab of the right-hand slot (#268): the conversation, its reply as it is
 * written, and the composer. It acts as the person (decision 0010), and sends where they are with
 * each message (#263).
 */
export function AssistantPanel({
  tenantId,
  workspaceId,
  workspaceSlug,
  operator = false,
  access,
  full = false,
  shown: onScreen = true,
  closeButton = true,
}: {
  tenantId: string;
  workspaceId?: string | undefined;
  workspaceSlug?: string | undefined;
  operator?: boolean;
  access: AssistantAccess;
  /** The slot takes the whole screen: a phone, where the on-screen keyboard is minded. */
  full?: boolean;
  /** Whether the assistant is what the slot shows now, for keeping the chat's place while not. */
  shown?: boolean;
  /** Its own close button: none when the slot's header, with its tabs, has one. */
  closeButton?: boolean;
}) {
  const { conversation } = useHelp();
  const read = useLoadOf<Conversation>(
    conversation ? conversationPath(tenantId, conversation) : null,
  );
  const chat = useChat(tenantId, conversation);
  const turn = chat.turn;
  const busy = turn !== undefined;
  const { justStopped, pressesStop } = useDoublePress(busy);
  const making = chat.making === true;
  const shownDraft = draftKey(tenantId, conversation);
  const [draft, setDraft] = useDraft(shownDraft);
  // The chat on screen when an answer comes: by then it can be another one than when it was asked.
  const onScreenNow = useRef(shownDraft);
  onScreenNow.current = shownDraft;
  const composer = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [deciding, setDeciding] = useState<string>();
  /** The card whose first button takes the focus once it may be pressed (#460). */
  const [focusNext, setFocusNext] = useState<string>();
  /** Auto for a chat not made yet, sent when it is made (#288). */
  const [newMode, setNewMode] = useState<ChatMode>("ask_first");
  /** Why turning Auto on or off was refused, said under the switch. */
  const [modeRefused, setModeRefused] = useState<string>();
  /** The panel shows the conversation, or the person's past chats. */
  const [view, setView] = useState<"chat" | "chats">(() =>
    access.state?.state === "no_permission" && access.state.readChats && !conversation
      ? "chats"
      : "chat",
  );
  const settingsWrite = useCan(`/tenants/${tenantId}`, "assistant_settings:write");
  const inset = useKeyboardInset(full);
  const said = useParagraphs(turn);
  const motion = reducedMotion() ? "instant" : "smooth";

  // A refusal that says the person's access or the assistant changed: ask again what holds now.
  const failure = chat.failure;
  const { reload } = access;
  useEffect(() => {
    if (failure && ["no_permission", "off", "not_set_up", "cap"].includes(failure.kind)) {
      void reload();
    }
  }, [failure, reload]);
  // A reply that the cap ended: the box gives way to the cap's line, as after a reload.
  const cappedReply = turn?.stop?.reason === "cap_reached";
  useEffect(() => {
    if (cappedReply) void reload();
  }, [cappedReply, reload]);

  // Opened: the composer takes focus, so the person can type at once.
  useEffect(() => {
    if (focusOnSlotTabs() || openedByRestore()) return;
    (composer.current ?? heading.current)?.focus({ preventScroll: true });
  }, []);

  const state = access.state?.state;
  // `assistant:read` without `assistant:write`: their chats are theirs to read and delete, not to send in.
  const readOnly = access.state?.state === "no_permission" && access.state.readChats === true;
  const noPermission =
    (state === "no_permission" && !readOnly) || failure?.kind === "no_permission";
  // Past the tenant's monthly cap, in the instance's words. A reply still being written keeps Stop.
  const capWords =
    failure?.kind === "cap"
      ? failure.words
      : access.state?.state === "ready" && !busy
        ? access.state.capped
        : undefined;
  const blocked: ReactNode = noPermission ? (
    "You don't have the assistant. A tenant admin can give it to you."
  ) : readOnly ? (
    "You can read, rename and delete your chats here. Sending needs the assistant permission, which a tenant admin gives."
  ) : capWords ? (
    capWords
  ) : state === "off" ? (
    // Who turned it off, in the instance's words when it refuses a message (#270).
    access.state?.state === "off" && access.state.offBy === "tenant" ? (
      "The assistant is turned off for this tenant. A tenant admin can turn it on under Governance › AI assistant."
    ) : access.state?.state === "off" && access.state.offBy === "operator" ? (
      "An operator of this instance turned the assistant off for this tenant. Only an operator can turn it on again."
    ) : (
      "An operator turned the assistant off for this whole instance, with ASSISTANT_OFF. Only an operator can turn it on again."
    )
  ) : state === "not_set_up" ? (
    <>
      The assistant isn't set up for this tenant. A tenant admin can set it up in{" "}
      {settingsWrite ? (
        <Link to={`/t/${tenantId}/assistant`} className={TEXT_LINK}>
          AI assistant
        </Link>
      ) : (
        <strong>AI assistant</strong>
      )}{" "}
      under Governance.
    </>
  ) : undefined;

  // A change that waits needs nothing of the provider: it is still decided past the cap.
  const decides = !blocked || (capWords !== undefined && !noPermission && !readOnly);

  // Auto is offered while a tenant admin allows it; a chat in Auto shows it, kept on the chat (#288).
  const autoAllowed = access.state?.state === "ready" && access.state.auto !== false;
  const mode: ChatMode = conversation ? (read.data?.mode ?? "ask_first") : newMode;
  const auto = autoAllowed && mode === "auto";
  const changeMode = async (on: boolean) => {
    const next: ChatMode = on ? "auto" : "ask_first";
    setModeRefused(undefined);
    if (!conversation) {
      setNewMode(next);
      return;
    }
    const refused = await setMode(tenantId, conversation, next);
    if (refused) {
      setModeRefused(refused);
      void reload();
    }
  };

  const messages = read.data?.messages ?? [];
  // A reply read again (#725) begins after the message it names; one begun here, after `before`.
  const kept = turn
    ? turn.fromSeq !== undefined
      ? messages.filter((one) => one.seq <= (turn.fromSeq as number))
      : messages.slice(0, turn.before)
    : messages;
  // The person's message that a reply read again answers, when it began with one.
  const turnText =
    turn?.text ??
    (turn?.fromSeq !== undefined
      ? (messages
          .find((one) => one.seq === (turn.fromSeq as number) + 1 && one.role === "user")
          ?.parts.filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n") ?? null)
      : null);

  // A reply the instance is writing that this page is not reading (#725): another tab started it,
  // or the page was reloaded. It is read again, and streams on here.
  const replying = read.data?.replying === true;
  const turnFromSeq = read.data?.turnFromSeq;
  useEffect(() => {
    if (conversation && replying && !busy) {
      attach(tenantId, { id: conversation, turnFromSeq: turnFromSeq ?? null });
    }
  }, [tenantId, conversation, replying, busy, turnFromSeq]);

  // Shown: a reply that ended or waits here is seen, and its dot goes (#725).
  const { items: replyItems } = useReplies();
  const unseenHere = replyItems.some((one) => one.id === conversation && one.state !== "writing");
  const seenNow = onScreen && view === "chat" && assistantShowing(conversation);
  useEffect(() => {
    if (conversation && unseenHere && seenNow) markSeen(tenantId, conversation);
  }, [tenantId, conversation, unseenHere, seenNow]);

  // The conversation is the one region that scrolls (#385). It follows a reply while the person is
  // at its end, lets go as soon as they scroll up, and keeps its place for each chat, for the page
  // session: across the tabs, the Chats list, and the slot closed and opened again.
  const scroll = useKeptScroll({
    key: `chat ${conversation ?? "new"}`,
    shown: onScreen && view === "chat",
    ready: !conversation || read.data !== undefined || turn !== undefined,
    follow: true,
  });
  const arrived = countMessages(kept, turn);
  const fresh = useNewSince(arrived, scroll.atEnd, conversation);
  const actions = read.data?.actions ?? [];
  const results = resultsOf(messages);
  const actionCalls = new Set(actions.map((one) => one.callId));
  // A reply's changes are decided in order: those behind an earlier one wait for it (#460).
  const behind = behindOf(actions);
  const cardSaid = useCardAnnouncements(
    conversation,
    [
      ...actions,
      ...(turn?.actions ?? [])
        .filter((one) => !actions.some((kept) => kept.id === one.id))
        .map((one) => ({ ...one, messageId: "", status: "pending" as const })),
    ],
    results,
    !conversation || read.data !== undefined,
    behind,
  );
  // The change that waits for the person, if any: the marker beside the composer leads to it.
  // The first one of its reply only: one refused while it still waits leads there, for its Don't (#460).
  const waiting = actions.find(
    (one) =>
      one.status === "pending" &&
      !behind.has(one.id) &&
      ["waiting", "refused"].includes(
        cardState(one, { now: Date.now(), refusal: chat.refusals?.[one.id] }),
      ),
  );
  // The words the person was warned about: the warning shows while the draft is still those words.
  const [warned, setWarned] = useState<string>();
  /** The composer's send: key-shaped text is held back until the person decides. */
  const sendDraft = () => {
    if (busy || blocked || justStopped) return;
    if (secretsIn(draft).length > 0) {
      setWarned(draft);
      return;
    }
    void submit(draft);
  };
  const submit = async (text: string) => {
    const words = text.trim();
    if (!words || busy || blocked || (!conversation && isMaking(tenantId))) return;
    dismissFailure(tenantId, conversation);
    setDraft("");
    // What the person sends is read at the end, and the reply followed from there.
    scroll.toEnd();
    let sentIn = conversation;
    const answer = await send({
      tenantId,
      conversation,
      text: words,
      context: assistantContext({
        ...(operator ? { operator } : {}),
        ...(workspaceSlug ? { workspaceSlug } : {}),
      }),
      workspaceId,
      before: messages.length,
      mode: conversation ? undefined : newMode,
      onMade: (id) => {
        sentIn = id;
      },
    });
    if (answer === "accepted" && !conversation) setNewMode("ask_first");
    // Not taken: the words go back to their own chat, before what was typed since.
    if (answer !== "accepted") {
      const place = draftKey(tenantId, sentIn);
      const shows = onScreenNow.current === place;
      const since = (shows ? composer.current?.value : undefined) ?? readDraft(place);
      const both = since.trim() === "" ? text : `${text}\n\n${since}`;
      if (!shows) return writeDraft(place, both);
      setDraft(both);
      composer.current?.focus();
    }
  };

  const onDecide = async (
    action: string,
    decision: "do" | "decline" | "applied" | "answer",
    answer?: string,
    /** What the person typed in a binding card's secure field (#379): sent with Do it only. */
    secret?: string,
  ) => {
    if (!conversation || busy || deciding || behind.has(action)) return;
    // Don't on a refused card keeps the refusal said while it is declined (#460).
    if (decision !== "decline") clearRefusal(tenantId, conversation, action);
    setDeciding(action);
    // The card after it in the same reply, whose first button takes the focus once it may be pressed.
    const decided = actions.find((one) => one.id === action);
    const next = actions.find(
      (one) =>
        one.id !== action &&
        one.status === "pending" &&
        one.messageId === decided?.messageId &&
        behind.has(one.id),
    );
    try {
      const outcome = await decide({
        tenantId,
        conversation,
        action,
        decision,
        ...(answer !== undefined ? { answer } : {}),
        ...(secret ? { secret } : {}),
        before: messages.length,
      });
      if (outcome === "accepted") setFocusNext(next?.id);
      else {
        // Refused: the focus stays with the card, which says why, and not on the page (#460).
        setFocusNext(undefined);
        document.getElementById(`assistant-action-${action}`)?.focus({ preventScroll: true });
      }
    } finally {
      setDeciding(undefined);
    }
  };

  // Once the card after the decided one may be pressed, its first button takes the focus (#460),
  // not the top of the panel.
  useEffect(() => {
    if (!focusNext || busy) return;
    if (actions.find((one) => one.id === focusNext)?.status !== "pending") {
      setFocusNext(undefined);
      return;
    }
    if (behind.has(focusNext)) return;
    const button = document
      .getElementById(`assistant-action-${focusNext}`)
      ?.querySelector<HTMLElement>(
        "[data-confirmation-actions] button:not([disabled]):not([aria-disabled='true'])",
      );
    if (!button) return;
    setFocusNext(undefined);
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "nearest", behavior: motion });
  });

  const onUndo = async (action: string) => {
    if (!conversation) return;
    clearRefusal(tenantId, conversation, action);
    const refused = await undo(tenantId, conversation, action);
    if (refused) refuse(tenantId, conversation, action, refused);
  };

  const title = noPermission
    ? "Assistant"
    : view === "chats"
      ? "Chats"
      : (read.data?.title ?? (conversation && read.loading ? "" : "New chat"));
  const gone = (read.error as ApiError | undefined)?.status === 404 || failure?.kind === "gone";

  const body = (() => {
    if (access.state === undefined && access.loading) {
      return <Skeleton lines={3} label="Loading the assistant" />;
    }
    if (access.state === undefined) {
      return (
        <Notice
          tone="danger"
          action={
            <Button size="small" onClick={() => void access.reload()}>
              Try again
            </Button>
          }
        >
          Whether you have the assistant could not be read.
        </Notice>
      );
    }
    if (noPermission) return null;
    if (gone) {
      return (
        <Notice
          tone="info"
          action={
            <Button size="small" onClick={() => openAssistant(null)}>
              Start a new chat
            </Button>
          }
        >
          This conversation was deleted or is not yours.
        </Notice>
      );
    }
    if (read.error) {
      return (
        <Notice
          tone="danger"
          action={
            <Button size="small" onClick={() => void read.reload()}>
              Try again
            </Button>
          }
        >
          The conversation could not be loaded. {read.error.message}
        </Notice>
      );
    }
    // A reply under way in a chat just made is drawn at once, not after the chat is read.
    if (conversation && !read.data && !turn)
      return <Skeleton lines={4} label="Loading the conversation" />;
    if (kept.length === 0 && !turn) {
      return (
        <div className="flex flex-col gap-1 py-6 text-body-sm">
          <p className="m-0 font-medium">Ask about this screen or the product</p>
          <p className="m-0 text-ink-muted">
            {auto
              ? "The assistant reads the product's documentation and knows the screen you are on. It acts as you. In Auto it works through your task by itself, saving drafts you can undo, and still asks before saving code, running, canceling, approving, sharing or removing anything."
              : "The assistant reads the product's documentation and knows the screen you are on. It acts as you, and changes nothing until you confirm."}
          </p>
        </div>
      );
    }
    const card = (action: Action) =>
      action.auto ? (
        <AutoLine
          key={action.id}
          tenantId={tenantId}
          action={action}
          result={results.get(action.callId ?? "")}
          refusal={chat.refusals?.[action.id]}
          onUndo={blocked || busy || !conversation ? undefined : () => onUndo(action.id)}
        />
      ) : action.tool === "ask_person" ? (
        <QuestionCard
          key={action.id}
          action={action}
          result={results.get(action.callId ?? "")}
          state={cardState(action, {
            now: Date.now(),
            refusal: chat.refusals?.[action.id],
            ...(results.get(action.callId ?? "")
              ? { result: results.get(action.callId ?? "") }
              : {}),
          })}
          answering={deciding === action.id}
          behind={behind.has(action.id)}
          onAnswer={
            !decides || !conversation
              ? undefined
              : (answer) => void onDecide(action.id, "answer", answer)
          }
          onSkip={!decides || !conversation ? undefined : () => void onDecide(action.id, "decline")}
        />
      ) : (
        <ActionCard
          key={action.id}
          tenantId={tenantId}
          action={action}
          result={results.get(action.callId ?? "")}
          refusal={chat.refusals?.[action.id]}
          deciding={deciding === action.id}
          behind={behind.has(action.id)}
          onDecide={
            !decides || !conversation
              ? undefined
              : (decision, secret) => void onDecide(action.id, decision, undefined, secret)
          }
          onRefused={
            conversation
              ? (refusal) => refuse(tenantId, conversation, action.id, refusal)
              : undefined
          }
          onAskAgain={blocked || busy ? undefined : () => void submit(askAgainText(action))}
        />
      );
    // What the assistant read, as quiet lines; reads in a row, across its steps, fold into one.
    const drawn: ReactNode[] = [];
    let reads: ToolCall[] = [];
    const flush = (key: string) => {
      if (reads.length > 0) drawn.push(<ToolLines key={`reads-${key}`} calls={reads} />);
      reads = [];
    };
    kept.forEach((message, index) => {
      if (message.role === "tool") return;
      if (message.role === "user") {
        flush(message.id);
        drawn.push(<Said key={message.id} text={textOf(message)} />);
        return;
      }
      for (const part of message.parts) {
        if (part.type !== "tool_call" || actionCalls.has(part.id)) continue;
        const result = results.get(part.id);
        // A call the reply never began, because it was stopped first: its end names the changes.
        if ((result?.content as { leftOut?: unknown } | null | undefined)?.leftOut) continue;
        reads.push({
          id: part.id,
          name: part.name,
          words: toolWords(part.name, part.input, result?.content),
          state: result?.isError ? "failed" : "done",
          input: part.input,
          ...(result ? { result: result.content } : {}),
        });
      }
      const text = textOf(message);
      const own = actions.filter((one) => one.messageId === message.id);
      const isLast = index === kept.length - 1 && !turn;
      const stopLine =
        message.stop &&
        message.stop !== "end" &&
        message.stop !== "tool" &&
        // "A change waits for you" is said while one does: once decided, its card is the record.
        (message.stop !== "waiting" || own.some((one) => one.status === "pending")) ? (
          <StopLine
            key="stop"
            reason={message.stop}
            message={message.stopMessage}
            onContinue={isLast && !blocked ? () => void submit("Continue") : undefined}
          />
        ) : message.stop === "end" && message.stopMessage ? (
          <StopLine key="stop" reason="end" message={message.stopMessage} />
        ) : null;
      if (!text && own.length === 0 && !stopLine && !isLast) return;
      flush(message.id);
      drawn.push(
        <div key={message.id} className="flex min-w-0 flex-col gap-2">
          {text ? <ReplyText text={text} /> : null}
          {own.map(card)}
          {stopLine}
        </div>,
      );
    });
    flush("end");
    return (
      <>
        {drawn}
        {turn ? (
          <div className="flex min-w-0 flex-col gap-2" data-streaming={turn.phase}>
            {turnText !== null ? <Said text={turnText} /> : null}
            <ToolLines
              calls={turn.tools
                .filter((tool) => !actionCalls.has(tool.id))
                .map((tool) => ({
                  id: tool.id,
                  name: tool.name,
                  // What Auto does by itself is said in the card's words, not the tool's (#288).
                  words:
                    tool.phase === "failed" || /^(Doing it|Done) by itself: /.test(tool.summary)
                      ? tool.summary
                      : // A read that waits on a worker says so while it waits (#601, POLISH-001).
                        tool.phase === "running" && tool.words
                        ? tool.words
                        : toolWords(tool.name, undefined),
                  state: tool.phase,
                }))}
            />
            {turn.reply ? (
              <ReplyText text={turn.reply} streaming={turn.phase !== "ending"} />
            ) : turn.phase === "sending" || turn.phase === "streaming" ? (
              <p className="m-0 text-body-sm">
                <span className="vx-shimmer">Thinking…</span>
              </p>
            ) : null}
            {turn.actions.map((action) =>
              action.tool === "ask_person" ? (
                <QuestionCard
                  key={action.id}
                  action={{ ...action, messageId: "", status: "pending" }}
                  state="waiting"
                />
              ) : (
                <ActionCard
                  key={action.id}
                  tenantId={tenantId}
                  action={{ ...action, messageId: "", status: "pending" }}
                />
              ),
            )}
            {turn.phase === "reconnecting" ? <Reconnecting show /> : null}
            {turn.stop && turn.stop.reason !== "end" ? (
              <StopLine reason={turn.stop.reason} message={turn.stop.message || null} />
            ) : null}
          </div>
        ) : null}
      </>
    );
  })();

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    sendDraft();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape in the Chats view, from its header too, goes back to the chat
    <div
      className="flex h-full min-h-0 flex-col bg-surface"
      style={inset > 0 ? { paddingBottom: inset } : undefined}
      onKeyDown={(event) => {
        if (view !== "chats" || event.key !== "Escape" || event.defaultPrevented) return;
        if ((event.target as HTMLElement).closest("[role=dialog]")) return;
        // Back to the chat, and no further: the slot's own Escape would close the panel.
        event.preventDefault();
        event.stopPropagation();
        setView("chat");
        heading.current?.focus({ preventScroll: true });
      }}
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-line border-b pr-2 pl-4">
        {view === "chats" ? (
          <IconButton
            size="small"
            onClick={() => setView("chat")}
            label="Back to the chat"
            tooltip="Back to the chat (Esc)"
          >
            <ArrowLeft aria-hidden="true" size={16} />
          </IconButton>
        ) : null}
        <h2
          ref={heading}
          tabIndex={-1}
          className="m-0 min-w-0 flex-1 truncate text-title outline-none"
        >
          {title || <span className="sr-only">Loading the conversation</span>}
        </h2>
        {noPermission || view === "chats" ? null : (
          <IconButton
            size="small"
            onClick={() => setView("chats")}
            label="Chats"
            tooltip="Your past chats"
          >
            <History aria-hidden="true" size={16} />
          </IconButton>
        )}
        {noPermission || readOnly ? null : (
          <IconButton
            size="small"
            onClick={() => {
              // A reply being written goes on in its own chat, listed as being written (#725).
              openAssistant(null);
              setView("chat");
            }}
            label="New chat"
          >
            <SquarePen aria-hidden="true" size={16} />
          </IconButton>
        )}
        {closeButton ? (
          <button
            type="button"
            aria-label="Close the assistant"
            onClick={closeHelp}
            className={iconClassesOf("quiet", "small")}
          >
            <X aria-hidden="true" size={16} />
          </button>
        ) : null}
      </div>
      {view === "chats" && !noPermission ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          <AssistantChats
            tenantId={tenantId}
            readOnly={readOnly}
            onBack={() => {
              setView("chat");
              heading.current?.focus({ preventScroll: true });
            }}
          />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scroll.regionRef}
            data-slot-scroll="assistant"
            role="log"
            aria-label="Conversation"
            // Each paragraph is said once it is whole, below: not every word as it arrives.
            aria-live="off"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <div ref={scroll.contentRef} className="flex flex-col gap-4 px-4 py-4">
              {body}
            </div>
          </div>
          {!scroll.atEnd ? (
            // Above the message box: how many arrived while the person read up, or the way to the end.
            <button
              type="button"
              data-jump-latest={fresh > 0 ? fresh : ""}
              onClick={() => scroll.toEnd(motion)}
              className="absolute bottom-3 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1 rounded-full border border-line-control bg-raised px-3 text-meta whitespace-nowrap text-ink shadow-overlay hover:bg-hover"
            >
              <ArrowDown aria-hidden="true" size={14} />
              {fresh > 0 ? `${fresh} new message${fresh === 1 ? "" : "s"}` : "Jump to latest"}
            </button>
          ) : null}
        </div>
      )}
      <div aria-live="polite" className="sr-only">
        {said}
      </div>
      <div aria-live="polite" className="sr-only" data-assistant-cards="">
        {cardSaid}
      </div>
      <div
        className={`shrink-0 border-line border-t px-4 py-3 ${view === "chats" ? "hidden" : ""}`}
      >
        {waiting && decides && !busy && !deciding ? (
          <button
            type="button"
            data-waiting-marker=""
            onClick={() => {
              const card = document.getElementById(`assistant-action-${waiting.id}`);
              card?.scrollIntoView({ block: "nearest", behavior: motion });
              card?.focus({ preventScroll: true });
            }}
            className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-action/50 bg-action-soft px-3 py-0.5 text-meta text-action hover:brightness-95"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-action" />
            Waiting for you
          </button>
        ) : null}
        {waiting && !blocked && !busy ? (
          <p id={WROTE_AGAIN_HINT} className="m-0 mb-2 text-meta text-ink-muted">
            Writing again sets the waiting changes aside.
          </p>
        ) : null}
        {blocked ? (
          <p role="status" data-assistant-blocked="" className="m-0 text-body-sm text-ink-muted">
            {blocked}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-2">
            {failure ? <FailureLine failure={failure} /> : null}
            {busy && chat.stop && turn?.phase !== "ending" ? (
              <p
                role={chat.stop.state === "failed" ? "alert" : "status"}
                data-assistant-stop={chat.stop.state}
                className={`m-0 text-meta ${chat.stop.state === "failed" ? "text-danger" : "text-ink-muted"}`}
              >
                {chat.stop.words}
              </p>
            ) : null}
            {warned !== undefined && warned === draft ? (
              <SecretWarning
                onRemove={() => {
                  setDraft(withoutSecrets(draft));
                  setWarned(undefined);
                  composer.current?.focus();
                }}
                onSend={() => {
                  setWarned(undefined);
                  void submit(draft);
                }}
              />
            ) : null}
            {making && draft.trim() !== "" ? (
              <p id={MAKING_HINT} role="status" className="m-0 text-meta text-ink-muted">
                {MAKING_WORDS}
              </p>
            ) : null}
            <div className="flex items-end gap-2">
              <textarea
                ref={composer}
                data-slot-focus=""
                aria-label="Message the assistant"
                aria-describedby={
                  making && draft.trim() !== ""
                    ? MAKING_HINT
                    : waiting && !busy
                      ? WROTE_AGAIN_HINT
                      : undefined
                }
                placeholder="Ask about this screen…"
                rows={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
                    return;
                  }
                  event.preventDefault();
                  sendDraft();
                }}
                className="max-h-40 min-h-control min-w-0 flex-1 resize-none rounded-control border border-line bg-canvas px-3 py-2 text-body-sm text-ink [field-sizing:content] placeholder:text-ink-subtle focus:border-line-strong"
              />
              {making ? (
                <Button type="submit" variant="primary" disabled tooltip={MAKING_WORDS}>
                  Send
                </Button>
              ) : busy ? (
                <Button
                  type="button"
                  onClick={(event) => {
                    if (!pressesStop(event.detail)) return;
                    if (conversation) void stop(tenantId, conversation);
                    composer.current?.focus();
                  }}
                >
                  Stop
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  disabled={draft.trim() === "" || justStopped}
                >
                  Send
                </Button>
              )}
            </div>
          </form>
        )}
        {autoAllowed && !blocked ? (
          <div className="mt-2 flex flex-col gap-1">
            <AutoSwitch
              on={mode === "auto"}
              // The chat that is being made has the choice of its first message.
              disabled={making}
              onChange={(on) => void changeMode(on)}
            />
            {modeRefused ? (
              <p role="alert" className="m-0 text-meta text-danger">
                {modeRefused}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * How many messages the conversation shows: what the person wrote, and each reply with words or a
 * card. A reply under way counts once it has something to read.
 */
export function countMessages(kept: Message[], turn: Turn | undefined): number {
  let count = 0;
  for (const message of kept) {
    if (message.role === "user") count += 1;
    else if (message.role === "assistant" && message.parts.some((part) => part.type === "text"))
      count += 1;
  }
  if (turn) {
    if (turn.text !== null) count += 1;
    if (turn.reply || turn.actions.length > 0) count += 1;
  }
  return count;
}

/**
 * How many messages arrived since the person last saw the end. Seen at the end, or another chat,
 * there are none.
 */
function useNewSince(count: number, atEnd: boolean, conversation: string | undefined): number {
  const [seen, setSeen] = useState({ count, conversation });
  if (seen.conversation !== conversation || (atEnd && seen.count !== count)) {
    setSeen({ count, conversation });
  }
  if (seen.conversation !== conversation || atEnd) return 0;
  // A reply under way becomes its kept messages in one step: never fewer than none.
  return Math.max(0, count - seen.count);
}

/** Why the last message was not taken. The words are kept in the composer. */
function FailureLine({ failure }: { failure: Failure }) {
  return (
    <p role="alert" data-assistant-failure={failure.kind} className="m-0 text-meta text-danger">
      {failure.words}
    </p>
  );
}

/** Key-shaped text in the composer: what is sent goes to the AI provider and stays in the chat. */
function SecretWarning({ onRemove, onSend }: { onRemove: () => void; onSend: () => void }) {
  return (
    <div
      role="alert"
      data-assistant-secret=""
      className="flex flex-col gap-2 rounded-control border border-line bg-raised px-3 py-2"
    >
      <p className="m-0 text-meta text-attention">
        This looks like a password or key. What you send goes to the AI provider and stays in this
        chat. To set up a data source or connection, ask the assistant: it puts a field for the
        password on its card.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="small" variant="primary" onClick={onRemove}>
          Remove it
        </Button>
        <Button type="button" size="small" onClick={onSend}>
          Send anyway
        </Button>
      </div>
    </div>
  );
}
