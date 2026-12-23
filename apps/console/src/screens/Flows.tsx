import * as fuzzy from "@volvel/markup/fuzzy";
import {
  Button,
  duration,
  EmptyState,
  Facts,
  LogViewer,
  Notice,
  ResultView,
  Tabs,
  Timeline,
  type TimelineRow,
} from "@volvel/ui";
import { ListChecks, Play, Workflow } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type ApiError, api, useLoad } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import {
  directionOf,
  type FlowDirection,
  type GraphEdge,
  type GraphNode,
  type Positions,
} from "../flowCanvas.ts";
import { AttachedPages, workspaceOf } from "../help/glossary.tsx";
import { InputDialog } from "../InputDialog.tsx";
import { StateAnnouncer } from "../kit/Announce.tsx";
import { REJECTING } from "../kit/approvals.ts";
import { useMay, useMayOn } from "../kit/Can.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import { Current } from "../kit/current.ts";
import { DataTable } from "../kit/DataTable.tsx";
import { useFolders } from "../kit/FolderTable.tsx";
import { nameOf } from "../kit/folderTree.ts";
import { ago, zoneWords } from "../kit/format.ts";
import { ErrorState, Loading, Pending } from "../kit/LoadState.tsx";
import { FilterChips, HeadNote, Inspector, KeyValues, Panel } from "../kit/layout.tsx";
import { Junction } from "../kit/motifs.tsx";
import { Reconnecting } from "../kit/Reconnecting.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { ReferenceList } from "../kit/references.tsx";
import { mayPass, retryAfter } from "../kit/retry.ts";
import { noMatch, SearchBox } from "../kit/SearchBox.tsx";
import { STARTED_BY, STARTED_ON } from "../kit/starts.ts";
import { Code, DraftMark, Mono, type RunState, StatePill, Tag } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Truncate } from "../kit/Truncate.tsx";
import { Page, when } from "../ListScreen.tsx";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { useStreamConnected, useStreamEvents } from "../stream.ts";
import { LogWindowNote, RoundedInputNote, useLiveRun, wholeLogDownload } from "./Execution.tsx";
import { FlowCanvas } from "./FlowCanvas.tsx";
import { TriggersOf } from "./ObjectPages.tsx";
import { OfferButton } from "./OfferToAgent.tsx";
import { detailSummary } from "./Operate.tsx";
import { scheduleLine, scheduleSaid } from "./scheduleWords.ts";

type FlowStatus = "running" | "succeeded" | "failed" | "cancelled";
interface FlowRow {
  path: string;
  description: string;
  nodeCount: number;
  triggers: string[];
  lastRun: { id: string; status: FlowStatus; state: RunState; createdAt: string } | null;
  version: number | null;
  draft: "changed" | "removed" | null;
  /** `code` when the repository manages it, and it is changed and removed there. */
  ownership?: string;
  /** A schedule's `detail` is its cron line, and `timezone` its zone when it is not UTC. */
  starts: { type: string; detail: string | null; timezone?: string }[];
  runs: { lastDay: number; failedLastDay: number; waiting: number };
}

type FlowFilter = "all" | "failing" | "waiting" | "draft";

