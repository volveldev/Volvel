/**
 * A pipeline run's page (#406): the cascade as a list and as a graph, each model's result on it,
 * and the model run chosen, with what it read and wrote, its tests and a few of the rows that
 * failed them, the statement that ran and why it stopped. Its address names the model run
 * chosen (`…/pipeline-runs/<id>/models/<model run id>`), so a link can point at one model.
 *
 * Built as a flow run's page is (`RunPage.tsx`, `FlowRunView`), so the two do not drift apart
 * (POLISH-002): the same header, palette commands and re-run menu; a failure said above the
 * steps with a way to show the step; a list and a graph of the steps in tabs kept in the address;
 * and the step chosen beside them from 1920 px, below them under it.
 */
import { runShortTitle, runTitle, runTitleText } from "@volvel/manifest";
import { Button, type LogLine, LogViewer, Menu, Notice, Tabs } from "@volvel/ui";
import type { Edge } from "@xyflow/react";
import { ChevronDown, CircleX, Copy, Network, RotateCcw } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { api, useLoad } from "../api.ts";
import { ask, copyText, notify } from "../ask.tsx";
import { useNeeds } from "../kit/Can.tsx";
import { CopyIcon } from "../kit/copy.tsx";
import { Current } from "../kit/current.ts";
import { DataTable } from "../kit/DataTable.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { between, count, counted, listOf } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { KeyValues, Panel } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import {
  historyWritten,
  modelRunState,
  WindowAt,
  WindowRead,
  WriteModeSentence,
} from "../kit/pipelines.tsx";
import { Code, type RunState, type State, StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Breakable } from "../kit/Truncate.tsx";
import { useRecordRecent } from "../recent.ts";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { CanvasFrame } from "../screens/CanvasFrame.tsx";
import {
  type CanvasNode,
  NodeRuns,
  type PipelineCardData,
  pipelineCardName,
} from "../screens/FlowCanvasParts.tsx";
import { NotFound } from "../screens/NotFound.tsx";
import { RunHeader } from "../screens/RunPage.tsx";
import { type PipelineRetry, pipelineAgain, pipelineAgainCurl } from "../screens/runAgain.ts";
import { useStreamConnected } from "../stream.ts";
import { BackfillProgress } from "./BackfillProgress.tsx";
import { rowsWritten, startedBy, TestResultItem, testsSaid } from "./DerivedTable.tsx";
import type { DrawnGraph, ModelGraphAnswer } from "./graph.ts";
import { drawnSize } from "./graph.ts";
import { usePartitionRuns } from "./ModelBackfill.tsx";
import { folderOf } from "./model.ts";
import { PartitionGrid } from "./PartitionGrid.tsx";
import { gridOfRun } from "./partitions.ts";
import { FitsWhenChanged, usePipelineLayout } from "./pipelineLayout.tsx";
import { pipelineHref } from "./pipelineRows.ts";
import {
  askedFor,
  CANCEL_PIPELINE_RUN,
  MODEL_RUN_ENDED,
  MODEL_RUN_RETRIED,
  type ModelRun,
  modelRunName,
  modelRunsNamed,
  movedOut,
  type PipelineRun,
  type PipelineRunDetail,
  poolWords,
  rangeWords,
  retriedModels,
  sliceDays,
} from "./runs.ts";
import { groupBoxes, runGroups, runGroupWords, type TitledPipeline } from "./subPipelines.ts";

export function PipelineRunPage({
  root,
  link,
  id,
  modelRunId,
}: {
  root: string;
  link: string;
  id: string;
  /** The model run chosen by the address, if any. */
  modelRunId?: string | undefined;
}) {
  return (
    // A run page sits where lists sit, which do not scroll as a whole: it scrolls itself.
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
      <PipelineRunView root={root} link={link} id={id} modelRunId={modelRunId} />
    </div>
  );
}

/** Which model run is shown when the address names none: the one that matters. */
function firstToShow(runs: readonly ModelRun[]): ModelRun | undefined {
  return (
    runs.find((one) => one.status === "failed" || one.status === "tests_failed") ??
    runs.find((one) => one.status === "running") ??
    runs.find((one) => one.status === "queued" || one.status === "waiting") ??
    runs[0]
  );
}

