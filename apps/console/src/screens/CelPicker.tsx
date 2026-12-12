import type { ScopeKind } from "@volvel/manifest";
import { Appear } from "@volvel/ui";
import { Search, Type, X } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { CelSource } from "../editor/celCompletion.ts";
import {
  entryMatches,
  kindWords,
  type PickEntry,
  pickEntries,
  sortsByKind,
  textLiteral,
} from "../kit/celPick.ts";
import { moveActive } from "../kit/listbox.ts";

/** How many values that do not fit are drawn greyed before "and N more". */
const GREYED_SHOWN = 3;

/** One choice in the list, by the arrows: a value, or "Type a value" in a text field. */
type Choice = { kind: "entry"; entry: PickEntry } | { kind: "type" };

/**
 * The expression field's typed picker (#220; board 10's middle panel): what is in reach that fits
 * the kind the field takes, each as a chip with its sample, then what does not, greyed with why.
 * It ends with "Write an expression instead". Under a field on a wide screen, a sheet from the
 * bottom on a phone. The search is focused; the arrows move, Enter chooses, Escape closes.
 *
 * It is drawn outside the field (in the dialog it is in, or the page), so a drawer that scrolls
 * does not clip it, and placed against `anchor`.
 */
export function CelPicker({
  open,
  label,
  expect,
  source,
  scoped,
  anchor,
  chipOf,
  onPick,
  onWrite,
  onClose,
}: {
  open: boolean;
  /** The field's label: "Items". */
  label: string;
  /** The kind the field takes. */
  expect: ScopeKind | undefined;
  source: CelSource;
  /** Whether the types of what is in reach are read yet. */
  scoped?: "loading" | "ready" | "failed" | undefined;
  /** What the panel is placed under. */
  anchor: RefObject<HTMLElement | null>;
  /** The chip of a path, as the field draws it. */
  /** The chip of a path, as the field draws it; `lit` shows its kind's colour. */
  chipOf: (path: string, lit?: boolean) => ReactNode;
  /** A value was chosen: the text it writes. */
  onPick: (text: string) => void;
  /** "Write an expression instead". */
  onWrite: () => void;
  /** Escape or a click outside: `escaped` when by the key, so the focus goes back to Pick. */
  onClose: (escaped: boolean) => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(0);
  const [host, setHost] = useState<Element | null>(null);
  const words = kindWords(expect);
  const sorted = sortsByKind(expect);
  const takesText = expect === "string";
  const found = useMemo(
    () => (open ? pickEntries(source, expect) : undefined),
    [open, source, expect],
  );
  // While it leaves, it shows what it showed.
  const kept = useRef<ReturnType<typeof pickEntries>>({ fits: [], others: [] });
  if (found) kept.current = found;
  const { fits, others } = kept.current;
  const shownFits = fits.filter((one) => entryMatches(one, query));
  const matchingOthers = others.filter((one) => entryMatches(one, query));
  const greyed = matchingOthers.slice(0, GREYED_SHOWN);
  const choices: Choice[] = [
    ...shownFits.map((entry) => ({ kind: "entry" as const, entry })),
    ...(takesText ? [{ kind: "type" as const }] : []),
  ];
  const typeIndex = takesText ? choices.length - 1 : -1;

  // Opened afresh each time: an empty search, the first value ready.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setTyping(false);
    setActive(0);
  }, [open]);

  // In the dialog the field is in, where one is: a dialog makes what is outside it inert.
  useLayoutEffect(() => {
    if (!open || host) return;
    setHost(anchor.current?.closest("[role=dialog]") ?? document.body);
  }, [open, host, anchor]);

  // Placed under the field, or over it when there is more room above, and kept there as the page scrolls.
  useLayoutEffect(() => {
    if (!open || !host) return;
    const place = () => {
      const box = panel.current;
      const at = anchor.current?.getBoundingClientRect();
      if (!box || !at) return;
      const below = window.innerHeight - at.bottom - 12;
      const above = at.top - 12;
      const up = below < 260 && above > below;
      const width = Math.max(at.width, Math.min(320, window.innerWidth - 24));
      const left = Math.max(12, Math.min(at.left, window.innerWidth - width - 12));
      box.style.setProperty("--pick-left", `${left}px`);
      box.style.setProperty("--pick-width", `${width}px`);
      box.style.setProperty("--pick-top", up ? "auto" : `${at.bottom + 4}px`);
      box.style.setProperty("--pick-bottom", up ? `${window.innerHeight - at.top + 4}px` : "auto");
      box.style.setProperty("--pick-height", `${Math.min(440, up ? above : below)}px`);
    };
    place();
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    return () => {
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
    };
  }, [open, host, anchor]);

  // A press outside closes it; the field's own buttons decide for themselves.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || panel.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open, anchor, onClose]);

  // The search is focused when the panel is there.
  useEffect(() => {
    if (open && host) search.current?.focus();
  }, [open, host]);

  if (!host) return null;

  const choose = (choice: Choice | undefined) => {
    if (!choice) return;
    if (choice.kind === "entry") {
      onPick(choice.entry.path);
      return;
    }
    // "Type a value": what is in the search is the text; with nothing there yet, it is typed there.
    if (query.trim() === "") {
      setTyping(true);
      setActive(typeIndex);
      search.current?.focus();
      return;
    }
    onPick(textLiteral(query));
  };

  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (moveActive(event, { count: choices.length, active, setActive, edges: false })) return;
    if (event.key === "Enter") {
      event.preventDefault();
      choose(choices[active]);
    }
  };

  const optionId = (at: number) => `${id}-option-${at}`;
  const row =
    "flex min-h-9 w-full min-w-0 items-center justify-between gap-3 rounded-control px-2 py-1 text-left max-sm:min-h-11";
  const subject = label;
  const tail =
    matchingOthers.length > greyed.length
      ? `and ${matchingOthers.length - greyed.length} more, grayed because ${subject} needs ${words.one}.`
      : `Grayed because ${subject} needs ${words.one}.`;
  const from = source.samples?.from;

  return createPortal(
    <Appear
      open={open}
      ref={panel}
      role="region"
      aria-label={`${label}: pick ${words.one}`}
      data-cel-picker=""
      // A panel under the field, or on a phone a sheet from the bottom (as the step picker is), that arrives and leaves with motion.
      className="layer-popover fixed flex flex-col overflow-hidden border border-line bg-raised text-ink shadow-modal transition-[opacity,translate] motion-base data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[75dvh] max-sm:rounded-t-panel max-sm:data-[ending-style]:translate-y-4 max-sm:data-[starting-style]:translate-y-4 sm:top-(--pick-top) sm:bottom-(--pick-bottom) sm:left-(--pick-left) sm:max-h-(--pick-height) sm:w-(--pick-width) sm:rounded-panel sm:data-[ending-style]:-translate-y-1 sm:data-[starting-style]:-translate-y-1"
      onKeyDown={(event) => {
        // Escape from anywhere in it (the link at its foot too) closes it and goes back to Pick.
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        }
      }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h3 className="m-0 min-w-0 truncate text-body-sm font-semibold">
          {label} · pick {words.one}
        </h3>
        <button
          type="button"
          aria-label="Close"
          onClick={() => onClose(true)}
          className="border border-line-control flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring max-sm:size-11"
        >
          <X size={16} aria-hidden />
        </button>
      </div>
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-3">
        <div className="flex items-center gap-2 rounded-control border border-line-control bg-field px-2 focus-within:border-action focus-within:ring-2 focus-within:ring-ring">
          <Search size={14} aria-hidden className="shrink-0 text-ink-muted" />
          <input
            ref={search}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={choices[active] ? optionId(active) : undefined}
            aria-label={typing ? "Type the text" : "Find a value"}
            placeholder={typing ? "Type the text, then Enter" : "Find a value"}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              // While a value is being typed, Enter still writes it.
              if (!typing) setActive(0);
            }}
            onKeyDown={keys}
            // The ring is drawn by the box around it.
            style={{ outline: "none" }}
            className="h-9 min-w-0 flex-1 border-0 bg-transparent text-body-sm text-ink outline-none placeholder:text-ink-subtle max-sm:h-11"
          />
        </div>
        {scoped === "loading" ? (
          <p className="m-0 text-meta text-ink-muted" role="status">
            Reading what this step can use…
          </p>
        ) : scoped === "failed" ? (
          <p className="m-0 text-meta text-ink-muted" role="status">
            The types of what this step can use could not be read, so nothing is sorted by kind.
          </p>
        ) : from ? null : (
          <p className="m-0 text-meta text-ink-subtle">
            Types only, no sample yet: run a test to see values.
          </p>
        )}
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={`${label}: values`}
          className="flex flex-col gap-2"
        >
          {/* biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset is for form controls */}
          <div role="group" aria-labelledby={`${id}-fits`} className="flex flex-col gap-0.5">
            <h4 id={`${id}-fits`} className="m-0 text-meta font-medium text-ink-muted">
              {words.plural} you can use here
            </h4>
            {shownFits.length === 0 ? (
              <p className="m-0 px-2 py-1 text-body-sm text-ink-muted">
                {query.trim()
                  ? `No ${words.plural.toLowerCase()} match "${query.trim()}".`
                  : sorted
                    ? `Nothing here is ${words.one} yet. Write an expression instead.`
                    : "Nothing is in reach of this step yet."}
              </p>
            ) : null}
            {choices.map((choice, at) => {
              const selected = at === active;
              const base = `${row} cursor-pointer ${selected ? "bg-selected" : "hover:bg-hover"}`;
              if (choice.kind === "type") {
                const words = query.trim();
                return (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: chosen by Enter in the search, as a listbox's option is
                  <div
                    key="type"
                    id={optionId(at)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={selected}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(choice)}
                    className={base}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Type size={14} aria-hidden className="shrink-0 text-ink-muted" />
                      <span className="min-w-0 break-words text-body-sm">
                        {words ? (
                          <>
                            Use <span className="font-mono">{textLiteral(words)}</span> as the text
                          </>
                        ) : (
                          "Type a value"
                        )}
                      </span>
                    </span>
                  </div>
                );
              }
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: chosen by Enter in the search, as a listbox's option is
                <div
                  key={choice.entry.path}
                  id={optionId(at)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  data-path={choice.entry.path}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(choice)}
                  className={base}
                >
                  <span className="flex min-w-0 text-code-sm">
                    {chipOf(choice.entry.path, selected)}
                  </span>
                  <span className="shrink-0 truncate text-meta text-ink-muted">
                    {choice.entry.note}
                  </span>
                </div>
              );
            })}
          </div>
          {sorted && greyed.length > 0 ? (
            // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with role="group"; a fieldset is for form controls
            <div role="group" aria-labelledby={`${id}-others`} className="flex flex-col gap-0.5">
              <h4 id={`${id}-others`} className="m-0 text-meta font-medium text-ink-muted">
                Not {words.plural.toLowerCase()}
              </h4>
              {greyed.map((entry) => (
                <div
                  key={entry.path}
                  role="option"
                  tabIndex={-1}
                  aria-selected={false}
                  aria-disabled="true"
                  data-path={entry.path}
                  className={`${row} cursor-not-allowed opacity-60`}
                >
                  <span className="flex min-w-0 text-code-sm">{chipOf(entry.path)}</span>
                  <span className="shrink-0 text-meta text-ink-subtle">{entry.reason}</span>
                </div>
              ))}
              <p className="m-0 px-2 text-meta text-ink-muted">{tail}</p>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onWrite}
          className="self-start rounded-control text-body-sm text-ink underline underline-offset-2 hover:text-action focus-visible:outline-2 focus-visible:outline-ring max-sm:min-h-11"
        >
          Write an expression instead
        </button>
      </div>
    </Appear>,
    host,
  );
}