/** The workspace's processes: what starts each, how its runs went, and what is drafted. */
export function Flows({
  root,
  link,
  editable = false,
}: {
  root: string;
  link: string;
  /** Whether flows can be drawn here: true in a dev workspace. */
  editable?: boolean;
}) {
  const list = useLoad<{ items: FlowRow[] }>(`${root}/flows`);
  const [filter, setFilter] = useUrlParam<FlowFilter>("filter", "all");
  const [search, setSearch] = useUrlParam("q", "");
  const [chosen, setChosen] = useUrlParam("item", undefined, { push: true });
  const items = list.data?.items ?? [];
  const folders = useFolders(root, "flow", editable);
  const rows = items.filter(
    (row) =>
      (filter === "all" ||
        (filter === "failing" && row.runs.failedLastDay > 0) ||
        (filter === "waiting" && row.runs.waiting > 0) ||
        (filter === "draft" && row.draft !== null)) &&
      fuzzy.matches(search, row.path, row.description, folders.wordsOf(row.path)),
  );
  const open = items.find((row) => row.path === chosen);
  const waiting = items.reduce((sum, row) => sum + row.runs.waiting, 0);

  return (
    <CollectionView<FlowRow>
      title="Flows"
      folders={{
        folders,
        pathOf: (row) => row.path,
        all: list.data?.items,
        noun: ["flow", "flows"],
        // How the flows in a closed folder start: "1 flow · event, by hand" (#858).
        summary: (under) => {
          const ways = [
            ...new Set(
              under.flatMap((row) =>
                row.starts.map((one) => (STARTED_BY[one.type] ?? one.type).toLowerCase()),
              ),
            ),
          ];
          return ways.length > 0 ? ways.join(", ") : undefined;
        },
        link,
        ...(editable
          ? {
              newHere: {
                label: "New flow here",
                start: (folder) => navigate(`${link}/flows/new?in=${encodeURIComponent(folder)}`),
              },
            }
          : {}),
      }}
      narrowed={rows.length !== items.length || search.trim() !== ""}
      needs={{ base: root, permission: "resource:write", what: "this workspace's flows" }}
      description="A flow is a graph of steps Volvel runs in order, remembering where it is. It survives a restart."
      actions={
        editable ? (
          <Button variant="primary" onClick={() => navigate(`${link}/flows/new`)}>
            New flow
          </Button>
        ) : undefined
      }
      state={
        waiting > 0 ? (
          <HeadNote>
            {waiting} run{waiting === 1 ? " is" : "s are"} waiting for a person.{" "}
            <Link to={`${link}/approvals`}>Decide</Link>
          </HeadNote>
        ) : undefined
      }
      toolbar={
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <SearchBox
              label="Find a flow"
              placeholder="Find by path or purpose"
              value={search}
              onChange={setSearch}
              count={{ shown: rows.length, of: items.length }}
            />
            <FilterChips<FlowFilter>
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All", count: items.length },
                {
                  value: "failing",
                  label: "Failed in 24 hours",
                  count: items.filter((row) => row.runs.failedLastDay > 0).length,
                },
                {
                  value: "waiting",
                  label: "Waiting",
                  count: items.filter((row) => row.runs.waiting > 0).length,
                },
                {
                  value: "draft",
                  label: "Drafted",
                  count: items.filter((row) => row.draft).length,
                },
              ]}
            />
          </div>
        </div>
      }
      columns={[
        {
          header: "Flow",
          wide: true,
          cell: (row) => (
            <span className="flex min-w-0 flex-col">
              {/* In its folder, a flow shows its own name: the folder row says the rest (#858). */}
              <Link
                to={flowPage(link, row, editable)}
                {...(nameOf(row.path) !== row.path ? { title: row.path } : {})}
                className="min-w-0 font-mono text-code text-ink no-underline"
              >
                <Truncate mode="middle">{nameOf(row.path)}</Truncate>
              </Link>
              <span className="truncate text-meta text-ink-subtle">
                {row.description || "No description"}
              </span>
            </span>
          ),
        },
        {
          header: "Started by",
          priority: 3,
          cell: (row) => (
            <span className="flex flex-col">
              {row.starts.length === 0 ? (
                <span className="text-ink-muted">Nothing yet</span>
              ) : (
                row.starts.map((one, index) => {
                  const said = startSaid(one, index > 0);
                  return (
                    <span
                      key={`${one.type}-${one.detail}`}
                      className={`truncate ${index === 0 ? "text-ink" : "text-ink-subtle"}`}
                    >
                      {said.words}
                      {said.detail ? (
                        <span className="font-mono text-code text-ink-subtle">
                          {" "}
                          · {said.detail}
                        </span>
                      ) : null}
                    </span>
                  );
                })
              )}
            </span>
          ),
        },
        {
          header: "Steps",
          priority: 3,
          cell: (row) => <StepChain count={row.nodeCount} />,
        },
        {
          header: "Last run",
          priority: 2,
          cell: (row) =>
            row.lastRun ? (
              <span className="flex flex-col">
                <StatePill state={row.lastRun.state} detail={ago(row.lastRun.createdAt)} />
                <span className="text-meta text-ink-subtle">
                  {row.runs.lastDay} in 24 hours
                  {row.runs.failedLastDay ? ` · ${row.runs.failedLastDay} failed` : ""}
                  {row.runs.waiting ? ` · ${row.runs.waiting} waiting` : ""}
                </span>
              </span>
            ) : (
              <span className="text-ink-subtle">Never</span>
            ),
        },
        {
          header: "State",
          cell: (row) => (
            <span className="flex flex-wrap items-center gap-1.5">
              {row.version === null ? null : <Tag tone="live">v{row.version}</Tag>}
              <DraftMark draft={row.draft} />
            </span>
          ),
        },
      ]}
      rows={list.data ? rows : undefined}
      rowKey={(row) => row.path}
      selected={chosen}
      onSelect={(row) => setChosen(row.path)}
      error={list.error}
      onRetry={list.reload}
      empty={
        search.trim() && items.length > 0
          ? noMatch("flows", search, () => setSearch(undefined))
          : {
              title: items.length > 0 ? "No flow matches" : "No flows yet",
              text:
                items.length > 0
                  ? "Try another word, or show every flow."
                  : editable
                    ? "Draw one here, or write a <path>.flow.yaml file in your repository's resources folder, or use defineFlow in code."
                    : "Flows reach a production workspace by promotion from its dev workspace.",
              ...(editable && items.length === 0
                ? {
                    action: (
                      <Button variant="primary" onClick={() => navigate(`${link}/flows/new`)}>
                        New flow
                      </Button>
                    ),
                  }
                : {}),
            }
      }
      inspector={
        open ? (
          <Inspector
            open
            label="The chosen flow"
            title={open.path}
            eyebrow="Flow"
            onClose={() => setChosen(undefined)}
            footer={
              <>
                <Button variant="primary" onClick={() => navigate(flowPage(link, open, editable))}>
                  Open
                </Button>
                {editable && open.draft !== "removed" ? (
                  <Button onClick={() => navigate(`${link}/flows/edit/${open.path}`)}>Edit</Button>
                ) : null}
                {editable ? (
                  <RemoveDraftButton
                    root={root}
                    kind="flow"
                    path={open.path}
                    noun="flow"
                    state={
                      open.draft === "removed"
                        ? "removed"
                        : open.draft === "changed"
                          ? "draft"
                          : open.ownership === "code"
                            ? "repository"
                            : "deployed"
                    }
                    onDone={() => list.reload()}
                  />
                ) : null}
              </>
            }
          >
            <div className="flex flex-col gap-4">
              <p className="m-0 text-ink-muted">{open.description || "No description."}</p>
              <KeyValues
                rows={[
                  {
                    label: "Deployed",
                    value: open.version === null ? "Not yet" : `v${open.version}`,
                    mono: true,
                  },
                  {
                    label: "Draft",
                    value:
                      open.draft === "changed"
                        ? "Changes saved, not deployed"
                        : open.draft === "removed"
                          ? "Removed in the draft"
                          : "None",
                  },
                  { label: "Steps", value: String(open.nodeCount), mono: true },
                  {
                    label: "Runs in 24 hours",
                    value: `${open.runs.lastDay}, ${open.runs.failedLastDay} failed`,
                    mono: true,
                  },
                ]}
              />
              <div className="flex flex-col gap-1.5">
                <span className="text-label text-ink-subtle uppercase">What starts it</span>
                {open.starts.length === 0 ? (
                  <span className="text-ink-subtle">No trigger yet.</span>
                ) : (
                  open.starts.map((one) => {
                    // Each on its own line, so each says itself in full.
                    const said = startSaid(one, false);
                    return (
                      <span key={`${one.type}-${one.detail}`} className="flex items-center gap-2">
                        <Junction kind="here" size={5} />
                        {said.words}
                        {said.detail ? (
                          <Mono className="text-ink-subtle">{said.detail}</Mono>
                        ) : null}
                      </span>
                    );
                  })
                )}
              </div>
              {open.lastRun ? (
                <Link to={`${link}/runs/${open.lastRun.id}`} className="text-meta">
                  Open the last run
                </Link>
              ) : null}
            </div>
          </Inspector>
        ) : null
      }
    />
  );
}

