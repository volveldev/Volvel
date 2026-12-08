/**
 * Waiting for a worker of a pool, and what is said when none comes (#600, decision 0024 §6). A
 * data source only workers reach is read by a worker of its pool: its Test, its table list, a page
 * of its rows, a widget and the extract editor's reads all wait on one, and all say it with this
 * piece (POLISH-002, POLISH-013):
 *
 * - `askingWords`: "Asking a worker of the "clinic" pool…", said once a wait passes a second;
 * - `NoWorkerNotice`: none answered, or none is online, with what to do and the last answer kept;
 * - `WorkerTriedNotice`: a worker took it and the source refused, in the source's own words;
 * - `ReadByLine`: which pool reads a source, and whether a worker of it is online;
 * - `WorkerWaitScope`: a screen where several reads wait on one pool says "no worker" once.
 *
 * Callers: the source page and the list of sources (`screens/Data.tsx`: `Sources`, `SourceView`,
 * `TestSource`, `RowsBrowser`), the extract editor's table list and preview
 * (`pipelines/ExtractEditor.tsx`: `SourceReadState`, `ExtractPreview`), the pipeline run page's
 * waiting lines (`pipelines/runs.ts` `poolWords`), the assistant's binding card
 * (`assistant/ActionCard.tsx`), widgets on dashboards and pages (`screens/builder/client.ts`
 * `waiting`), and the Workers page (`screens/Execution.tsx`, the pool a link opens on).
 */
import { Button, Notice } from "@volvel/ui";
import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link } from "../router.tsx";
import { useDelayed } from "./LoadState.tsx";
import { Time } from "./Time.tsx";

/** What a pool is called in a sentence: `the "clinic" pool`, or `the default pool`. */
export const poolWords = (pool: string | null | undefined) =>
  pool ? `the "${pool}" pool` : "the default pool";

/** What is said while a worker of the pool is asked, past a second, with what for when it helps. */
export const askingWords = (pool: string | null | undefined, what?: string) =>
  `Asking a worker of ${poolWords(pool)}${what ? ` ${what}` : ""}…`;

/** How long a wait goes unsaid: under a second, a read just happens. */
export const ASKING_AFTER_MS = 1000;

/** Whether a wait has gone on long enough to say who is asked. */
export const useAsking = (waiting: boolean) => useDelayed(waiting, ASKING_AFTER_MS);

/**
 * The tenant's Workers page, from a workspace's link; with a pool, opened on that pool. The
 * default pool is `default` there, a name no pool may have.
 */
export const workersHref = (link: string, pool?: string | null) =>
  `${link.replace(/\/workspaces\/[^/]+$/, "")}/workers${
    pool === undefined ? "" : `?pool=${encodeURIComponent(pool ?? "default")}`
  }`;

/** Whether a failed read is one no worker answered (`503 no_worker`). */
export const isNoWorker = (error: unknown) =>
  (error as { code?: unknown } | null | undefined)?.code === "no_worker";

/** Whether a failed read is the source's own refusal, as a worker met it. */
export const isSourceRefused = (error: unknown) =>
  (error as { code?: unknown } | null | undefined)?.code === "source_refused";

/** Whether a worker of a source's pool is online, as the list of sources says it. */
export interface PoolPresence {
  online: boolean;
  lastSeenAt: string | null;
  /** How many were seen in the last minute. An older instance does not say. */
  count?: number;
  /** The default pool, whose workers the instance starts when there is work. */
  managed?: boolean;
}

/** The pool's name, linked to it on the Workers page: underlined, as a link in a sentence is. */
function PoolLink({ pool, link }: { pool: string | null; link: string }) {
  return (
    <Link to={workersHref(link, pool)} className="text-action underline [overflow-wrap:anywhere]">
      {poolWords(pool)}
    </Link>
  );
}

