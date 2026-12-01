import { Autocomplete as Base } from "@base-ui/react/autocomplete";
import { useEffect, useMemo, useState } from "react";
import { localeOf } from "./dates.ts";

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
const row =
  "flex min-h-8 cursor-default items-center gap-3 rounded-inner px-2 py-1 text-body-sm data-[highlighted]:bg-action-soft";

const wordsOf = (one: Suggestion) => one.label ?? one.value;
const matches = (one: Suggestion, typed: string) =>
  `${wordsOf(one)} ${one.value}`.toLowerCase().includes(typed.toLowerCase());

/** In a list ("a, b, c"), what is typed after the last comma, and what comes before it. */
function split(text: string, list: boolean): { head: string; term: string } {
  if (!list) return { head: "", term: text.trim() };
  const at = text.lastIndexOf(",");
  return at < 0
    ? { head: "", term: text.trim() }
    : { head: `${text.slice(0, at + 1)} `, term: text.slice(at + 1).trim() };
}

/**
 * Text that may be typed freely, with the values it can take listed under it as soon as it is
 * shown: nothing has to be typed to see them. The first values (up to 50) come with the first
 * read; typing narrows them, here when that read had them all, else by asking `load` for those
 * that match. It says when there are more values than it shows, while they are read, when they
 * could not be, and when nothing matches. A value typed that is not in the list is kept as typed.
 * Up and Down move through the list, Enter takes one.
 *
 * `list`: the text is several values with commas between them; the list offers the one being
 * typed after the last comma, and taking one puts it there.
 */
export function SuggestInput({
  id,
  label,
  value,
  onChange,
  load,
  list = false,
  placeholder,
}: {
  id: string;
  /** What a screen reader calls the field. */
  label: string;
  value: string;
  onChange: (text: string) => void;
  /** Reads the values that contain `search` (all of them for ""), the most useful first. */
  load: (search: string) => Promise<Suggestions>;
  list?: boolean;
  placeholder?: string;
}) {
  const [first, setFirst] = useState<Suggestions | "failed">();
  const [found, setFound] = useState<{ term: string; read: Suggestions | "failed" }>();
  const { head, term } = split(value, list);
  useEffect(() => {
    let live = true;
    setFirst(undefined);
    load("").then(
      (read) => live && setFirst(read),
      () => live && setFirst("failed"),
    );
    return () => {
      live = false;
    };
  }, [load]);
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
    if (first === undefined) return { values: [], status: "Reading the values…" };
    if (first === "failed")
      return { values: [], status: "The values could not be read. Type a value." };
    if (first.values.length === 0)
      return { values: [], status: "This column has no values yet. Type one." };
    // Taken from the list as it is written: the whole list is offered again, to change it.
    const exact = term === "" || first.values.some((one) => one.value === term);
    if (!asks || exact) {
      const values = exact ? first.values : first.values.filter((one) => matches(one, term));
      return {
        values: values.slice(0, SUGGEST_LIMIT),
        status:
          values.length === 0
            ? `No value has “${term}”. It is kept as typed.`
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
          ? `No value has “${term}”. It is kept as typed.`
          : found.read.more
            ? `Showing the first ${values.length.toLocaleString(localeOf())} that match. Type more to narrow them.`
            : "",
    };
  }, [first, found, term, asks]);

  return (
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
      <Base.Input
        id={id}
        aria-label={label}
        className={box}
        {...(placeholder ? { placeholder } : {})}
      />
      <div className="mt-1 rounded-control border border-line bg-surface">
        <Base.List className="max-h-56 overflow-y-auto p-1 empty:hidden">
          {(one: Suggestion) => (
            <Base.Item
              key={one.value}
              value={one}
              className={row}
              // A list drawn in place does not fill the field itself: a click, or Enter on the
              // highlighted value, puts it there (after the last comma, in a list).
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
                  {one.count.toLocaleString(localeOf())} {one.count === 1 ? "row" : "rows"}
                </span>
              ) : null}
            </Base.Item>
          )}
        </Base.List>
        <Base.Status className="block px-2 py-1.5 text-meta text-ink-muted empty:hidden">
          {state.status}
        </Base.Status>
      </div>
    </Base.Root>
  );
}
