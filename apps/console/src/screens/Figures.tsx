import {
  FIGURE_FACTS,
  type FigureName,
  type FigurePeriod,
  type FigureRow,
  type FiguresSummary,
  figureColumn,
  figuresSummary,
  type PageWidget,
} from "@volvel/manifest";
import { WidgetReadError } from "@volvel/screens";
import { Button, Notice, SegmentedControl } from "@volvel/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api, type Me, useLoad } from "../api.ts";
import { useCan } from "../kit/Can.tsx";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { Panel, SectionLabel } from "../kit/layout.tsx";
import { StatePill } from "../kit/status.tsx";
import { useUrlParam } from "../router.tsx";
import { useViews } from "./builder/registry.ts";
import { type PageDataClient, PageView, type WireData } from "./builder/renderer.ts";

/**
 * Figures (#30): what the instance counted about a tenant, or about every tenant, drawn with the
 * dashboard pieces the product sells (the chart, the stat and the table of `@volvel/widgets-core`),
 * in the same page renderer a workspace's dashboards use. The dashboard is fixed, built here and
 * not stored; only the page's reads differ: a widget's data comes from the figures API, by way of
 * `figuresSummary`, in place of the workspace's `widget-data`.
 */

export const PERIODS = ["24h", "7d", "30d"] as const;
export type Period = (typeof PERIODS)[number];
const SPAN: Record<
  Period,
  { ms: number; every: Exclude<FigurePeriod, "5m" | "all">; words: string }
> = {
  "24h": { ms: 86_400_000, every: "hour", words: "the last 24 hours" },
  "7d": { ms: 7 * 86_400_000, every: "day", words: "the last 7 days" },
  "30d": { ms: 30 * 86_400_000, every: "day", words: "the last 30 days" },
};
const PERIOD_OPTIONS = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const;

export const EMPTY_WORDS =
  "Nothing was counted in this period yet. Figures are counted every five minutes.";

/** What the figures API answers. */
export interface FiguresAnswer {
  from: string;
  to: string;
  every: FigurePeriod;
  items: FigureRow[];
}

export interface Health {
  status: "ok" | "waiting" | "failing";
  reasons: string[];
}

type By = "tenant" | "workspace";

/**
 * The figures as a summary, each column named as people read it. Times are counted in
 * milliseconds and read in seconds: "22.9 (s)", not "22,905.6". Memory says it is in MB.
 */
export function summaryOf(
  answer: FiguresAnswer,
  names: readonly FigureName[],
  by?: By,
): FiguresSummary {
  const summary = figuresSummary(answer, names, by);
  // Columns are named with underscores (`figureColumn`): the figure's own name has dots.
  const unitOf = (column: string) => {
    const name = names.find((one) => figureColumn(one) === column);
    return name ? FIGURE_FACTS[name].unit : undefined;
  };
  const seconds = new Set(
    summary.columns.filter((column) => unitOf(column.name) === "ms").map((column) => column.name),
  );
  const inSeconds = (row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        seconds.has(key) && typeof value === "number" ? value / 1000 : value,
      ]),
    );
  return {
    ...summary,
    rows: summary.rows.map(inSeconds),
    ...(summary.trend && names[0] && FIGURE_FACTS[names[0]].unit === "ms"
      ? { trend: summary.trend.map((one) => ({ ...one, value: one.value / 1000 })) }
      : {}),
    columns: summary.columns.map((column) => {
      const unit = unitOf(column.name);
      return unit === "ms"
        ? { ...column, label: `${column.label} (s)` }
        : unit === "mb"
          ? { ...column, label: `${column.label} (MB)` }
          : column;
    }),
  };
}

interface Spec {
  /** The data input the view reads. */
  input: "rows" | "value";
  names: FigureName[];
  /** Over time (the period's own step), or one number for the whole period. */
  over: "time" | "all";
  by?: By;
  /** A table is given rows, the others a summary. */
  table?: boolean;
}