function PipelineRunView({
  root,
  link,
  id,
  modelRunId,
}: {
  root: string;
  link: string;
  id: string;
  modelRunId: string | undefined;
}) {
  const streaming = useStreamConnected();
  // The event stream says when a model run of it changes; while it is down, it is asked again.
  const found = useLoad<PipelineRunDetail>(`${root}/pipeline-runs/${id}`, {
    every: streaming ? undefined : 3000,
  });
  const [, tenantId, workspaceId] = /^\/tenants\/([^/]+)\/workspaces\/([^/]+)/.exec(root) ?? [];
  useRecordRecent(tenantId, workspaceId, found.data ? "pipeline_run" : undefined, id);
  // List or graph: in the address, so a reload or a link keeps it. A phone has both, as a flow
  // run's page has (#506), and opens on the list, as every width does. A backfill also has its
  // slices as a grid of models by partitions (#529).
  const [view, setView] = useUrlParam<"list" | "graph" | "slices">("view", "list");
  const grid = useMemo(
    () => (found.data ? gridOfRun(found.data.pipelineRun, found.data.modelRuns) : undefined),
    [found.data],
  );
  // A range of its cells is a backfill of it, in the backfill's sheet (#530).
  const runs = usePartitionRuns(root, link, grid?.rows[0]?.model);
  // The pipelines' titles, to name each group when the run spans more than one (#763).
  const spans =
    found.data !== undefined &&
    new Set(found.data.modelRuns.map((one) => folderOf(one.path))).size > 1;
  const titles = useLoad<ModelGraphAnswer>(spans ? `${root}/models/graph` : null);
  const pipelines: TitledPipeline[] = titles.data?.pipelines ?? [];

  if (found.error?.status === 404 && !found.data) {
    return <NotFound home={`${link}/runs?kind=model`} homeLabel="Go to the runs of models" />;
  }
  if (found.error && !found.data) {
    return <ErrorState error={found.error} what="this run" onRetry={found.reload} />;
  }
  if (!found.data) return <Loading what="the run" />;
  const { pipelineRun: run, modelRuns } = found.data;
  const asked = modelRunId ? modelRuns.find((one) => one.id === modelRunId) : undefined;
  const chosen = asked ?? firstToShow(modelRuns);
  const failed = modelRuns.find((one) => one.status === "failed" || one.status === "tests_failed");
  const pick = (one: ModelRun) =>
    navigate(`${link}/pipeline-runs/${id}/models/${one.id}${location.search}`);
  const reconnecting = Boolean(found.error);

  return (
    <div className="flex flex-col gap-5">
      <PipelineRunHeader
        root={root}
        link={link}
        run={run}
        modelRuns={modelRuns}
        refresh={() => void found.reload()}
        reconnecting={reconnecting}
      />
      {modelRunId && !asked ? (
        <Notice tone="attention">
          The model run in the address is not part of this run.{" "}
          {chosen ? `Showing ${modelRunName(chosen)} instead.` : null}
        </Notice>
      ) : null}
      {run.status === "failed" && failed ? (
        <Notice
          tone="danger"
          action={
            failed.id !== chosen?.id ? (
              <Button size="small" onClick={() => pick(failed)}>
                Show {modelRunName(failed)}
              </Button>
            ) : undefined
          }
        >
          <strong>
            Failed at{" "}
            <Link to={`${link}/pipeline-runs/${id}/models/${failed.id}`} className="font-mono">
              {modelRunName(failed)}
            </Link>
            :
          </strong>{" "}
          {failed.error?.message ?? run.error}
        </Notice>
      ) : run.error ? (
        <Notice tone={run.status === "failed" ? "danger" : "info"}>{run.error}</Notice>
      ) : null}
      {/* A backfill's slices counted as they end (#530); drawn in the Slices view (#529). */}
      <BackfillProgress
        run={run}
        modelRuns={modelRuns}
        onShowSlices={grid && view !== "slices" ? () => setView("slices") : undefined}
      />
      {/* From 1920 px the cascade stands beside the model run chosen. */}
      <div className="flex flex-col gap-4 3xl:grid 3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] 3xl:items-start">
        <div className="min-w-0">
          <Tabs
            value={view === "slices" && !grid ? "list" : view}
            onChange={(next) => setView(next === "list" ? undefined : (next as "graph" | "slices"))}
            label="Views of this run"
            tabs={[
              {
                id: "list",
                label: "List",
                content: (
                  <div className="pt-3">
                    <CascadeGroups
                      link={link}
                      id={id}
                      runs={modelRuns}
                      chosen={chosen?.id}
                      onPick={pick}
                      pipelines={pipelines}
                      top={run.pipeline ?? undefined}
                    />
                  </div>
                ),
              },
              {
                id: "graph",
                label: "Graph",
                content: (
                  <div className="pt-3">
                    <CascadeGraph
                      runs={modelRuns}
                      chosen={chosen?.path}
                      onPick={pick}
                      pipelines={pipelines}
                      top={run.pipeline ?? undefined}
                    />
                  </div>
                ),
              },
              ...(grid
                ? [
                    {
                      id: "slices",
                      label: "Slices",
                      content: (
                        <div className="pt-3">
                          <PartitionGrid
                            label="The slices of this backfill, by model"
                            grain={grid.grain}
                            columns={grid.columns}
                            rows={grid.rows}
                            root={root}
                            link={link}
                            // On this page, a slice's run is this run's: it stays on the grid.
                            runHref={(cell) =>
                              `${link}/pipeline-runs/${id}/models/${cell.modelRunId}${location.search}`
                            }
                            heading={
                              <span className="text-meta text-ink-muted">
                                {run.range ? rangeWords(run.range) : null}, newest first
                              </span>
                            }
                            onRun={runs.onRun}
                          />
                          {runs.sheets}
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {chosen ? (
            <ModelRunPanel
              root={root}
              link={link}
              run={run}
              modelRun={chosen}
              modelRuns={modelRuns}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The header, the palette's commands for this run, and cancel and run again. */
function PipelineRunHeader({
  root,
  link,
  run,
  modelRuns,
  refresh,
  reconnecting,
}: {
  root: string;
  link: string;
  run: PipelineRun;
  modelRuns: ModelRun[];
  refresh: () => void;
  reconnecting: boolean;
}) {
  const may = useNeeds({ base: root, permission: "model_run:write", what: "this run" });
  const live = run.finishedAt === null;
  const retried = retriedModels(modelRuns);
  // A backfill's retry runs only the slices that did not succeed (decision 0019 §8): said so.
  const retriedRuns = modelRuns.filter((one) => MODEL_RUN_RETRIED.includes(one.status));
  const retriedSlices = retriedRuns.filter((one) => one.slice).length;
  const retriedWhole = retriedRuns.length - retriedSlices;
  const retryLabel =
    run.range && retriedSlices > 0
      ? `Retry the slices that did not succeed (${counted(retriedSlices, "slice")}${
          retriedWhole > 0 ? ` and ${counted(retriedWhole, "model")}` : ""
        })`
      : `Retry what failed (${counted(retried.length, "model")})`;
  const started = (next: string) => navigate(`${link}/pipeline-runs/${next}`);
  // What the run is titled by (#812): a run of a whole pipeline by the pipeline, with its path.
  const named = runTitle(run);
  const whereFrom = named.pipeline
    ? pipelineHref(link, named.path)
    : objectHref(link, "model", run.model);
  const again = (choice: PipelineRetry, models?: string[]) =>
    pipelineAgain(
      {
        root,
        id: run.id,
        target: runTitleText(run),
        models,
        started,
        fullRefresh: run.fullRefresh === true,
      },
      choice,
    );

  const cancel = async () => {
    const sure = await ask.confirm({
      title: "Cancel this run?",
      text: CANCEL_PIPELINE_RUN,
      action: "Cancel run",
      cancel: "Keep running",
      danger: true,
    });
    if (!sure) return;
    await api
      .post(`${root}/pipeline-runs/${run.id}/cancel`)
      .then(() => notify.info("Canceled. Models that were waiting will not run."))
      .catch(notify.error);
    refresh();
  };

  return (
    <>
      <Current
        object={{
          heading: "This run",
          commands: [
            ...(live
              ? [
                  {
                    key: "cancel",
                    label: "Cancel this run",
                    icon: CircleX,
                    danger: true,
                    run: cancel,
                  },
                ]
              : [
                  ...(retried.length > 0
                    ? [
                        {
                          key: "retry",
                          label: run.range
                            ? "Retry the slices that did not succeed"
                            : "Retry what failed",
                          icon: RotateCcw,
                          run: () => again({ only: "failed" }, retried),
                        },
                      ]
                    : []),
                  {
                    key: "rerun",
                    label: "Run again as asked",
                    icon: RotateCcw,
                    run: () => again({}, modelRunsNamed(modelRuns)),
                  },
                ]),
            {
              key: "edit",
              label: named.pipeline
                ? `Open the pipeline ${runShortTitle(run)}`
                : `Open ${run.model} in the editor`,
              icon: Network,
              run: () => navigate(whereFrom),
            },
            {
              key: "copy",
              label: "Copy the run ID",
              icon: Copy,
              run: () => copyText(run.id, "Run ID copied."),
            },
          ],
          pin: {
            kind: "pipeline_run",
            ref: run.id,
            id: run.id,
            workspaceId: root.split("/workspaces/")[1]?.split("/")[0] ?? null,
            title: runTitleText(run),
          },
        }}
      />
      <RunHeader
        reconnecting={reconnecting}
        link={link}
        id={run.id}
        // A run of a whole pipeline is titled by the pipeline, and leads to it (#812).
        path={named.path}
        named={named.title}
        pathLink={whereFrom}
        // A pipeline run is running, succeeded, failed or canceled: each a run's state.
        state={modelRunState(run.status) as RunState}
        timing={
          <Elapsed from={run.createdAt} to={run.finishedAt} className="text-code text-ink-muted" />
        }
        started={startedBy({ trigger: run.trigger, from: run.from })}
        version={run.bundleVersion}
        tags={[]}
        related={
          <>
            <span className="text-ink-muted">
              {askedFor(run) === run.model ? "This model alone" : `Asked for ${askedFor(run)}`}
            </span>
            {run.retryOf ? (
              <Link to={`${link}/pipeline-runs/${run.retryOf}`}>Retry of a run</Link>
            ) : null}
            {movedOut(run).length > 0 ? (
              <span className="min-w-0 break-words text-ink-muted">
                Not run, because {movedOut(run).length === 1 ? "it is" : "they are"} not in this
                pipeline now: {movedOut(run).join(", ")}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {may.can ? null : <span className="text-meta text-ink-muted">{may.reason}</span>}
            {live ? (
              <fieldset disabled={!may.can} className="contents">
                <Button size="small" variant="danger" onClick={cancel}>
                  Cancel run
                </Button>
              </fieldset>
            ) : (
              <fieldset disabled={!may.can} className="contents">
                <Menu
                  label={
                    <span className="flex items-center gap-1.5">
                      <RotateCcw aria-hidden="true" size={14} /> Re-run
                      <ChevronDown aria-hidden="true" size={14} />
                    </span>
                  }
                  triggerClassName="flex h-8 items-center rounded-control border border-line-control px-3 text-meta hover:bg-surface"
                  align="end"
                  items={[
                    ...(retried.length > 0
                      ? [
                          {
                            label: `${retryLabel}…`,
                            onSelect: () => void again({ only: "failed" }, retried),
                          },
                        ]
                      : []),
                    {
                      label: "Again, as asked…",
                      onSelect: () => void again({}, modelRunsNamed(modelRuns)),
                    },
                  ]}
                />
              </fieldset>
            )}
            <CopyIcon
              value={pipelineAgainCurl(root, run.id)}
              label="Copy as curl: run this again as asked"
            />
          </>
        }
      />
    </>
  );
}

/** How long a model run took, or where it stands, in a few words for its card. */
function timingWord(one: ModelRun): string {
  if (one.status === "running") return "Running";
  if (one.status === "waiting")
    return one.waitingFor ? "Waiting its turn" : "Waiting for its inputs";
  if (one.status === "queued") return "Queued";
  if (one.startedAt && one.finishedAt) return `Took ${between(one.startedAt, one.finishedAt)}`;
  return "Did not run";
}

/** What a model run wrote, as the list and its card say it: nothing until it has ended. */
const wroteWords = (one: ModelRun) =>
  MODEL_RUN_ENDED.includes(one.status) ? rowsWritten(one.rows) : "";

/** How its tests went, or that none ran. */
const testWords = (one: ModelRun) =>
  one.tests && one.tests.length > 0 ? testsSaid(one.tests) : "No tests ran";

/** The cascade as a table in run order: the keyboard's form of the graph, first at every width. */
/**
 * The list of a run that spans a pipeline and its sub-pipelines, or more than one pipeline (#763):
 * a section for each pipeline, nested, with its title and its count, each with its model runs in
 * run order. The graph frames the same groups (POLISH-002). A run in one pipeline is one list.
 */
function CascadeGroups({
  link,
  id,
  runs,
  chosen,
  onPick,
  pipelines,
  top,
}: {
  link: string;
  id: string;
  runs: ModelRun[];
  chosen: string | undefined;
  onPick: (one: ModelRun) => void;
  pipelines: readonly TitledPipeline[];
  top: string | undefined;
}) {
  const pathOf = useMemo(() => new Map(runs.map((one) => [one.id, modelRunName(one)])), [runs]);
  const groups = useMemo(
    () => runGroups(runs, (one) => folderOf(one.path), pipelines, top),
    [runs, pipelines, top],
  );
  if (groups.length === 1 && groups[0]?.groups.length === 0) {
    return (
      <CascadeList
        link={link}
        id={id}
        runs={runs}
        chosen={chosen}
        onPick={onPick}
        pathOf={pathOf}
      />
    );
  }
  const section = (group: (typeof groups)[number]): ReactNode => {
    const titled = group.path !== "" && group.name !== group.path;
    return (
      <section
        key={group.path || "~"}
        aria-label={`${group.depth > 0 ? "Sub-pipeline" : "Pipeline"} ${group.name}`}
        data-run-list-group={group.path}
        className={`flex min-w-0 flex-col gap-2 ${group.depth > 0 ? "border-line border-l-2 ps-3 md:ps-4" : ""}`}
      >
        <h3 className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-body-sm font-semibold text-ink">
          <span className={titled ? "[overflow-wrap:anywhere]" : "break-all font-mono"}>
            {group.name}
          </span>
          {titled ? (
            <span className="break-all font-mono text-code-sm font-normal text-ink-subtle">
              {group.path}
            </span>
          ) : null}
          <span className="text-meta font-normal text-ink-muted">
            {runGroupWords(group, (one) => one.path)}
          </span>
        </h3>
        {group.items.length > 0 ? (
          <CascadeList
            link={link}
            id={id}
            runs={group.items}
            chosen={chosen}
            onPick={onPick}
            pathOf={pathOf}
            label={`Model runs of ${group.name}, in run order`}
          />
        ) : null}
        {group.groups.map(section)}
      </section>
    );
  };
  return <div className="flex flex-col gap-4">{groups.map(section)}</div>;
}

function CascadeList({
  link,
  id,
  runs,
  chosen,
  onPick,
  pathOf,
  label = "Model runs in run order",
}: {
  link: string;
  id: string;
  runs: ModelRun[];
  chosen: string | undefined;
  onPick: (one: ModelRun) => void;
  /** Each model run's model, by its ID, across the whole run. */
  pathOf: ReadonlyMap<string, string>;
  label?: string;
}) {
  return (
    <DataTable<ModelRun>
      label={label}
      framed
      rows={runs}
      rowKey={(one) => one.id}
      selected={chosen}
      onOpen={onPick}
      href={(one) => `${link}/pipeline-runs/${id}/models/${one.id}`}
      empty={{ title: "No model to run", text: "This run asked for no model that is deployed." }}
      columns={[
        {
          header: "Model",
          cell: (one) => (
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-mono text-code break-words">
                <Breakable>{modelRunName(one)}</Breakable>
              </span>
              {one.after.length > 0 ? (
                <span className="text-meta text-ink-muted break-words">
                  <Breakable>{`After ${listOf(one.after.map((after) => pathOf.get(after) ?? after))}`}</Breakable>
                </span>
              ) : null}
            </span>
          ),
        },
        {
          header: "Status",
          width: "w-[9rem]",
          cell: (one) => <StatePill state={modelRunState(one.status)} />,
        },
        {
          header: "Rows written",
          priority: 2,
          cell: (one) => <span className="text-ink-muted">{wroteWords(one)}</span>,
        },
        {
          header: "Tests",
          priority: 3,
          cell: (one) =>
            one.tests && one.tests.length > 0 ? (
              testsSaid(one.tests)
            ) : (
              <span className="text-ink-subtle">None ran</span>
            ),
        },
        {
          header: "Took",
          priority: 2,
          align: "end",
          width: "w-[6rem]",
          cell: (one) =>
            one.startedAt ? (
              <Elapsed from={one.startedAt} to={one.finishedAt} className="text-ink-muted" />
            ) : (
              ""
            ),
        },
      ]}
    />
  );
}

/**
 * Each model's run that the graph shows: in a backfill, which has a run of a model for each slice,
 * the one that matters (as the page chooses one), with every slice of the model beside it.
 */
function perModel(runs: ModelRun[]): { one: ModelRun; slices: ModelRun[] }[] {
  const byPath = new Map<string, ModelRun[]>();
  for (const one of runs) byPath.set(one.path, [...(byPath.get(one.path) ?? []), one]);
  return [...byPath.values()].map((mine) => ({
    one: firstToShow(mine) as ModelRun,
    slices: mine.filter((each) => each.slice),
  }));
}

/** The cascade on the flow canvas (decision 0015): each model's card with its run's result. */
function CascadeGraph({
  runs: all,
  chosen,
  onPick,
  pipelines,
  top,
}: {
  runs: ModelRun[];
  chosen: string | undefined;
  onPick: (one: ModelRun) => void;
  pipelines: readonly TitledPipeline[];
  top: string | undefined;
}) {
  // A model is one card, however many slices of it a backfill runs.
  const models = useMemo(() => perModel(all), [all]);
  const runs = useMemo(() => models.map((model) => model.one), [models]);
  const byPath = useMemo(() => new Map(runs.map((one) => [one.path, one])), [runs]);
  /** Where a model's slices are: "12 of 31 slices done". */
  const sliceWords = useMemo(
    () =>
      new Map(
        models.map(({ one, slices }) => {
          const done = slices.filter((each) => each.status === "succeeded").length;
          const word =
            slices.length === 0
              ? undefined
              : `${count(done)} of ${counted(slices.length, "slice")} done`;
          return [one.path, word] as const;
        }),
      ),
    [models],
  );
  // The shape only: what is drawn is laid out again only when the models or their order change.
  // A model's runs are the same model: its shape is what its models read.
  const pathOf = new Map(all.map((one) => [one.id, one.path]));
  const shape = [
    ...new Set(
      all.map(
        (one) =>
          `${one.path}<${one.after
            .map((after) => pathOf.get(after))
            .filter((from) => from !== one.path)
            .join(",")}`,
      ),
    ),
  ].join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: laid out by its shape, not its statuses
  const graph = useMemo<DrawnGraph>(() => {
    // What each model reads in this run, by any of its runs: a slice's own slice before it is not.
    const reads = new Map<string, Set<string>>();
    for (const one of all) {
      for (const after of one.after) {
        const from = pathOf.get(after);
        if (from && from !== one.path)
          reads.set(one.path, (reads.get(one.path) ?? new Set()).add(from));
      }
    }
    return {
      nodes: runs.map((one) => ({
        id: one.path,
        type: "model" as const,
        node: {
          id: one.path,
          kind: "model" as const,
          folder: folderOf(one.path),
          rows: null,
          place: null,
          draft: null,
          reads: [],
          readBy: [],
        },
      })),
      edges: runs.flatMap((one) =>
        [...(reads.get(one.path) ?? [])].map((from) => ({ from, to: one.path, draft: false })),
      ),
    };
  }, [shape]);
  const positions = usePipelineLayout(graph, top);
  const statuses = useMemo(
    () => new Map(runs.map((one) => [one.path, { state: modelRunState(one.status) as State }])),
    [runs],
  );
  const nodes = useMemo<CanvasNode[]>(() => {
    if (!positions) return [];
    // Each pipeline of the run framed with its title, a sub-pipeline inside its parent (#763).
    const frames: CanvasNode[] = groupBoxes(
      graph.nodes.flatMap((node) => {
        const at = positions[node.id];
        return at ? [{ id: node.id, folder: node.node.folder, ...at, ...drawnSize(node) }] : [];
      }),
      pipelines,
      top,
    ).map((box) => ({
      id: `group:${box.path}`,
      type: "pipelineGroup",
      position: { x: box.x, y: box.y },
      data: { id: `group:${box.path}`, node: box as never },
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -1 + box.depth,
      style: { width: box.width, height: box.height },
    }));
    return [
      ...frames,
      ...runs.flatMap((one) => {
        const at = positions[one.path];
        if (!at) return [];
        const card: PipelineCardData = {
          type: "model",
          name: one.path,
          starts: [sliceWords.get(one.path) ?? timingWord(one)],
          writeMode: one.writeMode,
          built: true,
          ran: { rows: wroteWords(one) || "Nothing written yet", tests: testWords(one) },
        };
        return [
          {
            id: one.path,
            type: "model",
            position: at,
            data: { id: one.path, node: card as never },
            selected: chosen === one.path,
            draggable: false,
            ariaLabel: pipelineCardName(card, statuses.get(one.path)?.state),
            zIndex: 10,
          },
        ];
      }),
    ];
  }, [runs, positions, chosen, statuses, sliceWords, graph, pipelines, top]);
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: `${edge.from}->${edge.to}`,
        source: edge.from,
        target: edge.to,
        type: "flow",
        ariaLabel: `${edge.to} reads ${edge.from}`,
      })),
    [graph],
  );
  if (!positions) return <Loading what="the graph" />;
  return (
    <div className="flex flex-col gap-2">
      <NodeRuns.Provider value={statuses}>
        <CanvasFrame
          nodes={nodes}
          edges={edges}
          label="The models of this run, in the order they run"
          height={Math.min(560, Math.max(280, 140 + 110 * Math.min(runs.length, 4)))}
          testId="pipeline-run-graph"
          selectable
          edgesFocusable={false}
          onNodesChange={(changes) => {
            for (const change of changes.toArray()) {
              const one = change.type === "select" && change.selected && byPath.get(change.id);
              if (one) onPick(one);
            }
          }}
        >
          <FitsWhenChanged token={shape} testId="pipeline-run-graph" />
        </CanvasFrame>
      </NodeRuns.Provider>
      <p className="m-0 text-meta text-ink-muted">
        A model runs after the models it reads. Choose one to see its run; the List says the same
        for the keyboard.
      </p>
    </div>
  );
}

/** Where a model run stands, when that needs saying beside its status. */
function StandingNotice({ one, pathOf }: { one: ModelRun; pathOf: Map<string, string> }) {
  const message = one.error?.message;
  switch (one.status) {
    case "failed":
    case "tests_failed":
      return (
        <div className="flex flex-col gap-2 rounded-panel border border-danger/40 bg-danger-soft/40 p-3">
          <span className="flex items-center gap-2 font-medium text-danger">
            <CircleX aria-hidden="true" size={14} />{" "}
            {one.status === "tests_failed" ? "Why its rows were not kept" : "Why it failed"}
          </span>
          <p className="m-0 break-words whitespace-pre-wrap">
            {message ?? "It stopped without saying why."}
          </p>
          {one.error?.location ? (
            <span className="text-meta">
              Thrown at{" "}
              <Code wrap>
                {one.error.location.file}:{one.error.location.line}
              </Code>
            </span>
          ) : null}
          {one.error?.stack ? (
            <details>
              <summary className="cursor-pointer text-meta">Where in its code</summary>
              <pre
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
                tabIndex={0}
                className="m-0 mt-2 max-h-60 overflow-auto rounded-control border border-line bg-sunken p-3 font-mono text-code whitespace-pre"
              >
                {one.error.stack}
              </pre>
            </details>
          ) : null}
        </div>
      );
    case "blocked":
      return (
        <Notice tone="attention">
          {message ?? "A model it reads did not succeed, so it was not run."}
        </Notice>
      );
    case "skipped":
      return <Notice tone="info">{message ?? "It is paused, so it was not run."}</Notice>;
    case "succeeded":
      // Its rows are there, and something about the run is not known, such as how many.
      return message ? <Notice tone="attention">{message}</Notice> : null;
    case "cancelled":
      return (
        <Notice tone="info">
          {message ?? "The run was canceled before it ended. Its table keeps the rows it had."}
        </Notice>
      );
    case "waiting": {
      if (one.waitingFor)
        return (
          <Notice tone="info">
            Another run of this model is going: it starts when that one ends. A model runs once at a
            time.
          </Notice>
        );
      const inputs = one.after.map((after) => pathOf.get(after) ?? after);
      return (
        <Notice tone="info">
          It starts when {listOf(inputs)}, which it reads, {inputs.length === 1 ? "has" : "have"}{" "}
          succeeded in this run.
        </Notice>
      );
    }
    case "queued":
      // An extract waits for a worker to read its source (decision 0018 §1).
      if (one.snapshot)
        return (
          <Notice tone="info">
            Waiting for a worker to read{" "}
            <Code wrap>
              {one.snapshot.source}.{one.snapshot.table}
            </Code>
            . A busy worker takes it when it is free. After 10 minutes with no worker connected, the
            run fails, and its table keeps the rows it had.
          </Notice>
        );
      if (one.work?.status === "queued")
        return (
          <Notice tone="info">
            Waiting for a worker of {poolWords(one.work.pool)} to take its code. A busy worker takes
            it when it is free. After 10 minutes with no worker connected, the run fails.
          </Notice>
        );
      return (
        <Notice tone="info">
          Queued: it starts when the workspace runs fewer models than it may at once.
        </Notice>
      );
    case "running":
      // Its database has not said yet if it kept the rows.
      if (message) return <Notice tone="attention">{message}</Notice>;
      if (one.snapshot && one.snapshot.at === null)
        return (
          <Notice tone="info">
            A worker is reading{" "}
            <Code wrap>
              {one.snapshot.source}.{one.snapshot.table}
            </Code>{" "}
            in one snapshot. Readers of its table see the rows it had until the run ends.
          </Notice>
        );
      if (one.work && one.work.attempt > 1)
        return (
          <Notice tone="info">
            Attempt {one.work.attempt} of {one.work.maxAttempts}: the last one failed, so its code
            runs again from the start. Nothing of the last attempt is written.
          </Notice>
        );
      return null;
    default:
      return null;
  }
}

/** One model's run: what it read and wrote, its tests, the statement that ran, and retry. */
function ModelRunPanel({
  root,
  link,
  run,
  modelRun: one,
  modelRuns,
}: {
  root: string;
  link: string;
  run: PipelineRun;
  modelRun: ModelRun;
  modelRuns: ModelRun[];
}) {
  const may = useNeeds({ base: root, permission: "model_run:write", what: "this run" });
  const pathOf = new Map(modelRuns.map((each) => [each.id, modelRunName(each)]));
  const slice = one.slice ?? undefined;
  // What reads it in this run, directly or not: what "Retry from here" runs with it. A slice's
  // are the same slice of the models that read it, as the server picks them, not its slices after.
  const below = useMemo(() => {
    const picked = new Set(
      modelRuns
        .filter((each) => each.path === one.path && (!slice || each.slice?.at === slice.at))
        .map((each) => each.id),
    );
    // A model run whole waits for the last slice of what it reads: it runs again for any of them.
    const paths = new Set([one.path]);
    const runPath = new Map(modelRuns.map((each) => [each.id, each.path]));
    for (const each of modelRuns) {
      if (slice && each.slice && each.slice.at !== slice.at) continue;
      const reads = each.slice
        ? each.after.some((read) => picked.has(read))
        : each.after.some((read) => paths.has(runPath.get(read) ?? ""));
      if (reads) {
        picked.add(each.id);
        paths.add(each.path);
      }
    }
    return modelRunsNamed(modelRuns.filter((each) => picked.has(each.id)));
  }, [one.path, slice, modelRuns]);
  const name = modelRunName(one);
  const ended = run.finishedAt !== null;
  const started = (next: string) => navigate(`${link}/pipeline-runs/${next}`);
  const again = (choice: PipelineRetry, models: string[], named?: string) =>
    pipelineAgain(
      {
        root,
        id: run.id,
        target: runTitleText(run),
        models,
        name: named,
        started,
        fullRefresh: run.fullRefresh === true,
      },
      choice,
    );
  const reads = Object.entries(one.rows?.read ?? {});
  const heading = `model-run-${one.id}`;

  return (
    <Panel aria-labelledby={heading} className="flex min-w-0 flex-col gap-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={heading} className="m-0 flex flex-wrap items-center gap-2 text-title font-semibold">
          <Code wrap>{name}</Code> <StatePill state={modelRunState(one.status)} />
        </h2>
        <span className="flex flex-wrap gap-x-3 gap-y-1 text-meta">
          <Link to={objectHref(link, "model", one.path)}>Open the model</Link>
          <Link to={objectHref(link, "table", one.table)}>Open its table</Link>
        </span>
      </div>
      <StandingNotice one={one} pathOf={pathOf} />
      {ended ? (
        <div className="flex flex-col gap-1.5">
          {may.can ? null : <span className="text-meta text-ink-muted">{may.reason}</span>}
          <fieldset disabled={!may.can} className="m-0 flex flex-wrap gap-2 border-0 p-0">
            <Button
              size="small"
              onClick={() =>
                void again(
                  { model: one.path, ...(slice ? { slice: slice.at } : {}) },
                  slice
                    ? [name]
                    : modelRunsNamed(modelRuns.filter((each) => each.path === one.path)),
                  name,
                )
              }
            >
              <RotateCcw aria-hidden="true" size={14} />{" "}
              {slice ? "Retry this slice" : "Retry this model"}
            </Button>
            {below.length > 1 ? (
              <Button
                size="small"
                onClick={() =>
                  void again(
                    { model: one.path, downstream: true, ...(slice ? { slice: slice.at } : {}) },
                    below,
                    name,
                  )
                }
              >
                <RotateCcw aria-hidden="true" size={14} /> Retry from here (
                {counted(below.length, "model")})
              </Button>
            ) : null}
          </fieldset>
        </div>
      ) : null}
      <KeyValues
        rows={[
          { label: "Queued", value: <Time value={one.createdAt} />, mono: true },
          {
            label: "Started",
            value: one.startedAt ? <Time value={one.startedAt} /> : "—",
            mono: true,
          },
          {
            label: "Finished",
            value: one.finishedAt ? <Time value={one.finishedAt} /> : "—",
            mono: true,
          },
          {
            label: "Took",
            value: one.startedAt ? <Elapsed from={one.startedAt} to={one.finishedAt} /> : "—",
          },
          {
            label: "Writes",
            // An extract's run has a snapshot: its sentence says what it copies. Said of this run,
            // as it kept its key and lookback, not as the model says now (#625).
            value: (
              <WriteModeSentence
                mode={one.writeMode}
                copies={Boolean(one.snapshot)}
                run={{
                  reads: one.reads,
                  window: one.window,
                  slice: Boolean(slice),
                }}
              />
            ),
          },
          // A backfill's slice: its window is its days, with no lookback (decision 0019 §6).
          ...(slice
            ? [
                {
                  label: "Slice",
                  value: `${sliceDays(slice)}: it reads and writes ${slice.from === slice.to ? "this day" : "these days"} alone`,
                },
              ]
            : []),
          // An extract's source table, and the moment of the source it read (decision 0018 §3).
          ...(one.snapshot
            ? [
                {
                  label: "Snapshot",
                  value: <SnapshotRead snapshot={one.snapshot} />,
                },
              ]
            : []),
          // An incremental model's window, and the highest value it kept (decision 0019 §7).
          ...(one.window
            ? [
                {
                  label: "Rows read",
                  value: <WindowRead window={one.window} full={run.fullRefresh === true} />,
                },
                {
                  label: "Highest kept",
                  value: one.window.watermark ? (
                    <WindowAt value={one.window.watermark} />
                  ) : (
                    <span className="text-ink-muted">
                      {one.status === "succeeded"
                        ? `None: no row has a value of ${one.window.by}`
                        : MODEL_RUN_ENDED.includes(one.status)
                          ? "Unchanged: the run kept nothing"
                          : "—"}
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />
      <section aria-labelledby={`${heading}-rows`} className="flex flex-col gap-2">
        <h3 id={`${heading}-rows`} className="m-0 text-label text-ink-subtle uppercase">
          Rows
        </h3>
        {one.rows ? (
          <KeyValues
            rows={[
              {
                label: "Read",
                value: one.snapshot ? (
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <Code wrap>
                      {one.snapshot.source}.{one.snapshot.table}
                    </Code>
                    <span className="text-ink-muted">
                      {one.snapshot.rows === null ? "—" : counted(one.snapshot.rows, "row")}
                    </span>
                  </span>
                ) : reads.length === 0 ? (
                  <span className="text-ink-muted">No input was read</span>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                    {reads.map(([input, rows]) => (
                      <li key={input} className="flex flex-wrap items-baseline gap-x-2">
                        <Link
                          to={objectHref(link, "table", input)}
                          className="font-mono text-code [overflow-wrap:anywhere]"
                        >
                          {input}
                        </Link>
                        <span className="text-ink-muted">{counted(rows, "row")}</span>
                      </li>
                    ))}
                  </ul>
                ),
              },
              {
                label: one.snapshot
                  ? "Its worker landed"
                  : one.work
                    ? "Its code gave"
                    : "Its SELECT gave",
                value: counted(one.rows.given, "row"),
              },
              {
                label: "Written",
                value:
                  one.rows.inserted === null ? (
                    // Its tests failed: the plan counted what it read and gave, and the write was
                    // rolled back (#494).
                    <span className="text-ink-muted">
                      Nothing was kept: its tests failed, and its table holds the rows it had.
                    </span>
                  ) : one.writeMode === "history" ? (
                    // Versions opened and closed (decision 0020 §8), as the table's page says them.
                    <span>
                      {historyWritten({
                        given: one.rows.given,
                        inserted: one.rows.inserted,
                        updated: one.rows.updated ?? 0,
                        closed: one.rows.closed ?? 0,
                        gone: one.rows.gone ?? 0,
                      })}
                    </span>
                  ) : (
                    <span>
                      {count(one.rows.inserted)} new, {count(one.rows.updated ?? 0)} changed,{" "}
                      {count(one.rows.deleted ?? 0)} removed
                    </span>
                  ),
              },
            ]}
          />
        ) : (
          <p className="m-0 text-ink-muted">
            {one.status === "running"
              ? "Counted when it ends: its rows are written all at once."
              : MODEL_RUN_ENDED.includes(one.status)
                ? "Nothing was written: its table keeps the rows it had."
                : "Counted once it has run."}
          </p>
        )}
      </section>
      <section aria-labelledby={`${heading}-tests`} className="flex flex-col gap-2">
        <h3 id={`${heading}-tests`} className="m-0 text-label text-ink-subtle uppercase">
          Tests
        </h3>
        {one.tests && one.tests.length > 0 ? (
          <ul aria-label="Tests" className="m-0 flex list-none flex-col gap-2 p-0">
            {one.tests.map((result) => (
              <TestResultItem
                key={JSON.stringify(result.test)}
                test={result.test}
                result={result}
              />
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ink-muted">
            {one.status === "succeeded"
              ? "The model holds its rows to no test."
              : MODEL_RUN_ENDED.includes(one.status)
                ? "No test ran: the run stopped before its tests."
                : "Its tests run once its rows are written, before they are kept."}
          </p>
        )}
      </section>
      {one.work ? (
        <section aria-labelledby={`${heading}-log`} className="flex min-w-0 flex-col gap-2">
          <h3 id={`${heading}-log`} className="m-0 text-label text-ink-subtle uppercase">
            What its code logged
          </h3>
          <ModelRunLog root={root} run={run} one={one} />
        </section>
      ) : null}
      <section aria-labelledby={`${heading}-sql`} className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 id={`${heading}-sql`} className="m-0 text-label text-ink-subtle uppercase">
            The statement that ran
          </h3>
          {one.statement ? <CopyIcon value={one.statement} label="Copy the statement" /> : null}
        </div>
        {one.statement ? (
          <pre
            // A long statement scrolls, sideways on a phone: the keyboard reaches it to scroll it.
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
            tabIndex={0}
            className="m-0 max-h-80 overflow-auto rounded-control border border-line bg-sunken p-3 font-mono text-code whitespace-pre"
          >
            {one.statement}
          </pre>
        ) : (
          <p className="m-0 text-ink-muted">
            {MODEL_RUN_ENDED.includes(one.status)
              ? "None: it did not get as far as writing."
              : one.snapshot
                ? "Built once its worker has landed the source's rows."
                : "Built from the model's SQL when it starts."}
          </p>
        )}
      </section>
    </Panel>
  );
}

/** What an extract read: its source table, and the source's clock when its snapshot was taken. */
function SnapshotRead({ snapshot }: { snapshot: NonNullable<ModelRun["snapshot"]> }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-1">
      <Code wrap>
        {snapshot.source}.{snapshot.table}
      </Code>
      {snapshot.at === null ? (
        <span className="text-ink-muted">, not read yet</span>
      ) : (
        <>
          <span>as it was at</span>
          <WindowAt value={snapshot.at} />
          {snapshot.isolation === "read committed" ? (
            <span className="text-ink-muted">(row by row: read committed)</span>
          ) : null}
        </>
      )}
      {snapshot.note ? (
        <span className="basis-full text-ink-muted [overflow-wrap:anywhere]">{snapshot.note}</span>
      ) : null}
    </span>
  );
}

/** What a code model's code logged on its worker, asked again while it is still going. */
function ModelRunLog({ root, run, one }: { root: string; run: PipelineRun; one: ModelRun }) {
  const going = !MODEL_RUN_ENDED.includes(one.status);
  const log = useLoad<{ items: LogLine[]; done: boolean }>(
    `${root}/pipeline-runs/${run.id}/models/${one.id}/logs?limit=1000`,
    { every: going ? 2000 : undefined },
  );
  if (log.error && !log.data) return <Notice tone="danger">{log.error.message}</Notice>;
  return (
    <LogViewer
      lines={log.data?.items ?? []}
      live={going}
      maxHeight="24rem"
      fileName={`${one.path.replace(/\//g, "-")}-${one.id.slice(-12)}.log`}
      empty={
        !log.data
          ? "Loading…"
          : one.work?.status === "queued"
            ? "Nothing yet: no worker has taken its code."
            : going
              ? "Waiting for the first line…"
              : "Its code logged nothing."
      }
    />
  );
}
