import type { PageWidget } from "@volvel/manifest";
import type { ColumnFilter, RoundedValue, WidgetData, WidgetState } from "@volvel/widgets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FilterValues, PageDataClient, WireData } from "./types.ts";
import { isEmpty, toWidgetData } from "./wire.ts";

export interface Reading {
  state: WidgetState;
  /** Each input, as its view is given it. Kept while the next read is on its way. */
  data: Record<string, WidgetData>;
  /** What was drawn is from before the last change, and a newer read is on its way. */
  stale: boolean;
  /** What was drawn is of the row chosen before, and the one chosen now is on its way. */
  ofAnother: boolean;
  /** The next page of a rows input: on its way, or why it did not come. */
  more: { loading: boolean; error?: string; retry: () => void } | undefined;
  /**
   * Every row of the rows input that has more, up to `DOWNLOAD_ROWS`, for a download: what the
   * page shows is a page of them. Resolves to what was read when nothing is waiting. Rejects, with
   * words for the reader, when a page does not come: a part of the rows is never given as all.
   */
  all: () => Promise<Readonly<Record<string, WireData>> | undefined>;
  /** The page of a rows input after a cursor, without drawing it: for stepping past what is shown. */
  readAfter: (
    input: string,
    cursor: string,
  ) => Promise<{ rows: Record<string, unknown>[]; next?: string } | undefined>;
  /**
   * The read failed under the reader's filters by column, and `data` still has the columns: the
   * view is drawn under the message, with no rows, so that the filters can be taken off.
   */
  keepsView?: boolean;
  /** Reads again. */
  retry: () => void;
  /** Each input as it was read: for the frame's Download, and its notices. */
  read: Readonly<Record<string, WireData>> | undefined;
  /**
   * While it loads, what the read waits on, when the host says (`PageDataClient.waiting`): "Asking
   * a worker of the "clinic" pool…". The frame says it once the read has taken a second.
   */
  waiting?: string | undefined;
}

const NO_FILTERS: readonly ColumnFilter[] = [];

type RowsRead = { rows: readonly unknown[]; roundedNumbers?: readonly RoundedValue[] };

/** What two pages of rows say of the numbers that were rounded, for the rows of both, one after the other. */
function roundedInBoth(held: RowsRead, next: RowsRead): { roundedNumbers?: RoundedValue[] } {
  const after = (next.roundedNumbers ?? []).map((one) => ({
    ...one,
    row: one.row + held.rows.length,
  }));
  const rounded = [...(held.roundedNumbers ?? []), ...after];
  return rounded.length > 0 ? { roundedNumbers: rounded } : {};
}

/** The most rows a download reads. */
export const DOWNLOAD_ROWS = 10_000;

/** What a later page that is not rows is: with a part of the rows, nobody would know of the rest. */
const NO_ROWS = "The next rows did not come. Reload the page and try again.";

/** A dropped connection comes in the browser's own words, such as "Failed to fetch": said plainly. */
const inWords = (error: unknown): unknown =>
  error instanceof TypeError
    ? new Error("The server could not be reached. Check your connection and try again.", {
        cause: error,
      })
    : error;

const sentence = (error: unknown): { forbidden: boolean; message: string } => {
  const status = (error as { status?: unknown } | null)?.status;
  const said = inWords(error);
  const message = said instanceof Error && said.message ? said.message : "It could not be read.";
  return { forbidden: status === 403, message };
};

const hasRows = (inputs: Record<string, WireData> | undefined) =>
  Object.values(inputs ?? {}).some((one) => one.shape === "rows");

const hasRecord = (inputs: Record<string, WireData> | undefined) =>
  Object.values(inputs ?? {}).some((one) => one.shape === "record" && one.record !== null);

/**
 * The same rows read again are the ones that are drawn: nothing on the page changes for them. A
 * record is handed on every time: a form that saved must hear that someone put the old value back,
 * which reads the same as before the save.
 */
function sameOr(before: Record<string, WireData> | undefined, read: Record<string, WireData>) {
  if (!before || Object.values(read).some((one) => one.shape === "record")) return read;
  return JSON.stringify(before) === JSON.stringify(read) ? before : read;
}

/**
 * Reads what a widget draws: when it mounts, when the page's filters or its
 * own data change, and when `refreshKey` does. A read still on its way when
 * the next begins is abandoned. A widget with no data inputs reads nothing.
 */