const WAITS: FigureName[] = [
  "wait.no_worker.max",
  "wait.busy.max",
  "wait.workspace_limit",
  "wait.slots",
  "wait.share",
  "wait.memory",
];

/** The tenants (or workspaces) beside one another: the figures that say how each is doing. */
const KEY_FIGURES: FigureName[] = [
  "runs.ended",
  "runs.failed_share",
  "queue_wait.avg_ms",
  "wait.count",
  "refused.count",
];

/** What each widget of the dashboard reads, by its id. */
export function specsFor(by: By): Record<string, Spec> {
  return {
    runs: { input: "rows", names: ["runs.ended"], over: "time" },
    failed: { input: "value", names: ["runs.failed_share"], over: "all" },
    wait: { input: "value", names: ["queue_wait.avg_ms"], over: "all" },
    longest: { input: "value", names: ["queue_wait.ms.max"], over: "all" },
    waits: { input: "rows", names: WAITS, over: "time" },
    requests: { input: "rows", names: ["requests.count", "refused.count"], over: "time" },
    each: { input: "rows", names: KEY_FIGURES, over: "all", by, table: true },
  };
}

const placeholder = (measures: number, breakdowns: number) =>
  ({
    // What the page's reads stand for. The figures are not a table of the workspace; the page
    // renderer only needs to know that the widget has something to ask.
    source: {
      visual: {
        table: "figures",
        measures: Array.from({ length: measures }, (_, at) => ({
          fn: "sum",
          column: `figure${at}`,
          as: `figure${at}`,
        })),
        groupBy: Array.from({ length: breakdowns }, (_, at) => ({ column: `by${at}` })),
      },
    },
  }) as never;

const FORMAT_OF = (name: FigureName) =>
  FIGURE_FACTS[name].unit === "share"
    ? { style: "percent", decimals: 1 }
    : { style: "number", decimals: FIGURE_FACTS[name].unit === "count" ? 0 : 1 };

/** The fixed dashboard: its widgets, in the grid every dashboard uses. */
export function figuresWidgets(by: By, scope: string): PageWidget[] {
  const each = by === "tenant" ? "Tenant" : "Workspace";
  const subtitle = (name: FigureName) => FIGURE_FACTS[name].help;
  return [
    {
      id: "runs",
      type: "core/chart",
      title: "Runs ended",
      subtitle: subtitle("runs.ended"),
      at: { x: 0, y: 0, w: 6, h: 7 },
      data: { rows: placeholder(1, 1) },
      config: { mark: "bar", legend: "hidden", format: FORMAT_OF("runs.ended") },
    },
    {
      id: "failed",
      type: "core/stat",
      title: "Failed share",
      subtitle: subtitle("runs.failed_share"),
      at: { x: 6, y: 0, w: 6, h: 3 },
      data: { value: placeholder(1, 0) },
      config: { format: FORMAT_OF("runs.failed_share"), goodWhen: "down" },
    },
    {
      id: "wait",
      type: "core/stat",
      title: "Average wait (s)",
      subtitle: subtitle("queue_wait.avg_ms"),
      at: { x: 6, y: 3, w: 3, h: 4 },
      data: { value: placeholder(1, 0) },
      config: { format: FORMAT_OF("queue_wait.avg_ms"), goodWhen: "down" },
    },
    {
      id: "longest",
      type: "core/stat",
      title: "Longest wait (s)",
      subtitle: subtitle("queue_wait.ms.max"),
      at: { x: 9, y: 3, w: 3, h: 4 },
      data: { value: placeholder(1, 0) },
      config: { format: FORMAT_OF("queue_wait.ms.max"), goodWhen: "down" },
    },
    {
      id: "waits",
      type: "core/chart",
      title: "Why runs waited",
      subtitle: `Times a worker was turned away, by reason, and runs waiting for a worker of ${scope}.`,
      at: { x: 0, y: 7, w: 6, h: 7 },
      data: { rows: placeholder(WAITS.length, 1) },
      config: { mark: "line", legend: "auto", points: false, format: FORMAT_OF("wait.count") },
    },
    {
      id: "requests",
      type: "core/chart",
      title: "Requests and refusals",
      subtitle: `${FIGURE_FACTS["requests.count"].help} ${FIGURE_FACTS["refused.count"].help}`,
      at: { x: 6, y: 7, w: 6, h: 7 },
      data: { rows: placeholder(2, 1) },
      config: { mark: "line", legend: "auto", points: false, format: FORMAT_OF("requests.count") },
    },
    {
      id: "each",
      type: "core/table",
      title: `Each ${each.toLowerCase()}`,
      subtitle: `How ${by === "tenant" ? "every tenant" : "each workspace"} did over the period.`,
      at: { x: 0, y: 14, w: 12, h: 8 },
      data: { rows: placeholder(0, 0) },
      config: {
        columns: [
          { column: by, label: each, sortable: true },
          ...KEY_FIGURES.map((name) => ({
            column: figureColumn(name),
            label: tableLabel(name),
            format: FORMAT_OF(name),
            align: "right",
            sortable: true,
          })),
        ],
      },
    },
  ].map((widget) => widget as unknown as PageWidget);
}

