import { type RunTitleOf, runShortTitle, runTitleText } from "@volvel/manifest";
import { Button, JsonView, LogViewer, type MenuItem, Notice, ResultView, Tabs } from "@volvel/ui";
import {
  ArrowUp,
  ArrowUpRight,
  CircleX,
  FileCode2,
  Lightbulb,
  Network,
  RotateCcw,
  Workflow,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type ApiError, api, useLoad } from "../api.ts";
import { ask, copyText, notify } from "../ask.tsx";
import { StateAnnouncer } from "../kit/Announce.tsx";
import { useAddressBox } from "../kit/addressBox.ts";
import { useArrivals } from "../kit/arrivals.ts";
import { type BatchAnswer, inSlices, leftAlone, useBatch } from "../kit/BatchResult.tsx";
import { useMay, useMayEach } from "../kit/Can.tsx";
import { ResetWidthsHost, ResetWidthsSlot } from "../kit/columnWidths.tsx";
import { CopyIcon, Identifier } from "../kit/copy.tsx";
import {
  type DataColumn,
  DataTable,
  DensityMenu,
  type SortState,
  useDensity,
} from "../kit/DataTable.tsx";
import { Elapsed, WaitedAndRan } from "../kit/Elapsed.tsx";
import { counted, hm, stamp } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { FilterChips, Inspector, KeyValues, MasterDetail, NextStep } from "../kit/layout.tsx";
import { Junction } from "../kit/motifs.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import { modelRunState } from "../kit/pipelines.tsx";
import { Reconnecting } from "../kit/Reconnecting.tsx";
import { LIVE_STATES, Mono, type RunState, StatePill, Tag } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { useTitleObject } from "../kit/title.ts";
import { ColumnsMenu, ViewsMenu } from "../kit/views.tsx";
import { startedBy as modelRunStartedBy, rowsWritten } from "../pipelines/DerivedTable.tsx";
import { RunName } from "../pipelines/RunName.tsx";
import {
  askedFor,
  type BackfillRange,
  CANCEL_PIPELINE_RUN,
  modelRunName,
  type PipelineRun,
  type PipelineRunDetail,
  rangeWords,
} from "../pipelines/runs.ts";
import { Link, navigate, TEXT_LINK, useUrlState } from "../router.tsx";
import { useStreamConnected } from "../stream.ts";
import { CancelOlder } from "./CancelOlder.tsx";
import { LogWindowNote, startedBy, TRIGGER, useLiveRun, wholeLogDownload } from "./Execution.tsx";
import { limitsFact } from "./flow/stepOptionsWords.ts";
import { RetryOnVersion } from "./RetryOnVersion.tsx";
import {
  flowFromFailed,
  flowFromStart,
  isSourceRun,
  pipelineAgain,
  scriptAgain,
  scriptAgainCurl,
  sourceLink,
} from "./runAgain.ts";

/** What the list can be narrowed to: a state. `waiting`, from older addresses, is either kind. */
type Filter =
  | "queued"
  | "running"
  | "waiting"
  | "waiting_approval"
  | "waiting_time"
  | "succeeded"
  | "failed"
  | "canceled";

/** What a row of the list is a run of. A model's is a pipeline run: one request to run models. */
type Kind = "script" | "flow" | "model";

interface Activity {
  kind: Kind;
  id: string;
  target: string;
  /** A model run of a whole pipeline: the pipeline's path. The run is titled by it (#812). */
  pipeline?: string | null;
  /** That pipeline's title when the run started. */
  pipelineTitle?: string | null;
  state: RunState;
  trigger: string;
  /** A run of a trigger source: its target is a source, which is not run again by hand. */
  source?: boolean;
  attempt: number;
  maxAttempts: number;
  error: string | null;
  errorSummary: string | null;
  outputSummary?: string | null;
  tags: string[];
  bundleVersion: number;
  createdAt: string;
  scheduledFor?: string | null;
  wakeAt?: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** A model run that is a backfill: its range (decision 0019 §7). */
  range?: BackfillRange | null;
}

/** What a row's run is titled by: a run of a whole pipeline by the pipeline (#812), else its target. */
const titleOf = (one: Pick<Activity, "target" | "pipeline" | "pipelineTitle">): RunTitleOf => ({
  model: one.target,
  pipeline: one.pipeline,
  pipelineTitle: one.pipelineTitle,
});

/** A row's run named on one line, as a dialog or a menu says it: "Sales (sales)", or its path. */
const nameOfRun = (one: Pick<Activity, "target" | "pipeline" | "pipelineTitle">) =>
  runTitleText(titleOf(one));

export interface Insight {
  attempts: {
    attempt: number;
    startedAt: string | null;
    endedAt: string | null;
    failed: boolean;
    errorsLogged: number;
  }[];
  worker: { id: string; name: string; pool: string | null } | null;
  timeoutSeconds: number | null;
  uses: { connection: string; bound: boolean }[];
  diagnosis: { cause: string; next: string; section?: string } | null;
  /** Where in the script it failed, when the stack points into its own code. */
  location?: { file: string; line: number; column: number } | null;
}

const WINDOWS = [
  { value: "1", label: "Last hour" },
  { value: "24", label: "Last 24 hours" },
  { value: "168", label: "Last 7 days" },
  { value: "between", label: "Between…" },
  { value: "all", label: "Everything kept" },
];