export function useWidgetData({
  client,
  widget,
  reads,
  filterValues,
  refreshKey,
  emptyMessage,
  chosen,
  kept,
  columnFilters,
  onColumnFilters,
}: {
  client: PageDataClient;
  widget: PageWidget;
  /** Whether the widget has data inputs to read. */
  reads: boolean;
  filterValues: FilterValues;
  refreshKey: number;
  /** What a read that found nothing says. */
  emptyMessage: string;
  /** The rows chosen in the tables and lists this widget follows (`{ selected }`), by their widget id. */
  chosen?: Readonly<Record<string, string>> | undefined;
  /**
   * What each widget of the page last read, by its id. One drawn again somewhere else (moved into
   * a Section, its tab opened again) starts from what it had, and reads again under it.
   */
  kept?: Map<string, { of: string; inputs: Record<string, WireData> }> | undefined;
  /** A table's filters by column, as its reader set them (#731): the host keeps them, in the address. */
  columnFilters?: readonly ColumnFilter[] | undefined;
  /** Sets them: a rows input is given this as its `filterBy`. Left out, the view keeps its own. */
  onColumnFilters?: ((filters: readonly ColumnFilter[]) => void) | undefined;
}): Reading {
  const [attempt, setAttempt] = useState(0);
  // Filters by column run on the server once the rows come a page at a time: over every row,
  // not the page read. Until then the view filters the rows it has. Filters the address set
  // before anything was read are asked of the server, which is right either way.
  const filters = columnFilters ?? NO_FILTERS;
  const [paged, setPaged] = useState(() => filters.length > 0);
  const filterOf = paged && filters.length > 0 ? JSON.stringify(filters) : undefined;
  // What the widget is and reads, without what only asks again.
  const groupRows = widget.config?.groupRows;
  const of = JSON.stringify([widget.type, widget.data, filterValues, chosen, groupRows, filterOf]);
  // Which day it is, and where a day begins, are the reader's (D21): the server is told their zone.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [inputs, setInputs] = useState<Record<string, WireData> | undefined>(() => {
    const had = kept?.get(widget.id);
    return reads && had?.of === of ? had.inputs : undefined;
  });
  const held = useRef(inputs);
  held.current = inputs;
  // The filters by column the rows held now were read under: an old answer is never the new one.
  const [readUnder, setReadUnder] = useState<string | undefined>(() =>
    kept?.get(widget.id)?.of === of ? filterOf : undefined,
  );
  // The rows chosen (`{ selected }`) that what is held was read for.
  const chosenOf = JSON.stringify(chosen ?? {});
  const [readFor, setReadFor] = useState(chosenOf);
  // Everything that what is held was read under: when it is all the same, a read is a refresh.
  const [readOf, setReadOf] = useState(of);
  const [failure, setFailure] = useState<{ forbidden: boolean; message: string }>();
  const [loading, setLoading] = useState(reads);
  const [more, setMore] = useState<{ loading: boolean; error?: string; input?: string }>({
    loading: false,
  });
  // A table's order, asked of the server so that it is over every row and not only the page read.
  const [sorting, setSorting] = useState<{ column: string; descending: boolean }>();
  const sortOf = sorting ? `${sorting.descending ? "-" : ""}${sorting.column}` : undefined;
  const paging = useRef<AbortController | undefined>(undefined);
  const config = widget.config;
  // Everything that decides what is read, as one value to watch. Where a widget is on the page is not part of it.
  const asked = JSON.stringify([
    widget.id,
    widget.type,
    widget.data,
    config?.compareTo,
    config?.trendBy,
    groupRows,
    filterValues,
    refreshKey,
    chosen,
    sortOf,
    filterOf,
    attempt,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` stands for the widget and filters it was made from
  useEffect(() => {
    if (!reads) return;
    const controller = new AbortController();
    setLoading(true);
    setFailure(undefined);
    setMore({ loading: false });
    client
      .read(widget.id, filterValues, {
        signal: controller.signal,
        ...(chosen ? { chosen } : {}),
        ...(sortOf ? { sort: sortOf } : {}),
        ...(filterOf ? { filter: filterOf } : {}),
        ...(zone ? { zone } : {}),
      })
      .then(
        (read) => {
          if (controller.signal.aborted) return;
          setInputs((before) => sameOr(before, read.inputs));
          setReadUnder(filterOf);
          setReadFor(chosenOf);
          setReadOf(of);
          // Rows that come a page at a time are filtered on the server from now on.
          if (
            Object.values(read.inputs).some((one) => one.shape === "rows" && one.next !== undefined)
          )
            setPaged(true);
          kept?.set(widget.id, { of, inputs: read.inputs });
          setLoading(false);
        },
        async (error: unknown) => {
          if (controller.signal.aborted) return;
          // Nothing read yet, as after a reload: the filters are in the address and the columns are
          // not. They are read without the filters, so that the table can be drawn to take one off.
          const bare =
            filterOf && !hasRows(held.current)
              ? await client
                  .read(widget.id, filterValues, {
                    signal: controller.signal,
                    ...(chosen ? { chosen } : {}),
                    ...(zone ? { zone } : {}),
                  })
                  .catch(() => undefined)
              : undefined;
          if (controller.signal.aborted) return;
          const why = sentence(error);
          if (bare) setInputs(bare.inputs);
          else if (why.forbidden) {
            // What may no longer be read is not kept, to be shown again under a later failure.
            setInputs(undefined);
            kept?.delete(widget.id);
          }
          setFailure(why);
          setLoading(false);
        },
      );
    return () => {
      controller.abort();
      paging.current?.abort();
    };
  }, [client, asked, reads]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` stands for the filters the page is read under
  const page = useCallback(
    (input: string, cursor: string) => {
      paging.current?.abort();
      const controller = new AbortController();
      paging.current = controller;
      setMore({ loading: true, input });
      client
        .read(widget.id, filterValues, {
          input,
          cursor,
          signal: controller.signal,
          ...(chosen ? { chosen } : {}),
          ...(sortOf ? { sort: sortOf } : {}),
          ...(filterOf ? { filter: filterOf } : {}),
          ...(zone ? { zone } : {}),
        })
        .then(
          (read) => {
            if (controller.signal.aborted) return;
            const next = read.inputs[input];
            if (next?.shape !== "rows") {
              setMore({ loading: false, input, error: `More could not be loaded. ${NO_ROWS}` });
              return;
            }
            setMore({ loading: false });
            setInputs((before) => {
              const held = before?.[input];
              if (held?.shape !== "rows") return before;
              const { next: after, ...fresh } = next;
              const names = { ...held.names };
              for (const [column, found] of Object.entries(next.names ?? {})) {
                names[column] = { ...names[column], ...found };
              }
              const { next: _before, ...kept } = held;
              return {
                ...before,
                [input]: {
                  ...kept,
                  ...fresh,
                  rows: [...held.rows, ...next.rows],
                  ...roundedInBoth(held, next),
                  names,
                  ...(after !== undefined ? { next: after } : {}),
                },
              };
            });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            setMore({
              loading: false,
              input,
              error: `More could not be loaded. ${sentence(error).message}`,
            });
          },
        );
    },
    [client, widget.id, asked],
  );

  const keepsView =
    failure !== undefined && !failure.forbidden && filterOf !== undefined && hasRows(inputs);
  const problem = keepsView ? failure?.message : undefined;
  const data = useMemo(() => {
    const drawn: Record<string, WidgetData> = {};
    for (const [name, wire] of Object.entries(inputs ?? {})) {
      const next = wire.shape === "rows" ? wire.next : undefined;
      const shown = toWidgetData(
        wire,
        next !== undefined ? () => !more.loading && page(name, next) : undefined,
      );
      const sorted =
        shown.shape === "rows" && (next !== undefined || sorting)
          ? { ...shown, sortBy: setSorting, ...(sorting ? { sorted: sorting } : {}) }
          : shown;
      if (sorted.shape === "rows" && onColumnFilters && problem !== undefined) {
        // The rows held are from before the filters: none of them is an answer to what was asked.
        const { more: _more, total: _total, groups: _groups, ...columnsOnly } = sorted;
        drawn[name] = {
          ...columnsOnly,
          rows: [],
          filterBy: onColumnFilters,
          filtered: filters,
          filterProblem: problem,
        };
        continue;
      }
      drawn[name] =
        sorted.shape === "rows" && onColumnFilters
          ? {
              ...sorted,
              filterBy: onColumnFilters,
              filtered: filters,
              ...(filterOf !== undefined && readUnder === filterOf
                ? { filteredOnServer: true }
                : {}),
              ...(paged && readUnder !== filterOf ? { filtering: true } : {}),
            }
          : sorted;
    }
    return drawn;
  }, [
    inputs,
    more.loading,
    page,
    sorting,
    onColumnFilters,
    filters,
    filterOf,
    readUnder,
    paged,
    problem,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` stands for the filters, order and widget
  const all = useCallback(async () => {
    if (!inputs) return inputs;
    const whole: Record<string, WireData> = { ...inputs };
    for (const [name, wire] of Object.entries(inputs)) {
      if (wire.shape !== "rows" || wire.next === undefined) continue;
      let rows = [...wire.rows];
      let rounded = roundedInBoth({ rows: [] }, wire);
      const names = { ...wire.names };
      let cursor: string | undefined = wire.next;
      while (cursor !== undefined && rows.length < DOWNLOAD_ROWS) {
        const read: Awaited<ReturnType<PageDataClient["read"]>> = await client
          .read(widget.id, filterValues, {
            input: name,
            cursor,
            size: Math.min(1000, DOWNLOAD_ROWS - rows.length),
            ...(chosen ? { chosen } : {}),
            ...(sortOf ? { sort: sortOf } : {}),
            ...(filterOf ? { filter: filterOf } : {}),
            ...(zone ? { zone } : {}),
          })
          .catch((error: unknown) => {
            throw inWords(error);
          });
        const next = read.inputs[name];
        if (next?.shape !== "rows") throw new Error(NO_ROWS);
        rounded = roundedInBoth({ rows, ...rounded }, next);
        rows = [...rows, ...next.rows];
        for (const [column, found] of Object.entries(next.names ?? {})) {
          names[column] = { ...names[column], ...found };
        }
        cursor = next.next;
      }
      const { next: _after, ...rest } = wire;
      whole[name] = { ...rest, rows, names, ...rounded };
    }
    return whole;
  }, [client, inputs, asked]);

  /**
   * The rows after a cursor, for whoever steps past the ones loaded (a sheet's Next): read as the
   * table reads them (same filters, rows chosen and order), and not added to what the widget shows.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` stands for the filters, order and widget
  const readAfter = useCallback(
    async (input: string, cursor: string) => {
      const read = await client.read(widget.id, filterValues, {
        input,
        cursor,
        ...(chosen ? { chosen } : {}),
        ...(sortOf ? { sort: sortOf } : {}),
        ...(filterOf ? { filter: filterOf } : {}),
        ...(zone ? { zone } : {}),
      });
      const next = read.inputs[input];
      return next?.shape === "rows"
        ? { rows: next.rows, ...(next.next !== undefined ? { next: next.next } : {}) }
        : undefined;
    },
    [client, asked],
  );

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const retryMore = () => {
    const wire = more.input ? inputs?.[more.input] : undefined;
    if (more.input && wire?.shape === "rows" && wire.next !== undefined)
      page(more.input, wire.next);
  };

  const read = inputs !== undefined;
  const state: WidgetState = !reads
    ? { status: "ready" }
    : failure
      ? { status: failure.forbidden ? "forbidden" : "failed", message: failure.message }
      : !read
        ? { status: "loading" }
        : // With filters by column set, the view says that nothing matches them, and offers Clear.
          inputs && isEmpty(inputs) && !(onColumnFilters && filters.length > 0)
          ? { status: "empty", message: emptyMessage }
          : { status: "ready" };
  return {
    state,
    data,
    stale: reads && read && loading,
    ofAnother: reads && (read || failure?.forbidden === true) && readFor !== chosenOf,
    more:
      reads && (more.loading || more.error)
        ? { loading: more.loading, ...(more.error ? { error: more.error } : {}), retry: retryMore }
        : undefined,
    // A refresh of a record that fails leaves the record there, with what is being typed for it.
    keepsView: keepsView || (failure?.forbidden === false && readOf === of && hasRecord(inputs)),
    retry,
    all,
    readAfter,
    read: inputs,
    ...(reads && loading && client.waiting ? { waiting: client.waiting(widget) } : {}),
  };
}
