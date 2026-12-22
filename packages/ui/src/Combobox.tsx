import { Combobox as Base } from "@base-ui/react/combobox";
import { Check, X } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { FieldFrame } from "./Fields.tsx";

export interface Option {
  value: string;
  label: string;
  /** A second line under the label, in muted text. */
  hint?: string;
  disabled?: boolean;
}

interface Common {
  label: string;
  /** Shown under the control. Says what is expected, not what went wrong. */
  hint?: string | undefined;
  error?: string | undefined;
  /** The label is read, not shown: the field sits under a heading that names it. */
  labelHidden?: boolean;
  options: readonly Option[];
  placeholder?: string;
  disabled?: boolean;
  /** Marked with an asterisk, and read as required; `false` says it is optional (as the other fields do). */
  required?: boolean | undefined;
  /** What the list says when nothing matches what was typed. */
  empty?: string;
}

const box =
  "flex min-h-control w-full flex-wrap items-center gap-1 rounded-control border border-line-control bg-surface px-1.5 py-1 focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-action data-[disabled]:opacity-60 has-[[aria-invalid=true]]:border-danger";
const input =
  "min-w-24 flex-1 bg-transparent px-1 text-ink outline-none! placeholder:text-ink-muted/70";
const popup =
  "max-h-72 w-[var(--anchor-width)] min-w-56 overflow-y-auto rounded-control border border-line bg-surface p-1 shadow-overlay transition-[opacity,translate] motion-base data-[ending-style]:opacity-0 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0";
const row =
  "flex cursor-default items-start gap-2 rounded-inner px-2 py-1.5 data-[highlighted]:bg-action-soft data-[disabled]:opacity-50";

function Items({ empty, status }: { empty: string; status?: string | undefined }) {
  return (
    <Base.Portal>
      <Base.Positioner sideOffset={4} className="layer-popover">
        <Base.Popup className={popup}>
          <Base.Empty className="px-2 py-1.5 text-ink-muted empty:hidden">{empty}</Base.Empty>
          <Base.List>
            {(option: Option) => (
              <Base.Item
                key={option.value}
                value={option}
                className={row}
                {...(option.disabled ? { disabled: true } : {})}
              >
                <Base.ItemIndicator className="flex w-3.5 text-action">
                  <Check aria-hidden="true" size={14} />
                </Base.ItemIndicator>
                <span className="col-start-2 flex min-w-0 flex-col data-[selected]:font-medium">
                  <span className="truncate">{option.label}</span>
                  {option.hint ? (
                    <span className="text-meta break-words text-ink-muted">{option.hint}</span>
                  ) : null}
                </span>
              </Base.Item>
            )}
          </Base.List>
          {status ? (
            // Kept in view at the foot of the list while it scrolls.
            <Base.Status className="sticky -bottom-1 -mx-1 -mb-1 block border-t border-line bg-surface px-3 py-1.5 text-meta text-ink-muted">
              {status}
            </Base.Status>
          ) : null}
        </Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  );
}

const same = (a: Option, b: Option) => a.value === b.value;

/** A key press as Base UI hands it on: its own answer to the key can be held back. */
type InputKey = KeyboardEvent<HTMLInputElement> & { preventBaseUIHandler?: () => void };

/**
 * Enter with the list open and no row highlighted closes the list, and does not send the form
 * the field is in (#300). With a row highlighted, the combobox chooses it, as before.
 *
 * Escape with the list closed is not the field's key: Base UI would clear the choice, and keep
 * the key from the dialog around the field. It is left to what is around the field (#929).
 */
function useListKeys(open: boolean, close: () => void) {
  const highlighted = useRef<Option | undefined>(undefined);
  return {
    onItemHighlighted: (item: Option | undefined) => {
      highlighted.current = item;
    },
    onKey: (event: InputKey) => {
      if (event.key === "Escape" && !open) {
        event.preventBaseUIHandler?.();
        return true;
      }
      if (event.key !== "Enter" || !open || highlighted.current !== undefined) return false;
      event.preventDefault();
      close();
      return true;
    },
  };
}
const text = (option: Option) => option.label;

export interface ComboboxFieldProps extends Common {
  /** The chosen option's value, or nothing. */
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  /** What the field is called, as `data-field`, so a screen can find it to put the cursor in it. */
  field?: string;
  /**
   * Called with what is typed, for a list the server searches: `options` are
   * then shown as given, without being narrowed here.
   */
  onSearch?: (typed: string) => void;
  /**
   * A line under the list, for a list the server reads: while it is read, or that it shows only
   * the first of many ("Showing the first 50. Type to find others.").
   */
  status?: string | undefined;
}