const tableLabel = (name: FigureName) => {
  const unit = FIGURE_FACTS[name].unit;
  const label = FIGURE_FACTS[name].label;
  return unit === "ms" ? `${label} (s)` : unit === "mb" ? `${label} (MB)` : label;
};

/** Reads figures for one place and period, once for each distinct question. */
export interface Reader {
  ask(names: readonly FigureName[], over: "time" | "all", by?: By): Promise<FiguresAnswer>;
  client: PageDataClient;
  words: string;
}

export function makeReader(base: string, period: Period, scope: By): Reader {
  const span = SPAN[period];
  // To the minute, so that every widget of the page asks for the same span.
  const to = Math.floor(Date.now() / 60_000) * 60_000;
  const from = to - span.ms;
  const asked = new Map<string, Promise<FiguresAnswer>>();
  const ask: Reader["ask"] = (names, over, by) => {
    const query = new URLSearchParams({
      names: names.join(","),
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      every: over === "all" ? "all" : span.every,
      ...(by ? { by } : {}),
    });
    const path = `${base}/figures?${query}`;
    let promise = asked.get(path);
    if (!promise) {
      promise = api.get<FiguresAnswer>(path);
      asked.set(path, promise);
      // A read that failed is asked again when it is retried.
      promise.catch(() => asked.delete(path));
    }
    return promise;
  };
  const specs = specsFor(scope);
  const client: PageDataClient = {
    read: async (widget) => {
      const spec = specs[widget];
      if (!spec) return { inputs: {} };
      try {
        const answer = await ask(spec.names, spec.over, spec.by);
        const summary = summaryOf(answer, spec.names, spec.by);
        // A table is rows with the same columns, one for each tenant or workspace.
        const wire: WireData = spec.table
          ? { shape: "rows", columns: summary.columns, rows: summary.rows }
          : { ...summary, shape: "summary" };
        return { inputs: { [spec.input]: wire } };
      } catch (error) {
        // A refusal is drawn as one, in the widget's frame.
        throw error instanceof ApiError ? new WidgetReadError(error.message, error.status) : error;
      }
    },
  };
  return { ask, client, words: span.words };
}

/** Whether anything was counted: a period with no figures at all says so, not draws flat zeros. */
export const counted = (answer: FiguresAnswer): boolean =>
  answer.items.some((row) =>
    Object.values(row.values).some((value) => typeof value === "number" && value !== 0),
  );

const STATUS = {
  ok: { state: "on", words: "Healthy" },
  waiting: { state: "warning", words: "Waiting" },
  failing: { state: "failed", words: "Failing" },
} as const;