/** A time as a date-time field holds it, in the reader's own zone. */
const toField = (iso: string | undefined): string => {
  const at = iso ? new Date(iso) : undefined;
  if (!at || Number.isNaN(at.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
/** What a date-time field holds, as the address and the API keep it: one instant. */
const fromField = (value: string): string | undefined => {
  const at = value ? new Date(value) : undefined;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined;
};

const FILTERS: { value: "all" | Filter; label: string; states: RunState[] }[] = [
  { value: "all", label: "All", states: [] },
  { value: "failed", label: "Failed", states: ["failed"] },
  { value: "running", label: "Running", states: ["running"] },
  { value: "waiting_approval", label: "Waiting for approval", states: ["waiting_approval"] },
  { value: "waiting_time", label: "Waiting for a time", states: ["waiting_time"] },
  { value: "queued", label: "Queued", states: ["queued"] },
  { value: "succeeded", label: "Succeeded", states: ["succeeded"] },
  { value: "canceled", label: "Canceled", states: ["canceled"] },
];
/** States in which a run may still change. */
const LIVE = LIVE_STATES;

interface Page {
  items: Activity[];
  nextCursor: string | null;
  stateCounts: Record<string, number>;
  /** Per kind (`script`, `flow`, `model`), then per state. */
  kindStateCounts?: Record<string, Record<string, number>>;
  keptDays?: number;
}

/**
 * The start of each period's window, kept while the console is open, so coming
 * back to the list asks for the same thing and finds it already loaded.
 */
const windowStarts = new Map<string, { from: string; at: number }>();
function windowStart(hours: string, refresh: number): string | null {
  if (hours === "all") return null;
  const kept = windowStarts.get(hours);
  // A window is moved forward by a refresh, or once it is five minutes old.
  if (
    kept &&
    kept.at === refresh &&
    Date.parse(kept.from) > Date.now() - Number(hours) * 3_600_000 - 300_000
  )
    return kept.from;
  const from = new Date(Date.now() - Number(hours) * 3_600_000).toISOString();
  windowStarts.set(hours, { from, at: refresh });
  return from;
}
/** Pages loaded past the first, by what was asked, so Back finds them again. */
const laterPages = new Map<string, { items: Activity[]; next: string | null }>();

const RUNS_URL = {
  status: { type: "string" },
  kind: { type: "string" },
  when: { type: "string", default: "24" },
  from: { type: "string" },
  to: { type: "string" },
  q: { type: "string" },
  tag: { type: "list" },
  target: { type: "string" },
  folder: { type: "string" },
  table: { type: "string" },
  sort: { type: "string" },
  dir: { type: "string" },
  cols: { type: "list" },
  run: { type: "string", push: true },
} as const;

/** A pipeline's runs: of its models only, and every one kept unless a window is chosen. */
const PIPELINE_RUNS_URL = { ...RUNS_URL, when: { type: "string", default: "all" } } as const;

/** The run's kind as a small icon before its path. */
function KindIcon({ kind }: { kind: Kind }) {
  const Icon = kind === "flow" ? Workflow : kind === "model" ? Network : FileCode2;
  return (
    <Icon
      aria-label={kind === "flow" ? "Flow" : kind === "model" ? "Model" : "Script"}
      role="img"
      size={14}
      className="shrink-0 text-ink-subtle"
    />
  );
}

/** Where a run's own page is: a model's is a pipeline run's. */
const pageOf = (link: string, one: { kind: Kind; id: string }) =>
  `${link}/${one.kind === "model" ? "pipeline-runs" : "runs"}/${one.id}`;

/**
 * The list's heading: Operate › Runs names itself; a pipeline's Runs tab (#676) is under its
 * pipeline's name and tab, so it shows only the line and the search.
 */
function RunsHeading({
  pipeline,
  state,
  actions,
}: {
  pipeline: string | undefined;
  state: ReactNode;
  actions: ReactNode;
}) {
  if (!pipeline) return <PageHeader compact title="Runs" state={state} actions={actions} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {state}
      {actions}
    </div>
  );
}

/** The folder a model is in: everything before the last slash. */
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Every run of the workspace, script, flow and model, in one list, with the chosen
 * one beside it: what happened, why it failed and what to do, its attempts
 * and its log. Its filters, its search, its order and the run chosen are in the
 * address, so a reload, a shared link or the back button keeps them.
 */
export function RunsWorkbench({
  root,
  link,
  pipeline,
}: {
  root: string;
  /** The workspace's console address. */
  link: string;
  /**
   * Only the runs of this pipeline's models, as its page's Runs tab shows them (#676): the same
   * list, with no heading of its own, every run kept, and each opening the run's own page.
   */
  pipeline?: string | undefined;
}) {
  const [given, setUrl] = useUrlState(pipeline ? PIPELINE_RUNS_URL : RUNS_URL);
  const url = pipeline ? { ...given, kind: "model", folder: pipeline } : given;
  // An address from before the states, `?status=cancelled`, still works.
  const wanted = url.status === "cancelled" ? "canceled" : url.status;
  const status: "all" | Filter = [...FILTERS.map((one) => one.value), "waiting"].includes(
    wanted ?? "",
  )
    ? (wanted as Filter)
    : "all";
  const kind =
    url.kind === "script" || url.kind === "flow" || url.kind === "model" ? url.kind : "all";
  const hours = WINDOWS.some((one) => one.value === url.when) ? url.when : "24";
  const search = url.q;
  const tags = url.tag;
  const sort: SortState =
    url.sort === "started" || url.sort === "duration"
      ? { key: url.sort, dir: url.dir === "asc" ? "asc" : "desc" }
      : undefined;
  const selected = url.run;
  const [tick, setTick] = useState(0);
  // Compact by default: a run is one line, and twenty fit a laptop's screen.
  const [density, setDensity] = useDensity("runs", "compact");

  // What is typed reaches the address, and the list, once typing pauses.
  const [typed, setTyped] = useAddressBox(
    search,
    (text) => text ?? "",
    (text) => text.trim() || undefined,
    (next) => setUrl({ q: next }),
  );

  const between = hours === "between";
  const validTime = (value: string | undefined) =>
    value !== undefined && !Number.isNaN(Date.parse(value)) ? value : undefined;
  const from = between ? validTime(url.from) : windowStart(hours, tick);
  const until = between ? validTime(url.to) : undefined;
  const backwards = Boolean(from && until && Date.parse(until) < Date.parse(from));
  const query = new URLSearchParams({ limit: "100" });
  if (status !== "all") query.set("state", status);
  if (kind !== "all") query.set("kind", kind);
  if (from) query.set("from", from);
  if (until) query.set("to", until);
  if (search) query.set("q", search);
  for (const one of tags) query.append("tag", one);
  if (url.target) query.set("target", url.target);
  if (url.folder) query.set("folder", url.folder);
  if (url.table) query.set("table", url.table);
  if (sort) {
    query.set("sort", sort.key);
    query.set("dir", sort.dir);
  }
  const base = `${root}/activity?${query}`;
  // A window that ends before it starts asks for nothing: the page says so instead.
  const list = useLoad<Page>(backwards ? null : base);
  const [later, setLater] = useState(() => laterPages.get(base));
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string>();
  // Pages beyond the first start again whenever what is asked for changes.
  useEffect(() => {
    setLater(laterPages.get(base));
    setMoreError(undefined);
  }, [base]);
  const items = useMemo(() => {
    if (backwards) return [];
    const head = list.data?.items ?? [];
    // While the later pages are read again behind a first page that moved, a row may be in both.
    const have = new Set(head.map((one) => one.id));
    return [...head, ...(later?.items ?? []).filter((one) => !have.has(one.id))];
  }, [list.data, later, backwards]);
  const next = later ? later.next : (list.data?.nextCursor ?? null);
  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await api.get<Page>(`${base}&cursor=${encodeURIComponent(next)}`);
      const kept = { items: [...(later?.items ?? []), ...page.items], next: page.nextCursor };
      laterPages.set(base, kept);
      setLater(kept);
    } catch (error) {
      setMoreError((error as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };
  // When the first page is read again, so that new runs and changed states show, the pages the
  // reader loaded are read again from it: its rows have shifted, and pages that kept the cursor
  // of the old first page would leave a gap, and states that went stale.
  const lastHead = useRef(list.data);
  const laterRef = useRef(later);
  laterRef.current = later;
  useEffect(() => {
    const head = list.data;
    if (!head || head === lastHead.current) return;
    lastHead.current = head;
    const kept = laterRef.current;
    if (!kept || kept.items.length === 0) return;
    const wanted = head.items.length + kept.items.length;
    let cancelled = false;
    void (async () => {
      let rows = head.items.length;
      let cursor = head.nextCursor;
      const pages: Activity[] = [];
      try {
        while (cursor && rows < wanted) {
          const page = await api.get<Page>(`${base}&cursor=${encodeURIComponent(cursor)}`);
          pages.push(...page.items);
          rows += page.items.length;
          cursor = page.nextCursor;
        }
      } catch {
        // The first page shows; the others are asked for again by "Load more".
        pages.length = 0;
        cursor = head.nextCursor;
      }
      if (cancelled) return;
      const again = { items: pages, next: cursor };
      laterPages.set(base, again);
      setLater(again);
    })();
    return () => {
      cancelled = true;
    };
  }, [list.data, base]);
  const refresh = () => {
    laterPages.delete(base);
    setLater(undefined);
    setTick((n) => n + 1);
  };
  const live = items.some((one) => LIVE.includes(one.state));

  // While anything is in progress, changes arrive as events. Without them, the list asks
  // again every few seconds.
  const streaming = useStreamConnected();
  useEffect(() => {
    if (!live || streaming) return;
    const timer = setInterval(() => list.reload(), 5000);
    return () => clearInterval(timer);
  }, [live, streaming, list.reload]);

  const [chosen, setChosen] = useState<Activity>();
  // Each time a run is chosen, even the one already open, focus goes to the inspector.
  const [openings, setOpenings] = useState(0);
  // The run in the address: the one clicked, one on the page, or, from a link or a
  // reload, one looked up by its ID, so a flow run opens as a flow run.
  const listed = chosen?.id === selected ? chosen : items.find((one) => one.id === selected);
  const looked = useLoad<Page>(
    selected && !listed && list.data
      ? `${root}/activity?${new URLSearchParams({ q: selected, limit: "1" })}`
      : null,
  );
  const picked = listed ?? looked.data?.items.find((one) => one.id === selected);
  // The list leaves a flow's own steps out, so an ID the list does not know may be one of
  // them: it is read as the run page reads it, before it is said that no run has it.
  const notListed = Boolean(selected && !listed && looked.data && !picked);
  const stepRun = useLoad<{ trigger: { type: string; flowRunId?: string; node?: string } }>(
    notListed ? `${root}/runs/${selected}` : null,
  );
  // A child flow's run, and one older than the list's window, are no row here but are runs.
  const flowRun = useLoad<{ flow?: string }>(
    notListed && stepRun.error ? `${root}/flow-runs/${selected}` : null,
  );
  // A pipeline run (a model's) older than the list's window, or opened from its own address.
  const pipelineRun = useLoad<{ pipelineRun: PipelineRun }>(
    notListed && stepRun.error && flowRun.error ? `${root}/pipeline-runs/${selected}` : null,
  );
  const missing =
    notListed && Boolean(stepRun.error) && Boolean(flowRun.error) && Boolean(pipelineRun.error);
  // On a pipeline's page the pipeline stays named: this tab mounts after its page has named it.
  useTitleObject(
    selected ? (picked ? `Run of ${runShortTitle(titleOf(picked))}` : "Run") : pipeline,
  );
  // A window that ends before it starts holds no run: the counts of the one before it are not its own.
  const counts = backwards ? {} : (list.data?.stateCounts ?? {});
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const filtered =
    status !== "all" ||
    Boolean(search) ||
    tags.length > 0 ||
    Boolean(url.target) ||
    (Boolean(url.folder) && !pipeline) ||
    Boolean(url.table);
  // What the bulk cancels reach: queued script runs, and script and flow runs by age. A model's
  // runs are canceled from their own page, so they are not counted for these (#494).
  const byKind = backwards ? {} : (list.data?.kindStateCounts ?? {});
  const queued = byKind.script?.queued ?? 0;
  const inProgress = ["script", "flow"].reduce(
    (sum, kind) => sum + LIVE.reduce((one, state) => one + (byKind[kind]?.[state] ?? 0), 0),
    0,
  );
  const [cancelOlder, setCancelOlder] = useState(false);
  // What this person may do is asked before the controls are drawn (OPS-35).
  const may = useMay(root, "run:write", "flow_run:write", "model_run:write");
  // Cancel and Run again count a grant on the run's own script or flow, as the server does. A
  // model's run is the workspace's: `model_run:write`, held or not.
  const mayOn = useMayEach(
    root,
    items
      .filter((one) => one.kind !== "model")
      .map((one) => ({
        kind: one.kind,
        path: one.target,
        permission: one.kind === "flow" ? "flow_run:write" : "run:write",
      })),
  );
  const mayAct = (one: { kind: string; target: string }) =>
    one.kind === "model"
      ? may("model_run:write")
      : mayOn(one.kind, one.target, one.kind === "flow" ? "flow_run:write" : "run:write");
  const mayAnyRun = may("run:write") || may("flow_run:write") || may("model_run:write");
  const [retryOn, setRetryOn] = useState<Activity>();
  const narrowedBy = [
    url.target ? `of ${url.target}` : "",
    url.folder ? `in the pipeline ${url.folder}` : "",
    url.table ? `that write ${url.table}` : "",
    search ? `matching "${search}"` : "",
    tags.length > 0 ? `tagged ${tags.join(" and ")}` : "",
  ];
  const scope = [
    ...narrowedBy,
    between
      ? [from ? `from ${stamp(from)}` : "", until ? `until ${stamp(until)}` : ""]
          .filter(Boolean)
          .join(" ")
      : from
        ? `from the ${WINDOWS.find((one) => one.value === hours)?.label.toLowerCase()}`
        : "",
  ]
    .filter(Boolean)
    .join(", ");
  /** The way out of a backlog: the queued runs this list shows. */
  const cancelQueued = async () => {
    const sure = await ask.confirm({
      title: `Cancel ${queued} queued run${queued === 1 ? "" : "s"}?`,
      text: `Every queued script run${scope ? ` ${scope}` : ""} is canceled, whether or not this page has loaded it. Runs already going carry on, and a flow's steps are left to their flow.`,
      action: "Cancel queued runs",
      cancel: "Keep them",
      danger: true,
    });
    if (!sure) return;
    try {
      const done = await api.post<{ cancelled: number; more: boolean }>(`${root}/runs/cancel`, {
        include: "queued",
        filters: {
          ...(url.target ? { target: url.target } : {}),
          ...(search ? { q: search } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ...(from ? { from } : {}),
          ...(until ? { to: until } : {}),
        },
      });
      notify.success(
        `${done.cancelled} queued run${done.cancelled === 1 ? "" : "s"} canceled${done.more ? ". More are left: cancel again." : "."}`,
      );
      refresh();
    } catch (error) {
      notify.error(error);
    }
  };
  // Rows checked for a batch: cancel them, run them again, retry them.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  // Runs that start while the reader is down the list, or has some checked, wait at the top.
  const arrivals = useArrivals(
    list.data || backwards ? items : undefined,
    (one) => one.id,
    base,
    () => {
      const table = document.querySelector<HTMLElement>('[data-table="runs"]');
      const away = (table?.scrollTop ?? 0) > 0 || (table?.parentElement?.scrollTop ?? 0) > 0;
      return away || checked.size > 0;
    },
  );
  const batch = useBatch();
  const kindOf = (id: string) => items.find((one) => one.id === id);
  const nameOf = (id: string) => {
    const one = kindOf(id);
    return one ? nameOfRun(one) : id;
  };
  /** A model's runs have no batch route: each pipeline run is asked on its own, and each answer kept. */
  const modelBatch = async (ids: string[], action: "cancel" | "retry"): Promise<BatchAnswer> => {
    const results: BatchAnswer["results"] = [];
    for (const id of ids) {
      try {
        const done = await api.post<{ pipelineRun: { id: string } }>(
          `${root}/pipeline-runs/${id}/${action}`,
        );
        results.push({ id, ok: true, status: 200, runId: done.pipelineRun.id });
      } catch (error) {
        const failure = error as Partial<ApiError>;
        results.push({
          id,
          ok: false,
          status: failure.status ?? 500,
          detail: (error as Error).message,
          ...(failure.requestId ? { requestId: failure.requestId } : {}),
        });
      }
    }
    const done = results.filter((one) => one.ok).length;
    return { results, done, failed: results.length - done };
  };
  /** Sends one batch per kind: script runs, flow runs and model runs have their own routes. */
  const runBatch = async (
    ids: string[],
    script: "cancel" | "rerun" | undefined,
    flow: "cancel" | "retry" | "restart" | undefined,
  ): Promise<BatchAnswer> => {
    const scripts = ids.filter((id) => kindOf(id)?.kind === "script");
    const flows = ids.filter((id) => kindOf(id)?.kind === "flow");
    const models = ids.filter((id) => kindOf(id)?.kind === "model");
    const answers: BatchAnswer[] = [];
    if (script && models.length > 0)
      answers.push(await modelBatch(models, script === "cancel" ? "cancel" : "retry"));
    if (script && scripts.length > 0)
      answers.push(
        await inSlices(scripts, (ids) =>
          api.post<BatchAnswer>(`${root}/runs/batch`, { action: script, ids }),
        ),
      );
    if (flow && flows.length > 0)
      answers.push(
        await inSlices(flows, (ids) =>
          api.post<BatchAnswer>(`${root}/flow-runs/batch`, { action: flow, ids }),
        ),
      );
    const total = {
      results: answers.flatMap((one) => one.results),
      done: answers.reduce((sum, one) => sum + one.done, 0),
      failed: answers.reduce((sum, one) => sum + one.failed, 0),
    };
    // Cancel: a run that had finished is left as it is, which the question said.
    return script === "cancel" || flow === "cancel" ? leftAlone(total) : total;
  };
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  const sample = (ids: string[]) => {
    const names = ids.slice(0, 3).map(nameOf).join(", ");
    return ids.length > 3 ? `${names} and ${ids.length - 3} more` : names;
  };
  const cancelChecked = async (ids: string[]) => {
    const sure = await ask.confirm({
      title: `Cancel ${plural(ids.length, "run")}?`,
      text: `${sample(ids)}. Runs that have finished are left as they are.`,
      action: `Cancel ${plural(ids.length, "run")}`,
      cancel: "Keep them",
      danger: true,
    });
    if (!sure) return;
    await batch.run(() => runBatch(ids, "cancel", "cancel"), {
      title: "Canceling runs",
      done: (count, left) =>
        `${plural(count, "run")} canceled${left ? `, ${left} left alone because ${left === 1 ? "it had" : "they had"} finished` : ""}.`,
      name: nameOf,
      retry: (again) => runBatch(again, "cancel", "cancel"),
    });
    setChecked(new Set());
    refresh();
  };
  const againChecked = async (ids: string[]) => {
    const sure = await ask.confirm({
      title: `Run ${plural(ids.length, "run")} again?`,
      text: `${sample(ids)}. Scripts run again with the same input, on the version they ran; flows retry from their failed step, or from the start if none failed; models run again as asked, on what is deployed now.${ids.some((id) => kindOf(id)?.source) ? " A trigger source's runs are left out: its trigger starts it." : ""}`,
      action: "Run again",
    });
    if (!sure) return;
    const failedFlows = ids.filter(
      (id) => kindOf(id)?.kind === "flow" && kindOf(id)?.state === "failed",
    );
    const otherFlows = ids.filter(
      (id) => kindOf(id)?.kind === "flow" && kindOf(id)?.state !== "failed",
    );
    const scripts = ids.filter(
      (id) =>
        (kindOf(id)?.kind === "script" && !kindOf(id)?.source) || kindOf(id)?.kind === "model",
    );
    const send = async (subset: string[]) => {
      const parts = await Promise.all([
        runBatch(
          subset.filter((id) => scripts.includes(id) || failedFlows.includes(id)),
          "rerun",
          "retry",
        ),
        runBatch(
          subset.filter((id) => otherFlows.includes(id)),
          undefined,
          "restart",
        ),
      ]);
      return {
        results: parts.flatMap((one) => one.results),
        done: parts.reduce((sum, one) => sum + one.done, 0),
        failed: parts.reduce((sum, one) => sum + one.failed, 0),
      };
    };
    await batch.run(() => send(ids), {
      title: "Running again",
      done: (count) => `${plural(count, "run")} started again.`,
      name: nameOf,
      retry: send,
    });
    setChecked(new Set());
    refresh();
  };
  const open = (one: Activity) => {
    // A pipeline's runs open on the run's own page (#676).
    if (pipeline) return navigate(pageOf(link, one));
    setChosen(one);
    setUrl({ run: one.id });
    setOpenings((n) => n + 1);
  };
  const addTag = (value: string) => {
    if (!tags.includes(value)) setUrl({ tag: [...tags, value] });
  };

  const actionsOf = (one: Activity): MenuItem[] => {
    const page = pageOf(link, one);
    const going = LIVE.includes(one.state);
    // The run page's own commands, which ask first: the new run is offered, and the list catches up.
    const again = {
      root,
      id: one.id,
      started: (next: string) => {
        notify.success("Started again.", {
          action: { label: "Open it", onClick: () => navigate(`${link}/runs/${next}`) },
        });
        refresh();
      },
    };
    /** A model's run again is a pipeline run, on its own page. */
    const startedModels = (next: string) => {
      notify.success("Started again.", {
        action: { label: "Open it", onClick: () => navigate(`${link}/pipeline-runs/${next}`) },
      });
      refresh();
    };
    const mine = mayAct(one);
    return [
      { label: "Open", onSelect: () => navigate(page) },
      ...(mine && one.kind === "model" && (one.state === "failed" || one.state === "canceled")
        ? [
            {
              label: "Retry what failed…",
              onSelect: () =>
                void pipelineAgain(
                  { ...again, target: nameOfRun(one), started: startedModels },
                  { only: "failed" },
                ),
            },
          ]
        : []),
      ...(mine && one.kind === "model" && !going
        ? [
            {
              label: "Run again…",
              onSelect: () =>
                void pipelineAgain({ ...again, target: nameOfRun(one), started: startedModels }),
            },
          ]
        : []),
      ...(mine && one.kind === "script" && !going && !one.source
        ? [
            {
              label: "Run again…",
              onSelect: () =>
                void scriptAgain(
                  { ...again, script: one.target, bundleVersion: one.bundleVersion },
                  "original",
                ),
            },
          ]
        : []),
      ...(mine && one.kind === "flow" && one.state === "failed"
        ? [{ label: "Retry from the failed step…", onSelect: () => void flowFromFailed(again) }]
        : []),
      ...(mine && one.kind === "flow" && !going
        ? [
            {
              label: "Again from the start…",
              onSelect: () =>
                void flowFromStart(
                  { ...again, flow: one.target, bundleVersion: one.bundleVersion },
                  "original",
                ),
            },
          ]
        : []),
      ...(mine && one.kind === "flow" && !going && !one.source
        ? [{ label: "On another version…", onSelect: () => setRetryOn(one) }]
        : []),
      ...(mine && going
        ? [
            {
              label: "Cancel",
              danger: true,
              onSelect: () =>
                void ask
                  .confirm({
                    title: `Cancel this run of ${nameOfRun(one)}?`,
                    text:
                      one.kind === "flow"
                        ? "The flow stops, with every step it has going."
                        : one.kind === "model"
                          ? CANCEL_PIPELINE_RUN
                          : "The run stops where it is.",
                    action: "Cancel the run",
                    cancel: "Keep it",
                    danger: true,
                  })
                  .then((sure) =>
                    sure
                      ? api
                          .post(
                            `${root}/${one.kind === "flow" ? "flow-runs" : one.kind === "model" ? "pipeline-runs" : "runs"}/${one.id}/cancel`,
                          )
                          .then(refresh, notify.error)
                      : undefined,
                  ),
            },
          ]
        : []),
      // A run of a whole pipeline is the pipeline's: its runs are those in the pipeline (#812).
      ...(one.kind === "model" && one.pipeline
        ? [
            {
              label: `Only runs in the pipeline ${runShortTitle(titleOf(one))}`,
              separated: true,
              onSelect: () => setUrl({ folder: one.pipeline ?? undefined }),
            },
          ]
        : [
            {
              label: `Only runs of ${one.target}`,
              separated: true,
              onSelect: () => setUrl({ target: one.target }),
            },
            ...(one.kind === "model" && folderOf(one.target)
              ? [
                  {
                    label: `Only runs in the pipeline ${folderOf(one.target)}`,
                    onSelect: () => setUrl({ folder: folderOf(one.target) }),
                  },
                ]
              : []),
          ]),
      { label: "Copy the run ID", onSelect: () => void copyText(one.id, "Run ID copied.") },
      {
        label: "Copy a link to it",
        onSelect: () => void copyText(`${location.origin}${page}`, "Link copied."),
      },
    ];
  };

  const columns: DataColumn<Activity>[] = [
    {
      header: "State",
      width: "w-48",
      cell: (one) => <StatePill state={one.state} until={one.wakeAt} />,
    },
    {
      header: "Target",
      // From a tablet up a path or a model name keeps 14rem. On a phone the state keeps its room
      // (a wide target there squeezed "Waiting for approval" to a few letters a line).
      // Kept 14rem from a tablet up, and counted so: the table's layout is fixed, where a min-width
      // was not kept, and a model run's target was cut to "/da…" at 1440 (#494).
      wide: "tablet",
      width: "3xl:w-[20rem]",
      cell: (one) => (
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          <KindIcon kind={one.kind} />
          <Link
            to={pageOf(link, one)}
            className="min-w-0 text-code text-ink no-underline hover:underline"
          >
            {/* A run of a whole pipeline is titled by the pipeline, with its path (#812). */}
            <RunName run={titleOf(one)} cut />
          </Link>
          {one.range ? (
            // A backfill is one row, with its range (decision 0019 §7), under what it ran: at every
            // width, and whatever it ended in (#530).
            <span
              className="basis-full text-meta text-ink-muted"
              title={`Backfill, ${rangeWords(one.range)}`}
              data-backfill-range=""
            >
              Backfill, {rangeWords(one.range)}
            </span>
          ) : null}
          {one.tags.map((tag) => (
            <button /* button-look: a tag in a row, drawn as its pill */
              key={tag}
              type="button"
              tabIndex={-1}
              onClick={() => addTag(tag)}
              aria-label={`Show only runs tagged ${tag}`}
              className="hidden shrink-0 md:inline"
            >
              <Tag tone="neutral">{tag}</Tag>
            </button>
          ))}
        </span>
      ),
    },
    {
      header: "Result",
      priority: 2,
      // What a run ended in reads whole on a wide screen (14rem). Below that it takes the room left,
      // and ends in an ellipsis with the whole of it on hover and in the run beside the list: the
      // target keeps its 14rem instead, as which run it is reads first (#494). The tiers count the
      // two as before, so the same columns are shown.
      width: "3xl:w-[14rem]",
      truncate: true,
      cell: (one) =>
        one.errorSummary ? (
          <span className="text-danger" title={one.errorSummary}>
            {one.errorSummary}
          </span>
        ) : one.outputSummary ? (
          <span className="font-mono text-code text-ink-muted" title={one.outputSummary}>
            {one.outputSummary}
          </span>
        ) : (
          <span className="text-ink-subtle">—</span>
        ),
    },
    {
      header: "Trigger",
      priority: 3,
      width: "w-36",
      truncate: true,
      cell: (one) => <span className="text-ink-muted">{TRIGGER[one.trigger] ?? one.trigger}</span>,
    },
    {
      header: "Started",
      // A phone keeps the state and the target, which gets the room: with a checkbox and a menu
      // beside them a third column left the target 70 px.
      priority: 2,
      width: "w-32",
      sort: "started",
      cell: (one) => {
        const at = one.startedAt ?? one.scheduledFor ?? one.createdAt;
        return <Time value={at} mode="ago" className="text-ink-muted" />;
      },
    },
    {
      header: "Duration",
      priority: 2,
      width: "w-24",
      align: "end",
      sort: "duration",
      cell: (one) =>
        one.startedAt ? (
          <Elapsed from={one.startedAt} to={one.finishedAt} className="text-ink-muted" />
        ) : (
          <Mono className="text-ink-subtle">—</Mono>
        ),
    },
    {
      header: "Attempt",
      priority: 3,
      width: "w-20",
      align: "end",
      cell: (one) =>
        one.maxAttempts > 1 && one.attempt > 1 ? (
          <Mono className="text-ink-muted">
            {one.attempt}/{one.maxAttempts}
          </Mono>
        ) : null,
    },
    {
      header: "Run ID",
      priority: 3,
      width: "w-28",
      cell: (one) => <Mono className="text-ink-subtle">{one.id.slice(-8)}</Mono>,
    },
  ];

  return (
    <ResetWidthsHost>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-col gap-2 border-line border-b px-4 py-3 md:px-6">
          <RunsHeading
            pipeline={pipeline}
            state={
              <p className="m-0 min-w-64 max-w-xl truncate lg:flex-1 lg:basis-64 text-meta text-ink-muted">
                {pipeline
                  ? "Each run of this pipeline's models: a run is one request to run one model or several."
                  : "Scripts, flows and models that ran here; a flow's steps are part of its run, and a model's run is a request to run one model or several."}
                {list.data?.keptDays
                  ? ` Kept ${list.data.keptDays} day${list.data.keptDays === 1 ? "" : "s"}.`
                  : ""}
                {!streaming && list.updatedAt ? (
                  <>
                    {" "}
                    Updated {hm(list.updatedAt)}
                    {live ? ", asked again every 5 s." : "."}
                  </>
                ) : null}
              </p>
            }
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  aria-label="Search"
                  placeholder="A path, a run ID, a tag or an error"
                  value={typed}
                  onChange={(event) => setTyped(event.currentTarget.value)}
                  className="h-8 rounded-control border border-line-control bg-surface px-2 text-body-sm w-full sm:w-64"
                />
                {pipeline ? null : (
                  <select
                    aria-label="Kind"
                    value={kind}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setUrl({ kind: value === "all" ? undefined : value });
                    }}
                    className="h-8 rounded-control border border-line-control bg-surface px-2 text-body-sm"
                  >
                    <option value="all">Scripts, flows and models</option>
                    <option value="script">Scripts</option>
                    <option value="flow">Flows</option>
                    <option value="model">Models</option>
                  </select>
                )}
                <select
                  aria-label="When"
                  value={hours}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    // Between starts from the last day, so there is a window to change at once.
                    setUrl(
                      value === "between"
                        ? {
                            when: value,
                            from: url.from ?? new Date(Date.now() - 24 * 3_600_000).toISOString(),
                          }
                        : { when: value, from: undefined, to: undefined },
                    );
                  }}
                  className="h-8 rounded-control border border-line-control bg-surface px-2 text-body-sm"
                >
                  {WINDOWS.map((one) => (
                    <option key={one.value} value={one.value}>
                      {one.label}
                    </option>
                  ))}
                </select>
                {between ? (
                  <>
                    <label className="flex items-center gap-1.5 text-meta text-ink-muted">
                      From
                      <input
                        type="datetime-local"
                        value={toField(from ?? undefined)}
                        onChange={(event) => setUrl({ from: fromField(event.currentTarget.value) })}
                        className="h-8 rounded-control border border-line-control bg-surface px-2 text-body-sm"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-meta text-ink-muted">
                      To
                      <input
                        type="datetime-local"
                        value={toField(until)}
                        onChange={(event) => setUrl({ to: fromField(event.currentTarget.value) })}
                        className="h-8 rounded-control border border-line-control bg-surface px-2 text-body-sm"
                      />
                    </label>
                  </>
                ) : null}
              </div>
            }
          />
          {backwards ? <Notice tone="danger">The end is before the start.</Notice> : null}
          <div className="flex flex-wrap items-center gap-3">
            {/* The list's Reset widths, once a width is changed (#787). */}
            <ResetWidthsSlot />
            <FilterChips
              label="Status"
              value={status}
              onChange={(next) => setUrl({ status: next === "all" ? undefined : next })}
              options={FILTERS.map(({ value, label, states }) => ({
                value,
                label,
                count:
                  value === "all"
                    ? total
                    : states.reduce((sum, one) => sum + (counts[one] ?? 0), 0),
              }))}
            />
            {url.target ? (
              <button
                type="button"
                onClick={() => setUrl({ target: undefined })}
                aria-label={`Stop showing only runs of ${url.target}`}
                className="flex items-center gap-1 rounded-control border border-line-control px-2 py-0.5 text-meta hover:bg-surface"
              >
                Of <Mono>{url.target}</Mono> <X aria-hidden="true" size={14} />
              </button>
            ) : null}
            {url.folder && !pipeline ? (
              <button
                type="button"
                onClick={() => setUrl({ folder: undefined })}
                aria-label={`Stop showing only runs in the pipeline ${url.folder}`}
                className="flex items-center gap-1 rounded-control border border-line-control px-2 py-0.5 text-meta hover:bg-surface"
              >
                In the pipeline <Mono>{url.folder}</Mono> <X aria-hidden="true" size={14} />
              </button>
            ) : null}
            {url.table ? (
              <button
                type="button"
                onClick={() => setUrl({ table: undefined })}
                aria-label={`Stop showing only runs that write ${url.table}`}
                className="flex items-center gap-1 rounded-control border border-line-control px-2 py-0.5 text-meta hover:bg-surface"
              >
                Writing <Mono>{url.table}</Mono> <X aria-hidden="true" size={14} />
              </button>
            ) : null}
            {tags.map((one) => (
              <button
                key={one}
                type="button"
                onClick={() => setUrl({ tag: tags.filter((other) => other !== one) })}
                aria-label={`Stop showing only runs tagged ${one}`}
                className="flex items-center gap-1 rounded-control border border-line-control px-2 py-0.5 text-meta hover:bg-surface"
              >
                Tagged <Mono>{one}</Mono> <X aria-hidden="true" size={14} />
              </button>
            ))}
            <span className="ml-auto flex items-center gap-2">
              {/* It cancels queued script runs: under another state or kind it would act on rows not shown. */}
              {queued > 0 &&
              (status === "all" || status === "queued") &&
              kind !== "flow" &&
              kind !== "model" &&
              may("run:write") ? (
                <Button size="small" onClick={cancelQueued}>
                  Cancel {queued} queued
                </Button>
              ) : null}
              {inProgress > 0 && (may("run:write") || may("flow_run:write")) ? (
                <Button size="small" onClick={() => setCancelOlder(true)}>
                  Cancel by age…
                </Button>
              ) : null}
              <ColumnsMenu
                columns={columns.slice(1).map((column) => ({
                  key: column.key ?? column.header,
                  label: column.header,
                }))}
                shown={url.cols.length > 0 ? url.cols : undefined}
                onChange={(next) => setUrl({ cols: next ?? [] })}
              />
              <DensityMenu density={density} onChange={setDensity} />
              {pipeline ? null : (
                <ViewsMenu
                  tenantId={tenantOf(root)}
                  workspaceId={workspaceOf(root)}
                  list="runs"
                  omit={["run"]}
                  density={{ value: density, set: setDensity }}
                />
              )}
            </span>
          </div>
        </div>

        <CancelOlder
          kinds={[
            ...(may("flow_run:write") ? (["flow"] as const) : []),
            ...(may("run:write") ? (["script"] as const) : []),
          ]}
          open={cancelOlder}
          onClose={() => setCancelOlder(false)}
          root={root}
          // The window of time is left out: the runs asked for are those older than a length, however old.
          scope={narrowedBy.filter(Boolean).join(", ")}
          filters={{
            ...(url.target ? { target: url.target } : {}),
            ...(search ? { q: search } : {}),
            ...(tags.length > 0 ? { tags } : {}),
          }}
          done={refresh}
        />
        <RetryOnVersion
          open={retryOn !== undefined}
          onClose={() => setRetryOn(undefined)}
          root={root}
          id={retryOn?.id ?? ""}
          flow={retryOn?.target ?? ""}
          failed={retryOn?.state === "failed"}
          started={(next) => {
            notify.success("Started again.", {
              action: { label: "Open it", onClick: () => navigate(`${link}/runs/${next}`) },
            });
            refresh();
          }}
        />
        <MasterDetail
          fill
          inspector={
            selected ? (
              <Inspector
                open
                label="The chosen run"
                subject={`${selected}:${openings}`}
                title={
                  picked?.pipeline ? <RunName run={titleOf(picked)} /> : (picked?.target ?? "Run")
                }
                eyebrow="Run"
                onClose={() => setUrl({ run: undefined })}
              >
                {missing ? (
                  <p className="m-0 text-ink-muted">
                    No run has this ID.{" "}
                    <button
                      type="button"
                      className="text-action underline-offset-2 hover:underline"
                      onClick={() => setUrl({ run: undefined })}
                    >
                      Back to the list
                    </button>
                  </p>
                ) : looked.error && !picked ? (
                  <ErrorState error={looked.error} onRetry={looked.reload} />
                ) : !picked && pipelineRun.data ? (
                  <PipelineRunPanel root={root} link={link} id={selected} />
                ) : !picked && flowRun.data ? (
                  <Notice tone="info">
                    This flow run is not in the list: it may have started before the time shown, or
                    be one that another flow started.{" "}
                    <Link to={`${link}/runs/${selected}`}>Open the flow run</Link>
                  </Notice>
                ) : !picked && stepRun.data ? (
                  <div className="flex flex-col gap-3">
                    {stepRun.data.trigger.type === "flow" && stepRun.data.trigger.flowRunId ? (
                      <Notice tone="info">
                        A step of a flow run.{" "}
                        <Link
                          to={`${link}/runs/${stepRun.data.trigger.flowRunId}${stepRun.data.trigger.node ? `?step=${encodeURIComponent(stepRun.data.trigger.node)}` : ""}`}
                        >
                          Open the flow run
                        </Link>
                      </Notice>
                    ) : null}
                    <ScriptRunPanel root={root} link={link} runId={selected as string} />
                  </div>
                ) : !picked ? (
                  <Loading />
                ) : picked.kind === "model" ? (
                  <PipelineRunPanel root={root} link={link} id={picked.id} />
                ) : picked.kind === "flow" ? (
                  <FlowRunSummary run={picked} link={link} />
                ) : (
                  <ScriptRunPanel root={root} link={link} runId={selected} />
                )}
              </Inspector>
            ) : null
          }
        >
          {arrivals.waiting > 0 ? (
            // A pill over the list, below its header and batch bar: it moves nothing the reader is looking at.
            <div className="relative layer-sticky flex h-0 shrink-0 translate-y-20 justify-center">
              <Button
                size="small"
                variant="primary"
                className="shadow-overlay"
                onClick={() => {
                  arrivals.release();
                  const table = document.querySelector<HTMLElement>('[data-table="runs"]');
                  table?.scrollTo({ top: 0 });
                }}
              >
                <ArrowUp aria-hidden="true" size={14} /> {arrivals.waiting} new run
                {arrivals.waiting === 1 ? "" : "s"}
              </Button>
            </div>
          ) : null}
          <DataTable<Activity>
            id="runs"
            arriving={arrivals.arriving}
            label="Runs"
            fill
            density={density}
            columns={columns}
            columnsShown={url.cols.length > 0 ? url.cols : undefined}
            rows={arrivals.shown}
            rowKey={(one) => one.id}
            selected={selected}
            onOpen={open}
            href={(one) => pageOf(link, one)}
            checked={checked}
            onCheck={setChecked}
            batch={(keys) =>
              !mayAnyRun ? null : (
                <>
                  <Button
                    size="small"
                    variant="danger"
                    disabled={batch.busy}
                    onClick={() => void cancelChecked([...keys])}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="small"
                    disabled={batch.busy}
                    onClick={() => void againChecked([...keys])}
                  >
                    <RotateCcw aria-hidden="true" size={14} /> Run again
                  </Button>
                </>
              )
            }
            sort={sort}
            onSort={(next) => setUrl({ sort: next?.key, dir: next?.dir })}
            actions={actionsOf}
            error={list.error?.message ?? moreError}
            onRetry={() => (list.error ? list.reload() : void loadMore())}
            refreshing={list.loading && Boolean(list.data)}
            empty={
              pipeline && hours === "all"
                ? {
                    title: "This pipeline has not run yet",
                    text: "Its runs show here once a schedule, a change or Run starts one.",
                  }
                : { title: "Nothing ran in this time" }
            }
            filtered={
              filtered
                ? {
                    onClear: () => {
                      setTyped("");
                      setUrl({
                        status: undefined,
                        q: undefined,
                        tag: [],
                        target: undefined,
                        folder: undefined,
                        table: undefined,
                      });
                    },
                  }
                : undefined
            }
            footer={
              next ? (
                <div className="flex justify-center">
                  <Button onClick={loadMore} disabled={loadingMore}>
                    {loadingMore ? "Loading…" : "Load more"}
                  </Button>
                </div>
              ) : null
            }
          />
        </MasterDetail>
        {batch.dialog}
      </div>
    </ResetWidthsHost>
  );
}