/**
 * Where a flow opens. One that is only a draft has no page of its own to read: it opens in
 * the editor, which is where it can be seen.
 */
export const flowPage = (
  link: string,
  row: { path: string; version: number | null },
  editable: boolean,
) =>
  row.version === null && editable ? `${link}/flows/edit/${row.path}` : `${link}/flows/${row.path}`;

/**
 * How a flow starts, as the Started by column says it (#860, board 3): a schedule as a sentence,
 * in the Pipelines screen's words ("Mondays at 09:00", "Every hour at :00 on weekdays"), not as
 * cron. A second start and the ones after it are the rest of the sentence: "and by hand". A cron
 * line with no words for it is shown as itself.
 */
export function startSaid(
  one: { type: string; detail: string | null; timezone?: string | undefined },
  after: boolean,
): { words: string; detail?: string } {
  if (one.type === "schedule" && one.detail && !scheduleLine(one.detail).cron) {
    const zone = one.timezone && one.timezone !== "UTC" ? `, ${zoneWords(one.timezone)}` : "";
    const said = scheduleSaid(one.detail);
    return {
      words: `${after ? `and ${said}` : said.charAt(0).toUpperCase() + said.slice(1)}${zone}`,
    };
  }
  const words = after
    ? `and ${STARTED_ON[one.type] ?? one.type}`
    : (STARTED_BY[one.type] ?? one.type);
  return one.detail ? { words, detail: one.detail } : { words };
}

/** A flow's size as a short chain of junctions. */
function StepChain({ count }: { count: number }) {
  const shown = Math.min(count, 6);
  // One row: the links between the steps shorten when the column is narrow, so the chain and its
  // count stay inside the cell (#364).
  return (
    <span className="flex items-center gap-1" title={`${count} steps`}>
      {Array.from({ length: shown }, (_, index) => `step-${index}`).flatMap((key, index) => [
        ...(index > 0
          ? [<span key={`${key}-link`} aria-hidden="true" className="h-px w-2 bg-line-strong" />]
          : []),
        <span key={key} className="flex shrink-0">
          <Junction kind={index === 0 ? "here" : "plain"} size={5} />
        </span>,
      ])}
      <Mono className="ml-1.5 shrink-0 text-ink-subtle">{count}</Mono>
    </span>
  );
}

export interface FlowDetail {
  path: string;
  version: number;
  description: string;
  direction?: FlowDirection;
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
  layout: Positions;
  triggers: { node: string; type: string; nextFireAt: string | null; url: string | null }[];
}

interface FlowRunRow {
  id: string;
  status: FlowStatus;
  state: RunState;
  /** How it started; a test run started from a sample names it (`sample`, its id). */
  trigger: { type: string; sample?: string; [detail: string]: unknown };
  createdAt: string;
  finishedAt: string | null;
}