/** The status the instance works out for itself or a tenant, with what it says is wrong. Not drawn while it is not built (404). */
export function HealthStatus({ base, of }: { base: string; of: string }) {
  const health = useLoad<Health>(`${base}/health`);
  const data = health.data;
  if (!data || !(data.status in STATUS)) return null;
  const shown = STATUS[data.status];
  return (
    <div className="flex flex-col gap-1" data-figures-status="">
      <StatePill state={shown.state}>{shown.words}</StatePill>
      {data.reasons.length > 0 ? (
        <ul className="m-0 list-disc pl-5 text-meta text-ink-muted">
          {data.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : (
        <span className="text-meta text-ink-muted">
          {data.status === "ok" ? `Nothing is wrong with ${of}.` : ""}
        </span>
      )}
    </div>
  );
}

type Counting =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "ready" }
  | { status: "forbidden" }
  | { status: "failed"; error: unknown };

/**
 * The figures dashboard: a period, the status, and the widgets. `base` is `/instance` or
 * `/tenants/<id>`; `by` says what the table sets side by side (tenants, or workspaces).
 */
export function FiguresSection({
  base,
  by,
  of,
  label = "Figures",
}: {
  base: string;
  by: By;
  /** What the status is about, in a sentence: "this instance", "this tenant". */
  of: string;
  label?: string;
}) {
  const [period, setPeriod] = useUrlParam<Period>("figures", "24h");
  const chosen: Period = PERIODS.includes(period) ? period : "24h";
  const [refresh, setRefresh] = useState(0);
  const views = useViews();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` asks every figure again
  const reader = useMemo(() => makeReader(base, chosen, by), [base, chosen, by, refresh]);
  const widgets = useMemo(() => figuresWidgets(by, of), [by, of]);
  const [counting, setCounting] = useState<Counting>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again
  useEffect(() => {
    let live = true;
    setCounting({ status: "loading" });
    reader.ask(["runs.ended", "requests.count", "wait.count"], "all").then(
      (answer) => live && setCounting({ status: counted(answer) ? "ready" : "empty" }),
      (error: unknown) =>
        live &&
        setCounting(
          error instanceof ApiError && error.status === 403
            ? { status: "forbidden" }
            : { status: "failed", error },
        ),
    );
    return () => {
      live = false;
    };
  }, [reader, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <section className="flex flex-col gap-3" aria-label={label}>
      <SectionLabel
        action={
          <Button size="small" onClick={() => setRefresh((count) => count + 1)}>
            Refresh
          </Button>
        }
      >
        {label}
      </SectionLabel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <HealthStatus base={base} of={of} />
        <SegmentedControl
          label="Period"
          size="small"
          value={chosen}
          onChange={(next) => setPeriod(next === "24h" ? undefined : next)}
          options={PERIOD_OPTIONS}
        />
      </div>
      {counting.status === "forbidden" ? (
        <Notice tone="info">
          Figures are not open to you here. Ask an administrator for the figures:read permission.
        </Notice>
      ) : counting.status === "failed" ? (
        <ErrorState error={counting.error} what="the figures" onRetry={retry} />
      ) : counting.status === "loading" ? (
        <Loading what="the figures" />
      ) : counting.status === "empty" ? (
        <Panel className="p-4">
          <p className="m-0 text-body-sm text-ink-muted">{EMPTY_WORDS}</p>
        </Panel>
      ) : (
        <div className="min-w-0" data-figures-dashboard="">
          <p className="sr-only">Figures for {reader.words}.</p>
          <PageView
            widgets={widgets}
            filters={[]}
            registry={views}
            client={reader.client}
            filterValues={{}}
            onFilterValues={() => {}}
            refreshKey={refresh}
            foldKey={`figures.${base}`}
          />
        </div>
      )}
    </section>
  );
}

/**
 * Whether the signed-in member may read a tenant's figures, and it is known: the section is not
 * drawn, and nothing is asked, until what they hold has been read (`useCan` says yes meanwhile).
 */
export function useMayReadFigures(base: string): boolean {
  const may = useCan(base, "figures:read", undefined, { orInstance: true });
  const me = useLoad<Me>("/me");
  const id = me.data?.principal?.id;
  const held = useLoad<unknown>(id ? `${base}/access/member/${id}` : null);
  const settled = held.data !== undefined || held.error !== undefined;
  return may && settled;
}