/**
 * A pipeline run in the inspector: what was asked, how it ended, and each model run in it, in the
 * order they ran, each a link to it on the run's own page (#406).
 */
function PipelineRunPanel({ root, link, id }: { root: string; link: string; id: string }) {
  const streaming = useStreamConnected();
  const found = useLoad<PipelineRunDetail>(`${root}/pipeline-runs/${id}`, {
    every: streaming ? undefined : 5000,
  });
  if (found.error && !found.data) return <ErrorState error={found.error} onRetry={found.reload} />;
  if (!found.data) return <Loading />;
  const { pipelineRun: run, modelRuns } = found.data;
  return (
    <div className="flex flex-col gap-4">
      <StatePill state={modelRunState(run.status)} />
      {run.error ? <Notice tone="danger">{run.error}</Notice> : null}
      <KeyValues
        rows={[
          { label: "Asked for", value: askedFor(run), mono: true },
          { label: "Started", value: <Time value={run.createdAt} />, mono: true },
          {
            label: "Finished",
            value: run.finishedAt ? <Time value={run.finishedAt} /> : "—",
            mono: true,
          },
          { label: "Started by", value: modelRunStartedBy(run) },
          ...(run.bundleVersion !== null
            ? [
                {
                  label: "Version",
                  value: <Link to={`${link}/deployments`}>v{run.bundleVersion}</Link>,
                  mono: true,
                },
              ]
            : []),
          { label: "Run ID", value: <Identifier value={run.id} label="Copy the run ID" /> },
        ]}
      />
      <section aria-label="Model runs" className="flex flex-col gap-2">
        <h3 className="m-0 text-label text-ink-subtle uppercase">
          {modelRuns.some((one) => one.slice)
            ? counted(modelRuns.length, "model run")
            : counted(modelRuns.length, "model")}
        </h3>
        {modelRuns.length === 0 ? (
          <p className="m-0 text-ink-muted">No model has started yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {modelRuns.map((one) => (
              <li key={one.id} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    to={`${link}/pipeline-runs/${run.id}/models/${one.id}`}
                    className="font-mono text-code [overflow-wrap:anywhere]"
                  >
                    {modelRunName(one)}
                  </Link>
                  <StatePill state={modelRunState(one.status)} />
                </span>
                {one.error ? (
                  <span className="text-meta text-danger [overflow-wrap:anywhere]">
                    {one.error.message}
                  </span>
                ) : one.rows ? (
                  <span className="text-meta text-ink-muted">{rowsWritten(one.rows)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <Button variant="primary" onClick={() => navigate(`${link}/pipeline-runs/${run.id}`)}>
        Open full view <ArrowUpRight aria-hidden="true" size={16} />
      </Button>
    </div>
  );
}

function FlowRunSummary({ run, link }: { run: Activity; link: string }) {
  return (
    <div className="flex flex-col gap-4">
      <StatePill state={run.state} />
      {run.error ? <Notice tone="danger">{run.error}</Notice> : null}
      <KeyValues
        rows={[
          { label: "Started", value: <Time value={run.createdAt} />, mono: true },
          {
            label: "Finished",
            value: run.finishedAt ? <Time value={run.finishedAt} /> : "—",
            mono: true,
          },
          { label: "Started by", value: TRIGGER[run.trigger] ?? run.trigger },
          {
            label: "Flow",
            value: <Link to={`${link}/flows/${run.target}`}>{run.target}</Link>,
            mono: true,
          },
          {
            label: "Version",
            value: <Link to={`${link}/deployments`}>v{run.bundleVersion}</Link>,
            mono: true,
          },
          { label: "Run ID", value: <Identifier value={run.id} label="Copy the run ID" /> },
        ]}
      />
      <Button variant="primary" onClick={() => navigate(`${link}/runs/${run.id}`)}>
        Open full view <ArrowUpRight aria-hidden="true" size={16} />
      </Button>
    </div>
  );
}

export function ScriptRunPanel({
  root,
  link,
  runId,
  tab,
  onTab,
  onLocation,
}: {
  root: string;
  link: string;
  runId: string;
  /** The tab shown, held by the caller so it stays chosen from one run to the next. */
  tab?: string | undefined;
  onTab?: ((tab: string) => void) | undefined;
  /** Offered when the failure points at a line of the script, to show it there. */
  onLocation?: ((location: { file: string; line: number; column: number }) => void) | undefined;
}) {
  const { run, lines, earlier, error, reconnecting } = useLiveRun(root, runId);
  const may = useMay(root, "run:write");
  const insight = useLoad<Insight>(
    run && !["queued", "running"].includes(run.status) ? `${root}/runs/${runId}/insight` : null,
  );
  if (error && !run) return <Notice tone="danger">{error}</Notice>;
  if (!run) return <Loading />;
  const active = run.status === "queued" || run.status === "running";
  const failed = run.status === "failed";
  const fromSource = isSourceRun(run.trigger);
  const logFile = `${run.script.replaceAll("/", "-")}-${run.id.slice(-12)}.log`;
  const wholeLog = wholeLogDownload(root, run.id, logFile, earlier);
  const diagnosis = insight.data?.diagnosis;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2">
          <StatePill state={run.state} />
          <WaitedAndRan run={run} />
        </span>
        <StateAnnouncer state={run.state} label={`Run of ${run.script}`} />
        <Reconnecting show={reconnecting} />
        <div className="flex gap-2">
          {active && may("run:write") ? (
            <Button
              size="small"
              variant="danger"
              onClick={async () => {
                const sure = await ask.confirm({
                  title: "Cancel this run?",
                  action: "Cancel run",
                  cancel: "Keep running",
                  danger: true,
                });
                if (sure) await api.post(`${root}/runs/${runId}/cancel`).catch(notify.error);
              }}
            >
              Cancel run
            </Button>
          ) : null}
          <Button size="small" onClick={() => navigate(`${link}/runs/${runId}`)}>
            Open full view <ArrowUpRight aria-hidden="true" size={14} />
          </Button>
          {fromSource ? null : (
            <CopyIcon
              value={scriptAgainCurl(root, run.id)}
              label="Copy as curl: run this again with the same input"
            />
          )}
        </div>
      </div>

      {failed && run.error ? (
        <div className="flex flex-col gap-2 rounded-panel border border-danger/40 bg-danger-soft/40 p-3">
          <span className="flex items-center gap-2 font-medium text-danger">
            <CircleX aria-hidden="true" size={14} /> Why it failed
          </span>
          <p className="m-0 font-mono text-code break-words">{run.error.message}</p>
          {insight.data?.location ? (
            onLocation ? (
              <Button
                size="small"
                onClick={() =>
                  onLocation(insight.data?.location as NonNullable<Insight["location"]>)
                }
              >
                Go to line {insight.data.location.line}
              </Button>
            ) : (
              <span className="text-meta text-ink-muted">
                At <Mono>{`${insight.data.location.file}:${insight.data.location.line}`}</Mono>
              </span>
            )
          ) : null}
        </div>
      ) : null}
      {diagnosis ? (
        <div className="rounded-panel border border-line">
          <NextStep
            tone="attention"
            icon={<Lightbulb aria-hidden="true" size={16} />}
            title={diagnosis.cause}
            detail={diagnosis.next}
            action={
              diagnosis.section ? (
                <Button size="small" onClick={() => navigate(`${link}/${diagnosis.section}`)}>
                  Open {diagnosis.section}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : null}
      {run.waitingFor ? <Notice tone="attention">{run.waitingFor}</Notice> : null}

      {insight.data && insight.data.attempts.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-label text-ink-subtle uppercase">Attempts</span>
          <div className="flex flex-wrap items-center gap-1.5 text-meta">
            {insight.data.attempts.map((one, index) => (
              <span key={one.attempt} className="flex items-center gap-1.5">
                {index > 0 ? <span aria-hidden="true" className="h-px w-3 bg-line-strong" /> : null}
                <Junction kind={one.failed ? "danger" : "here"} size={5} />
                <span className={one.failed ? "text-danger" : "text-ink-muted"}>
                  #{one.attempt}{" "}
                  {one.startedAt ? (
                    <Time value={one.startedAt} className="font-mono text-code" />
                  ) : (
                    <span className="text-ink-subtle">logged nothing</span>
                  )}
                </span>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <Tabs
        label="About this run"
        {...(tab !== undefined ? { value: tab } : {})}
        {...(onTab ? { onChange: onTab } : {})}
        tabs={[
          {
            id: "logs",
            label: "Logs",
            content: (
              <div className="flex flex-col gap-2 pt-3">
                <LogWindowNote earlier={earlier} onDownload={wholeLog} />
                <LogViewer
                  lines={lines}
                  firstLine={earlier + 1}
                  live={active}
                  onDownload={wholeLog}
                  fileName={logFile}
                  empty={active ? "Waiting for the first line…" : "The script logged nothing."}
                />
              </div>
            ),
          },
          {
            id: "data",
            label: "Input and output",
            content: (
              <div className="flex flex-col gap-3 pt-3">
                <JsonView label="Input" value={run.input} maxHeight="16rem" />
                {run.status === "succeeded" ? (
                  <ResultView label="Result" value={run.output} maxHeight="16rem" />
                ) : (
                  <JsonView
                    label="Result"
                    tone={failed ? "danger" : "plain"}
                    maxHeight="16rem"
                    value={failed ? { error: run.error } : undefined}
                  />
                )}
              </div>
            ),
          },
          {
            id: "details",
            label: "Details",
            content: (
              <div className="flex flex-col gap-4 pt-3">
                <KeyValues
                  rows={[
                    { label: "Received", value: <Time value={run.createdAt} />, mono: true },
                    {
                      label: "Started",
                      value: run.startedAt ? <Time value={run.startedAt} /> : "—",
                      mono: true,
                    },
                    {
                      label: "Finished",
                      value: run.finishedAt ? <Time value={run.finishedAt} /> : "—",
                      mono: true,
                    },
                    {
                      label: fromSource ? "Trigger source" : "Script",
                      value: (
                        <Link
                          to={
                            fromSource
                              ? sourceLink(link, run.script)
                              : `${link}/scripts/edit/${run.script}`
                          }
                        >
                          {run.script}
                        </Link>
                      ),
                      mono: true,
                    },
                    {
                      label: "Started by",
                      value:
                        startedBy(link, run.trigger) ??
                        TRIGGER[run.trigger.type] ??
                        run.trigger.type,
                    },
                    {
                      label: "Version",
                      value: <Link to={`${link}/deployments`}>v{run.bundleVersion}</Link>,
                      mono: true,
                    },
                    {
                      label: "Worker",
                      value: insight.data?.worker
                        ? `${insight.data.worker.name}${insight.data.worker.pool ? ` · ${insight.data.worker.pool}` : ""}`
                        : "—",
                    },
                    // A step's run says what it was held to, and whether its step or its script said so.
                    limitsFact(run.trigger, insight.data?.timeoutSeconds),
                    {
                      label: "Run ID",
                      value: <Identifier value={run.id} label="Copy the run ID" />,
                    },
                  ]}
                />
                {insight.data && insight.data.uses.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-label text-ink-subtle uppercase">Uses</span>
                    {insight.data.uses.map((one) => (
                      <span
                        key={one.connection}
                        className="flex items-center justify-between gap-2"
                      >
                        <Mono>{one.connection}</Mono>
                        {one.bound ? (
                          <Tag tone="live">Set up here</Tag>
                        ) : (
                          <StatePill state="unbound" />
                        )}
                      </span>
                    ))}
                  </div>
                ) : null}
                {run.alert?.handlerRunId ? (
                  <Link
                    to={`${link}/runs/${String(run.alert.handlerRunId)}`}
                    className={`text-meta ${TEXT_LINK}`}
                  >
                    The failure handler's run
                  </Link>
                ) : null}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

/** The tenant's and workspace's IDs, from a workspace's API root. */
const tenantOf = (root: string) => root.split("/tenants/")[1]?.split("/")[0] ?? "";
const workspaceOf = (root: string) => root.split("/workspaces/")[1]?.split("/")[0];
