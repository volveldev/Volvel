import { type Field, filter, rank } from "@volvel/markup/fuzzy";
import { Button } from "@volvel/ui";
import { Search } from "lucide-react";
import type { ReactNode } from "react";
import { useUrlParam } from "../router.tsx";

/**
 * The search box of a list screen, made from Flows' (#734): a label for screen readers, a
 * placeholder that names what is searched, and `data-search`, so `/` puts the cursor in it
 * (Shell's `SEARCH_BOXES`). The keyboard's ring is drawn once, around the whole box, not inside
 * it around the text. Esc clears what is typed. With `count`, it says how many rows of the
 * list are shown while a search narrows it: "12 of 48".
 *
 * Every list screen with a box of its own uses this one: Flows, Scripts, Triggers, Resources and
 * the lists of `ListScreen` and `ListCollection`, Pipelines, Lineage, Apps, Members and End users.
 */
export function SearchBox({
  label,
  placeholder,
  value,
  onChange,
  count,
  width = "w-64",
}: {
  /** What a screen reader says: "Find a script". */
  label: string;
  /** What is searched: "Find by path or description". */
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** How many rows are shown of how many, said while something is typed. */
  count?: { shown: number; of: number } | undefined;
  /** The box's width, a Tailwind class. */
  width?: string;
}) {
  const searching = value.trim() !== "";
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-2">
      <label
        className={`flex h-8 ${width} max-w-full items-center gap-2 rounded-control border border-line bg-structure px-3 text-ink-subtle focus-within:border-action has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus`}
      >
        <Search aria-hidden="true" size={14} className="shrink-0" />
        <span className="sr-only">{label}</span>
        <input
          type="search"
          data-search=""
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            // Esc empties the box first; an empty box lets Esc close what it is in.
            if (event.key === "Escape" && value !== "") {
              event.preventDefault();
              event.stopPropagation();
              onChange("");
            }
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none focus-visible:outline-none! placeholder:text-ink-subtle [&::-webkit-search-cancel-button]:hidden"
        />
      </label>
      {count && searching ? (
        <span className="text-meta text-ink-muted tabular-nums" aria-live="polite">
          {count.shown} of {count.of}
        </span>
      ) : null}
    </span>
  );
}

/**
 * A list's search, kept in the address as `q` so a link and a reload keep it, matched as every
 * console search matches (`@volvel/markup/fuzzy`, #733). `shown` keeps the list's own order and
 * only drops what does not match; with `ranked`, the best matches come first.
 */
export function useListSearch<Row>(
  rows: readonly Row[],
  fields: readonly Field<Row>[],
  { ranked = false }: { ranked?: boolean } = {},
) {
  const [query, setQuery] = useUrlParam("q", "");
  const shown = ranked ? rank(query, rows, fields) : filter(query, rows, fields);
  return {
    query,
    setQuery: (value: string) => setQuery(value),
    clear: () => setQuery(undefined),
    shown,
    searching: query.trim() !== "",
  };
}

/**
 * What a list says when a search finds nothing: "No scripts match “invoce”", with Clear. For a
 * list's `empty`; `noun` is the plural.
 */
export function noMatch(
  noun: string,
  query: string,
  clear: () => void,
): { title: string; text: ReactNode; action: ReactNode } {
  return {
    title: `No ${noun} match “${query.trim()}”`,
    text: "Check the spelling, or try fewer words.",
    action: (
      <Button size="small" onClick={clear}>
        Clear
      </Button>
    ),
  };
}
