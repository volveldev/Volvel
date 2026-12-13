import { Button, Notice } from "@volvel/ui";
import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { type Me, useLoad } from "../api.ts";
import { failureText } from "../ask.tsx";
import { CodeEditor } from "../editor/CodeEditor.tsx";
import type { DataColumn } from "../kit/DataTable.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { ago, counted } from "../kit/format.ts";
import { Loading } from "../kit/LoadState.tsx";
import { FilterChips } from "../kit/layout.tsx";
import { LoadMore, usePagedList } from "../kit/paged.tsx";
import { STARTED_BY } from "../kit/starts.ts";
import { lookUp, type RunState, StatePill } from "../kit/status.tsx";
import { useLiveRun } from "./Execution.tsx";
import { TestResult } from "./ScriptEditorParts.tsx";

/**
 * A script's runs (#774): which version each ran, the draft or one deployed, who started it, when,
 * and how long it took. The script editor's Runs tab, and the list on the script's own page.
 */

/** A run as the runs list gives it. */
export interface ScriptRunRow {
  id: string;
  state: RunState;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  trigger: { type: string; draft?: boolean; flow?: string; trigger?: string; schedule?: string };
  startedBy: { type: string; id: string | null; name?: string | null };
  /** The version of the script deployed when it started. A draft's test run ran the draft. */
  scriptVersion?: number | null;
}

export type RunsOf = "all" | "drafts" | "deployed";

/** Who or what started a run, in a few words: "You", "Maya Brooks", "Flow intake/new", "Schedule". */
export function starterWords(run: ScriptRunRow, me: string | undefined): string {
  const { trigger, startedBy } = run;
  if (trigger.type === "flow") return trigger.flow ? `Flow ${trigger.flow}` : "A flow";
  if (trigger.type === "retry" || trigger.type === "rerun" || trigger.type === "alert")
    return STARTED_BY[trigger.type] ?? trigger.type;
  const named = trigger.trigger ?? trigger.schedule;
  if (trigger.type !== "manual") {
    const word = STARTED_BY[trigger.type] ?? trigger.type;
    return named ? `${word} ${named}` : word;
  }
  if (startedBy.type === "member") {
    if (startedBy.id && startedBy.id === me) return "You";
    return startedBy.name ?? "A member";
  }
  if (startedBy.type === "service_account") return startedBy.name ?? "A service account";
  return "The API";
}

/** The columns of a script's runs, shared by the editor's Runs tab and the script's page. */
export function scriptRunColumns(me: string | undefined): DataColumn<ScriptRunRow>[] {
  return [
    { header: "Result", cell: (run) => <StatePill state={run.state} /> },
    { header: "Version", cell: (run) => <VersionTag run={run} /> },
    {
      header: "Started by",
      truncate: true,
      cell: (run) => <span className="text-ink-muted">{starterWords(run, me)}</span>,
    },
    {
      header: "When",
      priority: 2,
      cell: (run) => (
        <span className="whitespace-nowrap text-ink-muted">
          {ago(run.startedAt ?? run.createdAt)}
        </span>
      ),
    },
    {
      header: "Took",
      align: "end",
      priority: 2,
      cell: (run) => (
        <Elapsed from={run.startedAt} to={run.finishedAt} className="text-ink-muted" />
      ),
    },
  ];
}

const OF: { value: RunsOf; label: string }[] = [
  { value: "all", label: "All" },
  { value: "drafts", label: "Drafts" },
  { value: "deployed", label: "Deployed" },
];

/** "12 runs · 1 failed", or "No runs" for the filter. */
export function runsCountWords(count: { runs: number; failed: number }): string {
  if (count.runs === 0) return "No runs";
  const runs = counted(count.runs, "run");
  return count.failed > 0 ? `${runs} · ${count.failed} failed` : runs;
}

/** The query of a script's runs, with the filter. */
export function runsQuery(path: string, of: RunsOf): string {
  const query = new URLSearchParams({ script: path });
  if (of !== "all") query.set("of", of);
  return query.toString();
}

/**
 * The Runs tab: a filter, the count, the runs a page at a time, and the one selected below them,
 * with its input, what it returned and its log. `onRunAgain` takes its input to the Test tab.
 */
