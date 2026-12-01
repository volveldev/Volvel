import { Autocomplete as Base } from "@base-ui/react/autocomplete";
import { type ComponentProps, type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { localeOf } from "./dates.ts";
import { FieldFrame } from "./Fields.tsx";

/** A value the list offers: what is written (`value`), in its own words (`label`), with how many rows hold it. */
export interface Suggestion {
  value: string;
  label?: string;
  count?: number;
}

/** One read of the values: the first ones (at most what the list holds), and whether there are more. */
export interface Suggestions {
  values: readonly Suggestion[];
  /** More values exist than were given: typing then asks the server for those that match. */
  more: boolean;
}

/** How long typing rests before the server is asked for the values that match. */
export const SUGGEST_PAUSE = 250;

/** The most values the list shows at once. */
export const SUGGEST_LIMIT = 50;

const box =
  "h-9 w-full min-w-0 rounded-control border border-line-control bg-surface px-2 text-body-sm text-ink focus-visible:outline-2 focus-visible:outline-focus";
/** The box of a filter row's cell: as small as the grid's other filter boxes. */
const compactBox =
  "w-full min-w-20 rounded-inner border border-line-control bg-surface px-1.5 text-ink placeholder:text-ink-muted/60 aria-[invalid=true]:border-danger";
const row =
  "flex min-h-8 cursor-default items-center gap-3 rounded-inner px-2 py-1 text-body-sm data-[highlighted]:bg-action-soft";
/** Room for about eight values before the list scrolls. */
const listRoom = "max-h-[17rem] overflow-y-auto p-1 empty:hidden";
const popupBox =
  "flex max-h-[min(22rem,var(--available-height))] w-[max(var(--anchor-width),20rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-control border border-line bg-surface shadow-overlay transition-[opacity,translate] motion-base data-[ending-style]:opacity-0 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0";

const wordsOf = (one: Suggestion) => one.label ?? one.value;
const matches = (one: Suggestion, typed: string) =>
  `${wordsOf(one)} ${one.value}`.toLowerCase().includes(typed.toLowerCase());

/** Where the value being typed starts: what comes before it is kept when a value is taken. */
export type SuggestSplit = (text: string) => { head: string; term: string };

/** In a list ("a, b, c"), what is typed after the last comma, and what comes before it. */
export const commaList: SuggestSplit = (text) => {
  const at = text.lastIndexOf(",");
  return at < 0
    ? { head: "", term: text.trim() }
    : { head: `${text.slice(0, at + 1)} `, term: text.slice(at + 1).trim() };
};

const whole: SuggestSplit = (text) => ({ head: "", term: text.trim() });

/**
 * What the list says, for a list that is not of a column's values (a person's attribute names,
 * counted in people): each is optional, and the words for a column's values stand for the rest.
 */
export interface SuggestWords {
  /** What a count counts: `["row", "rows"]`. */
  unit?: readonly [one: string, many: string];
  reading?: string;
  failed?: string;
  /** Nothing to list yet. */
  empty?: string;
  /** Nothing listed has what is typed. */
  noMatch?: (term: string) => string;
}

const valueWords: Required<SuggestWords> = {
  unit: ["row", "rows"],
  reading: "Reading the values…",
  failed: "The values could not be read. Type a value.",
  empty: "This column has no values yet. Type one.",
  noMatch: (term) => `No value has “${term}”. It is kept as typed.`,
};

/**
 * Text that may be typed freely, with the values it can take listed under it as soon as it is
 * shown: nothing has to be typed to see them. The first values (up to 50) come with the first
 * read; typing narrows them, here when that read had them all, else by asking `load` for those
 * that match. It says when there are more values than it shows, while they are read, when they
 * could not be, and when nothing matches. A value typed that is not in the list is kept as typed.
 * Up and Down move through the list, Enter takes one.
 *
 * `list`: the text is several values with commas between them; the list offers the one being
 * typed after the last comma, and taking one puts it there. `split` says otherwise where the value
 * being typed starts (a filter box's `a | !b`).
 *
 * `popup`: for a field with no room under it (a grid's filter row, a field among others in a
 * drawer), the list opens over the page when the field is pressed, typed in, or Down is pressed,
 * and the values are first read then. Otherwise it is drawn in place and always shown.
 */
export function SuggestInput({
  id,
  label,
  value,
  onChange,
  load,
  list = false,
  split,
  popup = false,
  compact,
  invalid = false,
  onKeyDown,
  placeholder,
  words: given,
}: {
  id: string;
  /** What a screen reader calls the field. */
  label: string;
  value: string;
  onChange: (text: string) => void;
  /** Reads the values that contain `search` (all of them for ""), the most useful first. */
  load: (search: string) => Promise<Suggestions>;
  list?: boolean;
  split?: SuggestSplit;
  popup?: boolean;
  /** The height of a small box (a filter row's `h-6`): the box is drawn small, as a grid's are. */
  compact?: string;
  /** What is typed cannot be read: the box is marked. */
  invalid?: boolean;
  /** Keys pressed in the box, before the list takes them (a grid keeps its arrow keys from them). */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
  /** What the list says, where it is not a column's values. */
  words?: SuggestWords;
}) {
  const words = useMemo(() => ({ ...valueWords, ...given }), [given]);
  const [first, setFirst] = useState<Suggestions | "failed">();
  const [found, setFound] = useState<{ term: string; read: Suggestions | "failed" }>();
  const [open, setOpen] = useState(false);
  // A list over the page is read the first time it opens, so a row of boxes asks for nothing until one is used.
  const [wanted, setWanted] = useState(!popup);
  if (popup && open && !wanted) setWanted(true);
  const { head, term } = (split ?? (list ? commaList : whole))(value);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    setFirst(undefined);
    load("").then(
      (read) => live && setFirst(read),
      () => live && setFirst("failed"),
    );
    return () => {
      live = false;
    };
  }, [load, wanted]);
  // The first read had them all: narrowed here. Otherwise the server finds those that match.
  const asks = first !== undefined && first !== "failed" && first.more && term !== "";
  useEffect(() => {
    if (!asks) return;
    let live = true;
    const wait = setTimeout(() => {
      load(term).then(
        (read) => live && setFound({ term, read }),
        () => live && setFound({ term, read: "failed" }),
      );
    }, SUGGEST_PAUSE);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [asks, term, load]);

  const state = useMemo(() => {
    if (first === undefined) return { values: [], status: words.reading };
    if (first === "failed") return { values: [], status: words.failed };
    if (first.values.length === 0) return { values: [], status: words.empty };
    // Taken from the list as it is written: the whole list is offered again, to change it.
    const exact = term === "" || first.values.some((one) => one.value === term);
    if (!asks || exact) {
      const values = exact ? first.values : first.values.filter((one) => matches(one, term));
      return {
        values: values.slice(0, SUGGEST_LIMIT),
        status:
          values.length === 0
            ? words.noMatch(term)
            : first.more && exact
              ? `Showing the first ${values.length.toLocaleString(localeOf())} values. Type to find others.`
              : "",
      };
    }
    if (found?.term !== term) return { values: [], status: "Looking for the values that match…" };
    if (found.read === "failed")
      return { values: [], status: "The values could not be searched. Type a value." };
    const values = found.read.values.slice(0, SUGGEST_LIMIT);
    return {
      values,
      status:
        values.length === 0
          ? words.noMatch(term)
          : found.read.more
            ? `Showing the first ${values.length.toLocaleString(localeOf())} that match. Type more to narrow them.`
            : "",
    };
  }, [first, found, term, asks, words]);

  const items = (
    <>
      <Base.List className={listRoom}>
        {(one: Suggestion) => (
          <Base.Item
            key={one.value}
            value={one}
            className={row}
            // The list does not fill the field itself: a click, or Enter on the highlighted
            // value, puts it there (after what comes before it, in a list).
            onClick={() => onChange(`${head}${one.value}`)}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{wordsOf(one)}</span>
              {one.label !== undefined && one.label !== one.value ? (
                <span className="truncate font-mono text-meta text-ink-muted">{one.value}</span>
              ) : null}
            </span>
            {one.count !== undefined ? (
              <span className="shrink-0 font-mono text-meta text-ink-muted tabular-nums">
                {one.count.toLocaleString(localeOf())}{" "}
                {one.count === 1 ? words.unit[0] : words.unit[1]}
              </span>
            ) : null}
          </Base.Item>
        )}
      </Base.List>
      <Base.Status className="block px-2 py-1.5 text-meta text-ink-muted empty:hidden">
        {state.status}
      </Base.Status>
    </>
  );
  const input = (
    <Base.Input
      id={id}
      aria-label={label}
      aria-invalid={invalid ? true : undefined}
      className={compact ? `${compact} ${compactBox}` : box}
      {...(onKeyDown ? { onKeyDown } : {})}
      {...(placeholder ? { placeholder } : {})}
    />
  );

  return popup ? (
    <Base.Root
      open={open}
      onOpenChange={(next: boolean) => setOpen(next)}
      openOnInputClick
      items={state.values as Suggestion[]}
      filter={null}
      mode="none"
      value={value}
      // A value taken from the list is put in by the item itself, after what comes before it.
      onValueChange={(text: string, details: { reason: string }) => {
        if (details.reason !== "item-press") onChange(text);
      }}
      itemToStringValue={(one: Suggestion) => one.value}
    >
      {input}
      <Base.Portal>
        <Base.Positioner sideOffset={4} align="start" className="layer-popover">
          <Base.Popup className={popupBox}>
            {items}
            {/* Says to Base UI that a list with nothing in it still shows (its status), so the
                first Escape closes the list and not the dialog or drawer the field is in (#297). */}
            <Base.Empty className="hidden" />
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  ) : (
    <Base.Root
      inline
      // overlay-allowed: the list is drawn in place under the field, not over the page, and is always shown.
      open
      items={state.values as Suggestion[]}
      filter={null}
      value={value}
      onValueChange={(text: string) => onChange(text)}
      itemToStringValue={(one: Suggestion) => one.value}
    >
      {input}
      <div className="mt-1 rounded-control border border-line bg-surface">{items}</div>
    </Base.Root>
  );
}

/**
 * `SuggestInput` as a form's field: its label above, then what to know (`hint`) or what is wrong
 * (`error`) under it, as every other field has them, read with the box by a screen reader.
 */
export function SuggestField({
  label,
  hint,
  error,
  required,
  ...input
}: ComponentProps<typeof SuggestInput> & {
  hint?: string | undefined;
  error?: string | undefined;
  required?: boolean;
}) {
  return (
    <FieldFrame
      label={label}
      {...(hint ? { hint } : {})}
      error={error}
      {...(required !== undefined ? { required } : {})}
    >
      <SuggestInput label={label} invalid={error !== undefined} {...input} />
    </FieldFrame>
  );
}
