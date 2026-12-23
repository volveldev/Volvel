import { Button } from "@volvel/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Loaded, useLoad } from "../api.ts";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** The route with the query added to it, whether or not it has a query already. */
const withQuery = (path: string, query: Record<string, string | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const text = params.toString();
  if (!text) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${text}`;
};

/**
 * For a list shown one page at a time, with Previous and Next. When the last rows of a page past
 * the first are gone, as after a delete, the list goes to the page before: an empty page would say
 * that the whole list is empty. True while it goes, when there is nothing to say yet.
 */
export function useBackFromEmptyPage(
  page: Pick<Loaded<{ items: readonly unknown[] }>, "data" | "stale" | "error">,
  /** The cursor of the page shown. The first page has none. */
  cursor: string | null | undefined,
  previous: () => void,
): boolean {
  const empty = Boolean(cursor) && !page.stale && !page.error && page.data?.items.length === 0;
  const back = useRef(previous);
  back.current = previous;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page before may be empty too, and is another cursor
  useEffect(() => {
    if (empty) back.current();
  }, [empty, cursor]);
  return empty;
}

/**
 * A list the server pages and searches: the first page, the pages after it on
 * `loadMore`, and the search sent to the server as `?search=`, so that what is
 * past the first page can still be found. A new search or route starts again at
 * the first page. The shape End users, members, tenants and the pickers share.
 */
export function usePagedList<T>(
  path: string | null,
  {
    search = "",
    limit = 50,
    debounce = 250,
  }: {
    search?: string;
    /** How many to a page. 0 asks for none, for a route that does not page. */
    limit?: number;
    debounce?: number;
  } = {},
) {
  // What is typed is sent a moment after the last key, not with each one.
  const [sent, setSent] = useState(search.trim());
  useEffect(() => {
    const wanted = search.trim();
    if (wanted === sent) return;
    if (debounce <= 0) return setSent(wanted);
    const timer = setTimeout(() => setSent(wanted), debounce);
    return () => clearTimeout(timer);
  }, [search, sent, debounce]);

  const first =
    path === null
      ? null
      : withQuery(path, { limit: limit > 0 ? String(limit) : undefined, search: sent });
  const page = useLoad<Page<T>>(first);

  const more = useMore(page.data);

  // What the reader has loaded past the first page, and which first page it follows.
  const [view, setView] = useState<{
    first: string;
    head: T[];
    rest: T[];
    nextCursor: string | null;
  }>();
  // The pages after the first could not be read again.
  const [againError, setAgainError] = useState<Error>();
  const [again, setAgain] = useState(0);
  const held = view && view.first === first ? view : undefined;
  const loaded = useRef<{ count: number; last: unknown }>({ count: 0, last: undefined });
  loaded.current = { count: held?.rest.length ?? 0, last: held?.rest.at(-1) };
  // A first page that came again for the same list (a change, a reload) is read again together with
  // as many pages after it as were on screen, so the reader keeps their place and misses nothing a
  // new row pushed down. A new search or route starts again at the first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new first page or a reload reads again
  useEffect(() => {
    const head = page.data;
    if (!head || !first) return;
    const { count: want, last } = loaded.current;
    if (want === 0) {
      setView(undefined);
      setAgainError(undefined);
      return;
    }
    let live = true;
    (async () => {
      const rest: T[] = [];
      let cursor = head.nextCursor;
      // Far enough that the last row the reader had is on screen again, wherever new rows moved it;
      // a row with no ID is followed by count.
      const id = (row: unknown) =>
        typeof row === "object" && row !== null ? (row as { id?: unknown }).id : undefined;
      const reached = () =>
        id(last) !== undefined
          ? [...head.items, ...rest].some((row) => id(row) === id(last))
          : rest.length >= want;
      for (let pages = 0; cursor && !reached() && pages < 100; pages++) {
        const next = await api.get<Page<T>>(withQuery(first, { cursor }));
        rest.push(...next.items);
        cursor = next.nextCursor;
      }
      if (live) {
        setView({ first, head: head.items, rest, nextCursor: cursor });
        setAgainError(undefined);
      }
    })().catch((error) => {
      if (live) setAgainError(error instanceof Error ? error : new Error(String(error)));
    });
    return () => {
      live = false;
    };
  }, [page.data, again]);

  const nextCursor = held ? held.nextCursor : (page.data?.nextCursor ?? null);
  const loadMore = useCallback(async () => {
    // While a new search is read, the rows and the cursor shown are still the search before's.
    if (!first || !nextCursor || !page.data || page.stale) return;
    const head = page.data;
    setAgainError(undefined);
    const ask = () => api.get<Page<T>>(withQuery(first, { cursor: nextCursor }));
    await more.load(ask, (next) => {
      setView((current) => {
        const own = current && current.first === first ? current : undefined;
        if ((own ?? head).nextCursor !== nextCursor) return current;
        return {
          first,
          head: own?.head ?? head.items,
          rest: [...(own?.rest ?? []), ...next.items],
          nextCursor: next.nextCursor,
        };
      });
    });
  }, [first, nextCursor, page.data, page.stale, more.load]);

  // What follows a change is read again, as far as the reader had read.
  const reload = useCallback(() => {
    setAgain((one) => one + 1);
    page.reload();
  }, [page.reload]);

  // The same array until a page arrives, so what is made from it (a picker's options) is not
  // taken for a new list on every render.
  const items = useMemo(
    () => (page.data ? [...(held?.head ?? page.data.items), ...(held?.rest ?? [])] : undefined),
    [page.data, held],
  );

  return {
    /** Every row loaded so far, or nothing before the first page. */
    items,
    error: page.error,
    moreError: more.error ?? againError,
    /** The first page is coming, or a search just typed has not been answered. */
    loading: page.loading || search.trim() !== sent,
    hasMore: nextCursor !== null,
    loadMore,
    loadingMore: more.busy,
    reload,
    /** What is being searched for, as the server was told. */
    searched: sent,
  };
}

/**
 * Asking for more of a list that a screen pages itself. `list` is what tells one list from another:
 * its first page, or what was asked for. What comes, or fails, after the list became another one is
 * dropped, and an old request keeps no button waiting on the new list (#1054).
 */
export function useMore(list: unknown) {
  const now = useRef(list);
  now.current = list;
  const turn = useRef(0);
  const [asked, setAsked] = useState<{ list: unknown; busy: boolean; error?: Error }>();
  const mine = asked && asked.list === list ? asked : undefined;
  const load = useCallback(async <T,>(ask: () => Promise<T>, take: (answer: T) => void) => {
    const then = now.current;
    turn.current += 1;
    const own = turn.current;
    const same = () => now.current === then && turn.current === own;
    setAsked({ list: then, busy: true });
    try {
      const answer = await ask();
      if (!same()) return;
      take(answer);
      setAsked({ list: then, busy: false });
    } catch (caught) {
      const error = caught instanceof Error ? caught : new Error(String(caught));
      if (same()) setAsked({ list: then, busy: false, error });
    }
  }, []);
  return { busy: mine?.busy ?? false, error: mine?.error, load };
}

/** What follows a list that pages: how many are shown, and the button for more. */
export function LoadMore({
  shown,
  hasMore,
  loading,
  error,
  noun,
  onMore,
}: {
  shown: number;
  hasMore: boolean;
  loading: boolean;
  error?: Error | undefined;
  /** What the rows are, in the plural: "members". */
  noun: string;
  onMore: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  const [used, setUsed] = useState(false);
  // A button that was used goes away or is disabled while it works: the focus returns to the
  // button, or to this line when no button is left, and never drops to the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a page arrives or the button goes
  useEffect(() => {
    if (!asked.current || loading) return;
    asked.current = false;
    const here = box.current;
    if (!here || here.contains(document.activeElement)) return;
    (here.querySelector("button") ?? here).focus();
  }, [loading, hasMore, shown]);
  if (!hasMore && !error && !used) return null;
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="flex flex-wrap items-center gap-3 text-meta text-ink-muted"
    >
      <span>{hasMore ? `Showing the first ${shown} ${noun}.` : `Showing ${shown} ${noun}.`}</span>
      {error ? (
        <span className="text-danger">The next page did not load: {error.message}</span>
      ) : null}
      {hasMore ? (
        <Button
          size="small"
          loading={loading}
          onClick={() => {
            asked.current = true;
            setUsed(true);
            onMore();
          }}
        >
          {error ? "Try again" : "Load more"}
        </Button>
      ) : null}
    </div>
  );
}
