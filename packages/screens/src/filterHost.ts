import type { PageFilter, PageWidget } from "@volvel/manifest";
import {
  type Choice,
  type ColumnOf,
  type FilterHost,
  type FormatColumn,
  knownFormats,
  type ValueFormat,
} from "@volvel/widgets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { valueFor } from "./filters.ts";
import type { FilterValues, PageDataClient, WireData } from "./types.ts";

/** The words of a choice: its own, or else its value. */
const choiceOf = (one: string | Choice): Choice =>
  typeof one === "string" ? { value: one, label: one } : one;

/** What the platform's `filter-options` answers. */
export interface FilterOptions {
  values: string[];
  labels?: Record<string, string>;
  counts?: Record<string, number>;
}

/** `filter-options`'s answer as the choices a filter offers: each in its words, with its count. */
export function choicesOf(found: FilterOptions): Choice[] {
  return found.values.map((value) => {
    const count = found.counts?.[value];
    return {
      value,
      label: found.labels?.[value] ?? value,
      ...(count === undefined ? {} : { count }),
    };
  });
}

/** The page's filters but one, as they are set: what that one's counts are read under. */
const othersOf = (values: FilterValues, name: string): FilterValues => {
  const { [name]: _, ...rest } = values;
  return rest;
};

/** How long a page waits for how its number filters are typed, before it says that it does not know. */
const FORMATS_WAIT_MS = 5000;

/**
 * What the page's widgets read last, by widget: their columns say what they hold. A filter that
 * waits to know how it is typed listens for the next read.
 */
export class KeptReads extends Map<string, { of: string; inputs: Record<string, WireData> }> {
  heard: (() => void) | undefined;
  override set(widget: string, read: { of: string; inputs: Record<string, WireData> }) {
    super.set(widget, read);
    this.heard?.();
    return this;
  }
}

/** A column as the rows that the page has read describe it. */
function columnFrom(widgets: readonly PageWidget[], kept: KeptReads): ColumnOf {
  const found = new Map<string, FormatColumn>();
  for (const widget of widgets) {
    for (const [name, input] of Object.entries(widget.data ?? {})) {
      const read = kept.get(widget.id)?.inputs[name];
      if (!("visual" in input.source) || (read?.shape !== "rows" && read?.shape !== "record")) {
        continue;
      }
      const { table, groupBy, measures } = input.source.visual;
      // A group or a sum is not the column it is made from.
      if ((groupBy?.length ?? 0) > 0 || (measures?.length ?? 0) > 0) continue;
      for (const column of read.columns) found.set(`${table}\n${column.name}`, column);
    }
  }
  return (table, column) => found.get(`${table}\n${column}`);
}

/**
 * How the page's number filters are typed: as the host says (`known`), or read once for a client.
 * Until that answer comes, or when it does not, a filter is open when the page can tell by itself
 * how it is typed, from its widgets and from the rows that it has read. Only the others wait.
 */
function useFormats(
  filters: readonly PageFilter[],
  client: PageDataClient,
  known: Readonly<Record<string, ValueFormat>> | undefined,
  widgets: readonly PageWidget[],
  kept: KeptReads,
): Pick<FilterHost, "formats" | "retryFormats"> {
  const [read, setRead] = useState<{
    of: PageDataClient;
    found: Readonly<Record<string, ValueFormat>> | "failed";
  }>();
  const [attempt, setAttempt] = useState(0);
  const wanted =
    known === undefined &&
    client.formats !== undefined &&
    filters.some((one) => one.type === "number");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const tell = (found: Readonly<Record<string, ValueFormat>> | "failed") => {
      if (live) setRead({ of: client, found });
    };
    const late = setTimeout(() => tell("failed"), FORMATS_WAIT_MS);
    // An answer after the wait is still the answer.
    const settle = (found: Readonly<Record<string, ValueFormat>> | "failed") => {
      clearTimeout(late);
      tell(found);
    };
    client.formats?.().then(settle, () => settle("failed"));
    return () => {
      live = false;
      clearTimeout(late);
    };
  }, [wanted, client, attempt]);
  const retry = useCallback(() => {
    setRead(undefined);
    setAttempt((count) => count + 1);
  }, []);
  const found = read?.of === client ? read.found : undefined;
  const waits = wanted && typeof found !== "object";
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!waits) return;
    const hear = () => redraw((count) => count + 1);
    kept.heard = hear;
    // A widget may have read between the drawing and now.
    hear();
    return () => {
      kept.heard = undefined;
    };
  }, [waits, kept]);
  if (!wanted) return known === undefined ? {} : { formats: known };
  if (typeof found === "object") return { formats: found };
  const own = knownFormats(widgets, filters, columnFrom(widgets, kept));
  const waiting = Object.fromEntries(own.unread.map((name) => [name, found ?? "reading"] as const));
  return { formats: { ...own.formats, ...waiting }, retryFormats: retry };
}