/**
 * Which pool reads a source, and whether a worker of it is online (POLISH-006): "Read by workers
 * of the "clinic" pool · 1 online", "· no worker online since 3 Dec, 14:02", "· none has ever
 * connected". A source Volvel reaches itself says the pool its extracts run on, when it is not
 * the default.
 */
export function ReadByLine({
  pool,
  workersOnly,
  presence,
  link,
  className = "",
}: {
  pool: string | null;
  workersOnly: boolean;
  presence: PoolPresence | null | undefined;
  link: string;
  className?: string;
}) {
  if (!workersOnly) {
    if (!pool) return null;
    return (
      <span className={`text-meta text-ink-muted ${className}`} data-read-by="extracts">
        Its extracts are read by workers of <PoolLink pool={pool} link={link} />
      </span>
    );
  }
  const state = !presence
    ? null
    : presence.online
      ? (presence.count ?? 0) > 0
        ? `${presence.count} online`
        : presence.managed
          ? "started by the instance when needed"
          : "online"
      : undefined;
  return (
    <span
      className={`text-meta text-ink-muted [overflow-wrap:anywhere] ${className}`}
      data-read-by={presence ? (presence.online ? "online" : "offline") : "workers"}
    >
      Read by workers of <PoolLink pool={pool} link={link} />
      {state ? (
        ` · ${state}`
      ) : state === undefined && presence ? (
        <span className="text-attention">
          {" · "}
          {presence.lastSeenAt ? (
            <>
              no worker online since <Time value={presence.lastSeenAt} />
            </>
          ) : (
            "no worker has ever connected"
          )}
        </span>
      ) : null}
    </span>
  );
}

/** The notices of a screen that say "no worker", in the order they would be shown. */
interface Said {
  id: string;
  rank: number;
  retry: { current: (() => void) | undefined };
}

class WaitStore {
  said: Said[] = [];
  listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  first = () => this.said[0]?.id;
  add(one: Said) {
    this.said = [...this.said.filter((other) => other.id !== one.id), one].sort(
      (a, b) => a.rank - b.rank,
    );
    for (const listener of this.listeners) listener();
  }
  remove(id: string) {
    this.said = this.said.filter((one) => one.id !== id);
    for (const listener of this.listeners) listener();
  }
  retryAll() {
    for (const one of this.said) one.retry.current?.();
  }
}

const WaitContext = createContext<WaitStore | null>(null);

/**
 * A screen where several reads wait on one pool: of their "no worker" notices only the first is
 * shown, and its Try again asks every one of them again. Right after a source is set to be read
 * by a pool with no worker online, its table list and its rows both fail for want of one: said
 * once, not twice (#600).
 */
export function WorkerWaitScope({ children }: { children: ReactNode }) {
  const [store] = useState(() => new WaitStore());
  return <WaitContext.Provider value={store}>{children}</WaitContext.Provider>;
}

/**
 * No worker of the pool answered a read, or none is online to (decision 0024 §6), with what to
 * do: start one (the pool on the Workers page), or try again. `words` are the server's, which
 * name the pool and when one was last seen; without them, `presence` says it. What was last read
 * is said with its age when there is one (`kept`).
 */
