/**
 * Text edited where it is read (F4: an editable title shows a pencil on hover): the text, or a
 * muted line that says what to write when it is empty. A press, or Enter on it, turns it into a
 * field; Enter keeps what was typed, Shift+Enter starts a new line, and Esc puts it back. The model
 * editor's description under the name is the first (#679, board 10 "ABOUT").
 */
import { Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLater } from "./later.ts";

export function InPlaceText({
  value,
  label,
  empty,
  onSave,
  readOnly = false,
  maxLength = 500,
}: {
  value: string;
  /** Names the field and the button: "The model's description". */
  label: string;
  /** Said, muted, when there is no text: "Say what this table holds". */
  empty: string;
  onSave: (next: string) => void;
  readOnly?: boolean;
  maxLength?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const { onFrame } = useLater();
  useEffect(() => {
    if (!editing) return;
    const at = field.current;
    if (!at) return;
    at.focus();
    at.setSelectionRange(at.value.length, at.value.length);
  }, [editing]);
  const close = (keep: boolean) => {
    if (keep && draft.trim() !== value.trim()) onSave(draft.trim());
    setEditing(false);
    onFrame(() => opener.current?.focus());
  };
  if (readOnly) {
    return value.trim() === "" ? null : (
      <p data-in-place="" className="m-0 max-w-[60rem] text-body-sm text-ink-muted">
        {value}
      </p>
    );
  }
  if (editing) {
    return (
      <textarea
        ref={field}
        aria-label={label}
        data-in-place-field=""
        value={draft}
        maxLength={maxLength}
        rows={2}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => close(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(value);
            close(false);
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            close(true);
          }
        }}
        className="w-full max-w-[60rem] resize-none rounded-control border border-action bg-surface px-2 py-1 text-body-sm text-ink outline-none"
      />
    );
  }
  return (
    <button /* button-look: text that is changed in place, outlined when pointed at */
      ref={opener}
      type="button"
      data-in-place=""
      aria-label={
        value.trim() === ""
          ? `${label}: ${empty}`
          : `${label}: ${value.trim().replace(/[.!?]$/, "")}. Change it`
      }
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
      className="group -mx-1 flex max-w-[60rem] items-start gap-1.5 rounded-control px-1 text-start text-body-sm hover:bg-hover"
    >
      <span className={value.trim() === "" ? "text-ink-subtle" : "text-ink-muted"}>
        {value.trim() === "" ? empty : value}
      </span>
      <Pencil
        aria-hidden="true"
        size={14}
        className="mt-1 shrink-0 text-ink-subtle opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
      />
    </button>
  );
}
