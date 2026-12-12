import { useEffect, useState } from "react";
import { getSlot, openAssistant, toggleAssistant, useHelp } from "../help/store.ts";
import {
  assistantShowing,
  getReplies,
  loadReplies,
  pendingReplies,
  useReplies,
} from "./attention.ts";
import { attach } from "./chat.ts";

/**
 * Reads the person's replies when the console opens in a tenant, and again when the browser tab
 * is shown again (#725): a reply still being written streams on in the chat, and one that ended
 * while the page was away shows its dot.
 */
export function useReplyWatch(tenantId: string | undefined, may: boolean) {
  useEffect(() => {
    if (!tenantId || !may) return;
    void loadReplies(tenantId, attach);
    const shown = () => {
      if (document.visibilityState === "visible") void loadReplies(tenantId, attach);
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [tenantId, may]);
}

/**
 * The assistant's button and key: with a reply ready or waiting that the person has not seen, it
 * opens that conversation, so the dot leads where it says. Otherwise it opens or closes the slot
 * on the assistant, as it always did.
 */
export function openOrToggleAssistant() {
  const slot = getSlot();
  const shown = slot.open && slot.tab === "assistant" && slot.mode !== "minimized";
  const first = pendingReplies(
    getReplies(),
    assistantShowing(slot.conversation) ? slot.conversation : undefined,
  )[0];
  if (!shown && first) openAssistant(first.id);
  else toggleAssistant();
}

/**
 * Says once, politely, that a reply is ready or waits on the person, while they read the help in
 * the slot (#725). Not each word or step: one line for each reply that ends.
 */
export function ReplyAnnouncer() {
  const { ended } = useReplies();
  const slot = useHelp();
  const [words, setWords] = useState("");
  const reading = slot.open && slot.tab === "help" && slot.mode !== "minimized";
  // biome-ignore lint/correctness/useExhaustiveDependencies: a reply that ended is the reason to speak, not the slot moving
  useEffect(() => {
    if (ended.count === 0 || !reading) return;
    setWords("");
    const said = setTimeout(
      () =>
        setWords(
          ended.state === "waiting"
            ? "The assistant is waiting for you."
            : "The assistant's reply is ready.",
        ),
      100,
    );
    return () => clearTimeout(said);
  }, [ended.count]);
  return (
    <div aria-live="polite" className="sr-only" data-reply-announcer="">
      {words}
    </div>
  );
}
