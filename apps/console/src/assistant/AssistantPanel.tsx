import { parse, renderText } from "@volvel/markup";
import { Button, Notice, Skeleton } from "@volvel/ui";
import { ArrowDown, SquarePen, X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useStickToBottom } from "use-stick-to-bottom";
import { type ApiError, useLoadOf } from "../api.ts";
import { closeHelp, openAssistant, useHelp } from "../help/store.ts";
import { useCan } from "../kit/Can.tsx";
import { reducedMotion } from "../kit/motion.ts";
import { applyInEditor, type DraftProposal, useEditorOpenFor } from "../kit/proposals.tsx";
import { Reconnecting } from "../kit/Reconnecting.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import type { AssistantAccess } from "./access.ts";
import {
  type Action,
  type Conversation,
  conversationPath,
  decide,
  dismissFailure,
  type Failure,
  type Message,
  type StopReason,
  send,
  stop,
  type Turn,
  useChat,
} from "./chat.ts";
import { assistantContext } from "./context.ts";
import { ReplyText } from "./Reply.tsx";

/** What the composer holds for each conversation, kept for the tab's life (POLISH-006). */
const draftKey = (tenantId: string, conversation: string | undefined) =>
  `vx.assistant.draft:${tenantId}:${conversation ?? "new"}`;

function readDraft(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, text: string) {
  try {
    if (text === "") sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, text);
  } catch {
    // Without the tab's storage the panel still works; the words are only not kept over a reload.
  }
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
  switch (reason) {
    case "stopped":
      return "Stopped";
    case "length":
      return "The reply was cut off at the model's limit.";
    case "refusal":
      return "The model declined to answer this.";
    case "rate_limited":
      return "The provider is limiting requests. Try again in a minute.";
    case "error":
      return "Something went wrong while the assistant answered. Try again.";
    case "limit":
      return "The reply took the most steps or time one reply may take, and was stopped.";
    case "waiting":
      return "A change waits for you. Nothing is done until you press Do it.";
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
      {reason === "length" && onContinue ? (
        <Button size="small" onClick={onContinue}>
          Continue
        </Button>
      ) : null}
    </div>
  );
}

/** A tool the assistant used, as one quiet line. #269 replaces these with its folded tool lines. */
function ToolNote({ children }: { children: ReactNode }) {
  return <p className="m-0 truncate text-meta text-ink-subtle">{children}</p>;
}

/** The change to a draft an action carries, when it is one (#266): what Apply lays on its editor. */
const draftProposalOf = (diff: unknown): DraftProposal | undefined => {
  const one = diff as Partial<DraftProposal> | null | undefined;
  return one &&
    typeof one.path === "string" &&
    (one.kind === "flow" || one.kind === "script" || one.kind === "table") &&
    Array.isArray(one.parts) &&
    one.body
    ? (one as DraftProposal)
    : undefined;
};

/**
 * A change the assistant proposed, kept minimal so the loop can be used: what it will do, and Do
 * it or Don't. #269 replaces it with the confirmation card (where, the details, the diff, and its
 * record once decided).
 *
 * A change to a draft whose editor is open in this tab is **Apply**, not Do it: it lands in the
 * editor as one step to undo, and is never saved behind the person (decision 0010, 3). One open
 * elsewhere, by someone else or in another tab, is refused at Do it and waits for Apply (#276).
 */
