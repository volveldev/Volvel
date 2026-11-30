import type { Route } from "./flow/runState.ts";

/**
 * The Join step's panel: what arrives at it, each connection with the step it comes from and, from
 * the test run on show, whether it was taken. A join has no settings of its own.
 */

export interface Arrival {
  /** The step the connection comes from. */
  from: string;
  /** That step's kind, in words. */
  kind: string;
  /** Which way out of it, when it is not its plain next: a case, an outcome, the error path. */
  by?: string | undefined;
  /** What the test run on show did with it. */
  route?: Route | undefined;
}

const ROUTE_WORDS: Record<Route, { text: string; tone: string }> = {
  taken: { text: "taken", tone: "text-success" },
  dead: { text: "skipped", tone: "text-ink-muted" },
  open: { text: "still open", tone: "text-attention" },
};

/** WHAT ARRIVES of a Join step. */
export function JoinArrivals({
  arrivals,
  ran,
}: {
  arrivals: Arrival[];
  /** A test run is on show, so each connection says what it did. */
  ran: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {arrivals.length === 0 ? (
        <p className="m-0 text-meta text-attention">
          Nothing leads into this join yet. Connect the paths it waits for.
        </p>
      ) : (
        <ul
          aria-label="Connections into this join"
          className="m-0 flex list-none flex-col divide-y divide-line rounded-control border border-line p-0"
        >
          {arrivals.map((one) => (
            <li
              key={`${one.from}:${one.by ?? ""}`}
              className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2"
            >
              <span className="min-w-0 break-all">
                <span className="font-mono text-code text-ink">{one.from}</span>{" "}
                <span className="text-meta text-ink-muted">
                  {one.kind}
                  {one.by ? `, ${one.by}` : ""}
                </span>
              </span>
              {ran ? (
                <span className={`text-meta ${ROUTE_WORDS[one.route ?? "open"].tone}`}>
                  {ROUTE_WORDS[one.route ?? "open"].text} in this run
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-meta text-ink-muted">
        It waits until every path that can still arrive has, and goes on when at least one was
        taken. It gives nothing.
      </p>
      {arrivals.length === 1 ? (
        <p className="m-0 text-meta text-ink-muted">
          Only one path leads here, so this join waits for nothing: the step could connect straight
          on.
        </p>
      ) : null}
      {!ran && arrivals.length > 0 ? (
        <p className="m-0 text-meta text-ink-subtle">Run a test to see which paths are taken.</p>
      ) : null}
    </div>
  );
}