/** One choice from a list that can be searched by typing. Use it when a list is too long for a select. */
export function ComboboxField({
  label,
  hint,
  error,
  options,
  value,
  onChange,
  onSearch,
  status,
  field,
  placeholder,
  disabled,
  required,
  labelHidden,
  empty = "Nothing matches.",
}: ComboboxFieldProps) {
  // A search (`onSearch`) can narrow the list past the chosen option, which is still the choice:
  // when the list closes, the box shows its name again.
  const kept = useRef<Option | undefined>(undefined);
  const listed = options.find((option) => option.value === value);
  if (listed) kept.current = listed;
  const found = listed ?? (onSearch && kept.current?.value === value ? kept.current : undefined);
  // The same object while the chosen row and its name stay the same: a new one, made as a search
  // changes the list, would put the chosen row's name back over what is being typed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept by its value and label
  const chosen = useMemo(() => found ?? null, [found?.value, found?.label]);
  const [open, setOpen] = useState(false);
  const keys = useListKeys(open, () => setOpen(false));
  // The words in the box are kept here, not by the list. `typed` is what the person types, from the
  // first key until they choose, close the list or leave the box. Null shows the choice's name, so
  // the box says the true value whenever nobody types in it (#929).
  const [typed, setTyped] = useState<string | null>(null);
  const [typedOf, setTypedOf] = useState(value);
  if (typedOf !== value) {
    // Chosen in the list, or changed from outside (undo): the box shows the choice's name. A box
    // erased to type another name stays empty, even where no choice falls back to a default.
    setTypedOf(value);
    if (typed !== "") setTyped(null);
  }
  const words = typed ?? found?.label ?? "";
  // The caller's search ends with the typing, so the list opened again shows every option.
  const searched = useRef(false);
  const endTyping = () => {
    setTyped(null);
    if (!searched.current) return;
    searched.current = false;
    onSearch?.("");
  };
  // The choice may be past the first page of a list the server reads. It is still in the list, and
  // marked, until one types.
  const items = useMemo(
    () => (chosen && !listed && typed === null ? [chosen, ...options] : options),
    [chosen, listed, typed, options],
  );
  return (
    <FieldFrame
      label={label}
      {...(hint ? { hint } : {})}
      error={error}
      required={required}
      {...(labelHidden ? { labelHidden } : {})}
    >
      <Base.Root
        items={items}
        value={chosen}
        // The choice picked again is no change. It may be past the caller's own page, where a caller
        // that looks its name up would lose it.
        onValueChange={(next: Option | null) => {
          if (next?.value !== value) onChange(next?.value);
        }}
        itemToStringLabel={text}
        isItemEqualToValue={same}
        open={open}
        onOpenChange={(next: boolean) => setOpen(next)}
        onOpenChangeComplete={(next: boolean) => {
          if (!next) endTyping();
        }}
        onItemHighlighted={keys.onItemHighlighted}
        // The box's words are always held here, so a field that gains its search later (a table
        // read after the field showed) keeps them.
        inputValue={words}
        onInputValueChange={(next: string, { reason }: { reason: string }) => {
          if (reason === "input-change") {
            setTyped(next);
            searched.current = next !== "";
            onSearch?.(next);
          } else if (reason === "clear-press") {
            // The list can stay open: the search goes with the words.
            endTyping();
          } else if (reason !== "input-clear") {
            // A pick: the box shows what the value becomes. An erased box (`input-clear`) stays
            // empty until the typing ends.
            setTyped(null);
          }
        }}
        {...(onSearch ? { filter: null } : {})}
        {...(disabled ? { disabled: true } : {})}
        {...(required ? { required: true } : {})}
      >
        <div className={box} {...(field ? { "data-field": field } : {})}>
          <Base.Input
            className={input}
            onKeyDown={keys.onKey}
            // With the list open, its close ends the typing. Text typed with no list ends here.
            onBlur={() => {
              if (!open) endTyping();
            }}
            {...(placeholder ? { placeholder } : {})}
          />
          {/* button-look: part of the field, which carries the outline (#736). */}
          <Base.Clear aria-label="Clear" className="px-1 text-ink-muted hover:text-ink">
            <X aria-hidden="true" size={14} />
          </Base.Clear>
        </div>
        <Items empty={empty} status={status} />
      </Base.Root>
    </FieldFrame>
  );
}

