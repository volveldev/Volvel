import { Button, DateInput, Popover, symbolOf } from "@volvel/ui";
import { ChevronDown, ListFilter, Search, X } from "@volvel/ui/icons";
import {
  amountText,
  type Choice,
  type FilterHost,
  formatNumber,
  MAX_FILTER_TEXT,
  MAX_SEARCH_WORDS,
  readAmount,
  type ValueFormat,
  type WidgetViewProps,
} from "@volvel/widgets";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  type DateRange,
  isRelative,
  RANGE_LABELS,
  type RelativeRange,
  relativeRange,
  valueFor,
} from "./filterValues.ts";

/** How long typing rests before it is read as a value to filter by. */
export const TYPING_PAUSE = 300;

/** A page filter, as Search and filter's configuration declares it (the manifest checks it). */
export interface FilterSpec {
  name: string;
  label?: string;
  type: "date_range" | "choice" | "text" | "number" | "search";
  default?: unknown;
  choices?: string[];
  from?: { table: string; column: string };
}

interface FilterConfig {
  filters: FilterSpec[];
  reset?: boolean;
  /** Where the filters sit: in a row (the default), or behind a "Filters \u00b7 n" button. */
  sit?: "row" | "button";
}

const ALL = "all";
const CUSTOM = "custom";
const isRange = (value: unknown): value is DateRange =>
  typeof value === "object" && value !== null && "from" in value && "to" in value;

// A control is the width of its cell on a phone, and its own width where there is room.
const FIELD = "min-w-0 flex-[1_1_9rem] @md/cell:flex-none";
/** The one bordered bar the search and the filters sit in, side by side, wrapping where there is no room. They keep one line when one of them says a problem under its box. */
const BAR = "flex flex-wrap items-start gap-2 rounded-panel border border-line bg-surface p-2.5";
const SEARCH_FIELD = "min-w-0 flex-[1_1_100%] @md/cell:flex-[1_1_14rem]";

/** The one box a compact control is drawn in: its label, or a magnifier, inside the edge. */
const BOX =
  "relative flex h-[34px] w-full min-w-0 items-center gap-2 rounded-control border border-line-control bg-sunken px-2.5 text-body-sm focus-within:outline-2 focus-within:outline-action";

/** The cross at the end of a box, which empties it. */
const CLEAR_BUTTON =
  "-mr-1.5 flex size-6 shrink-0 items-center justify-center rounded-inner text-ink-muted hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-action";

/**
 * A select with its label inside the box ("Clinic  All"), as the filter bar draws every choice. The
 * label names the select for a screen reader; the words in the box are the same, shown.
 */
