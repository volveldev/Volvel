import { useSyncExternalStore } from "react";
import { api } from "../api.ts";
import { getSlot } from "../help/store.ts";

/**
 * The person's replies that want their eye (#725): one being written, one that ended and that they
 * have not seen (`ready`), and one that waits on them (`waiting`: a change to confirm, or a
 * question). The instance keeps whether a reply was seen with its conversation, so the dot on the
 * assistant's button survives a reload, a closed tab and the documentation. The header's button,
 * the slot's Assistant tab and the chat list all read it here, and draw it with `ReplyDot`.
 */

export type ReplyState = "writing" | "ready" | "waiting";

export interface ReplyItem {
  id: string;
  title: string | null;
  state: ReplyState;
  /** The last message kept before the reply began, for drawing a reply read again. */
  turnFromSeq?: number | null;
}

interface Replies {
  tenantId: string | undefined;
  items: ReplyItem[];
  /** Bumped once for each reply that ends while the assistant is not shown, for one announcement. */
  ended: { count: number; state: "ready" | "waiting" | undefined };
}

const EMPTY: Replies = { tenantId: undefined, items: [], ended: { count: 0, state: undefined } };
let replies: Replies = EMPTY;
const listeners = new Set<() => void>();

function set(next: Partial<Replies>) {
  replies = { ...replies, ...next };
  for (const listener of listeners) listener();
}

/** The person's replies that want their eye, as last known. */
export function useReplies(): Replies {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => replies,
    () => replies,
  );
}

export const getReplies = (): Readonly<Replies> => replies;

/** Whether this conversation is what the person sees now: the slot open on it, not shrunk. */
export function assistantShowing(conversation: string | undefined): boolean {
  const slot = getSlot();
  return (
    conversation !== undefined &&
    slot.open &&
    slot.tab === "assistant" &&
    slot.mode !== "minimized" &&
    slot.conversation === conversation
  );
}

/**
 * The replies to point the person to: ended and not seen, or waiting on them, other than the one
 * they are looking at. Waiting ones first.
 */
export function pendingReplies(state: Replies, showing?: string): ReplyItem[] {
  return state.items
    .filter((one) => one.state !== "writing" && one.id !== showing)
    .sort((a, b) => (a.state === b.state ? 0 : a.state === "waiting" ? -1 : 1));
}

/** The words a dot says, for the button's name: why it is there. */
export function replyWords(state: ReplyState): string {
  return state === "waiting"
    ? "waiting for you"
    : state === "ready"
      ? "a reply is ready"
      : "writing a reply";
}

/**
 * Reads the person's replies from the instance: on opening the console in a tenant, after a
 * reload, and when the tab is shown again. Each reply still being written is read again, so it
 * streams on in the chat.
 */
export async function loadReplies(
  tenantId: string,
  attach: (tenantId: string, item: ReplyItem) => void,
): Promise<void> {
  if (replies.tenantId !== tenantId) set({ tenantId, items: [] });
  let answer: { items: ReplyItem[] };
  try {
    answer = await api.get<{ items: ReplyItem[] }>(`/tenants/${tenantId}/assistant/replies`);
  } catch {
    // No assistant here, or the instance could not be reached: nothing to point to.
    return;
  }
  if (replies.tenantId !== tenantId) return;
  set({ items: answer.items });
  for (const item of answer.items) if (item.state === "writing") attach(tenantId, item);
}

/** A reply began in this conversation, in this tab. */
export function noteWriting(tenantId: string, id: string, title?: string | null) {
  if (replies.tenantId !== tenantId) return;
  const had = replies.items.find((one) => one.id === id);
  set({
    items: [
      { id, title: title ?? had?.title ?? null, state: "writing" },
      ...replies.items.filter((one) => one.id !== id),
    ],
  });
}

/**
 * A reply ended in this conversation. One the person was looking at is seen; one they were not
 * waits for them, with a dot, and is announced once.
 */
export function noteEnded(tenantId: string, id: string, reason: string) {
  if (replies.tenantId !== tenantId) return;
  const rest = replies.items.filter((one) => one.id !== id);
  // They pressed Stop, so they were there.
  if (reason === "stopped") {
    set({ items: rest });
    return;
  }
  const state: ReplyState = reason === "waiting" ? "waiting" : "ready";
  const had = replies.items.find((one) => one.id === id);
  set({
    items: [{ id, title: had?.title ?? null, state }, ...rest],
    ...(assistantShowing(id) ? {} : { ended: { count: replies.ended.count + 1, state } }),
  });
}

/** The person sees the conversation now: its dot goes, here and on the instance. */
export function markSeen(tenantId: string, id: string) {
  const had = replies.items.find((one) => one.id === id);
  if (!had || had.state === "writing") return;
  set({ items: replies.items.filter((one) => one.id !== id) });
  void api.post(`/tenants/${tenantId}/assistant/conversations/${id}/seen`, {}).catch(() => {});
}

/** The conversation is gone: deleted, alone or with all of them. */
export function forgetReplies(id?: string) {
  set({ items: id === undefined ? [] : replies.items.filter((one) => one.id !== id) });
}

/** For tests: what the instance said of the person's replies in a tenant. */
export function knowReplies(tenantId: string, items: ReplyItem[]) {
  set({ tenantId, items });
}

/** For tests. */
export function resetReplies() {
  replies = EMPTY;
  for (const listener of listeners) listener();
}