export function NoWorkerNotice({
  pool,
  link,
  words,
  presence,
  kept,
  onRetry,
  rank = 0,
}: {
  pool: string | null;
  link: string;
  /** What the server said: the no-worker words, or that no online worker reads its database. */
  words?: string | null | undefined;
  presence?: PoolPresence | null | undefined;
  /** What is still shown from before, and when it was read. */
  kept?: { what: string; at: string } | null | undefined;
  onRetry?: (() => void) | undefined;
  /** In a `WorkerWaitScope`, the lowest is the one shown. */
  rank?: number;
}) {
  const store = useContext(WaitContext);
  const id = useId();
  const retry = useRef(onRetry);
  retry.current = onRetry;
  useLayoutEffect(() => {
    if (!store) return;
    store.add({ id, rank, retry });
    return () => store.remove(id);
  }, [store, id, rank]);
  const first = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => store?.first(),
    () => store?.first(),
  );
  if (store && first !== undefined && first !== id) return null;
  const again = store ? () => store.retryAll() : onRetry;
  return (
    <Notice
      tone="attention"
      action={
        again ? (
          <Button size="small" onClick={again}>
            Try again
          </Button>
        ) : undefined
      }
    >
      <span className="flex min-w-0 flex-col gap-1" data-worker-wait="no_worker">
        <span className="[overflow-wrap:anywhere]">
          {words ? (
            words
          ) : (
            <>
              No worker of {poolWords(pool)} is online
              {presence?.lastSeenAt ? (
                <>
                  {" "}
                  (last seen <Time value={presence.lastSeenAt} />)
                </>
              ) : presence ? (
                " (none has ever connected)"
              ) : null}
              .
            </>
          )}
        </span>
        <span>
          Start one (see <Link to={workersHref(link, pool)}>{poolWords(pool)} on Workers</Link>)
          {again ? ", or try again." : ", then try again."}
        </span>
        {kept ? (
          <span className="text-ink-muted">
            Shown meanwhile: {kept.what} as a worker read them <Time value={kept.at} mode="ago" />.
          </span>
        ) : null}
      </span>
    </Notice>
  );
}

const noSubscribe = () => () => {};

/**
 * A worker of the pool took the read and the source refused it (cannot connect, refused, gone): the
 * source's own words, and that it was a worker of that pool that tried, not Volvel.
 */
export function WorkerTriedNotice({
  pool,
  words,
  source,
  link,
  sourceLink = true,
  onRetry,
}: {
  pool: string | null;
  words: string;
  source: string;
  link: string;
  /** Whether to offer the source's page: not on that page itself. */
  sourceLink?: boolean;
  onRetry?: (() => void) | undefined;
}) {
  return (
    <Notice
      tone="danger"
      action={
        onRetry ? (
          <Button size="small" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    >
      <span className="flex min-w-0 flex-col gap-1" data-worker-wait="refused">
        <strong>
          A worker of {poolWords(pool)} tried to read {source}, and could not
        </strong>
        <span className="[overflow-wrap:anywhere]">{words}</span>
        <span>
          The worker reaches the database from its own network: check the address from there
          {sourceLink ? (
            <>
              , or <Link to={`${link}/sources/${source}`}>open {source}</Link> to change how it is
              reached.
            </>
          ) : (
            ", or change how it is reached here."
          )}
        </span>
      </span>
    </Notice>
  );
}

/**
 * What a read through a worker that failed is shown as: no worker (`NoWorkerNotice`), or the source
 * refusing the worker (`WorkerTriedNotice`). Anything else is not this piece's: undefined.
 */
export function workerFailure(
  error: unknown,
  at: {
    pool: string | null;
    source: string;
    link: string;
    onRetry?: () => void;
    sourceLink?: boolean;
  },
): ReactNode | undefined {
  const words = (error as { message?: unknown } | null | undefined)?.message;
  const said = typeof words === "string" ? words : undefined;
  if (isNoWorker(error))
    return <NoWorkerNotice pool={at.pool} link={at.link} words={said} onRetry={at.onRetry} />;
  if (isSourceRefused(error) && said)
    return (
      <WorkerTriedNotice
        pool={at.pool}
        words={said}
        source={at.source}
        link={at.link}
        sourceLink={at.sourceLink !== false}
        onRetry={at.onRetry}
      />
    );
  return undefined;
}

/**
 * "Asking a worker of the "clinic" pool…" once a wait passes a second, and nothing before: under a
 * second, a read just happens.
 */
export function AskingWorker({
  pool,
  waiting,
  className = "",
}: {
  pool: string | null;
  waiting: boolean;
  className?: string;
}) {
  const asking = useAsking(waiting);
  return asking ? (
    <span role="status" className={`text-body-sm text-ink-muted ${className}`}>
      {askingWords(pool)}
    </span>
  ) : null;
}
