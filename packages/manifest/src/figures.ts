import type { ColumnInfo } from "@volvel/widgets";

/**
 * Figures (#30): what happened in a tenant, counted by the instance every five minutes. Said once
 * here, for the control plane that counts and reads them and for the console and widgets that
 * draw them: each figure's name, its label for people, what it means, and its unit.
 */
export type FigureUnit = "count" | "ms" | "mb" | "share";

export interface FigureFact {
  label: string;
  help: string;
  unit: FigureUnit;
  /** Worked out from counted figures, not counted itself. */
  derived?: true;
}

export const FIGURE_FACTS = {
  "runs.started": {
    label: "Runs started",
    unit: "count",
    help: "Script runs a worker took, first attempts and retries alike.",
  },
  "runs.succeeded": {
    label: "Runs succeeded",
    unit: "count",
    help: "Script runs that ended well.",
  },
  "runs.failed": {
    label: "Runs failed",
    unit: "count",
    help: "Script runs that ended in a failure of the script, its input or its output.",
  },
  "runs.timed_out": {
    label: "Runs timed out",
    unit: "count",
    help: "Script runs stopped at their time limit.",
  },
  "runs.lost": {
    label: "Runs lost",
    unit: "count",
    help: "Script runs that failed because their worker stopped answering, with no retries left.",
  },
  "runs.cancelled": {
    label: "Runs canceled",
    unit: "count",
    help: "Script runs canceled before they ended.",
  },
  "runs.ms": {
    label: "Run time",
    unit: "ms",
    help: "The time script runs took from start to end, added up.",
  },
  "queue_wait.ms": {
    label: "Time waited",
    unit: "ms",
    help: "How long first attempts waited from when they were due to when a worker took them, added up.",
  },
  "queue_wait.count": {
    label: "Waits measured",
    unit: "count",
    help: "First attempts whose wait is in Time waited.",
  },
  "queue_wait.ms.max": {
    label: "Longest wait",
    unit: "ms",
    help: "The longest a first attempt waited.",
  },
  "memory.mb": {
    label: "Memory held",
    unit: "mb",
    help: "The most memory each script run held, added up over the runs that reported it.",
  },
  "memory.count": {
    label: "Runs measured",
    unit: "count",
    help: "Script runs whose memory is in Memory held.",
  },
  "memory.mb.max": {
    label: "Most memory",
    unit: "mb",
    help: "The most memory any one script run held.",
  },
  "requests.count": {
    label: "Requests",
    unit: "count",
    help: "Requests to the API about the tenant.",
  },
  "requests.ms": {
    label: "Request time",
    unit: "ms",
    help: "The time those requests took, added up.",
  },
  "requests.errors": {
    label: "Request errors",
    unit: "count",
    help: "Requests the instance failed with an error of its own (5xx other than 503).",
  },
  "rows.returned": {
    label: "Rows returned",
    unit: "count",
    help: "Rows the tenant's data calls returned: read through the API, a widget, a query or a script, or given back after a write.",
  },
  "refused.auth": {
    label: "Refused: sign-in or permission",
    unit: "count",
    help: "Requests refused as not signed in (401) or not allowed (403).",
  },
  "refused.rate": {
    label: "Refused: too fast or busy",
    unit: "count",
    help: "Requests refused for coming too fast (429) or the instance being busy (503).",
  },
  "refused.webhook": {
    label: "Refused: webhooks",
    unit: "count",
    help: "Webhook calls refused: a bad signature, body or input, a paused trigger, a filter, or too many at once.",
  },
  "queued.max": {
    label: "Most runs due",
    unit: "count",
    help: "The most runs due at once and not yet taken, looked at each minute.",
  },
  "wait.no_worker.max": {
    label: "Waiting for a worker",
    unit: "count",
    help: "The most runs due at once with no worker of the tenant (or of their pool) connected to take them, looked at each minute. For managed workers: none had been started yet.",
  },
  "wait.busy.max": {
    label: "Waiting for a free worker",
    unit: "count",
    help: "The most runs due at once while the tenant's workers were connected and busy with other scripts, looked at each minute. They start when one of those ends: more workers, or a higher concurrency, would start them sooner.",
  },
  "wait.workspace_limit": {
    label: "Waited: workspace limit",
    unit: "count",
    help: "Times a worker asked for a run that was due and its workspace was at its limit of runs at once.",
  },
  "wait.slots": {
    label: "Waited: no run slot",
    unit: "count",
    help: "Times a worker asked for a run that was due and its machine had no run slot free.",
  },
  "wait.share": {
    label: "Waited: fair share",
    unit: "count",
    help: "Times a worker asked for a run that was due and its tenant had its fair share of a machine other tenants were waiting for.",
  },
  "wait.memory": {
    label: "Waited: memory",
    unit: "count",
    help: "Times a worker asked for a run that was due and its machine was below its memory floor.",
  },
  "runs.ended": {
    label: "Runs ended",
    unit: "count",
    derived: true,
    help: "Script runs that ended, however they ended.",
  },
  "runs.failed_share": {
    label: "Failed share",
    unit: "share",
    derived: true,
    help: "The share of ended script runs that did not succeed.",
  },
  "runs.avg_ms": {
    label: "Average run time",
    unit: "ms",
    derived: true,
    help: "How long an ended script run took on average.",
  },
  "queue_wait.avg_ms": {
    label: "Average wait",
    unit: "ms",
    derived: true,
    help: "How long a first attempt waited on average.",
  },
  "memory.avg_mb": {
    label: "Average memory",
    unit: "mb",
    derived: true,
    help: "The most memory a script run held, on average.",
  },
  "requests.avg_ms": {
    label: "Average request time",
    unit: "ms",
    derived: true,
    help: "How long a request about the tenant took on average.",
  },
  "refused.count": {
    label: "Refused",
    unit: "count",
    derived: true,
    help: "Requests and webhook calls refused, for any reason.",
  },
  "wait.count": {
    label: "Waits",
    unit: "count",
    derived: true,
    help: "Times a worker asked for a due run and was turned away, for any reason.",
  },
} as const satisfies Record<string, FigureFact>;

