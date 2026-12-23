import type { PageWidget } from "@volvel/manifest";
import type { ColumnFilter, WidgetData, WidgetState } from "@volvel/widgets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FilterValues, PageDataClient, WireData } from "./types.ts";
import { isEmpty, toWidgetData } from "./wire.ts";

/** `refused`: a 403. `signedOut`: a 401. `missing`: a 404, which does not say whether it was deleted. */
export type Gone = "refused" | "signedOut" | "missing";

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
   * page shows is a page of them. Resolves to what was read when nothing is waiting.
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
  /**
   * Why what was read before is no longer here: the read was refused, the sign-in has ended, or
   * the server knows no such thing. Any other failure keeps it.
   */
  gone?: Gone | undefined;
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

/** The most rows a download reads. */
export const DOWNLOAD_ROWS = 10_000;

const GONE: Readonly<Record<number, Gone>> = { 401: "signedOut", 403: "refused", 404: "missing" };

/**
 * Why a read failed, in words. With `gone`, what was read before may no longer be shown. A busy
 * server, a lost network and too many requests have none: they pass, and the rows stay.
 */
const sentence = (error: unknown, guest: boolean): { gone?: Gone | undefined; message: string } => {
  const gone = GONE[Number((error as { status?: unknown } | null)?.status)];
  if (gone === "signedOut") {
    return {
      gone,
      message: guest
        ? "Sign in to see this."
        : "You are not signed in any more. Sign in again to see this.",
    };
  }
  // The server's words name what it looked for, such as the tenant: not a thing on this page.
  if (gone === "missing") {
    return { gone, message: "This is no longer here, or you may not see it." };
  }
  return {
    gone,
    message: error instanceof Error && error.message ? error.message : "It could not be read.",
  };
};

/**
 * What stays when what was read must go: nothing, but for a form that makes a record. It holds no
 * record, and without its columns what is typed in it would be lost.
 */
const withoutRows = (
  widget: PageWidget,
  inputs: Record<string, WireData> | undefined,
): Record<string, WireData> | undefined => {
  if (widget.config?.mode !== "create" || !inputs) return undefined;
  const left = Object.entries(inputs).flatMap(([name, one]) =>
    one.shape === "record" ? [[name, { ...one, record: null }] as const] : [],
  );
  return left.length > 0 ? Object.fromEntries(left) : undefined;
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
  guest = false,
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
  /** Nobody is signed in: a read that needs it asks for a sign-in, and none has ended. */
  guest?: boolean | undefined;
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
  const [failure, setFailure] = useState<ReturnType<typeof sentence>>();
  const guestNow = useRef(guest);
  guestNow.current = guest;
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
          const why = sentence(error, guestNow.current);
          const bare =
            filterOf && !hasRows(held.current) && (!why.gone || why.gone === "refused")
              ? await client
                  .read(widget.id, filterValues, {
                    signal: controller.signal,
                    ...(chosen ? { chosen } : {}),
                    ...(zone ? { zone } : {}),
                  })
                  .catch(() => undefined)
              : undefined;
          if (controller.signal.aborted) return;
          if (bare) setInputs(bare.inputs);
          else if (why.gone) {
            // What may no longer be read is not kept, to be shown again under a later failure.
            setInputs((before) => withoutRows(widget, before));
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
            setMore({ loading: false });
            if (next?.shape !== "rows") return;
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
                  names,
                  ...(after !== undefined ? { next: after } : {}),
                },
              };
            });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            const why = sentence(error, guestNow.current);
            if (why.gone) {
              // Nor are the rows read before this page of them.
              setMore({ loading: false });
              setInputs(undefined);
              kept?.delete(widget.id);
              setFailure(why);
              return;
            }
            setMore({
              loading: false,
              input,
              error: `More could not be loaded. ${why.message}`,
            });
          },
        );
    },
    [client, widget.id, asked],
  );

  const keepsView =
    failure !== undefined && !failure.gone && filterOf !== undefined && hasRows(inputs);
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
      const names = { ...wire.names };
      let cursor: string | undefined = wire.next;
      while (cursor !== undefined && rows.length < DOWNLOAD_ROWS) {
        const read = await client.read(widget.id, filterValues, {
          input: name,
          cursor,
          size: Math.min(1000, DOWNLOAD_ROWS - rows.length),
          ...(chosen ? { chosen } : {}),
          ...(sortOf ? { sort: sortOf } : {}),
          ...(filterOf ? { filter: filterOf } : {}),
          ...(zone ? { zone } : {}),
        });
        const next = read.inputs[name];
        if (next?.shape !== "rows") break;
        rows = [...rows, ...next.rows];
        for (const [column, found] of Object.entries(next.names ?? {})) {
          names[column] = { ...names[column], ...found };
        }
        cursor = next.next;
      }
      const { next: _after, ...rest } = wire;
      whole[name] = { ...rest, rows, names };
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
      ? {
          status:
            failure.gone === "refused" || failure.gone === "signedOut" ? "forbidden" : "failed",
          message: failure.message,
        }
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
    ofAnother: reads && (read || failure?.gone !== undefined) && readFor !== chosenOf,
    more:
      reads && (more.loading || more.error)
        ? { loading: more.loading, ...(more.error ? { error: more.error } : {}), retry: retryMore }
        : undefined,
    // A refresh of a record that fails leaves the record there, with what is being typed for it.
    keepsView:
      keepsView || (failure !== undefined && !failure.gone && readOf === of && hasRecord(inputs)),
    gone: reads ? failure?.gone : undefined,
    retry,
    all,
    readAfter,
    read: inputs,
    ...(reads && loading && client.waiting ? { waiting: client.waiting(widget) } : {}),
  };
}