/**
 * What a page gives each of its Search and filter widgets: where the filters stand, a way to
 * set one (every widget it narrows reads again), a way to put this widget's filters back to
 * how they start, and what a choice over a table's column offers. The values stay where the
 * host keeps them (`values`, `onValues`); this only reads and writes them.
 *
 * Two filters that hand on a value in the same moment each add to what the other set,
 * so a set is made on the latest values, not those of the last draw.
 */
export function useFilterHost(options: {
  filters: readonly PageFilter[];
  values: FilterValues;
  onValues: (values: FilterValues) => void;
  client: PageDataClient;
  /** What the host already read for a choice, by filter name. */
  given?: Readonly<Record<string, readonly (string | Choice)[]>> | undefined;
  /** How each number filter is typed, when the host knows. */
  formats?: Readonly<Record<string, ValueFormat>> | undefined;
  widgets: readonly PageWidget[];
  /** What the page's widgets read last. */
  kept: KeptReads;
}): (own: readonly PageFilter[]) => FilterHost {
  const { filters, values, onValues, client, given } = options;
  const formats = useFormats(filters, client, options.formats, options.widgets, options.kept);
  const latest = useRef(values);
  latest.current = values;
  const told = useRef(onValues);
  told.current = onValues;
  // A table's values are read once for each setting of the other filters, for as long as the
  // client is the same: their counts follow the other filters.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new client is a new read
  const read = useMemo(() => new Map<string, Promise<readonly (string | Choice)[]>>(), [client]);
  const write = useCallback((change: (now: FilterValues) => FilterValues) => {
    latest.current = change(latest.current);
    told.current(latest.current);
  }, []);
  return (own) => {
    const shown: Record<string, unknown> = {};
    for (const filter of filters) shown[filter.name] = valueFor(filter, values);
    const reader = client.options?.bind(client);
    const offers = (filter: PageFilter | undefined, name: string) => {
      if (filter?.choices) return Promise.resolve(filter.choices as readonly string[]);
      const have = given?.[name];
      if (have) return Promise.resolve(have);
      if (!reader) return Promise.reject(new Error("There is nothing to read the values from."));
      const others = othersOf(latest.current, name);
      const key = `${name}\u0000${JSON.stringify(others)}`;
      const asked = read.get(key) ?? reader(name, others);
      read.set(key, asked);
      // A read that failed is asked again the next time, not remembered.
      asked.catch(() => read.delete(key));
      return asked;
    };
    return {
      values: shown,
      ...formats,
      set: (name, value) =>
        write((now) => {
          const next = { ...now };
          if (value === undefined) delete next[name];
          else next[name] = value;
          return next;
        }),
      reset: () =>
        write((now) => {
          const next = { ...now };
          for (const filter of own) delete next[filter.name];
          return next;
        }),
      ...(reader || given
        ? {
            options: async (name: string, search: string) => {
              const found = await offers(
                filters.find((one) => one.name === name),
                name,
              );
              const words = search.trim().toLowerCase();
              return found
                .map(choiceOf)
                .filter((one) => `${one.label} ${one.value}`.toLowerCase().includes(words));
            },
          }
        : {}),
    };
  };
}