/** One flow: its graph, how it is started, and its recent runs. */
export function FlowView({
  root,
  path,
  link,
  editable = false,
}: {
  root: string;
  path: string;
  link: string;
  editable?: boolean;
}) {
  const flow = useLoad<FlowDetail>(`${root}/flows/${path}`);
  // What this person may do here is asked before the controls are drawn (FLW-30).
  // Starting counts a grant on this flow; editing is a draft and arranging is a layout, which the
  // server asks of the workspace.
  const mayStart = useMayOn(root, { kind: "flow", path }, "flow_run:write");
  const mayDraft = useMay(root, "resource:write", "flow:write");
  const may = (permission: string) =>
    permission === "flow_run:write" ? mayStart(permission) : mayDraft(permission);
  const runs = useLoad<{ items: FlowRunRow[] }>(
    `${root}/flow-runs?flow=${encodeURIComponent(path)}&limit=20`,
  );
  const [saved, setSaved] = useState<"saving" | "saved" | string>();
  const [starting, setStarting] = useState(false);
  // A link to a flow that is only a draft (a reference, a bookmark) has no page of a deployed flow:
  // where it can be seen is the editor, in a workspace that has one.
  const draftOnly = useLoad<{ deleted?: boolean }>(
    editable && flow.error?.status === 404 ? `${root}/drafts/${path}` : null,
  );
  const hasDraft = draftOnly.data !== undefined && !draftOnly.data.deleted;
  useEffect(() => {
    if (hasDraft) navigate(`${link}/flows/edit/${path}`, { replace: true });
  }, [hasDraft, link, path]);
  if (flow.error) {
    if (hasDraft || (flow.error.status === 404 && editable && draftOnly.loading))
      return <Loading />;
    return <ErrorState error={flow.error} onRetry={flow.reload} />;
  }
  if (!flow.data) return <Pending of={flow} />;
  const data = flow.data;
  const manualNode = Object.values(data.nodes).find(
    (node) => node.type === "trigger" && (node.trigger as { type: string }).type === "manual",
  );
  const manual = manualNode !== undefined;
  // What the manual trigger says its input is, for the form that starts the flow.
  const manualInput = (manualNode?.trigger as { input?: Record<string, unknown> } | undefined)
    ?.input;

  const arrange = async (positions: Positions) => {
    setSaved("saving");
    try {
      await api.put(`${root}/flow-layouts/${data.path}`, { positions });
      setSaved("saved");
    } catch (error) {
      setSaved(
        (error as ApiError).status === 403
          ? "You can arrange the graph, but only someone who manages flows can save it."
          : (error as Error).message,
      );
    }
  };

  return (
    <Page
      title={data.path}
      mono
      description={data.description}
      action={
        <span className="flex flex-wrap gap-2">
          {editable && may("resource:write") ? (
            <Button onClick={() => navigate(`${link}/flows/edit/${data.path}`)}>Edit</Button>
          ) : null}
          {manual && may("flow_run:write") ? (
            <>
              <OfferButton root={root} kind="flow" path={data.path} />
              <Button variant="primary" onClick={() => setStarting(true)}>
                Start flow
              </Button>
            </>
          ) : null}
        </span>
      }
    >
      <AttachedPages {...workspaceOf(root)} kind="flow" path={data.path} />
      <Current
        object={{
          heading: "This flow",
          commands: [
            ...(manual && may("flow_run:write")
              ? [
                  {
                    key: "start",
                    label: `Start ${data.path}…`,
                    icon: Play,
                    run: () => setStarting(true),
                  },
                ]
              : []),
            ...(editable && may("resource:write")
              ? [
                  {
                    key: "edit",
                    label: "Edit the flow",
                    icon: Workflow,
                    run: () => navigate(`${link}/flows/edit/${data.path}`),
                  },
                ]
              : []),
            {
              key: "runs",
              label: "See its runs",
              icon: ListChecks,
              run: () => navigate(`${link}/runs?target=${encodeURIComponent(data.path)}`),
            },
          ],
          pin: {
            kind: "flow",
            ref: data.path,
            id: data.path,
            workspaceId: root.split("/workspaces/")[1] ?? null,
            title: data.path,
          },
        }}
      />
      <InputDialog
        open={starting}
        onClose={() => setStarting(false)}
        title={`Start ${data.path}`}
        action="Start flow"
        schema={manualInput}
        onSubmit={async (input) => {
          const started = await api.post<{ id: string }>(`${root}/flow-runs`, {
            flow: data.path,
            input,
          });
          navigate(`${link}/runs/${started.id}`);
        }}
      />
      <FlowCanvas
        key={may("flow:write") ? "arrange" : "fixed"}
        nodes={data.nodes}
        edges={data.edges}
        layout={data.layout}
        direction={directionOf(data.direction)}
        {...(may("flow:write") ? { onMove: arrange } : {})}
      />
      <p className="m-0 text-body-sm text-ink-muted" aria-live="polite">
        {!may("flow:write")
          ? null
          : saved === "saving"
            ? "Saving the arrangement…"
            : saved === "saved"
              ? "Arrangement saved. The flow itself is unchanged."
              : (saved ??
                "Drag a step, or focus it, press Enter and use the arrow keys, to arrange the graph. Arranging changes nothing about how the flow runs.")}
      </p>
      {data.triggers.length > 0 ? (
        <section>
          <h2 className="mt-2 mb-2 text-title font-semibold">How it starts</h2>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {data.triggers.map((trigger) => (
              <li key={trigger.node}>
                <Code>{trigger.node}</Code>{" "}
                {trigger.type === "schedule" && trigger.nextFireAt ? (
                  <span>runs next at {when(trigger.nextFireAt)}</span>
                ) : trigger.type === "webhook" ? (
                  trigger.url ? (
                    <span className="font-mono text-code break-all select-all">
                      POST {trigger.url}
                    </span>
                  ) : (
                    <span className="text-ink-muted">
                      a webhook. Its address is shown to those who manage triggers.
                    </span>
                  )
                ) : trigger.type === "schedule" ? (
                  <span className="text-ink-muted">
                    a schedule with no next time: it is paused, or not deployed yet
                  </span>
                ) : trigger.type === "form" ? (
                  <span className="text-ink-muted">
                    a form. Its address is in the triggers below.
                  </span>
                ) : (
                  <span>starts when its event is published</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h2 className="mt-2 mb-2 text-title font-semibold">Recent runs</h2>
        <DataTable
          variant="static"
          framed
          label="Recent runs"
          rows={runs.data?.items}
          error={runs.error}
          onRetry={runs.reload}
          rowKey={(row) => row.id}
          empty={<EmptyState title="This flow has not run yet" />}
          columns={[
            {
              header: "Started",
              cell: (row) => (
                <Link to={`${link}/runs/${row.id}`} className="text-action">
                  {when(row.createdAt)}
                </Link>
              ),
            },
            { header: "Status", cell: (row) => <StatePill state={row.state} /> },
            {
              header: "Started by",
              cell: (row) => STARTED_BY[row.trigger.type] ?? row.trigger.type,
            },
          ]}
        />
      </section>
      <section aria-labelledby="flow-triggers">
        <h2 id="flow-triggers" className="mt-2 mb-2 text-title font-semibold">
          Schedules and triggers that start it
        </h2>
        <TriggersOf root={root} link={link} kind="flow" path={path} production={!editable} />
      </section>
      <section aria-labelledby="flow-used-by">
        <h2 id="flow-used-by" className="mt-2 mb-2 text-title font-semibold">
          Used by
        </h2>
        <ReferenceList root={root} link={link} kind="flow" name={path} />
      </section>
    </Page>
  );
}

export interface StepRow {
  node: string;
  item: string;
  status: string;
  state: RunState;
  outputName: string | null;
  /** What the step was given; secret-looking values come masked. */
  input?: unknown;
  output: unknown;
  error: { message: string } | null;
  handled: boolean;
  runId: string | null;
  childFlowRunId: string | null;
  wakeAt: string | null;
  detail: { title?: string; detail?: unknown };
  copiedFrom: { flowRunId: string; runId?: string; childFlowRunId?: string } | null;
  startedAt: string;
  pickedUpAt: string | null;
  finishedAt: string | null;
  /** For an approval someone decided: who and how, "Jane decided via AI assistant". */
  decided?: string | null;
}
export interface FlowRunDetail extends FlowRunRow {
  flow: string;
  triggerNode: string;
  bundleId: string;
  bundleVersion: number;
  error: { message: string } | null;
  errorSummary: string | null;
  tags: string[];
  retryOf: string | null;
  /** The flow run whose step started this one: such a run is retried through that one. */
  parentFlowRunId?: string | null;
  /** The trace the flow run and its runs are part of. */
  traceId?: string | null;
  /** What became of the failure alert, once there was one. */
  alert?: Record<string, unknown> | null;
  retries: { id: string; state: RunState; createdAt: string }[];
  startedBy: { type: string; id: string | null };
  input: unknown;
  output: unknown;
  steps: StepRow[];
}

/**
 * A step as a row of the timeline. A step that runs a script waits for a worker
 * first. An approval or a delay is held on purpose for its whole length.
 */
export function timelineRow(step: StepRow, runStartedAt?: string): TimelineRow {
  // A step a retry kept was done in the run it retries. Here it took no time at all.
  if (step.copiedFrom && runStartedAt) {
    const at = Date.parse(runStartedAt);
    return {
      id: step.node,
      label: `${step.node} · kept`,
      start: at,
      end: at,
      tone: "muted",
      segments: [],
    };
  }
  const start = Date.parse(step.startedAt);
  const end = step.finishedAt ? Date.parse(step.finishedAt) : undefined;
  const held = step.detail.title !== undefined || step.wakeAt !== null;
  const picked = step.pickedUpAt ? Date.parse(step.pickedUpAt) : undefined;
  const last = end ?? Date.now();
  return {
    id: step.node,
    label: step.node,
    start,
    end,
    tone: step.status === "failed" ? "danger" : step.status === "skipped" ? "muted" : "plain",
    segments: held
      ? [{ kind: "hold", until: last }]
      : step.runId
        ? picked
          ? [
              { kind: "wait", until: picked },
              { kind: "run", until: last },
            ]
          : [{ kind: "wait", until: last }]
        : [{ kind: "run", until: last }],
  };
}

/**
 * A flow run, kept up to date while it goes: read again when the run, a step of
 * it or a script run it started changes, and after `refresh`. Without the
 * stream, every second and a half while it runs.
 *
 * A read that fails once the run is shown keeps it shown, says it is
 * `reconnecting`, and is tried again, waiting longer each time.
 */
export function useFlowRunLive(root: string, id: string | undefined) {
  const [run, setRun] = useState<FlowRunDetail>();
  const [error, setError] = useState<string>();
  const [reconnecting, setReconnecting] = useState(false);
  // The run last shown, so a failed read knows whether there is something to keep.
  const shownId = useRef<string>(undefined);
  const [tick, setTick] = useState(0);
  const streaming = useStreamConnected();
  const [changed, setChanged] = useState(0);
  useStreamEvents(
    (event) => id !== undefined && (event.id === id || event.flow === id),
    () => setChanged((n) => n + 1),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` and `changed` ask again
  useEffect(() => {
    if (!id) {
      setRun(undefined);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const poll = async () => {
      try {
        const current = await api.get<FlowRunDetail>(`${root}/flow-runs/${id}`);
        if (stopped) return;
        shownId.current = id;
        failures = 0;
        setRun(current);
        setError(undefined);
        setReconnecting(false);
        if (current.status === "running" && !streaming) timer = setTimeout(poll, 1500);
      } catch (caught) {
        if (stopped) return;
        const shown = shownId.current === id;
        if (shown) setReconnecting(true);
        else setError((caught as Error).message);
        // A run already shown is always asked for again; one never shown, only if it may pass.
        if (shown || mayPass(caught)) {
          failures += 1;
          timer = setTimeout(poll, retryAfter(failures));
        }
      }
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [root, id, tick, changed, streaming]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { run: run?.id === id ? run : undefined, error, reconnecting, refresh };
}

/** One flow run, on a time axis and on the flow's graph, refreshed while it is in progress. */
export function FlowRunView({
  root,
  id,
  link,
  header,
}: {
  root: string;
  id: string;
  link: string;
  /** Drawn in place of the page's own title, with the run and a way to read it again. */
  header?: (
    run: FlowRunDetail,
    refresh: () => void,
    flow: FlowDetail | undefined,
    reconnecting: boolean,
  ) => ReactNode;
}) {
  const { run, error, reconnecting, refresh } = useFlowRunLive(root, id);
  // The step shown is in the address, so a link to a failed step can go in a ticket.
  const [asked, setSelected] = useUrlParam("step", undefined, { push: true });
  // Timeline or graph: in the address, so a reload or a link keeps it.
  const [view, setView] = useUrlParam("view", "timeline");
  const flow = useLoad<FlowDetail>(run ? `${root}/flows/${run.flow}` : null);
  // The graph as it ran: the flow at this run's version, which may differ from today's.
  const drawn = useLoad<RunDefinition>(run ? `${root}/flow-runs/${id}/definition` : null);
  // Who may decide a waiting step is the approvals queue's own answer, asked before the
  // buttons are drawn: the same list "Decide" opens, and the list of everyone's for who decides.
  const hasApproval = run?.steps.some((step) => step.status === "waiting" && step.detail.title);
  const mine = useLoad<{ items: { flowRunId: string; node: string }[] }>(
    hasApproval ? `${root}/approvals?mine=true` : null,
  );
  const everyone = useLoad<{
    items: { flowRunId: string; node: string; approvers: { text: string } | null }[];
  }>(hasApproval ? `${root}/approvals` : null);

  if (error && !run) return <Notice tone="danger">{error}</Notice>;
  if (!run) return <Loading />;
  // The trigger first, then the steps as they began.
  const steps = run.steps
    .filter((step) => step.item === "")
    .sort((a, b) => Number(b.node === run.triggerNode) - Number(a.node === run.triggerNode));
  const statuses = Object.fromEntries(steps.map((step) => [step.node, step.state]));
  const failedStep = steps.find((step) => step.status === "failed" && !step.handled);
  // Opened with nothing chosen, the step that matters is shown: the one that failed,
  // or else the one going or waiting.
  const selected =
    asked ??
    failedStep?.node ??
    steps.find((step) => step.status === "running" || step.status === "waiting")?.node;
  const chosen = steps.find((step) => step.node === selected);
  const chosenNode = chosen ? (drawn.data ?? flow.data)?.nodes[chosen.node] : undefined;
  const scriptOfChosen = (chosenNode as { script?: unknown } | undefined)?.script;
  const chosenScript = typeof scriptOfChosen === "string" ? scriptOfChosen : undefined;
  const items = run.steps.filter((step) => step.node === selected && step.item !== "");
  const waitingApprovals = steps.filter((step) => step.status === "waiting" && step.detail.title);

  const decide = async (node: string, decision: "approve" | "reject", title: string) => {
    const comment = await ask.prompt({
      title: decision === "approve" ? `Approve “${title}”?` : `Reject “${title}”?`,
      ...(decision === "reject" ? { text: REJECTING } : {}),
      label: decision === "approve" ? "Note (optional)" : "Why is it rejected?",
      required: decision === "reject",
      multiline: true,
      action: decision === "approve" ? "Approve" : "Reject",
      danger: decision === "reject",
    });
    if (comment === null) return;
    try {
      await api.post(`${root}/flow-runs/${id}/approvals/${node}`, {
        decision,
        ...(comment ? { comment } : {}),
      });
      refresh();
    } catch (caught) {
      notify.error(caught);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {header ? (
        header(run, refresh, flow.data, reconnecting)
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Link to={`${link}/flows/${run.flow}`} className="text-action">
            {run.flow}
          </Link>
          <StatePill state={run.state} />
          <StateAnnouncer state={run.state} label={`Run of ${run.flow}`} />
          <Reconnecting show={reconnecting} />
          <span className="text-ink-muted">
            Started {when(run.createdAt)} {STARTED_ON[run.trigger.type] ?? `by ${run.trigger.type}`}
            , on bundle version {run.bundleVersion}
          </span>
        </div>
      )}
      {run.error ? (
        <Notice
          tone="danger"
          action={
            failedStep && failedStep.node !== selected ? (
              <Button size="small" onClick={() => setSelected(failedStep.node)}>
                Show {failedStep.node}
              </Button>
            ) : undefined
          }
        >
          {failedStep ? (
            <>
              <strong>
                Failed at{" "}
                <a
                  href={`?step=${encodeURIComponent(failedStep.node)}`}
                  onClick={(event) => {
                    event.preventDefault();
                    setSelected(failedStep.node);
                  }}
                  className="font-mono text-inherit"
                >
                  {failedStep.node}
                </a>
                :
              </strong>{" "}
              {failedStep.error?.message ?? run.error.message}
            </>
          ) : (
            <>
              <strong>The flow failed.</strong> {run.error.message}
            </>
          )}
        </Notice>
      ) : null}
      {waitingApprovals.map((step) => {
        const may = mine.data?.items.some((one) => one.flowRunId === id && one.node === step.node);
        const who = everyone.data?.items.find(
          (one) => one.flowRunId === id && one.node === step.node,
        )?.approvers?.text;
        return (
          <Notice
            key={step.node}
            tone="attention"
            action={
              may ? (
                <span className="flex gap-2">
                  <Button
                    size="small"
                    variant="primary"
                    onClick={() => decide(step.node, "approve", String(step.detail.title))}
                  >
                    Approve
                  </Button>
                  <Button
                    size="small"
                    onClick={() => decide(step.node, "reject", String(step.detail.title))}
                  >
                    Reject
                  </Button>
                </span>
              ) : undefined
            }
          >
            <strong>Waiting for approval:</strong> {String(step.detail.title)}
            {detailSummary(step.detail.detail) ? (
              <span className="ml-2 text-ink-muted">{detailSummary(step.detail.detail)}</span>
            ) : null}
            <span className="mt-1 block text-meta text-ink-muted">
              {mine.data
                ? may
                  ? "You may decide this."
                  : `You may not decide this${who ? `: it waits for ${who}` : ""}.`
                : mine.error
                  ? "You may not decide this."
                  : "Checking whether you may decide this…"}
            </span>
          </Notice>
        );
      })}
      {/* From 1920 px the timeline stands beside the chosen step's logs, input and output. */}
      <div className="flex flex-col gap-4 3xl:grid 3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] 3xl:items-start">
        <div className="min-w-0">
          <Tabs
            value={view}
            onChange={setView}
            label="Views of this run"
            tabs={[
              {
                id: "timeline",
                label: "Timeline",
                content: (
                  <Panel as="div" className="p-4">
                    {steps.length === 0 ? (
                      <p className="m-0 text-ink-muted">No step has started yet.</p>
                    ) : (
                      <Timeline
                        rows={steps.map((step) => timelineRow(step, run.createdAt))}
                        selected={selected}
                        onSelect={setSelected}
                        legend={{
                          wait: "Waiting for a worker",
                          run: "Running",
                          hold: "Waiting on purpose",
                        }}
                      />
                    )}
                  </Panel>
                ),
              },
              {
                id: "graph",
                label: "Graph",
                content:
                  drawn.data || flow.data ? (
                    <div className="flex flex-col gap-2">
                      {drawn.data?.changed ? (
                        <p className="m-0 text-meta text-ink-muted">
                          The flow has changed since this run. It is drawn as it ran, at version{" "}
                          {drawn.data.bundleVersion}.
                        </p>
                      ) : null}
                      <FlowCanvas
                        nodes={(drawn.data ?? flow.data)?.nodes ?? {}}
                        edges={(drawn.data ?? flow.data)?.edges ?? []}
                        layout={(drawn.data ?? flow.data)?.layout ?? {}}
                        direction={directionOf((drawn.data ?? flow.data)?.direction)}
                        statuses={statuses}
                        run={run}
                        selected={selected}
                        onSelect={setSelected}
                      />
                    </div>
                  ) : drawn.error && flow.error ? (
                    <ErrorState error={drawn.error} what="the graph" onRetry={drawn.reload} />
                  ) : (
                    <Loading />
                  ),
              },
            ]}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {chosen ? (
            <Panel aria-label={`Step ${chosen.node}`} className="flex flex-col gap-3  p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="m-0 flex items-center gap-2 text-title font-semibold">
                  <Code>{chosen.node}</Code>{" "}
                  <StatePill state={chosen.state} until={chosen.wakeAt} />
                  {chosen.outputName ? (
                    <span className="font-normal text-ink-muted">
                      took the case {chosen.outputName}
                    </span>
                  ) : null}
                </h2>
                {chosenScript ? (
                  <Link to={`${link}/scripts/edit/${chosenScript}`} className="text-meta">
                    Open script {chosenScript}
                  </Link>
                ) : null}
              </div>
              {chosen.decided ? (
                <p className="m-0 break-words text-body-sm text-ink-muted">{chosen.decided}.</p>
              ) : null}
              <div className="mb-3">
                <Facts
                  facts={[
                    { label: "Started", value: <Time value={chosen.startedAt} /> },
                    {
                      label: "Waited for a worker",
                      value:
                        chosen.pickedUpAt &&
                        Date.parse(chosen.pickedUpAt) - Date.parse(chosen.startedAt) >= 100
                          ? duration(Date.parse(chosen.pickedUpAt) - Date.parse(chosen.startedAt))
                          : "",
                    },
                    {
                      label: "Ran",
                      value: chosen.finishedAt
                        ? duration(
                            Date.parse(chosen.finishedAt) -
                              Date.parse(chosen.pickedUpAt ?? chosen.startedAt),
                          )
                        : "In progress",
                    },
                    { label: "Run ID", value: chosen.runId ?? "", code: true },
                  ]}
                />
              </div>
              {chosen.error ? (
                <p className="m-0 text-danger">
                  {chosen.error.message}
                  {chosen.handled ? (
                    <span className="text-ink-muted">
                      {" "}
                      The flow carried on down its error path.
                    </span>
                  ) : null}
                </p>
              ) : null}
              {chosen.error && chosen.runId ? (
                <StepDiagnosis root={root} link={link} runId={chosen.runId} />
              ) : null}
              {chosen.input !== undefined && chosen.input !== null ? (
                <ResultView label={`Input of ${chosen.node}`} value={chosen.input} />
              ) : null}
              {chosen.wakeAt && chosen.status === "waiting" ? (
                <p className="mt-0 text-ink-muted">Waits until {when(chosen.wakeAt)}.</p>
              ) : null}
              {chosen.copiedFrom ? (
                <Notice tone="plain">
                  Kept from{" "}
                  <Link to={`${link}/runs/${chosen.copiedFrom.flowRunId}`}>
                    the run this one retries
                  </Link>
                  : it was not run again.
                  {chosen.copiedFrom.runId ? (
                    <>
                      {" "}
                      <Link to={`${link}/runs/${chosen.copiedFrom.runId}`}>Its script run</Link>.
                    </>
                  ) : null}
                </Notice>
              ) : null}
              {chosen.runId ? (
                <div className="mb-3 flex flex-col gap-2">
                  <StepLogs root={root} runId={chosen.runId} />
                  <Link to={`${link}/runs/${chosen.runId}`} className="text-meta">
                    Open this step's run
                  </Link>
                </div>
              ) : null}
              {chosen.childFlowRunId ? (
                <p className="mt-0">
                  <Link to={`${link}/runs/${chosen.childFlowRunId}`} className="text-action">
                    See the flow run this step started
                  </Link>
                </p>
              ) : null}
              {items.length > 0 ? (
                <p className="mt-0 text-ink-muted">
                  {items.filter((item) => item.status === "succeeded").length} of {items.length}{" "}
                  items done.
                </p>
              ) : null}
              {chosen.status === "succeeded" ? (
                <ResultView label={`Output of ${chosen.node}`} value={chosen.output} />
              ) : null}
            </Panel>
          ) : (
            <p className="m-0 text-ink-muted">
              Choose a step to see what it was given and produced.
            </p>
          )}
          <Panel
            aria-label="The flow's input and output"
            className="grid gap-3  p-4 md:grid-cols-2"
          >
            <div className="flex min-w-0 flex-col gap-3">
              <RoundedInputNote trigger={run.trigger} />
              <ResultView label="Flow input" value={run.input} />
            </div>
            <ResultView label="Flow output" value={run.output} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

/** The flow as a run ran it. */
interface RunDefinition extends Pick<FlowDetail, "nodes" | "edges" | "layout" | "direction"> {
  bundleVersion: number;
  changed: boolean;
}

/** What went wrong in a failed code step, and what to do: the run's own diagnosis. */
function StepDiagnosis({ root, link, runId }: { root: string; link: string; runId: string }) {
  const insight = useLoad<{ diagnosis: { cause: string; next: string; section?: string } | null }>(
    `${root}/runs/${runId}/insight`,
  );
  const diagnosis = insight.data?.diagnosis;
  if (!diagnosis) return null;
  return (
    <Notice
      tone="attention"
      action={
        diagnosis.section ? (
          <Button size="small" onClick={() => navigate(`${link}/${diagnosis.section}`)}>
            Open {diagnosis.section}
          </Button>
        ) : undefined
      }
    >
      <strong>{diagnosis.cause}</strong> {diagnosis.next}
    </Notice>
  );
}

/** The log of the script run a step started, where the step is shown. */
export function StepLogs({ root, runId }: { root: string; runId: string }) {
  const { run, lines, earlier, error, reconnecting } = useLiveRun(root, runId);
  if (error && !run) return <Notice tone="danger">{error}</Notice>;
  const active = run?.state === "queued" || run?.state === "running";
  const logFile = `${runId.slice(-12)}.log`;
  const wholeLog = wholeLogDownload(root, runId, logFile, earlier);
  return (
    <div className="flex flex-col gap-2">
      <Reconnecting show={reconnecting} />
      <LogWindowNote earlier={earlier} onDownload={wholeLog} />
      <LogViewer
        lines={lines}
        firstLine={earlier + 1}
        live={active}
        onDownload={wholeLog}
        fileName={logFile}
        empty={
          !run ? "Loading…" : active ? "Waiting for the first line…" : "The step logged nothing."
        }
      />
    </div>
  );
}