function CompactSelect({
  name,
  label,
  value,
  options,
  onChange,
}: {
  name: string;
  label: string;
  value: string;
  /** `spoken`: what a screen reader says for the option, where it differs from what is shown. */
  options: { value: string; label: string; spoken?: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <label className={`${BOX} pr-7 @md/cell:min-w-40`}>
      <span aria-hidden="true" className="shrink-0 text-ink-muted">
        {label}
      </span>
      <select
        name={name}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="min-w-0 flex-1 cursor-pointer appearance-none bg-transparent text-ink outline-none!"
      >
        {options.map((option) => (
          <option
            key={option.value}
            value={option.value}
            {...(option.spoken ? { "aria-label": option.spoken } : {})}
          >
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        size={14}
        className="pointer-events-none absolute right-2 text-ink-muted"
      />
    </label>
  );
}

/**
 * What is wrong, under the box of a filter. It wraps in the width that the filter has without it:
 * long words never make the filter wider, nor move the filters beside it.
 */
function Problem({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div
      id={id}
      role="alert"
      className="flex w-0 min-w-full flex-wrap items-center gap-x-2 pt-1 text-meta text-danger [overflow-wrap:anywhere]"
    >
      {children}
    </div>
  );
}

interface Control {
  filter: FilterSpec;
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
}

function DateRangeControl({ filter, label, value, onChange }: Control) {
  const range = isRange(value) ? value : undefined;
  const named = isRelative(value) ? value : undefined;
  // Two days that are not yet a range: the second is still to be set, or is before the first.
  const [draft, setDraft] = useState<{ from: string; to: string }>();
  const days = draft ?? (range ? { from: range.from, to: range.to } : undefined);
  const mode = days ? CUSTOM : value === null ? ALL : (named ?? ALL);
  const problem =
    days?.from && days.to && days.from > days.to ? "The start is after the end." : undefined;
  const set = (next: { from: string; to: string }) => {
    setDraft(next);
    if (next.from && next.to && next.from <= next.to) {
      setDraft(undefined);
      onChange({ from: next.from, to: next.to });
    }
  };
  return (
    <div className="flex min-w-0 flex-[1_1_9rem] flex-wrap items-center gap-2 @md/cell:flex-none">
      <div
        className={`min-w-0 flex-1 @md/cell:flex-none ${mode === CUSTOM ? "basis-full @md/cell:basis-auto" : ""}`}
      >
        <CompactSelect
          name={`filter-${filter.name}`}
          label={label}
          value={mode}
          options={[
            { value: ALL, label: "All time" },
            ...Object.entries(RANGE_LABELS).map(([name, words]) => ({ value: name, label: words })),
            { value: CUSTOM, label: "Between two dates" },
          ]}
          onChange={(next) => {
            if (next === CUSTOM) {
              // From the range it was showing, or the last thirty days.
              const start = range ?? relativeRange((named ?? "last_30_days") as RelativeRange);
              setDraft(undefined);
              onChange({ from: start.from, to: start.to });
            } else {
              setDraft(undefined);
              onChange(next === ALL ? null : next);
            }
          }}
        />
      </div>
      {mode === CUSTOM ? (
        <>
          <div className="min-w-36 flex-1 @md/cell:w-44 @md/cell:flex-none">
            <DateInput
              name={`filter-${filter.name}-from`}
              inlineLabel="From"
              aria-label="From"
              value={days?.from ?? ""}
              onChange={(from) => set({ from, to: days?.to ?? "" })}
            />
          </div>
          <div className="min-w-36 flex-1 @md/cell:w-44 @md/cell:flex-none">
            <DateInput
              name={`filter-${filter.name}-to`}
              inlineLabel="To"
              aria-label="To"
              value={days?.to ?? ""}
              onChange={(to) => set({ from: days?.from ?? "", to })}
            />
          </div>
          {problem ? <Problem>{problem}</Problem> : null}
        </>
      ) : null}
    </div>
  );
}

/** Whether the focus is in something that takes typing: `/` is then the letter. */
const inField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** Why the server would refuse this text for a filter, in the words that its box says. */
function tooLong(type: FilterSpec["type"], text: string): string | undefined {
  if (type !== "search" && type !== "text") return undefined;
  if (text.length > MAX_FILTER_TEXT) return `Use at most ${MAX_FILTER_TEXT} letters.`;
  const words = type === "search" ? text.split(/\s+/).filter((word) => word !== "").length : 0;
  return words > MAX_SEARCH_WORDS ? `Use at most ${MAX_SEARCH_WORDS} words.` : undefined;
}

/** A filter's value as its box shows it. */
const shownAs = (value: unknown) => (value === null || value === undefined ? "" : String(value));

/**
 * Typed text, handed on a moment after the typing rests, or at once on Enter. A search box
 * is the same with a clear button, Esc to clear, and `/` to reach the first one on the page.
 * Text over the server's limits is not handed on: the box says the limit, and the page stays as it was.
 */
function TypedControl({ filter, label, value, onChange }: Control) {
  const search = filter.type === "search";
  const shown = shownAs(value);
  const [typed, setTyped] = useState(shown);
  const handing = useRef(onChange);
  handing.current = onChange;
  const box = useRef<HTMLDivElement>(null);
  // What this box last handed on, as the page then shows it.
  const handed = useRef(shown);
  // A value that comes in from outside, such as Clear, replaces what was typed. One that came from
  // here does not: "1.0" on the way to 1.05 is 1, and is not rewritten as it.
  useEffect(() => {
    if (shown !== handed.current) setTyped(shown);
    handed.current = shown;
  }, [shown]);
  const numeric = filter.type === "number";
  // With nothing typed a search goes back to how it starts, a text filter says "no narrowing".
  const empty = filter.default === undefined && search ? undefined : null;
  const read = useCallback(
    (text: string) => {
      if (text.trim() === "") return empty;
      if (!numeric) return text;
      return Number.isFinite(Number(text)) ? Number(text) : null;
    },
    [numeric, empty],
  );
  const hand = useCallback(
    (text: string) => {
      const value = read(text);
      handed.current = shownAs(value);
      handing.current(value);
    },
    [read],
  );
  const wrong = tooLong(filter.type, typed);
  const says = `filter-${filter.name}-wrong`;
  useEffect(() => {
    if (wrong || shownAs(read(typed)) === shown) return;
    const wait = setTimeout(() => hand(typed), TYPING_PAUSE);
    return () => clearTimeout(wait);
  }, [typed, shown, read, hand, wrong]);
  // `/` reaches the first search box on the page, as it does a list's search box in the console.
  useEffect(() => {
    if (!search) return;
    const on = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || inField(event.target)) return;
      const mine = box.current?.querySelector("input");
      if (!mine || document.querySelector("input[data-search]") !== mine) return;
      event.preventDefault();
      mine.focus();
      mine.select();
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [search]);
  const clear = () => {
    setTyped("");
    hand("");
    box.current?.querySelector("input")?.focus();
  };
  return (
    <form
      className={search ? SEARCH_FIELD : FIELD}
      onSubmit={(event) => {
        event.preventDefault();
        if (!wrong) hand(typed);
      }}
    >
      <div ref={box} className={BOX}>
        {search ? (
          <Search aria-hidden="true" size={14} className="shrink-0 text-ink-muted" />
        ) : (
          <span aria-hidden="true" className="shrink-0 text-ink-muted">
            {label}
          </span>
        )}
        <input
          name={`filter-${filter.name}`}
          aria-label={label}
          aria-invalid={wrong ? true : undefined}
          aria-describedby={wrong ? says : undefined}
          type={numeric ? "number" : "text"}
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-ink outline-none! placeholder:text-ink-muted/70"
          {...(search
            ? {
                placeholder: label,
                autoComplete: "off",
                "data-search": "",
                onKeyDown: (event: React.KeyboardEvent) => {
                  if (event.key === "Escape" && typed !== "") {
                    // The first Esc clears; the one after it is the page's.
                    event.stopPropagation();
                    setTyped("");
                    hand("");
                  }
                },
              }
            : {})}
        />
        {search && typed !== "" ? (
          <button
            type="button"
            aria-label={`Clear ${label}`}
            onClick={clear}
            className={CLEAR_BUTTON}
          >
            <X aria-hidden="true" size={14} />
          </button>
        ) : null}
      </div>
      {wrong ? <Problem id={says}>{wrong}</Problem> : null}
    </form>
  );
}

/** What a filter holds, as its box shows it: an amount, or what a link says that is no number. */
const shownAmount = (value: unknown, format: ValueFormat): string => {
  if (value === undefined || value === null || value === "") return "";
  const number = Number(value);
  return Number.isFinite(number) ? amountText(number, format) : String(value);
};

/**
 * A number filter over a column that shows another number than it keeps: typed as the column is
 * shown, with its sign, and handed on as it is kept, so the address and a saved link hold the same
 * number as ever.
 */
function AmountControl({
  filter,
  label,
  value,
  onChange,
  format,
}: Control & { format: ValueFormat }) {
  // What a person typed here. Until they do, the box shows the value and hands nothing on: its text
  // can hold less than the value, such as half a cent.
  const [typed, setTyped] = useState<string>();
  const shown = shownAmount(value, format);
  // What this box last handed on. A value from anywhere else replaces what was typed.
  const handed = useRef(value ?? null);
  const handing = useRef(onChange);
  handing.current = onChange;
  useEffect(() => {
    if ((value ?? null) !== handed.current) setTyped(undefined);
    handed.current = value ?? null;
  }, [value]);
  // Typed back to what is shown is no change either.
  const read = typed === undefined || typed === shown ? undefined : readAmount(typed, format);
  const next = read && "value" in read ? read.value : undefined;
  const hand = useCallback((to: number | null) => {
    handed.current = to;
    handing.current(to);
  }, []);
  useEffect(() => {
    if (next === undefined || next === handed.current) return;
    const wait = setTimeout(() => hand(next), TYPING_PAUSE);
    return () => clearTimeout(wait);
  }, [next, hand]);
  const wrong = read && "wrong" in read ? read.wrong : undefined;
  const says = `filter-${filter.name}-wrong`;
  const sign = "shrink-0 text-ink-muted";
  return (
    <form
      className={FIELD}
      onSubmit={(event) => {
        event.preventDefault();
        if (next !== undefined) hand(next);
      }}
    >
      <div className={BOX}>
        <span aria-hidden="true" className={sign}>
          {label}
        </span>
        {format.style === "currency" ? (
          <span aria-hidden="true" className={sign}>
            {symbolOf(format.currency ?? "USD")}
          </span>
        ) : null}
        <input
          name={`filter-${filter.name}`}
          aria-label={format.style === "percent" ? `${label} (%)` : label}
          aria-invalid={wrong ? true : undefined}
          aria-describedby={wrong ? says : undefined}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={typed ?? shown}
          onChange={(event) => setTyped(event.currentTarget.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-ink outline-none!"
        />
        {format.style === "percent" ? (
          <span aria-hidden="true" className={sign}>
            %
          </span>
        ) : null}
      </div>
      {wrong ? <Problem id={says}>{wrong}</Problem> : null}
    </form>
  );
}

/**
 * A number filter while it is not known how its column is shown: closed, so nothing is misread. It
 * still says that it narrows the page, and can be cleared.
 */
function WaitingNumber({
  filter,
  label,
  value,
  onChange,
  failed,
  retry,
}: Control & { failed: boolean; retry: (() => void) | undefined }) {
  const set = value !== undefined && value !== null && value !== "";
  const says = `filter-${filter.name}-wrong`;
  // A press on either button takes it away: the keyboard goes to the box, not to the page's start.
  const box = useRef<HTMLInputElement>(null);
  return (
    <div className={FIELD}>
      <div className={BOX} aria-busy={failed ? undefined : true}>
        <span aria-hidden="true" className="shrink-0 text-ink-muted">
          {label}
        </span>
        <input
          name={`filter-${filter.name}`}
          aria-label={label}
          aria-describedby={failed ? says : undefined}
          ref={box}
          readOnly
          aria-disabled="true"
          value={failed && set ? "A number is set" : ""}
          className="h-full min-w-0 flex-1 bg-transparent text-ink-muted outline-none!"
        />
        {failed && set ? (
          <button
            type="button"
            aria-label={`Clear ${label}`}
            onClick={() => {
              box.current?.focus();
              onChange(null);
            }}
            className={CLEAR_BUTTON}
          >
            <X aria-hidden="true" size={14} />
          </button>
        ) : null}
      </div>
      {failed ? (
        <Problem id={says}>
          <span>The format of this number could not be read.</span>
          <Button
            variant="quiet"
            size="small"
            onClick={() => {
              box.current?.focus();
              retry?.();
            }}
          >
            Try again
          </Button>
        </Problem>
      ) : null}
    </div>
  );
}

/**
 * What a choice with `from` offers, read through the host. `undefined` until it is read, or when
 * it can't be. It is read again when another filter changes, for the counts; the list read before
 * stays shown until the new one comes.
 */
function useOffered(filter: FilterSpec, host: FilterHost | undefined) {
  const [read, setRead] = useState<readonly Choice[]>();
  const ask = useRef(host?.options);
  ask.current = host?.options;
  const wanted = filter.type === "choice" && filter.from !== undefined && !filter.choices;
  const where = filter.from ? `${filter.from.table}.${filter.from.column}` : "";
  const { [filter.name]: _own, ...others } = host?.values ?? {};
  const under = JSON.stringify(others);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the filter, its column or the other filters change
  useEffect(() => {
    if (!wanted || !ask.current) return;
    let live = true;
    ask.current(filter.name, "").then(
      (found) => live && setRead(found),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [wanted, filter.name, where, under]);
  return filter.choices
    ? filter.choices.map((one) => ({ value: one, label: one }))
    : wanted
      ? read
      : undefined;
}

function ChoiceControl({
  filter,
  label,
  value,
  onChange,
  host,
}: Control & { host: FilterHost | undefined }) {
  const offered = useOffered(filter, host);
  // Nothing to list, such as a table's values that were not read: typed text takes its place.
  if (!offered)
    return <TypedControl filter={filter} label={label} value={value} onChange={onChange} />;
  const current = typeof value === "string" ? value : "";
  return (
    <div className={FIELD}>
      <CompactSelect
        name={`filter-${filter.name}`}
        label={label}
        value={current}
        options={[
          { value: "", label: "Any" },
          ...offered.map(counted),
          // A value set before the list arrived, or that nothing holds any more, stays chosen.
          ...(current && !offered.some((one) => one.value === current)
            ? [{ value: current, label: current }]
            : []),
        ]}
        onChange={(next) => onChange(next === "" ? null : next)}
      />
    </div>
  );
}

/**
 * A choice with the count of the rows that hold it, after its name: "Riverside (25)", heard as
 * "Riverside, 25 rows". Without a count it is its name alone.
 */
export function counted(choice: Choice): { value: string; label: string; spoken?: string } {
  if (choice.count === undefined) return { value: choice.value, label: choice.label };
  const number = formatNumber(choice.count);
  return {
    value: choice.value,
    label: `${choice.label} (${number})`,
    spoken: `${choice.label}, ${number} ${choice.count === 1 ? "row" : "rows"}`,
  };
}

/** How a value is compared with how it starts: nothing, `null` and no words are the same. */
const norm = (value: unknown) => JSON.stringify(value === undefined || value === "" ? null : value);

/**
 * Search and filter: the page's filters as one bar that wraps, drawn where the widget sits
 * and with no card. The values are the page's: the host keeps them (and, served, in the
 * address), and every widget they narrow reads again when one is set.
 */
export function FilterView({ config, filters: host }: WidgetViewProps<FilterConfig>) {
  const values = host?.values ?? {};
  const differs = config.filters.some(
    (filter) => norm(valueFor(filter, values)) !== norm(filter.default),
  );
  if (config.filters.length === 0) return null;
  const draw = (list: readonly FilterSpec[]) =>
    list.map((filter) => {
      const control: Control = {
        filter,
        label: filter.label ?? filter.name,
        value: valueFor(filter, values),
        onChange: (next) => host?.set(filter.name, next),
      };
      const format = filter.type === "number" ? host?.formats?.[filter.name] : undefined;
      if (format === "reading" || format === "failed") {
        return (
          <WaitingNumber
            key={filter.name}
            {...control}
            failed={format === "failed"}
            retry={host?.retryFormats}
          />
        );
      }
      if (format) return <AmountControl key={filter.name} {...control} format={format} />;
      return filter.type === "date_range" ? (
        <DateRangeControl key={filter.name} {...control} />
      ) : filter.type === "choice" ? (
        <ChoiceControl key={filter.name} {...control} host={host} />
      ) : (
        <TypedControl key={filter.name} {...control} />
      );
    });
  const clear =
    config.reset && differs ? (
      <Button variant="quiet" onClick={() => host?.reset()}>
        Clear
      </Button>
    ) : null;
  if (config.sit === "button") {
    const others = config.filters.filter((filter) => filter.type !== "search");
    // A page with a search and nothing else has nothing to put behind the button but the search: it goes there, so "behind a button" is drawn as the page will show it.
    const inside = others.length > 0 ? others : config.filters;
    return (
      <FiltersBehindButton
        search={others.length > 0 ? draw(config.filters.filter((f) => f.type === "search")) : null}
        others={inside}
        values={values}
        clear={clear}
      >
        {draw(inside)}
      </FiltersBehindButton>
    );
  }
  return (
    <search aria-label="Filters" className={BAR}>
      {draw(config.filters)}
      {clear}
    </search>
  );
}

/**
 * `sit: "button"`: the search box stays in the row; every other filter is in a popover behind
 * a "Filters \u00b7 n" button, n being how many of them are set.
 */
function FiltersBehindButton({
  search,
  others,
  values,
  clear,
  children,
}: {
  search: ReactNode;
  others: readonly FilterSpec[];
  values: Readonly<Record<string, unknown>>;
  clear: ReactNode;
  children: ReactNode;
}) {
  const set = others.filter((filter) => norm(valueFor(filter, values)) !== norm(null)).length;
  return (
    <search aria-label="Filters" className={BAR}>
      {/* The search and its button share the row, the search taking what the button leaves, wherever it is narrow. */}
      {search ? (
        <div className="flex min-w-0 flex-[1_1_8rem] @md/cell:flex-[1_1_14rem]">{search}</div>
      ) : null}
      {others.length > 0 ? (
        <Popover
          title="Filters"
          align="start"
          trigger={
            <Button variant="secondary" data-filters-button="">
              <ListFilter aria-hidden="true" size={16} />
              {set > 0 ? `Filters \u00b7 ${set}` : "Filters"}
            </Button>
          }
        >
          <div className="flex w-72 max-w-full flex-col gap-3 [&>*]:w-full [&>*]:flex-none!">
            {children}
            {clear}
          </div>
        </Popover>
      ) : (
        clear
      )}
    </search>
  );
}