export function ScriptRuns({
  root,
  link,
  path,
  again,
  onRunAgain,
  onLocation,
}: {
  root: string;
  link: string;
  path: string;
  /** Changes when a new run is made here, to read the list again. */
  again?: string | undefined;
  onRunAgain: (input: unknown) => void;
  onLocation: (at: { line: number; column: number }) => void;
}) {
  const [of, setOf] = useState<RunsOf>("all");
  const [selected, setSelected] = useState<string>();
  const [view, setView] = useState<"returned" | "log">("returned");
  const me = useLoad<Me>("/me").data?.principal?.id;
  const list = usePagedList<ScriptRunRow>(`${root}/runs?${runsQuery(path, of)}`, { limit: 20 });
  const count = useLoad<{ runs: number; failed: number }>(
    `${root}/runs/count?${runsQuery(path, of)}`,
  );
  // A new test run made here is a new row, and one more in the count.
  const reloadList = list.reload;
  const reloadCount = count.reload;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new run reads the list again
  useEffect(() => {
    if (!again) return;
    void reloadList();
    void reloadCount();
  }, [again]);
  // A run still queued or running is read again until it ends, so its state is never stale.
  const going = list.items?.some((run) => run.state === "queued" || run.state === "running");
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => {
      void reloadList();
      void reloadCount();
    }, 3000);
    return () => clearInterval(timer);
  }, [going, reloadList, reloadCount]);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChips
          label="Show runs of"
          options={OF}
          value={of}
          onChange={(next) => {
            setOf(next);
            setSelected(undefined);
          }}
        />
        <span className="text-meta text-ink-muted" aria-live="polite">
          {count.data ? runsCountWords(count.data) : null}
        </span>
      </div>
      <RunsTable
        label={`Runs of ${path}`}
        runs={list.items}
        me={me}
        selected={selected}
        onSelect={(run) => setSelected(run.id === selected ? undefined : run.id)}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        empty={
          of === "drafts"
            ? "No test runs of a draft yet."
            : of === "deployed"
              ? "No runs of the deployed script yet."
              : "No runs yet. Select Run draft to run the draft on a worker."
        }
      />
      <LoadMore
        shown={list.items?.length ?? 0}
        hasMore={list.hasMore}
        loading={list.loadingMore}
        error={list.moreError}
        noun="runs"
        onMore={list.loadMore}
      />
      {selected ? (
        <SelectedRun
          key={selected}
          root={root}
          link={link}
          runId={selected}
          view={view}
          onView={setView}
          onRunAgain={onRunAgain}
          onLocation={onLocation}
        />
      ) : (list.items?.length ?? 0) > 0 ? (
        <div className="flex flex-col gap-1 rounded-card border border-line p-3">
          <span className="text-body-sm text-ink">
            Select a run to see its input, result and log here.
          </span>
          <span className="text-meta text-ink-muted">
            Run again with this input takes its input to the Test tab.
          </span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The runs, compact enough for the panel beside the code: a row a run, each a button that selects
 * it, with the same columns as the script's page (`scriptRunColumns`), but sized for 28rem. On a
 * phone Took is left out: the selected run's line says it.
 */
function RunsTable({
  label,
  runs,
  me,
  selected,
  onSelect,
  loading,
  error,
  onRetry,
  empty,
}: {
  label: string;
  runs: ScriptRunRow[] | undefined;
  me: string | undefined;
  selected: string | undefined;
  onSelect: (run: ScriptRunRow) => void;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  empty: string;
}) {
  if (error && !runs)
    return (
      <Notice tone="danger" action={<Button onClick={onRetry}>Try again</Button>}>
        {failureText(error)}
      </Notice>
    );
  if (!runs) return loading ? <Loading /> : null;
  if (runs.length === 0)
    return (
      <p className="m-0 rounded-card border border-line border-dashed p-3 text-ink-muted">
        {empty}
      </p>
    );
  return (
    // table-allowed: five short columns in the 28rem panel beside the code, where DataTable's
    // 7rem a column drops two of them; each row is one button that selects the run.
    <table aria-label={label} className="w-full table-fixed border-collapse text-left text-body-sm">
      <thead>
        <tr className="border-line border-b text-meta text-ink-subtle">
          <th scope="col" className="w-28 py-1 pr-2 pl-2 font-medium">
            Result
          </th>
          <th scope="col" className="w-16 py-1 pr-2 font-medium">
            Version
          </th>
          <th scope="col" className="truncate py-1 pr-2 font-medium">
            Started by
          </th>
          <th scope="col" className="w-20 py-1 pr-2 font-medium">
            When
          </th>
          <th scope="col" className="w-16 py-1 pr-2 text-right font-medium max-sm:hidden">
            Took
          </th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => {
          const on = run.id === selected;
          return (
            <tr
              key={run.id}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("button")) return;
                onSelect(run);
              }}
              className={`cursor-pointer border-line border-b ${
                on ? "bg-selected shadow-[inset_2px_0_0_var(--color-action)]" : "hover:bg-sunken"
              }`}
            >
              <td className="py-2 pr-2 pl-2">
                <button
                  type="button"
                  aria-pressed={on}
                  aria-label={`${lookUp(run.state)[0]}: ${run.trigger.draft ? "the draft" : typeof run.scriptVersion === "number" ? `v${run.scriptVersion}` : "a version not known"}, ${starterWords(run, me)}, ${ago(run.startedAt ?? run.createdAt)}`}
                  onClick={() => onSelect(run)}
                  className="inline-flex max-w-full rounded-inner focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <StatePill state={run.state} />
                </button>
              </td>
              <td className="py-2 pr-2">
                <VersionTag run={run} />
              </td>
              <td className="truncate py-2 pr-2 text-ink-muted" title={starterWords(run, me)}>
                {starterWords(run, me)}
              </td>
              <td className="whitespace-nowrap py-2 pr-2 text-ink-muted">
                {ago(run.startedAt ?? run.createdAt)}
              </td>
              <td className="whitespace-nowrap py-2 pr-2 text-right text-ink-muted max-sm:hidden">
                <Elapsed from={run.startedAt} to={run.finishedAt} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Which version a run ran: the draft, or the version deployed then. */
function VersionTag({ run }: { run: ScriptRunRow }) {
  if (run.trigger.draft)
    return (
      <span className="rounded-inner border border-action/40 px-1 font-mono text-action text-tag">
        Draft
      </span>
    );
  if (typeof run.scriptVersion === "number")
    return (
      <span className="rounded-inner border border-line px-1 font-mono text-ink-muted text-tag">
        v{run.scriptVersion}
      </span>
    );
  return <span className="whitespace-nowrap text-ink-subtle">Not known</span>;
}

/** One run of the list, below it: its input, then its result and log. */
function SelectedRun({
  root,
  link,
  runId,
  view,
  onView,
  onRunAgain,
  onLocation,
}: {
  root: string;
  link: string;
  runId: string;
  view: "returned" | "log";
  onView: (view: "returned" | "log") => void;
  onRunAgain: (input: unknown) => void;
  onLocation: (at: { line: number; column: number }) => void;
}) {
  const { run } = useLiveRun(root, runId);
  const input = run?.input;
  return (
    <section
      aria-label="The selected run"
      className="flex flex-col gap-3 border-line border-t pt-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 font-medium text-ink-muted text-tag uppercase tracking-wide">Input</h3>
        <span className="flex flex-wrap items-center gap-2">
          <Button size="small" disabled={input === undefined} onClick={() => onRunAgain(input)}>
            <RotateCcw aria-hidden="true" size={14} />
            Run again with this input
          </Button>
        </span>
      </div>
      {run ? (
        <CodeEditor
          label="The run's input"
          language="json"
          path={`runs/${runId}/input.json`}
          value={JSON.stringify(input ?? {}, null, 2)}
          readOnly
          height="8rem"
        />
      ) : null}
      <TestResult
        root={root}
        link={link}
        runId={runId}
        view={view}
        onView={onView}
        onLocation={onLocation}
        label="The selected run's result"
      />
    </section>
  );
}
