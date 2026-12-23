import { Button, TextField } from "@volvel/ui";
import { KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ago } from "../kit/format.ts";

/** Text as it is kept: a Windows line end (or an old Mac's) is one line break, as in a text area. */
const withPlainBreaks = (text: string) => text.replace(/\r\n?/g, "\n");

/** How many lines a value has. The line break that ends the last line starts no other. */
const linesOf = (value: string) => value.replace(/\n$/, "").split("\n").length;

/**
 * The box a secret is typed or pasted in. A password box holds one line and drops the line breaks
 * of a paste without a word, which breaks a private key (#1053). So a paste, or a drop, of several
 * lines is taken here and kept whole: its line breaks, and the one after its last line, which some
 * programs need at the end of a key. The box then says how many lines it holds, and the value
 * itself is never put in the page. One line copied with its line break is that one line, as every
 * password box has it. Enter saves in both cases, since a line break is only ever pasted.
 */
function HiddenValue({
  value,
  onChange,
  ...field
}: {
  label: string;
  name: string;
  value: string;
  required: boolean;
  disabled: boolean;
  autoComplete: string;
  hint: string;
  error: string | undefined;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const held = value.includes("\n");
  const lines = linesOf(value);
  const take = (
    event: { currentTarget: EventTarget | null; preventDefault: () => void },
    given: string,
  ) => {
    const text = withPlainBreaks(given);
    const line = text.replace(/\n+$/, "");
    const several = line.includes("\n");
    if (line === "" || (!several && !held)) return;
    event.preventDefault();
    const { selectionStart, selectionEnd } = event.currentTarget as HTMLInputElement;
    const start = selectionStart ?? value.length;
    // Lines already held are replaced whole: there is no place among them to point at.
    if (held) onChange(several ? text : line);
    else onChange(value.slice(0, start) + text + value.slice(selectionEnd ?? start));
  };
  // The clipboard of a phone's keyboard gives no paste: its text comes as if it were typed, with
  // its line breaks still in it. React's own `onBeforeInput` is another event, without them.
  // A key press and a word come the same way, so only text of several lines is taken: while lines are
  // held, one letter must not take their place.
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    const input = root.current?.querySelector("input");
    const typed = (event: InputEvent) => {
      if (event.cancelable && event.data && linesOf(withPlainBreaks(event.data)) > 1)
        latest.current(event, event.data);
    };
    input?.addEventListener("beforeinput", typed);
    return () => input?.removeEventListener("beforeinput", typed);
  }, []);
  return (
    <div ref={root} className="flex flex-col">
      <TextField
        {...field}
        type={held ? "text" : "password"}
        value={held ? `${lines} lines, not shown` : value}
        readOnly={held}
        onChange={onChange}
        onPaste={(event) => take(event, event.clipboardData.getData("text/plain"))}
        onDrop={(event) => take(event, event.dataTransfer.getData("text/plain"))}
        onKeyDown={(event) => {
          if (held && (event.key === "Backspace" || event.key === "Delete")) onChange("");
        }}
      />
      <div role="status" className="text-body-sm text-ink not-empty:mt-1">
        {held
          ? `${lines} lines pasted, with their line breaks. To change them, paste again or remove them.`
          : null}
      </div>
      {held && !field.disabled ? (
        <Button
          size="small"
          variant="quiet"
          className="mt-1 w-fit"
          onClick={() => {
            onChange("");
            root.current?.querySelector("input")?.focus();
          }}
        >
          Remove the pasted value
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A credential that is stored sealed and never shown (08 §3.31): whether one is
 * set, when and by whom, and a way to replace it. A new value is typed only
 * after Replace, so keeping the stored one is never a field left empty on
 * purpose. With nothing stored, it asks for one at once.
 */
export function SecretField({
  label,
  name,
  stored,
  setAt,
  setBy,
  value,
  onChange,
  hint,
  error,
  placeholder,
  required = false,
  disabled = false,
  autoComplete = "new-password",
  removed = false,
  onRemove,
}: {
  label: string;
  name: string;
  /** Whether a value is stored now. */
  stored: boolean;
  setAt?: string | null | undefined;
  setBy?: string | null | undefined;
  /** What has been typed to replace it. Empty keeps the stored one. */
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  /** What is wrong with what was given, said at the field. */
  error?: string | undefined;
  placeholder?: string | undefined;
  required?: boolean;
  disabled?: boolean;
  autoComplete?: string;
  /** The stored one is to be removed when the form is saved. */
  removed?: boolean;
  /** Offers Remove beside Replace, and Keep it once chosen. Leave out where a credential cannot be removed. */
  onRemove?: (removed: boolean) => void;
}) {
  const [replacing, setReplacing] = useState(false);
  // A control that was used goes away: the focus follows to the one that took its place.
  const root = useRef<HTMLDivElement>(null);
  const next = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each change of what is drawn
  useEffect(() => {
    const want = next.current;
    if (!want) return;
    next.current = null;
    root.current
      ?.querySelector<HTMLElement>(want === "field" ? "input" : `[data-secret-focus="${want}"]`)
      ?.focus();
  }, [replacing, removed, stored]);
  // Saved: the stored value now is the one just given, so the stored line shows again and the
  // form does not go on asking for another.
  const [seen, setSeen] = useState(setAt);
  if (seen !== setAt) {
    setSeen(setAt);
    setReplacing(false);
  }
  if (stored && removed) {
    return (
      <div ref={root} className="flex flex-col gap-1">
        <span className="text-body-sm font-medium text-ink">{label}</span>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-sunken px-3 py-2">
          <span className="text-body-sm">
            The stored {label.toLowerCase()} will be removed when you save.
          </span>
          <Button
            size="small"
            data-secret-focus="keep"
            onClick={() => {
              next.current = "remove";
              onRemove?.(false);
            }}
          >
            Keep the stored one
          </Button>
        </div>
      </div>
    );
  }
  if (stored && !replacing) {
    return (
      <div ref={root} className="flex flex-col gap-1">
        <span className="text-body-sm font-medium text-ink">{label}</span>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-sunken px-3 py-2">
          <span className="flex min-w-0 items-center gap-2 text-body-sm">
            <KeyRound aria-hidden="true" size={14} className="shrink-0 text-ink-muted" />
            <span className="min-w-0">
              Stored
              {setAt ? (
                <span className="text-ink-muted">
                  {" "}
                  · set <time dateTime={setAt}>{ago(setAt)}</time>
                  {setBy ? ` by ${setBy}` : ""}
                </span>
              ) : null}
            </span>
          </span>
          {disabled ? null : (
            <span className="flex flex-wrap gap-2">
              <Button
                size="small"
                aria-label={`Replace the ${label.toLowerCase()}`}
                data-secret-focus="replace"
                onClick={() => {
                  next.current = "field";
                  setReplacing(true);
                }}
              >
                Replace
              </Button>
              {onRemove ? (
                <Button
                  size="small"
                  variant="danger"
                  aria-label={`Remove the ${label.toLowerCase()}`}
                  data-secret-focus="remove"
                  onClick={() => {
                    next.current = "keep";
                    onRemove(true);
                  }}
                >
                  Remove
                </Button>
              ) : null}
            </span>
          )}
        </div>
        <span className="text-body-sm text-ink-muted">Stored encrypted. It is never shown.</span>
        {error ? (
          <span role="alert" className="text-body-sm text-danger">
            {error}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div ref={root} className="flex flex-col gap-1">
      <HiddenValue
        label={stored ? `New ${label.toLowerCase()}` : label}
        name={name}
        autoComplete={autoComplete}
        value={value}
        required={required && !stored}
        disabled={disabled}
        hint={
          hint ??
          (stored
            ? "It replaces the stored one when you save."
            : "Stored encrypted, and never shown again.")
        }
        error={error}
        {...(placeholder ? { placeholder } : {})}
        onChange={onChange}
      />
      {stored ? (
        <Button
          size="small"
          variant="quiet"
          className="w-fit"
          onClick={() => {
            next.current = "replace";
            onChange("");
            setReplacing(false);
          }}
        >
          Keep the stored one
        </Button>
      ) : null}
    </div>
  );
}
