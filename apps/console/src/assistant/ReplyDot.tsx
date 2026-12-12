import { type ReplyState, replyWords } from "./attention.ts";

/**
 * The one mark for a reply that wants the person's eye (#725, POLISH-013): on the header's
 * assistant button, the slot's Assistant tab and the chat list. A filled dot for a reply that is
 * ready or waits on the person; a ring that breathes, unless motion is reduced, for one being
 * written. Its words are for a screen reader, after what it marks, unless `said` is false because
 * the name around it already says them.
 */
export function ReplyDot({
  state,
  said = true,
  className = "",
}: {
  state: ReplyState;
  said?: boolean;
  className?: string;
}) {
  return (
    <span
      data-reply-dot={state}
      className={`inline-block size-1.5 shrink-0 rounded-full ${
        state === "writing"
          ? "border border-action motion-safe:animate-pulse"
          : "bg-action forced-colors:bg-[CanvasText]"
      } ${className}`}
    >
      {said ? <span className="sr-only"> ({replyWords(state)})</span> : null}
    </span>
  );
}