export interface MultiSelectFieldProps extends Common {
  /** The chosen options' values, in the order they were chosen. */
  value: readonly string[];
  onChange: (value: string[]) => void;
  /**
   * The list is drawn in the flow, under the box, and pushes what follows down (a dialog's Done),
   * instead of over it as a popup. For a field in a dialog, where a popup would cover the button.
   */
  inline?: boolean;
  /**
   * Called with what is typed, for a list the server searches: `options` are then shown as given,
   * without being narrowed here. Pass `chosen` too, so a chip keeps its name when the row it
   * names is not in what the search found.
   */
  onSearch?: (typed: string) => void;
  /** The chosen options, for a list the server searches: `value`'s rows that `options` may not hold. */
  chosen?: readonly Option[];
  /** A line under the list, as `ComboboxField`'s: while it is read, or that it shows only the first of many. */
  status?: string | undefined;
}

/** The list drawn in place, for a field whose popup would cover what follows it. */
function InlineItems({ empty }: { empty: string }) {
  return (
    <div className="mt-1 max-h-56 overflow-y-auto rounded-control border border-line bg-surface p-1">
      <Base.Empty className="px-2 py-1.5 text-ink-muted empty:hidden">{empty}</Base.Empty>
      <Base.List>
        {(option: Option) => (
          <Base.Item
            key={option.value}
            value={option}
            className={row}
            {...(option.disabled ? { disabled: true } : {})}
          >
            <Base.ItemIndicator className="flex w-3.5 text-action">
              <Check aria-hidden="true" size={14} />
            </Base.ItemIndicator>
            <span className="truncate">{option.label}</span>
          </Base.Item>
        )}
      </Base.List>
    </div>
  );
}

/** Several choices from a list that can be searched by typing. Each choice shows as a chip. */
export function MultiSelectField({
  label,
  hint,
  error,
  options,
  value,
  onChange,
  placeholder,
  disabled,
  required,
  empty = "Nothing matches.",
  inline = false,
  onSearch,
  chosen: named,
  status,
}: MultiSelectFieldProps) {
  // The list opens when the box takes the focus, not only when it is pressed. Esc closes the
  // list first, and keeps what was picked: the dialog around it stays until the next Esc.
  const [open, setOpen] = useState(false);
  const keys = useListKeys(open, () => setOpen(false));
  const chosen = value
    .map(
      (one) =>
        options.find((option) => option.value === one) ??
        named?.find((option) => option.value === one),
    )
    .filter((option): option is Option => option !== undefined);
  return (
    <FieldFrame label={label} {...(hint ? { hint } : {})} error={error} required={required}>
      <Base.Root
        multiple
        items={options}
        value={chosen}
        onValueChange={(next: Option[]) => onChange(next.map((option) => option.value))}
        itemToStringLabel={text}
        isItemEqualToValue={same}
        open={open}
        onOpenChange={(next: boolean) => setOpen(next)}
        onItemHighlighted={keys.onItemHighlighted}
        autoHighlight
        {...(onSearch
          ? { filter: null, onInputValueChange: (typed: string) => onSearch(typed) }
          : {})}
        {...(inline ? { inline: true } : {})}
        {...(disabled ? { disabled: true } : {})}
        {...(required ? { required: true } : {})}
      >
        <Base.Chips className={box}>
          <Base.Value>
            {(selected: Option[]) => (
              <>
                {selected.map((option) => (
                  <Base.Chip
                    key={option.value}
                    aria-label={option.label}
                    className="inline-flex items-center gap-1 rounded-inner bg-action-soft px-1.5 py-0.5 text-body-sm"
                  >
                    {option.label}
                    <Base.ChipRemove
                      aria-label={`Remove ${option.label}`}
                      className="text-ink-muted hover:text-ink"
                    >
                      <X aria-hidden="true" size={14} />
                    </Base.ChipRemove>
                  </Base.Chip>
                ))}
                <Base.Input
                  className={input}
                  onFocus={() => setOpen(true)}
                  onKeyDown={(event) => {
                    if (keys.onKey(event)) return;
                    if (event.key === "Escape" && open) {
                      event.preventDefault();
                      event.stopPropagation();
                      event.nativeEvent.stopImmediatePropagation();
                      setOpen(false);
                    }
                  }}
                  {...(placeholder && selected.length === 0 ? { placeholder } : {})}
                />
              </>
            )}
          </Base.Value>
        </Base.Chips>
        {inline ? (
          open ? (
            <InlineItems empty={empty} />
          ) : null
        ) : (
          <Items empty={empty} status={status} />
        )}
      </Base.Root>
    </FieldFrame>
  );
}