export type FigureName = keyof typeof FIGURE_FACTS;
export const FIGURE_NAMES = Object.keys(FIGURE_FACTS) as FigureName[];
/** The figures the instance counts, as opposed to those worked out from them. */
export const COUNTED_FIGURES = FIGURE_NAMES.filter(
  (name) => !(FIGURE_FACTS[name] as FigureFact).derived,
);

export type FigurePeriod = "5m" | "hour" | "day" | "all";
const PERIOD_MS: Record<Exclude<FigurePeriod, "all">, number> = {
  "5m": 5 * 60_000,
  hour: 3_600_000,
  day: 86_400_000,
};

/** One period's figures, as the figures API answers: for the instance, a tenant, or a workspace. */
export interface FigureRow {
  at: string;
  tenant?: { id: string; slug: string; name: string };
  workspace?: { id: string; slug: string } | null;
  values: Record<string, number | null>;
}

/** What the widgets read for a summary (a chart, a goal, a pivot, a stat). */
export interface FiguresSummary {
  shape: "summary";
  columns: ColumnInfo[];
  breakdowns: string[];
  values: string[];
  rows: Record<string, unknown>[];
  span?: { from: string; to: string };
  trend?: { at: string; value: number }[];
}

/**
 * The column a figure is drawn from. A chart reads a dot in a field's name as a step into nested
 * data, so `wait.no_worker.max` would be looked for as `wait` → `no_worker` → `max`, and drawn as
 * nothing: the column is named with underscores, and labelled in people's words.
 */
export const figureColumn = (name: FigureName) => name.replaceAll(".", "_");

/**
 * Figures in the shape a chart, a goal, a pivot or a stat reads. Over time (`every` not `all`),
 * the first breakdown is the period, every period between `from` and `to` is there (a count with
 * nothing is 0, an average with nothing is empty), and a tenant or workspace, when asked by one,
 * is the second. A single figure over the whole span also carries its trend, for a stat.
 */
export function figuresSummary(
  answer: {
    from: string;
    to: string;
    every: FigurePeriod;
    items: FigureRow[];
    /** For periods of a day in a reader's zone, the moment each begins: a day may have 23 or 25 hours. */
    days?: readonly string[];
  },
  names: readonly FigureName[],
  by?: "tenant" | "workspace",
): FiguresSummary {
  const overTime = answer.every !== "all";
  const breakdowns = [...(overTime ? ["at"] : []), ...(by ? [by] : [])];
  const columns: ColumnInfo[] = [
    ...(overTime ? [{ name: "at", label: "Time", type: "timestamp" }] : []),
    ...(by ? [{ name: by, label: by === "tenant" ? "Tenant" : "Workspace", type: "text" }] : []),
    ...names.map((name) => ({
      name: figureColumn(name),
      label: FIGURE_FACTS[name].label,
      type: FIGURE_FACTS[name].unit === "count" ? "integer" : "number",
      description: FIGURE_FACTS[name].help,
    })),
  ];
  const label = (row: FigureRow) =>
    by === "tenant"
      ? (row.tenant?.name ?? "")
      : by === "workspace"
        ? (row.workspace?.slug ?? "The tenant as a whole")
        : undefined;
  const empty = (name: FigureName) =>
    (FIGURE_FACTS[name] as FigureFact).unit === "count" ? 0 : null;
  const rows: Record<string, unknown>[] = answer.items.map((row) => ({
    ...(overTime ? { at: row.at } : {}),
    ...(by ? { [by]: label(row) } : {}),
    ...Object.fromEntries(
      names.map((name) => [figureColumn(name), row.values[name] ?? empty(name)]),
    ),
  }));
  // Every period is there, so a quiet hour is drawn as nothing happening, not left out.
  if (overTime && !by) {
    const step = PERIOD_MS[answer.every as Exclude<FigurePeriod, "all">];
    const have = new Set(rows.map((row) => Date.parse(row.at as string)));
    const start = Math.floor(Date.parse(answer.from) / step) * step;
    const periods = answer.days?.map((day) => Date.parse(day)) ?? [];
    if (!answer.days) for (let at = start; at < Date.parse(answer.to); at += step) periods.push(at);
    for (const at of periods) {
      if (!have.has(at)) {
        rows.push({
          at: new Date(at).toISOString(),
          ...Object.fromEntries(names.map((name) => [figureColumn(name), empty(name)])),
        });
      }
    }
    rows.sort((a, b) => Date.parse(a.at as string) - Date.parse(b.at as string));
  }
  const first = names[0] === undefined ? undefined : figureColumn(names[0]);
  return {
    shape: "summary",
    columns,
    breakdowns,
    values: names.map(figureColumn),
    rows,
    span: { from: answer.from, to: answer.to },
    ...(overTime && !by && first
      ? {
          trend: rows.flatMap((row) =>
            typeof row[first] === "number"
              ? [{ at: row.at as string, value: row[first] as number }]
              : [],
          ),
        }
      : {}),
  };
}