function ActionBox({
  action,
  onDecide,
  deciding,
}: {
  action: Pick<Action, "id" | "summary"> & {
    status?: Action["status"] | undefined;
    diff?: unknown;
  };
  onDecide?: ((decision: "do" | "decline" | "applied") => void) | undefined;
  deciding?: boolean;
}) {
  const status = action.status ?? "pending";
  const proposal = draftProposalOf(action.diff);
  const here = useEditorOpenFor(proposal?.kind, proposal?.path);
  const [refused, setRefused] = useState<string>();
  const [applyingNow, setApplyingNow] = useState(false);
  const apply = async () => {
    if (!proposal || !onDecide) return;
    setRefused(undefined);
    setApplyingNow(true);
    try {
      const applied = await applyInEditor(proposal);
      if (applied.applied) onDecide("applied");
      else setRefused(applied.words);
    } finally {
      setApplyingNow(false);
    }
  };
  const done: Record<Action["status"], string> = {
    pending: here
      ? `Waits for you. The ${proposal?.kind ?? "draft"} is open here: Apply puts the change in its editor as one step to undo.`
      : "Waits for you. Nothing is done until you press Do it.",
    running: "Being done…",
    done: "Done.",
    declined: "You declined.",
    failed: "It was tried, and it failed.",
    expired: "Not done: it waited too long, or you wrote again.",
  };
  return (
    <section
      aria-label="A change the assistant proposes"
      className="flex flex-col gap-2 rounded-control border border-line bg-canvas px-3 py-2"
    >
      <p className="m-0 text-body-sm">{action.summary}</p>
      <p className="m-0 text-meta text-ink-muted">{done[status]}</p>
      {refused ? (
        <p role="alert" className="m-0 text-meta text-danger">
          {refused}
        </p>
      ) : null}
      {status === "pending" && onDecide ? (
        <div className="flex gap-2">
          {here ? (
            <Button
              size="small"
              variant="primary"
              loading={deciding === true || applyingNow}
              onClick={() => void apply()}
            >
              Apply
            </Button>
          ) : (
            <Button
              size="small"
              variant="primary"
              loading={deciding === true}
              onClick={() => onDecide("do")}
            >
              Do it
            </Button>
          )}
          <Button size="small" disabled={deciding === true} onClick={() => onDecide("decline")}>
            Don't
          </Button>
        </div>
      ) : null}
    </section>
  );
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
}: {
  tenantId: string;
  workspaceId?: string | undefined;
  workspaceSlug?: string | undefined;
  operator?: boolean;
  access: AssistantAccess;
  /** The slot takes the whole screen: a phone, where the on-screen keyboard is minded. */
  full?: boolean;
}) {
  const { conversation } = useHelp();
  const read = useLoadOf<Conversation>(
    conversation ? conversationPath(tenantId, conversation) : null,
  );
  const chat = useChat(tenantId, conversation);
  const turn = chat.turn;
  const busy = turn !== undefined;
  const [draft, setDraft] = useDraft(draftKey(tenantId, conversation));
  const composer = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [deciding, setDeciding] = useState<string>();
  const settingsWrite = useCan(`/tenants/${tenantId}`, "assistant_settings:write");
  const inset = useKeyboardInset(full);
  const said = useParagraphs(turn);
  const motion = reducedMotion() ? "instant" : "smooth";
  const { scrollRef, contentRef, isAtBottom, scrollToBottom } = useStickToBottom({
    initial: motion,
    resize: motion,
  });

  // A refusal that says the person's access or the assistant changed: ask again what holds now.
  const failure = chat.failure;
  const { reload } = access;
  useEffect(() => {
    if (failure && ["no_permission", "off", "not_set_up", "cap"].includes(failure.kind)) {
      void reload();
    }
  }, [failure, reload]);

  // Opened: the composer takes focus, so the person can type at once.
  useEffect(() => {
    (composer.current ?? heading.current)?.focus({ preventScroll: true });
  }, []);

  const state = access.state?.state;
  const noPermission = state === "no_permission" || failure?.kind === "no_permission";
  const capped = failure?.kind === "cap";
  const blocked: ReactNode = noPermission ? (
    "You don't have the assistant. A tenant admin can give it to you."
  ) : capped ? (
    failure.words
  ) : state === "off" ? (
    access.state?.state === "off" && access.state.offBy === "tenant" ? (
      "The assistant is off for this tenant."
    ) : (
      "The instance's operator has turned the assistant off."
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

  const messages = read.data?.messages ?? [];
  const kept = turn ? messages.slice(0, turn.before) : messages;
  const actions = read.data?.actions ?? [];

  const submit = async (text: string) => {
    const words = text.trim();
    if (!words || busy || blocked) return;
    dismissFailure(tenantId, conversation);
    setDraft("");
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
    });
    // Not taken: the words go back where they were written, unless something new was typed.
    if (answer !== "accepted") {
      const now = composer.current?.value ?? "";
      if (now.trim() === "") setDraft(text);
      composer.current?.focus();
    }
  };

  const onDecide = async (action: string, decision: "do" | "decline" | "applied") => {
    if (!conversation || busy) return;
    setDeciding(action);
    try {
      await decide({ tenantId, conversation, action, decision, before: messages.length });
    } finally {
      setDeciding(undefined);
    }
  };

  const title = noPermission
    ? "Assistant"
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
    if (conversation && !read.data) return <Skeleton lines={4} label="Loading the conversation" />;
    if (kept.length === 0 && !turn) {
      return (
        <div className="flex flex-col gap-1 py-6 text-body-sm">
          <p className="m-0 font-medium">Ask about this screen or the product</p>
          <p className="m-0 text-ink-muted">
            The assistant reads the product's documentation and knows the screen you are on. It acts
            as you, and changes nothing until you confirm.
          </p>
        </div>
      );
    }
    return (
      <>
        {kept.map((message, index) => {
          if (message.role === "tool") return null;
          if (message.role === "user") return <Said key={message.id} text={textOf(message)} />;
          const text = textOf(message);
          const calls = message.parts.filter((part) => part.type === "tool_call");
          const own = actions.filter((one) => one.messageId === message.id);
          const isLast = index === kept.length - 1 && !turn;
          return (
            <div key={message.id} className="flex flex-col gap-2">
              {calls.map((call) => (
                <ToolNote key={call.id}>Used {call.name}</ToolNote>
              ))}
              {text ? <ReplyText text={text} /> : null}
              {own.map((action) => (
                <ActionBox
                  key={action.id}
                  action={action}
                  deciding={deciding === action.id}
                  onDecide={blocked ? undefined : (decision) => void onDecide(action.id, decision)}
                />
              ))}
              {message.stop && message.stop !== "end" && message.stop !== "tool" ? (
                <StopLine
                  reason={message.stop}
                  message={message.stopMessage}
                  onContinue={isLast && !blocked ? () => void submit("Continue") : undefined}
                />
              ) : message.stop === "end" && message.stopMessage ? (
                <StopLine reason="end" message={message.stopMessage} />
              ) : null}
            </div>
          );
        })}
        {turn ? (
          <div className="flex flex-col gap-2" data-streaming={turn.phase}>
            {turn.text !== null ? <Said text={turn.text} /> : null}
            {turn.tools.map((tool) => (
              <ToolNote key={tool.id}>{tool.summary}</ToolNote>
            ))}
            {turn.reply ? (
              <ReplyText text={turn.reply} streaming={turn.phase !== "ending"} />
            ) : turn.phase === "sending" || turn.phase === "streaming" ? (
              <p className="m-0 text-body-sm">
                <span className="vx-shimmer">Thinking…</span>
              </p>
            ) : null}
            {turn.actions.map((action) => (
              <ActionBox key={action.id} action={action} />
            ))}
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
    void submit(draft);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-surface"
      style={inset > 0 ? { paddingBottom: inset } : undefined}
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-line border-b pr-2 pl-4">
        <h2
          ref={heading}
          tabIndex={-1}
          className="m-0 min-w-0 flex-1 truncate text-title outline-none"
        >
          {title || <span className="sr-only">Loading the conversation</span>}
        </h2>
        {noPermission ? null : (
          <Button
            size="small"
            variant="quiet"
            onClick={() => {
              if (busy) stop(tenantId, conversation);
              openAssistant(null);
            }}
            aria-label="New chat"
            tooltip="New chat"
          >
            <SquarePen aria-hidden="true" size={16} />
          </Button>
        )}
        <button
          type="button"
          aria-label="Close the assistant"
          onClick={closeHelp}
          className="flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-sunken hover:text-ink"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {/* The conversation follows a reply while the person is at its end, and lets go as soon as they
            scroll up or select text (use-stick-to-bottom; the region after Vercel AI Elements). */}
        <div
          ref={scrollRef}
          role="log"
          aria-label="Conversation"
          // Each paragraph is said once it is whole, below: not every word as it arrives.
          aria-live="off"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
          tabIndex={0}
          className="h-full overflow-y-auto overscroll-contain"
        >
          <div ref={contentRef} className="flex flex-col gap-4 px-4 py-4">
            {body}
          </div>
        </div>
        {!isAtBottom ? (
          <button
            type="button"
            onClick={() => void scrollToBottom()}
            className="absolute bottom-3 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-raised px-3 text-meta text-ink shadow-overlay hover:bg-hover"
          >
            <ArrowDown aria-hidden="true" size={14} />
            Jump to latest
          </button>
        ) : null}
      </div>
      <div aria-live="polite" className="sr-only">
        {said}
      </div>
      <div className="shrink-0 border-line border-t px-4 py-3">
        {blocked ? (
          <p role="status" data-assistant-blocked="" className="m-0 text-body-sm text-ink-muted">
            {blocked}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-2">
            {failure ? <FailureLine failure={failure} /> : null}
            <div className="flex items-end gap-2">
              <textarea
                ref={composer}
                data-slot-focus=""
                aria-label="Message the assistant"
                placeholder="Ask about this screen…"
                rows={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
                    return;
                  }
                  event.preventDefault();
                  void submit(draft);
                }}
                className="max-h-40 min-h-control min-w-0 flex-1 resize-none rounded-control border border-line bg-canvas px-3 py-2 text-body-sm text-ink [field-sizing:content] placeholder:text-ink-subtle focus:border-line-strong"
              />
              {busy ? (
                <Button
                  type="button"
                  onClick={() => {
                    stop(tenantId, conversation);
                    composer.current?.focus();
                  }}
                >
                  Stop
                </Button>
              ) : (
                <Button type="submit" variant="primary" disabled={draft.trim() === ""}>
                  Send
                </Button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/** Why the last message was not taken. The words are kept in the composer. */
function FailureLine({ failure }: { failure: Failure }) {
  return (
    <p role="alert" data-assistant-failure={failure.kind} className="m-0 text-meta text-danger">
      {failure.words}
    </p>
  );
}
