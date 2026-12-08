import type { ReactNode } from "react";
import { ago } from "./format.ts";
import { StatePill } from "./status.tsx";

/** What a test of a connection or a data source found, kept with the row. */
export interface Health {
  ok: boolean;
  /**
   * `unknown`: the last check was not made, as no worker took it (decision 0024 §7); `ok` and
   * `problem` are then what the check before found. An older instance does not say.
   */
  state?: "ok" | "failing" | "unknown";
  problem: string | null;
  latencyMs: number | null;
  checkedAt: string;
}

/**
 * What the last test found, and how long ago: a "Reached" from weeks back must not read as
 * current. A failure's whole reason is written out under it, for touch and keyboard as well as
 * for a pointer. Connections and data sources both draw their health with this.
 *
 * `notChecked` says why it is not being checked now, for a source only workers reach whose pool
 * has no worker online (decision 0024 §7): not checked is not failing. What the last check found
 * is said beside it when that was a failure, so a source that was failing says both.
 */
export function HealthCell({
  health,
  notChecked,
  brief = false,
}: {
  health: Health | null | undefined;
  notChecked?: ReactNode;
  /** Only its pill, beside a name: when it was tested, and why it failed or is not checked, are said elsewhere on the page. */
  brief?: boolean;
}) {
  const unknown = notChecked !== undefined || health?.state === "unknown";
  if (brief) {
    if (unknown) return <StatePill state="queued">Not checked</StatePill>;
    if (!health) return <StatePill state="queued">Not tested</StatePill>;
    return health.ok ? (
      <StatePill state="ok">Reached</StatePill>
    ) : (
      <StatePill state="failed">Failed</StatePill>
    );
  }
  if (unknown) {
    const was = health && !health.ok && health.problem ? health.problem : undefined;
    return (
      <span data-health="unknown" className="flex min-w-0 max-w-[18rem] flex-col gap-0.5">
        <StatePill
          state="queued"
          detail={health && notChecked === undefined ? `asked ${ago(health.checkedAt)}` : undefined}
        >
          Not checked
        </StatePill>
        <span className="break-words text-meta text-ink-muted">
          {notChecked ?? "No worker took the last check."}
        </span>
        {was ? (
          <span className="break-words text-meta text-ink-muted">Failing before: {was}</span>
        ) : null}
      </span>
    );
  }
  if (!health) return <StatePill state="queued">Not tested</StatePill>;
  const age = `tested ${ago(health.checkedAt)}`;
  return (
    <span data-health="" className="flex min-w-0 max-w-[18rem] flex-col gap-0.5">
      {health.ok ? (
        <StatePill
          state="ok"
          detail={[health.latencyMs !== null ? `${health.latencyMs} ms` : null, age]
            .filter(Boolean)
            .join(" · ")}
        >
          Reached
        </StatePill>
      ) : (
        <>
          <StatePill state="failed" detail={age}>
            Failed
          </StatePill>
          <span className="break-words text-meta text-ink-muted">
            {health.problem ?? "It was not reached."}
          </span>
        </>
      )}
    </span>
  );
}
