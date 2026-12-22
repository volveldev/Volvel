import type { PageFilter } from "@volvel/manifest";
import type { Choice, FilterHost, ValueFormat } from "@volvel/widgets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { valueFor } from "./filters.ts";
import type { FilterValues, PageDataClient } from "./types.ts";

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

/** How the page's number filters are typed: as the host says (`known`), or read once for a client. */
function useFormats(
  filters: readonly PageFilter[],
  client: PageDataClient,
  known: Readonly<Record<string, ValueFormat>> | undefined,
): FilterHost["formats"] {
  const [read, setRead] = useState<{ of: PageDataClient; found: FilterHost["formats"] }>();
  const wanted =
    known === undefined &&
    client.formats !== undefined &&
    filters.some((one) => one.type === "number");
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const tell = (found: FilterHost["formats"]) => live && setRead({ of: client, found });
    client.formats?.().then(tell, () => tell("failed"));
    return () => {
      live = false;
    };
  }, [wanted, client]);
  if (!wanted) return known;
  return read?.of === client ? read.found : "reading";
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
}): (own: readonly PageFilter[]) => FilterHost {
  const { filters, values, onValues, client, given } = options;
  const formats = useFormats(filters, client, options.formats);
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
      ...(formats === undefined ? {} : { formats }),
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
