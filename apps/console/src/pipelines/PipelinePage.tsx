import { FOLDER_KIND, folderFilePath, PATH_PATTERN } from "@volvel/manifest";
import {
  Button,
  Closing,
  Dialog,
  Menu,
  type MenuItem,
  Notice,
  SegmentedControl,
  Tabs,
  TextField,
} from "@volvel/ui";
import {
  ChevronRight,
  CirclePlay,
  Clock,
  Code2,
  Database,
  Ellipsis,
  FileText,
  History,
  LayoutGrid,
  Maximize2,
  Minus,
  Pause,
  Pencil,
  Plus,
  Search,
  Table2,
  Trash2,
  TriangleAlert,
  Workflow,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ApiError, api, useLoad } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { useMay } from "../kit/Can.tsx";
import { DataTable } from "../kit/DataTable.tsx";
import { readDraft } from "../kit/draftApi.ts";
import { count, counted, duration, hm, listOf, stamp } from "../kit/format.ts";
import { InPlaceText } from "../kit/InPlaceText.tsx";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { EmptyCanvas, Inspector, MasterDetail, useWide, WIDE } from "../kit/layout.tsx";
import { useGrowInPlace } from "../kit/motion.ts";
import { objectHref } from "../kit/objects.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import {
  ImpactPreview,
  type ImpactTable,
  ModelStatusPill,
  RunsUnknown,
} from "../kit/pipelines.tsx";
import { TakeOverBar } from "../kit/ReadOnlyBar.tsx";
import { useReferences } from "../kit/references.tsx";
import { DraftMark, lookUp, StatePill } from "../kit/status.tsx";
import { useTitleObject } from "../kit/title.ts";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { LivesIn } from "../screens/Pipelines.tsx";
import { RunsWorkbench } from "../screens/Runs.tsx";
import { useStreamConnected } from "../stream.ts";
import { BackfillSheet } from "./Backfill.tsx";
import { useDraftBodies } from "./draftBodies.ts";
import { FindingNotice, SourceNotSetUp } from "./ExtractEditor.tsx";
import {
  buildPipeline,
  factsOf,
  listFactsOf,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusList,
  type Pipeline,
  type PipelineNode,
  type TableAnswer,
} from "./graph.ts";
import { impactOf } from "./impact.tsx";
import { doesWords, ModelCard, modelStartWords } from "./ModelCard.tsx";
import { RunMenu } from "./ModelRun.tsx";
import { openNewModel } from "./newModel.ts";
import { PipelinePause } from "./PipelinePause.tsx";
import {
  builtWords,
  found,
  modelKindWords,
  type OutsideCard,
  type PageRow,
  pageRows,
  storedWords,
  testsLine,
} from "./pipelinePage.ts";
import {
  type ListGraph,
  type ModelResource as ListResource,
  pipelineHref,
  pipelineRows,
  pipelinesHref,
} from "./pipelineRows.ts";
import {
  anchorsOf,
  groupCardId,
  isUnder,
  type ListEntry,
  listEntries,
  type PageEntry,
  type PageGroup,
  pageEntries,
  pipelineName,
  treeRow,
} from "./subPipelines.ts";

/**
 * A pipeline's page (#676, board 02; decision 0028): "What does this pipeline do, is it up to
 * date, and what happens if I run it?". One pipeline per page, nothing collapsed:
 *
 * - its name, its description (edited in place), and a line of facts: status, what starts it,
 *   its last run and where it lives; `+ Model`, `Run ▾` and `⋯`;
 * - **Models**: what feeds it in a From column, its models in run order, and what reads it in a
 *   Used by column, as three fixed columns (F8), or the same models as a list. Choosing a model
 *   opens its panel;
 * - **Runs**: its runs, the same list as Operate › Runs (POLISH-002);
 * - **Settings**: its description, where it lives, and its pause.
 *
 * The address names the tab (`?tab=runs`), the view (`?view=list`), the model chosen
 * (`?model=`) and what is found (`?find=`), so a reload, Back and a shared link come back to the
 * same place (POLISH-006; F10). A pipeline is the only noun: the API's "folder" (settled default
 * 7 of #687) is never said.
 */

type TabId = "models" | "runs" | "settings";
type View = "graph" | "list";

/** How far the columns zoom in and out. */
const ZOOM = { least: 0.5, most: 1.5, step: 0.1 } as const;

export function PipelinePage({
  root,
  link,
  path,
  editable,
}: {
  root: string;
  link: string;
  /** The pipeline: its folder's path. */
  path: string;
  /** A dev workspace, where drafts are made and drawn. */
  editable: boolean;
}) {
  useTitleObject(path);
  const tablet = useWide(WIDE.rail);
  const [tabParam, setTab] = useUrlParam<TabId>("tab", "models", { push: true });
  const tab: TabId = tabParam === "runs" || tabParam === "settings" ? tabParam : "models";
  // A phone opens the models as a list; the columns are one press away.
  const [viewParam, setView] = useUrlParam<View>("view");
  const view: View = viewParam ?? (tablet ? "graph" : "list");
  const [chosen, setChosen] = useUrlParam("model", undefined, { push: true });
  const [find, setFind] = useUrlParam("find", "");
  // The sub-pipelines opened in place (#763), in the address so a reload keeps them (POLISH-006).
  const [openParam, setOpenParam] = useUrlParam("open");
  const opened = useMemo(() => new Set((openParam ?? "").split(",").filter(Boolean)), [openParam]);
  const toggleOpen = (group: string) => {
    const next = new Set(opened);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    setOpenParam(next.size === 0 ? undefined : [...next].sort().join(","));
  };
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [backfill, setBackfill] = useState<{
    model: string;
    open: boolean;
    opening: number;
    downstream: boolean;
    /** The pipeline's Backfill…: a backfill of it and its sub-pipelines (#797). */
    pipeline: boolean;
  }>();

  const deployed = useLoad<ModelGraphAnswer>(`${root}/models/graph`);
  const drafted = useLoad<ModelGraphAnswer>(editable ? `${root}/models/graph?drafts=true` : null);
  const resources = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  const tables = useLoad<{ items: TableAnswer[] }>(
    `${root}/tables${editable ? "?drafts=true" : ""}`,
  );
  const readers = useReferences(root, "table");
  const streaming = useStreamConnected();
  const runner = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: streaming ? undefined : 10_000,
  });
  // The pipeline's runs: how many there are for the tab, and the last one for the facts line.
  const runs = useLoad<{
    items: { id: string; startedAt: string | null; finishedAt: string | null; state: string }[];
    stateCounts?: Record<string, number>;
  }>(`${root}/activity?${new URLSearchParams({ kind: "model", folder: path, limit: "5" })}`);
  const unknown = Boolean(runner.error) && !runner.data;
  const may = useMay(root, "resource:write", "model_run:write", "trigger:write");
  const writable = editable && may("resource:write");
  const mayRun = may("model_run:write");
  const mayPause = may("trigger:write");
  const draftBodies = useDraftBodies(
    root,
    editable ? (drafted.data?.models.filter((one) => one.draft).map((one) => one.path) ?? []) : [],
  );
  const facts = useMemo(() => factsOf(runner.data), [runner.data]);
  const graphAnswer = editable ? drafted.data : deployed.data;

  const pipeline = useMemo<Pipeline | undefined>(() => {
    if (!deployed.data || (editable && !drafted.data)) return undefined;
    return buildPipeline({
      deployed: deployed.data,
      drafted: editable ? drafted.data : undefined,
      resources: resources.data?.items ?? [],
      draftBodies,
      tables: tables.data?.items ?? [],
      facts,
      factsKnown: !unknown,
    });
  }, [
    deployed.data,
    drafted.data,
    editable,
    resources.data,
    tables.data,
    draftBodies,
    facts,
    unknown,
  ]);
  // The list's row for this pipeline (#675): its status, what starts it, where it lives, its
  // pause. The page and the list say the same of it (POLISH-002).
  const row = useMemo(() => {
    if (!graphAnswer || !resources.data) return undefined;
    return treeRow(
      pipelineRows(
        graphAnswer as unknown as ListGraph,
        // The same answer the list reads: each resource has its version.
        resources.data.items as unknown as ListResource[],
        listFactsOf(runner.data),
        {
          pausedFolders: runner.data?.pausedFolders ?? [],
          ...(runner.data?.pipelines
            ? {
                deployedFiles: runner.data.pipelines
                  .filter((one) => one.file)
                  .map((one) => one.path),
              }
            : {}),
        },
      ),
      path,
    );
  }, [graphAnswer, resources.data, runner.data, path]);
  const file = (graphAnswer as unknown as ListGraph | undefined)?.pipelines?.find(
    (one) => one.path === path,
  );
  const rows = useMemo(
    () => (pipeline ? pageRows(pipeline, path, link, readers) : []),
    [pipeline, path, link, readers],
  );
  const models = useMemo(() => rows.map((one) => one.model), [rows]);
  // Every pipeline with its title and its parent (decision 0031 §7).
  const pipelines = useMemo(
    () => (graphAnswer as unknown as ListGraph | undefined)?.pipelines ?? [],
    [graphAnswer],
  );
  // Its own models, and each sub-pipeline as a group at its first model's place (#763).
  const entries = useMemo(() => pageEntries(rows, path, pipelines), [rows, path, pipelines]);
  // The folder files of it and its sub-pipelines: a rename or a delete takes them with the models.
  const files = useMemo(
    () =>
      pipelines
        .filter((one) => isUnder(one.path, path) && (one.file || one.draft))
        .map((one) => folderFilePath(one.path)),
    [pipelines, path],
  );
  const selected = chosen ? models.find((one) => one.id === chosen) : undefined;
  const pause = runner.data?.pipelinePauses?.find((one) => one.path === path);
  // Its own pause, which Pause and Resume change; `paused` is whether it waits, for whatever
  // reason: a paused workspace holds every pipeline in it (POLISH-001).
  const ownPause = Boolean(pause) || (runner.data?.pausedFolders ?? []).includes(path);
  // A paused pipeline above it holds it (decision 0031 §7): the nearest one.
  const parentPaused = (runner.data?.pausedFolders ?? [])
    .filter((one) => one !== path && isUnder(path, one))
    .sort((a, b) => b.length - a.length)[0];
  const parentHold = parentPaused
    ? {
        path: parentPaused,
        name: pipelineName(parentPaused, pipelines),
        href: pipelineHref(link, parentPaused),
      }
    : undefined;
  const paused = row?.paused === true || ownPause || parentHold !== undefined;
  const held = runner.data?.models.find((one) => isUnder(one.folder, path))?.pausedBy;
  const heldBy = held === "workspace" || held === "instance" ? held : undefined;
  // Read only: a production workspace, no permission, or the repository keeps it (F10).
  const repositoryOwned = row?.livesIn === "repository";
  // The description is the file's: written here when the console keeps the file, or there is none
  // yet and the console keeps a model of it.
  const describable =
    writable && (file?.file ? file.keptIn !== "repository" : row?.livesIn !== "repository");

  const setPaused = async (next: boolean) => {
    try {
      if (next) await api.put(`${root}/models/pauses/${path}`, {});
      else await api.delete(`${root}/models/pauses/${path}`);
      notify.success(
        next
          ? `Paused ${path}. Its schedules and inputs-changed starts wait; Run still runs.`
          : `Resumed ${path}. Its schedules and inputs start it again.`,
      );
      runner.reload();
    } catch (caught) {
      notify.error(caught);
    }
  };
  const describe = async (description: string) => {
    try {
      const at = folderFilePath(path);
      const draft = await readDraft(root, at);
      // What else the file says is kept: the description is the one thing changed here.
      const { description: _was, ...kept } = (draft?.body ?? {}) as Record<string, unknown>;
      await api.put(`${root}/drafts/${at}`, {
        kind: FOLDER_KIND,
        schemaVersion: 1,
        body: {
          ...(draft ? kept : await deployedBody(root, at, file)),
          ...(description ? { description } : {}),
        },
        ...(draft ? { revision: draft.revision } : file?.file ? {} : { create: true }),
      });
      notify.success("Saved the description as a draft of its folder.yaml.");
      drafted.reload();
      deployed.reload();
    } catch (caught) {
      notify.error(caught);
    }
  };
  const takeOver = async () => {
    try {
      const at = folderFilePath(path);
      const draft = await readDraft(root, at);
      if (!draft)
        await api.put(`${root}/drafts/${at}`, {
          kind: FOLDER_KIND,
          schemaVersion: 1,
          body: await deployedBody(root, at, file ? { ...file, file: true } : undefined),
        });
      notify.success(`Took over ${path}'s folder.yaml: it is a draft until you deploy.`);
      drafted.reload();
    } catch (caught) {
      notify.error(caught);
    }
  };

  const error = deployed.error ?? drafted.error ?? resources.error;
  const loading = !error && (!pipeline || !resources.data);
  // A pipeline is its models and its file: with neither, there is no pipeline of this name.
  const missing = !loading && !error && models.length === 0 && !file;
  const description = file?.description ?? "";

  const header = (
    <div className="border-line border-b px-4 pt-3 md:px-6">
      <PageHeader
        title={path}
        mono
        state={
          <span className="inline-flex items-center gap-2">
            <span className="text-meta text-ink-subtle">Pipeline</span>
            {file?.draft || models.some((one) => one.draft) ? <DraftMark draft /> : null}
          </span>
        }
        // The description, edited in place (F4), then the facts: one block under the name, as
        // the board has them. Not PageHeader's description, which is a paragraph of words.
        meta={
          row && !missing ? (
            <>
              <div className="basis-full text-body-sm">
                <InPlaceText
                  value={description}
                  label="The pipeline's description"
                  empty="Say what this pipeline is for"
                  readOnly={!describable}
                  onSave={(next) => void describe(next)}
                />
              </div>
              <Facts
                row={row}
                unknown={unknown}
                paused={paused}
                parent={ownPause ? undefined : parentHold}
                last={runs.data?.items.find((one) => one.finishedAt)}
              />
            </>
          ) : undefined
        }
        actions={
          missing || loading ? undefined : (
            <HeaderActions
              root={root}
              link={link}
              path={path}
              tablet={tablet}
              writable={writable && !repositoryOwned}
              mayRun={mayRun}
              mayPause={mayPause}
              paused={ownPause}
              deployedModels={models.filter((one) => one.draft !== "new").length}
              backfillable={pipelineBackfill(models)}
              onPause={(next) => void setPaused(next)}
              onRename={() => setRenaming(true)}
              onRemove={() => setRemoving(true)}
              onBackfill={(model) =>
                setBackfill({
                  model,
                  open: true,
                  opening: (backfill?.opening ?? 0) + 1,
                  downstream: false,
                  pipeline: true,
                })
              }
            />
          )
        }
      />
      {repositoryOwned && writable === false && editable ? null : repositoryOwned && editable ? (
        <div className="mt-2">
          <TakeOverBar
            noun="pipeline"
            name={path}
            how="kept"
            onTakeOver={file?.file && may("resource:write") ? takeOver : undefined}
            more="Taking it over takes its folder.yaml alone. Each model is taken over in its editor."
          />
        </div>
      ) : null}
    </div>
  );

  if (error)
    return (
      <Shell header={header}>
        <ErrorState
          error={error}
          what="the pipeline"
          onRetry={() => {
            deployed.reload();
            drafted.reload();
            resources.reload();
          }}
        />
      </Shell>
    );
  if (loading || !pipeline)
    return (
      <Shell header={header}>
        <Loading what="the pipeline" />
      </Shell>
    );
  if (missing)
    return (
      <Shell header={header}>
        <EmptyCanvas
          title={`No pipeline ${path}`}
          text="No model is in a pipeline of this name, deployed or in a draft. It may have been renamed or removed."
          action={
            <Link to={pipelinesHref(link, "list")} className="text-body-sm">
              Every pipeline
            </Link>
          }
        />
      </Shell>
    );

  const runCount = runs.data?.stateCounts
    ? Object.values(runs.data.stateCounts).reduce((sum, one) => sum + one, 0)
    : undefined;

  const panel = selected ? (
    <Inspector
      open
      label="The model chosen"
      subject={selected.id}
      title={<PanelTitle node={selected} />}
      eyebrow={modelKindWords(selected)}
      onClose={() => setChosen(undefined)}
      footer={
        <PanelFooter
          root={root}
          link={link}
          node={selected}
          mayRun={mayRun}
          mayPause={mayPause}
          onBackfill={() =>
            setBackfill({
              model: selected.id,
              open: true,
              opening: (backfill?.opening ?? 0) + 1,
              downstream: false,
              pipeline: false,
            })
          }
          onPaused={() => runner.reload()}
        />
      }
    >
      <ModelPanel
        root={root}
        link={link}
        node={selected}
        pipeline={pipeline}
        path={path}
        onPick={(id) => setChosen(id)}
      />
    </Inspector>
  ) : null;

  return (
    <Shell header={header}>
      <Tabs
        label="The pipeline"
        fill
        value={tab}
        onChange={(next) => setTab(next === "models" ? undefined : (next as TabId))}
        tabs={[
          {
            id: "models",
            label: "Models",
            count: models.length,
            content: (
              <ModelsTab
                rows={rows}
                entries={entries}
                opened={opened}
                onToggle={toggleOpen}
                pipeline={pipeline}
                path={path}
                view={view}
                tablet={tablet}
                unknown={unknown}
                runnerError={runner.error}
                onRetryRunner={() => void runner.reload()}
                find={find}
                onFind={(next) => setFind(next || undefined)}
                onView={(next) => setView(next === (tablet ? "graph" : "list") ? undefined : next)}
                chosen={selected?.id}
                onChoose={(id) => setChosen(id)}
                writable={writable && !repositoryOwned}
                panel={panel}
              />
            ),
          },
          {
            id: "runs",
            label: "Runs",
            ...(runCount === undefined ? {} : { count: runCount }),
            content:
              tab === "runs" ? (
                // The workspace's runs list, edge to edge as on Runs: its columns get the same room.
                <div className="-mx-4 -mb-4 flex h-full min-h-0 flex-col pt-2 md:-mx-6">
                  <RunsWorkbench root={root} link={link} pipeline={path} />
                </div>
              ) : null,
          },
          {
            id: "settings",
            label: "Settings",
            content: (
              <SettingsTab
                path={path}
                description={description}
                describable={describable}
                onDescribe={(next) => void describe(next)}
                row={row}
                repositoryOwned={repositoryOwned}
                mayTakeOver={Boolean(file?.file) && writable}
                onTakeOver={takeOver}
                paused={ownPause}
                heldBy={ownPause || parentHold ? undefined : heldBy}
                parent={parentHold}
                pause={pause}
                mayPause={mayPause}
                onPause={(next) => void setPaused(next)}
                hasModels={models.length > 0}
              />
            ),
          },
        ]}
      />
      {/* On the page while open and as long as closing takes, so each leaves with motion. */}
      <Closing subject={renaming}>
        {(_, shown) => (
          <RenamePipeline
            open={shown}
            root={root}
            link={link}
            path={path}
            models={models}
            files={files}
            impact={impactOf(
              pipeline,
              models.filter((one) => one.draft !== "new").map((one) => one.id),
              readers,
            )}
            onClose={() => setRenaming(false)}
          />
        )}
      </Closing>
      <Closing subject={removing}>
        {(_, shown) => (
          <RemovePipeline
            open={shown}
            root={root}
            link={link}
            path={path}
            models={models}
            files={files}
            fileDeployed={Boolean(
              runner.data?.pipelines?.some((one) => one.path === path && one.file),
            )}
            impact={impactOf(
              pipeline,
              models.filter((one) => one.draft !== "new").map((one) => one.id),
              readers,
            )}
            onClose={() => setRemoving(false)}
          />
        )}
      </Closing>
      <BackfillSheet
        root={root}
        link={link}
        pipeline={pipeline}
        model={backfill?.model}
        opening={backfill?.opening ?? 0}
        open={backfill?.open === true}
        onClose={() => setBackfill((was) => (was ? { ...was, open: false } : was))}
        drafts={editable}
        mayRun={mayRun}
        // The pipeline's Backfill… backfills every model in it and in its sub-pipelines, as its
        // run runs them (#797); the grid is its first model's, with nothing picked.
        {...(backfill?.pipeline ? { of: path } : {})}
        {...(backfill?.downstream ? { initial: { downstream: true } } : {})}
      />
    </Shell>
  );
}

/** The page: its heading, then what the tab shows, filling the height left (F8). */
function Shell({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-pipeline-page="">
      {header}
      <div className="flex min-h-0 flex-1 flex-col px-4 pt-1 pb-4 md:px-6">{children}</div>
    </div>
  );
}

/**
 * Backfill… of the whole pipeline is offered only when every deployed model in it and in its
 * sub-pipelines reads new rows by a day or a time and is stored the same way (#687, settled item
 * 2; #797): it backfills them all, in one run. Its first model, whose grid is picked from, or
 * none.
 */
function pipelineBackfill(models: readonly PipelineNode[]): string | undefined {
  const live = models.filter((one) => one.draft !== "new" && one.kind === "model");
  // The grid is a SQL model's: a code model's rows come from a worker, and are not picked from.
  const first = live.find((one) => !one.code) ?? live[0];
  if (!first?.incremental) return undefined;
  const same = live.every(
    (one) => one.incremental !== undefined && one.partition === first.partition,
  );
  return same ? first.id : undefined;
}

/** "✓ Fresh · Every day at 02:00, Pacific · Last run 02:00, took 61 s · Repository". */
function Facts({
  row,
  unknown,
  paused,
  parent,
  last,
}: {
  row: NonNullable<ReturnType<typeof pipelineRows>[number]>;
  unknown: boolean;
  paused: boolean;
  /** The paused pipeline above it that holds it (#763). */
  parent?: { name: string; href: string } | undefined;
  last: { startedAt: string | null; finishedAt: string | null } | undefined;
}) {
  return (
    <>
      {unknown ? null : paused ? (
        <StatePill state="paused" />
      ) : row.health ? (
        <StatePill state={row.health.status}>
          {row.health.status === "fresh" || row.models.length === 1
            ? undefined
            : `${lookUp(row.health.status)[0]} · ${row.health.count} of ${row.models.length}`}
        </StatePill>
      ) : null}
      {parent ? (
        <span className="text-ink-muted" data-paused-with="">
          Paused with its parent, <Link to={parent.href}>{parent.name}</Link>
        </span>
      ) : null}
      {row.models.length > 0 ? (
        <span className="inline-flex items-center gap-1.5 text-ink-muted">
          <Clock aria-hidden="true" size={14} />
          {row.starts.join(" · ")}
        </span>
      ) : null}
      {last?.finishedAt ? (
        <span
          className="inline-flex items-center gap-1.5 text-ink-muted"
          title={stamp(last.finishedAt)}
        >
          <History aria-hidden="true" size={14} />
          Last run {hm(last.finishedAt)}
          {last.startedAt
            ? `, took ${duration(Date.parse(last.finishedAt) - Date.parse(last.startedAt))}`
            : ""}
        </span>
      ) : null}
      <LivesIn row={row} />
    </>
  );
}

/** `+ Model`, `Run ▾` and `⋯`; on a phone, `+ Model` folds into `⋯` and Run stays. */
function HeaderActions({
  root,
  link,
  path,
  tablet,
  writable,
  mayRun,
  mayPause,
  paused,
  deployedModels,
  backfillable,
  onPause,
  onRename,
  onRemove,
  onBackfill,
}: {
  root: string;
  link: string;
  path: string;
  tablet: boolean;
  writable: boolean;
  mayRun: boolean;
  mayPause: boolean;
  paused: boolean;
  deployedModels: number;
  backfillable: string | undefined;
  onPause: (paused: boolean) => void;
  onRename: () => void;
  onRemove: () => void;
  onBackfill: (model: string) => void;
}) {
  const more: MenuItem[] = [
    ...(writable && !tablet
      ? [
          {
            label: "Add a model",
            icon: <Plus aria-hidden="true" size={14} />,
            onSelect: () => openNewModel({ pipeline: path }),
          },
        ]
      : []),
    ...(mayPause && deployedModels > 0
      ? [
          {
            label: paused ? "Resume this pipeline" : "Pause this pipeline",
            icon: paused ? (
              <CirclePlay aria-hidden="true" size={14} />
            ) : (
              <Pause aria-hidden="true" size={14} />
            ),
            onSelect: () => onPause(!paused),
          },
        ]
      : []),
    ...(writable
      ? [
          {
            label: "Rename…",
            icon: <Pencil aria-hidden="true" size={14} />,
            separated: true,
            onSelect: onRename,
          },
          {
            label: "Delete…",
            icon: <Trash2 aria-hidden="true" size={14} />,
            danger: true,
            onSelect: onRemove,
          },
        ]
      : []),
  ];
  return (
    <span className="flex flex-wrap items-center gap-2">
      {writable && tablet ? (
        <Button onClick={() => openNewModel({ pipeline: path })}>
          <Plus size={14} aria-hidden />
          Model
        </Button>
      ) : null}
      <RunMenu
        root={root}
        link={link}
        path={path}
        pipeline
        size="regular"
        deployed={deployedModels > 0}
        drafted={false}
        may={mayRun}
        extra={
          backfillable
            ? [
                {
                  label: "Backfill…",
                  description: "Rewrites the days you pick, in UTC, in every model under it",
                  onSelect: () => onBackfill(backfillable),
                },
              ]
            : []
        }
      />
      {more.length > 0 ? (
        <Menu
          label={<Ellipsis aria-hidden="true" size={16} />}
          ariaLabel={`More for ${path}`}
          align="end"
          triggerClassName="border border-line-control inline-flex size-8 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink"
          items={more}
        />
      ) : null}
    </span>
  );
}

/** The Models tab: find, Graph | List, and the columns or the list, with the panel beside. */
function ModelsTab({
  rows,
  entries,
  opened,
  onToggle,
  pipeline,
  path,
  view,
  tablet,
  unknown,
  runnerError,
  onRetryRunner,
  find,
  onFind,
  onView,
  chosen,
  onChoose,
  writable,
  panel,
}: {
  rows: PageRow[];
  /** Its own models and its sub-pipelines' groups, in run order (#763). */
  entries: PageEntry[];
  /** The sub-pipelines opened in place. */
  opened: ReadonlySet<string>;
  onToggle: (group: string) => void;
  pipeline: Pipeline;
  path: string;
  view: View;
  tablet: boolean;
  unknown: boolean;
  runnerError: ApiError | undefined;
  onRetryRunner: () => void;
  find: string;
  onFind: (next: string) => void;
  onView: (next: View) => void;
  chosen: string | undefined;
  onChoose: (id: string | undefined) => void;
  writable: boolean;
  panel: ReactNode;
}) {
  if (rows.length === 0)
    return (
      <div className="pt-4">
        <EmptyCanvas
          title="Add its first model"
          text="A model is a SELECT whose rows become a table. This pipeline runs its models in the order they read each other."
          action={
            writable ? (
              <Button variant="primary" onClick={() => openNewModel({ pipeline: path })}>
                <Plus size={14} aria-hidden />
                Model
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  const matched = (row: PageRow) =>
    found(find, row.model.id, row.model.description, doesWords(row.model));
  const shown = rows.filter(matched);
  // The list: each sub-pipeline a row that opens; what is found opens the groups that hold it.
  const hits = new Set(shown.map((one) => one.model.id));
  const listed = listEntries(
    entries,
    find
      ? new Set([
          ...opened,
          ...rows
            .filter((one) => hits.has(one.model.id))
            .flatMap((one) => {
              const parts = one.model.folder.split("/");
              return parts.map((_, at) => parts.slice(0, at + 1).join("/"));
            }),
        ])
      : opened,
  ).filter((one) =>
    !find
      ? true
      : one.kind === "model"
        ? hits.has(one.row.model.id)
        : one.group.models.some((model) => hits.has(model.id)),
  );
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 pt-3">
      {unknown && runnerError ? <RunsUnknown error={runnerError} onRetry={onRetryRunner} /> : null}
      <MasterDetail fill inspector={panel}>
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col gap-3 ${panel ? "xl:pe-4" : ""}`}>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex h-8 w-64 max-w-full items-center gap-2 rounded-control border border-line bg-structure px-3 text-ink-subtle">
              <Search size={14} aria-hidden />
              <span className="sr-only">Find in this pipeline</span>
              <input
                type="search"
                value={find}
                onChange={(event) => onFind(event.target.value)}
                placeholder="Find in this pipeline"
                className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-ink-subtle"
              />
            </label>
            <SegmentedControl<View>
              label="View"
              value={view}
              onChange={onView}
              options={[
                { value: "graph", label: "Graph" },
                { value: "list", label: "List" },
              ]}
            />
            {view === "graph" ? (
              <ul
                aria-label="Legend"
                className="m-0 ml-auto flex list-none items-center gap-4 p-0 text-meta text-ink-muted"
              >
                <li className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-3 w-5 rounded-inner border border-line-strong border-dashed"
                  />
                  Outside
                </li>
                <li className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-3 w-5 rounded-inner border border-line-strong border-l-4 border-l-success/70"
                  />
                  Model
                </li>
                {rows.some((row) => row.model.draft) ? (
                  <li className="inline-flex items-center gap-2">
                    <svg width="20" height="8" aria-hidden="true" className="shrink-0">
                      <line
                        x1="0"
                        y1="4"
                        x2="20"
                        y2="4"
                        strokeWidth="1.5"
                        strokeDasharray="5 3"
                        className="stroke-action"
                      />
                    </svg>
                    Draft
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
          {find && shown.length === 0 ? (
            <Notice
              tone="plain"
              action={
                <Button size="small" onClick={() => onFind("")}>
                  Clear
                </Button>
              }
            >
              No model here matches “{find}”.
            </Notice>
          ) : null}
          {view === "graph" ? (
            <Columns
              rows={rows}
              entries={entries}
              opened={opened}
              onToggle={onToggle}
              pipeline={pipeline}
              find={find}
              chosen={chosen}
              onChoose={onChoose}
              tablet={tablet}
            />
          ) : (
            <ModelList
              rows={listed}
              pipeline={pipeline}
              chosen={chosen}
              onChoose={onChoose}
              onToggle={onToggle}
              unknown={unknown}
              {...(find ? { onClear: () => onFind("") } : {})}
            />
          )}
        </div>
      </MasterDetail>
    </div>
  );
}

/**
 * From, Models in run order, Used by: three fixed columns (decision 0028). Each row is a model and
 * what is beside it; the lines between cards are drawn over them from where the cards are.
 */
function Columns({
  rows,
  entries,
  opened,
  onToggle,
  pipeline,
  find,
  chosen,
  onChoose,
  tablet,
}: {
  rows: PageRow[];
  entries: PageEntry[];
  opened: ReadonlySet<string>;
  onToggle: (group: string) => void;
  pipeline: Pipeline;
  find: string;
  chosen: string | undefined;
  onChoose: (id: string) => void;
  tablet: boolean;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  // Where each model is drawn: its card, or its closed sub-pipeline's (#763).
  const anchors = useMemo(() => anchorsOf(entries, opened), [entries, opened]);
  const edges = useEdges(holder, rows, pipeline, zoom, anchors);
  const fit = () => {
    const box = scroller.current;
    const inner = holder.current;
    if (!box || !inner) return;
    const width = inner.scrollWidth;
    const height = inner.scrollHeight;
    const next = Math.min(1, (box.clientWidth - 32) / width, (box.clientHeight - 32) / height);
    setZoom(Math.max(ZOOM.least, Math.round(next * 10) / 10));
  };
  const step = (by: number) =>
    setZoom((was) => Math.min(ZOOM.most, Math.max(ZOOM.least, Math.round((was + by) * 10) / 10)));
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    const back = event.key === "ArrowUp" || event.key === "ArrowLeft";
    if (!forward && !back) return;
    const cards = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("[data-model-card] [data-card-button]"),
    ];
    const at = cards.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    cards[Math.min(cards.length - 1, Math.max(0, at + (forward ? 1 : -1)))]?.focus();
  };
  return (
    <div
      ref={scroller}
      data-pipeline-columns=""
      data-canvas=""
      // panel-allowed: the columns are the Models tab's one scroll region, not a card.
      className="relative flex min-h-0 flex-1 flex-col overflow-auto rounded-panel border border-line bg-structure"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move between the cards inside, in run order */}
      <div
        onKeyDown={keys}
        ref={holder}
        style={{ zoom }}
        className={`relative isolate grid w-max items-start gap-y-10 p-4 md:p-6 ${
          tablet
            ? "grid-cols-[11rem_2.5rem_16rem_2.5rem_11rem]"
            : "grid-cols-[minmax(0,1fr)] gap-y-4"
        }`}
      >
        {tablet ? (
          <>
            <h2 className="m-0 text-label text-ink-subtle uppercase">From</h2>
            <span />
            <h2 className="m-0 text-label text-ink-subtle uppercase">Models, in run order</h2>
            <span />
            <h2 className="m-0 text-label text-ink-subtle uppercase">Used by</h2>
          </>
        ) : null}
        <EntryRows
          entries={entries}
          opened={opened}
          onToggle={onToggle}
          pipeline={pipeline}
          tablet={tablet}
          find={find}
          chosen={chosen}
          onChoose={onChoose}
        />
        {tablet ? (
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          >
            {edges.map((edge) => (
              <path
                key={edge.key}
                d={edge.d}
                fill="none"
                strokeWidth={1.5}
                strokeDasharray={edge.draft ? "6 4" : undefined}
                className={edge.draft ? "stroke-action" : "stroke-line-strong"}
              />
            ))}
          </svg>
        ) : null}
      </div>
      {tablet ? (
        <div className="sticky bottom-3 left-3 z-10 mx-3 mt-auto mb-3 inline-flex self-start items-center gap-1 rounded-control border border-line bg-raised p-1 shadow-overlay">
          <Button
            size="small"
            variant="quiet"
            aria-label="Zoom in"
            disabled={zoom >= ZOOM.most}
            onClick={() => step(ZOOM.step)}
          >
            <Plus size={14} aria-hidden />
          </Button>
          <Button
            size="small"
            variant="quiet"
            aria-label="Zoom out"
            disabled={zoom <= ZOOM.least}
            onClick={() => step(-ZOOM.step)}
          >
            <Minus size={14} aria-hidden />
          </Button>
          <Button size="small" variant="quiet" aria-label="Fit in view" onClick={fit}>
            <Maximize2 size={14} aria-hidden />
          </Button>
          <Button
            size="small"
            variant="quiet"
            aria-label={`${Math.round(zoom * 100)}%, actual size`}
            disabled={zoom === 1}
            onClick={() => setZoom(1)}
          >
            <span className="font-mono text-code-sm">{Math.round(zoom * 100)}%</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The models' column in run order: each model's row, and each sub-pipeline's group (#763). */
function EntryRows({
  entries,
  opened,
  onToggle,
  pipeline,
  tablet,
  find,
  chosen,
  onChoose,
}: {
  entries: readonly PageEntry[];
  opened: ReadonlySet<string>;
  onToggle: (group: string) => void;
  pipeline: Pipeline;
  tablet: boolean;
  find: string;
  chosen: string | undefined;
  onChoose: (id: string) => void;
}) {
  return (
    <>
      {entries.map((entry) => {
        if (entry.kind === "group")
          return (
            <GroupRows
              key={`group:${entry.path}`}
              group={entry}
              opened={opened}
              onToggle={onToggle}
              pipeline={pipeline}
              tablet={tablet}
              find={find}
              chosen={chosen}
              onChoose={onChoose}
            />
          );
        const row = entry.row;
        const dimmed = !found(find, row.model.id, row.model.description, doesWords(row.model));
        return (
          <ColumnsRow
            key={row.model.id}
            row={row}
            pipeline={pipeline}
            tablet={tablet}
            dimmed={dimmed}
            find={find}
            selected={row.model.id === chosen}
            onChoose={() => onChoose(row.model.id)}
          />
        );
      })}
    </>
  );
}

/**
 * A sub-pipeline in its parent's models' column (decision 0031 §7): closed, one card with its
 * name, its number of models and its worst status, with the cards outside it beside it and their
 * lines merged; open, its models and its own sub-pipelines in run order, framed. It grows in place
 * from its own top over 200 ms, so nothing above it moves (F8, POLISH-008); at once under reduced
 * motion. At a tablet's width its rows share the page's three columns.
 */
function GroupRows({
  group,
  opened,
  onToggle,
  pipeline,
  tablet,
  find,
  chosen,
  onChoose,
}: {
  group: PageGroup;
  opened: ReadonlySet<string>;
  onToggle: (group: string) => void;
  pipeline: Pipeline;
  tablet: boolean;
  find: string;
  chosen: string | undefined;
  onChoose: (id: string) => void;
}) {
  const open = opened.has(group.path);
  const { ref, before } = useGrowInPlace<HTMLDivElement>();
  const toggle = () => {
    before();
    onToggle(group.path);
  };
  const hits = find
    ? group.models.filter((one) => found(find, one.id, one.description, doesWords(one))).length
    : 0;
  const card = (
    <GroupCard
      group={group}
      open={open}
      onToggle={toggle}
      dimmed={Boolean(find) && hits === 0 && !found(find, group.path, group.name)}
      marked={Boolean(find) && !open && hits > 0}
      chosen={!open && group.models.some((one) => one.id === chosen)}
    />
  );
  const inside = open ? (
    <EntryRows
      entries={group.entries}
      opened={opened}
      onToggle={onToggle}
      pipeline={pipeline}
      tablet={tablet}
      find={find}
      chosen={chosen}
      onChoose={onChoose}
    />
  ) : null;
  if (!tablet)
    return (
      <div
        ref={ref}
        data-sub-pipeline={group.path}
        data-open={open ? "" : undefined}
        className={`flex flex-col gap-4 ${open ? "rounded-panel border border-line-strong border-dashed p-3" : ""}`}
      >
        {!open && group.from.length > 0 ? (
          <p className="m-0 text-meta text-ink-muted">
            Reads <span className="font-mono">{group.from.map((one) => one.name).join(", ")}</span>
          </p>
        ) : null}
        {card}
        {inside}
      </div>
    );
  const cards = (side: OutsideCard[], label: string) => (
    <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label={label}>
      {open
        ? null
        : side.map((one) => (
            <li key={one.key}>
              <OutsideCardView
                card={one}
                dimmed={Boolean(find) && !found(find, one.name, one.about)}
              />
            </li>
          ))}
    </ul>
  );
  return (
    <div
      ref={ref}
      data-sub-pipeline={group.path}
      data-open={open ? "" : undefined}
      // Its rows share the page's columns; its frame spans its rows in the models' column.
      className="relative isolate col-span-full grid grid-cols-subgrid items-start gap-y-10"
      style={{ gridTemplateRows: `repeat(${1 + (open ? group.entries.length : 0)}, auto)` }}
    >
      {open ? (
        <span
          aria-hidden
          data-sub-pipeline-frame=""
          className="pointer-events-none absolute -inset-x-4 -inset-y-3 -z-10 col-[3/4] row-[1/-1] rounded-panel border border-line-strong border-dashed bg-surface/40"
        />
      ) : null}
      {cards(group.from, `What ${group.name} reads from outside`)}
      <span />
      {card}
      <span />
      {cards(group.usedBy, `What reads ${group.name}`)}
      {inside}
    </div>
  );
}

/** A sub-pipeline's card: a button that opens it in place, with its name, its count and its status. */
function GroupCard({
  group,
  open,
  onToggle,
  dimmed,
  marked,
  chosen,
}: {
  group: PageGroup;
  open: boolean;
  onToggle: () => void;
  dimmed: boolean;
  marked: boolean;
  /** The model chosen is in it, closed. */
  chosen: boolean;
}) {
  const titled = group.name !== group.path;
  const status = group.status;
  return (
    <article
      data-model-card={groupCardId(group.path)}
      aria-label={`Sub-pipeline ${group.name}`}
      className={`relative flex w-64 shrink-0 flex-col gap-1.5 rounded-control border bg-raised p-3 text-meta ${
        open ? "border-action/60" : "border-line-strong"
      } ${marked || chosen ? "ring-2 ring-action" : ""} ${dimmed ? "opacity-40" : ""}`}
    >
      <span className="flex min-w-0 items-start gap-2">
        <ChevronRight
          size={16}
          aria-hidden
          className={`mt-px shrink-0 text-ink-subtle motion-base transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
        />
        <Workflow size={16} aria-hidden className="mt-px shrink-0 text-action" />
        <button
          type="button"
          data-card-button=""
          aria-expanded={open}
          onClick={onToggle}
          className="min-w-0 text-start font-semibold text-body-sm text-ink after:absolute after:inset-0 after:rounded-control focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-focus [overflow-wrap:anywhere]"
        >
          {group.name}
          <span className="sr-only">, sub-pipeline, {open ? "open" : "closed"}</span>
        </button>
      </span>
      {titled ? (
        <span className="ps-12 break-all font-mono text-code-sm text-ink-subtle">{group.path}</span>
      ) : null}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 ps-12">
        <span className="text-ink-muted">
          Sub-pipeline · {counted(group.models.length, "model")}
        </span>
        {status ? (
          <StatePill state={status.status}>
            {status.status === "fresh" || group.models.length === 1
              ? undefined
              : `${lookUp(status.status)[0]} · ${status.count} of ${group.models.length}`}
          </StatePill>
        ) : null}
      </span>
    </article>
  );
}

function ColumnsRow({
  row,
  pipeline,
  tablet,
  dimmed,
  find,
  selected,
  onChoose,
}: {
  row: PageRow;
  pipeline: Pipeline;
  tablet: boolean;
  dimmed: boolean;
  find: string;
  selected: boolean;
  onChoose: () => void;
}) {
  const card = (
    <div data-model-row={row.model.id}>
      <ModelCard
        node={row.model}
        pipeline={pipeline}
        onSelect={onChoose}
        selected={selected}
        dimmed={dimmed}
        marked={Boolean(find) && !dimmed}
      />
    </div>
  );
  if (!tablet)
    return (
      <div className="flex flex-col gap-2">
        {row.from.length > 0 ? (
          <p className="m-0 text-meta text-ink-muted">
            Reads <span className="font-mono">{row.from.map((one) => one.name).join(", ")}</span>
          </p>
        ) : null}
        {card}
      </div>
    );
  return (
    <>
      <ul
        className="m-0 flex list-none flex-col gap-3 p-0"
        aria-label={`What ${row.model.id} reads from outside`}
      >
        {row.from.map((one) => (
          <li key={one.key}>
            <OutsideCardView
              card={one}
              dimmed={Boolean(find) && !found(find, one.name, one.about)}
            />
          </li>
        ))}
      </ul>
      <span />
      {card}
      <span />
      <ul
        className="m-0 flex list-none flex-col gap-3 p-0"
        aria-label={`What reads ${row.model.id}`}
      >
        {row.usedBy.map((one) => (
          <li key={one.key}>
            <OutsideCardView
              card={one}
              dimmed={Boolean(find) && !found(find, one.name, one.about)}
            />
          </li>
        ))}
        {row.unread ? (
          <li>
            <div
              data-outside="unread"
              data-joins={row.model.id}
              className="rounded-control border border-line-strong border-dashed p-3 text-meta text-ink-muted"
            >
              Nothing reads it yet. Use it in a query, an app or another model.
            </div>
          </li>
        ) : null}
      </ul>
    </>
  );
}

/** A table, a data source's table, or a reader outside the pipeline: dashed, as outside things are. */
function OutsideCardView({ card, dimmed }: { card: OutsideCard; dimmed: boolean }) {
  const Icon =
    card.kind === "source"
      ? Database
      : card.kind === "model"
        ? Workflow
        : card.kind === "table"
          ? Table2
          : card.kind === "query"
            ? Code2
            : card.kind === "dashboard"
              ? LayoutGrid
              : FileText;
  const body = (
    <>
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-control bg-structure text-ink-subtle"
      >
        {card.missing ? <TriangleAlert size={16} className="text-attention" /> : <Icon size={16} />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="break-all font-mono text-code text-ink">{card.name}</span>
        <span className="text-meta text-ink-muted">
          {card.about}
          {card.draft ? " · In a draft" : ""}
        </span>
      </span>
    </>
  );
  const className = `flex min-w-0 items-center gap-3 rounded-control border border-dashed bg-surface p-3 no-underline ${
    card.missing ? "border-attention" : "border-line-button hover:border-action"
  } ${dimmed ? "opacity-40" : ""}`;
  return (
    <div data-outside={card.key} data-joins={card.joins.join(" ")} className="min-w-0">
      {card.href ? (
        <Link to={card.href} className={className}>
          {body}
        </Link>
      ) : (
        <span className={className}>{body}</span>
      )}
    </div>
  );
}

/** The lines: from each outside card into the models that read it, between models, and on to readers. */
function useEdges(
  holder: RefObject<HTMLDivElement | null>,
  rows: PageRow[],
  pipeline: Pipeline,
  zoom: number,
  /** Where each model is drawn: its card, or its closed sub-pipeline's (#763). */
  anchors: ReadonlyMap<string, string>,
): { key: string; d: string; draft: boolean }[] {
  const [edges, setEdges] = useState<{ key: string; d: string; draft: boolean }[]>([]);
  const measure = useCallback(() => {
    const node = holder.current;
    if (!node) return setEdges((was) => (was.length === 0 ? was : []));
    const origin = node.getBoundingClientRect();
    // A zoomed box measures zoomed; the lines are drawn inside it, before its zoom.
    const scale = origin.width / (node.offsetWidth || origin.width) || 1;
    const box = (selector: string) => {
      const at = node.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
      if (!at) return undefined;
      return {
        left: (at.left - origin.left) / scale,
        right: (at.right - origin.left) / scale,
        top: (at.top - origin.top) / scale,
        bottom: (at.bottom - origin.top) / scale,
        middle: (at.top + at.height / 2 - origin.top) / scale,
        center: (at.left + at.width / 2 - origin.left) / scale,
      };
    };
    const curve = (x1: number, y1: number, x2: number, y2: number) => {
      const bend = (x2 - x1) / 2;
      return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
    };
    const anchor = (id: string) => anchors.get(id) ?? id;
    // Every card of the models' column, where it is: a line must not cross one.
    const columnCards = [...node.querySelectorAll<HTMLElement>("[data-model-card]")].map((one) => {
      const at = one.getBoundingClientRect();
      return { top: (at.top - origin.top) / scale, bottom: (at.bottom - origin.top) / scale };
    });
    const card = (id: string) => box(`[data-model-card="${CSS.escape(anchor(id))}"]`);
    const out: { key: string; d: string; draft: boolean }[] = [];
    // A line into a closed sub-pipeline is drawn once, however many of its models it joins.
    const drawn = new Set<string>();
    const draftEdge = (from: string, to: string) =>
      pipeline.edges.some((edge) => edge.from === from && edge.to === to && edge.draft);
    const ids = new Set(rows.map((row) => row.model.id));
    for (const row of rows) {
      for (const one of [...row.from, ...row.usedBy]) {
        const at = box(`[data-outside="${CSS.escape(one.key)}"]`);
        if (!at) continue;
        const reads = one.key.startsWith("from:");
        for (const id of one.joins) {
          const to = card(id);
          if (!to) continue;
          const key = `${one.key}>${anchor(id)}`;
          if (drawn.has(key)) continue;
          drawn.add(key);
          const nodeId = one.key.slice(one.key.indexOf(":") + 1);
          out.push({
            key,
            d: reads
              ? curve(at.right, at.middle, to.left, to.top + 24)
              : curve(to.right, to.top + 24, at.left, at.middle),
            draft: reads ? draftEdge(nodeId, id) : one.draft,
          });
        }
      }
      if (row.unread) {
        const at = box(`[data-outside="unread"][data-joins="${CSS.escape(row.model.id)}"]`);
        const from = card(row.model.id);
        if (at && from)
          out.push({
            key: `unread>${row.model.id}`,
            d: curve(from.right, from.top + 24, at.left, at.middle),
            draft: false,
          });
      }
      // A model read by a model of this pipeline: down the column, beside the cards.
      for (const reader of row.model.readBy) {
        if (!ids.has(reader)) continue;
        // Inside one closed sub-pipeline, or already drawn between the same two cards.
        const key = `${anchor(row.model.id)}>${anchor(reader)}`;
        if (anchor(row.model.id) === anchor(reader) || drawn.has(key)) continue;
        drawn.add(key);
        const from = card(row.model.id);
        const to = card(reader);
        if (!from || !to) continue;
        const x = from.center;
        // A line that would cross another card, or go up (a sub-pipeline sits at its first model's
        // place), goes round the cards' left side, not through them (#763).
        const crosses =
          to.top < from.bottom ||
          columnCards.some((one) => one.top >= from.bottom - 1 && one.bottom <= to.top + 1);
        out.push({
          key,
          d: crosses
            ? `M ${from.left} ${from.middle} C ${from.left - 28} ${from.middle}, ${to.left - 28} ${to.middle}, ${to.left} ${to.middle}`
            : `M ${x} ${from.bottom} L ${x} ${to.top}`,
          draft: draftEdge(row.model.id, reader),
        });
      }
    }
    setEdges((was) =>
      was.length === out.length &&
      was.every((one, at) => one.d === out[at]?.d && one.draft === out[at]?.draft)
        ? was
        : out,
    );
  }, [holder, rows, pipeline, anchors]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the zoom changes
  useLayoutEffect(() => {
    measure();
    const node = holder.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure, zoom]);
  return edges;
}

/**
 * The same models as a table, in run order, with the same facts (§5: a list view for every graph).
 * Each sub-pipeline is a row that opens in place, its models under it (#763), as the columns
 * group them (POLISH-002).
 */
function ModelList({
  rows,
  pipeline,
  chosen,
  onChoose,
  onToggle,
  unknown,
  onClear,
}: {
  rows: ListEntry[];
  pipeline: Pipeline;
  chosen: string | undefined;
  onChoose: (id: string) => void;
  onToggle: (group: string) => void;
  unknown: boolean;
  onClear?: () => void;
}) {
  const indent = (depth: number) => (depth > 0 ? { paddingInlineStart: `${depth * 1.25}rem` } : {});
  return (
    <DataTable<ListEntry>
      label="Models, in run order"
      fill
      rows={rows}
      rowKey={(row) => (row.kind === "model" ? row.row.model.id : groupCardId(row.group.path))}
      selected={chosen}
      onOpen={(row) =>
        row.kind === "model" ? onChoose(row.row.model.id) : onToggle(row.group.path)
      }
      {...(onClear ? { filtered: { onClear } } : {})}
      empty={{ title: "No model matches", text: "Try another word." }}
      columns={[
        {
          header: "Model",
          wide: true,
          cell: (row) => {
            if (row.kind === "group") {
              const { group } = row;
              return (
                <span
                  className="flex min-w-0 items-start gap-2"
                  style={indent(row.depth)}
                  data-sub-pipeline-row={group.path}
                  data-open={row.open ? "" : undefined}
                >
                  <ChevronRight
                    size={16}
                    aria-hidden
                    className={`mt-0.5 shrink-0 text-ink-subtle motion-base transition-transform motion-reduce:transition-none ${row.open ? "rotate-90" : ""}`}
                  />
                  <Workflow size={16} aria-hidden className="mt-0.5 shrink-0 text-action" />
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="font-semibold [overflow-wrap:anywhere]">
                      {group.name}
                      <span className="sr-only">, {row.open ? "open" : "closed"}</span>
                    </span>
                    {group.name !== group.path ? (
                      <span className="font-mono text-code-sm text-ink-subtle [overflow-wrap:anywhere]">
                        {group.path}
                      </span>
                    ) : null}
                    <span className="text-meta text-ink-muted">
                      Sub-pipeline · {counted(group.models.length, "model")}
                    </span>
                  </span>
                </span>
              );
            }
            const { model } = row.row;
            return (
              <span className="flex min-w-0 flex-col gap-1" style={indent(row.depth)}>
                <span className="font-mono text-code [overflow-wrap:anywhere]">{model.id}</span>
                {model.writeMode ? (
                  <span className="text-meta text-ink-muted">{doesWords(model)}</span>
                ) : null}
                {model.dataSource?.setUp === false ? (
                  <span className="text-meta text-warning [overflow-wrap:anywhere]">
                    Extract from {model.dataSource.path}, not set up here
                  </span>
                ) : null}
                {model.finding ? (
                  <span className="text-meta text-danger [overflow-wrap:anywhere]">
                    {model.finding.headline}
                  </span>
                ) : null}
                {model.draft ? <DraftMark draft={model.draft} /> : null}
              </span>
            );
          },
        },
        {
          header: "Status",
          width: "w-[9rem]",
          cell: (row) => {
            if (row.kind === "group") {
              const status = row.group.status;
              return unknown || !status ? (
                <span className="text-ink-subtle">Not known</span>
              ) : (
                <StatePill state={status.status}>
                  {status.status === "fresh" || row.group.models.length === 1
                    ? undefined
                    : `${lookUp(status.status)[0]} · ${status.count} of ${row.group.models.length}`}
                </StatePill>
              );
            }
            const { model } = row.row;
            return unknown || model.statusKnown === false ? (
              <span className="text-ink-subtle">Not known</span>
            ) : (
              <ModelStatusPill
                status={model.status ?? "never_built"}
                built={model.built ?? false}
              />
            );
          },
        },
        {
          header: "Rows",
          width: "w-[7rem]",
          priority: 2,
          align: "end",
          cell: (row) =>
            row.kind === "group" ? (
              ""
            ) : typeof row.row.model.rows === "number" ? (
              <span className="font-mono text-code-sm">{count(row.row.model.rows)}</span>
            ) : (
              <span className="text-ink-subtle">No table yet</span>
            ),
        },
        {
          header: "Tests",
          width: "w-[8rem]",
          priority: 2,
          cell: (row) =>
            row.kind === "group" ? (
              ""
            ) : (
              <span className="text-ink-muted">{testsLine(row.row.model)}</span>
            ),
        },
        {
          header: "Runs",
          priority: 2,
          cell: (row) =>
            row.kind === "group" ? (
              ""
            ) : (
              <span className="text-ink-muted">{modelStartWords(row.row.model, pipeline)}</span>
            ),
        },
        {
          header: "Reads",
          priority: 3,
          cell: (row) =>
            row.kind === "group" ? (
              ""
            ) : (
              <span className="font-mono text-code-sm text-ink-muted [overflow-wrap:anywhere]">
                {row.row.model.reads.length === 0 ? "Nothing" : row.row.model.reads.join(", ")}
              </span>
            ),
        },
      ]}
    />
  );
}

/** The panel's title: the model's kind icon and its name. */
function PanelTitle({ node }: { node: PipelineNode }) {
  const Icon = node.code ? Code2 : node.dataSource ? Database : Table2;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Icon size={16} aria-hidden className="shrink-0 text-ink-subtle" />
      <span className="break-all font-mono">{node.id}</span>
    </span>
  );
}

/** A model's side panel (board 02): what it is, whether it is up to date, how it works, what it reads. */
function ModelPanel({
  root,
  link,
  node,
  pipeline,
  path,
  onPick,
}: {
  root: string;
  link: string;
  node: PipelineNode;
  pipeline: Pipeline;
  path: string;
  onPick: (id: string) => void;
}) {
  const table = useLoad<{ columns: { name: string; type: string }[] }>(
    typeof node.rows === "number" ? `${root}/tables/${node.id}` : null,
  );
  const status = node.statusKnown === false ? undefined : (node.status ?? "never_built");
  const built = builtWords(node);
  const failing = status === "failed" || status === "tests_failing" || status === "blocked";
  const named = (ids: string[], none: string) =>
    ids.length === 0 ? (
      <span className="text-ink-subtle">{none}</span>
    ) : (
      <span className="flex min-w-0 flex-col gap-0.5">
        {ids.map((id) => {
          const other = pipeline.nodes.get(id);
          const inside = other?.kind === "model" && other.folder === path;
          return inside ? (
            <button
              key={id}
              type="button"
              onClick={() => onPick(id)}
              className="text-start font-mono text-code-sm text-action hover:underline [overflow-wrap:anywhere]"
            >
              {id}
            </button>
          ) : (
            <Link
              key={id}
              to={
                other?.kind === "model"
                  ? pipelineHref(link, other.folder, other.id)
                  : other?.dataSource
                    ? `${link}/sources/${other.dataSource.path}?item=${encodeURIComponent(other.dataSource.table)}`
                    : objectHref(link, "table", id)
              }
              className="font-mono text-code-sm [overflow-wrap:anywhere]"
            >
              {other?.dataSource && other.kind === "input"
                ? `${other.dataSource.path}.${other.dataSource.table}`
                : id}
            </Link>
          );
        })}
      </span>
    );
  return (
    <div className="flex flex-col gap-4 text-body-sm" data-model-panel={node.id}>
      {node.draft ? <DraftMark draft={node.draft} /> : null}
      {node.description ? <p className="m-0 text-ink">{node.description}</p> : null}
      {/* What the extract's editor says first (#574, #597): its source is not set up here, or a
          change found in it breaks this model. */}
      {node.dataSource?.setUp === false ? (
        <SourceNotSetUp source={node.dataSource.path} link={link} />
      ) : null}
      {node.finding ? <FindingNotice finding={node.finding} link={link} /> : null}
      {status ? (
        <div
          className={`flex flex-col gap-1 rounded-control border p-3 ${
            failing ? "border-danger/60" : "border-line"
          }`}
        >
          <StatePill state={status} />
          {built ? <p className="m-0 text-ink-muted">{built}</p> : null}
          {failing && node.facts?.lastError ? (
            <p className="m-0 text-danger">{node.facts.lastError}</p>
          ) : null}
        </div>
      ) : null}
      <section aria-label="How it works" className="flex flex-col">
        <h3 className="m-0 mb-1 text-label text-ink-subtle uppercase">How it works</h3>
        <PanelRow label="Updates">{node.writeMode ? doesWords(node) : "—"}</PanelRow>
        <PanelRow label="Stored">{storedWords(node.partition)}</PanelRow>
        <PanelRow label="Runs">{modelStartWords(node, pipeline)}</PanelRow>
        <PanelRow label="Tests">
          <span
            className={
              testsLine(node).includes("pass")
                ? "text-success"
                : testsLine(node) === "Tests failing"
                  ? "text-danger"
                  : ""
            }
          >
            {testsLine(node)}
          </span>
        </PanelRow>
      </section>
      <section aria-label="Lineage" className="flex flex-col">
        <h3 className="m-0 mb-1 text-label text-ink-subtle uppercase">Lineage</h3>
        <PanelRow label="Reads">{named(node.reads, "Nothing")}</PanelRow>
        <PanelRow label="Read by">{named(node.readBy, "Nothing yet")}</PanelRow>
      </section>
      <section aria-label="Columns" className="flex flex-col">
        <h3 className="m-0 mb-1 text-label text-ink-subtle uppercase">Columns</h3>
        {typeof node.rows !== "number" ? (
          <p className="m-0 text-ink-subtle">Its table is made by its first run.</p>
        ) : table.error ? (
          <p className="m-0 text-ink-subtle">Its columns could not be read.</p>
        ) : !table.data ? (
          <Loading what="its columns" lines={2} />
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {table.data.columns.map((column) => (
              <li
                key={column.name}
                className="flex items-baseline justify-between gap-3 border-line border-b py-1.5 last:border-b-0"
              >
                <span className="font-mono text-code-sm [overflow-wrap:anywhere]">
                  {column.name}
                </span>
                <span className="shrink-0 text-meta text-ink-subtle">{column.type}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function PanelRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 border-line border-b py-2 last:border-b-0">
      <span className="text-ink-muted">{label}</span>
      <span className="min-w-0 text-ink">{children}</span>
    </div>
  );
}

/** `Open model` (the one filled button), `Run ▾` and `⋯`. */
function PanelFooter({
  root,
  link,
  node,
  mayRun,
  mayPause,
  onBackfill,
  onPaused,
}: {
  root: string;
  link: string;
  node: PipelineNode;
  mayRun: boolean;
  mayPause: boolean;
  onBackfill: () => void;
  onPaused: () => void;
}) {
  const own = node.facts?.pausedBy === "model";
  const pause = async () => {
    try {
      if (own) await api.delete(`${root}/models/pauses/${node.id}`);
      else await api.put(`${root}/models/pauses/${node.id}`, {});
      notify.success(own ? `Resumed ${node.id}.` : `Paused ${node.id}. Run still runs it.`);
      onPaused();
    } catch (caught) {
      notify.error(caught);
    }
  };
  const more: MenuItem[] = [
    ...(typeof node.rows === "number"
      ? [
          {
            label: "Open its table",
            icon: <Table2 aria-hidden="true" size={14} />,
            onSelect: () => navigate(objectHref(link, "table", node.id)),
          },
        ]
      : []),
    ...(mayPause && node.draft !== "new" && node.facts?.pausedBy !== "folder"
      ? [
          {
            label: own ? "Resume this model" : "Pause this model",
            icon: own ? (
              <CirclePlay aria-hidden="true" size={14} />
            ) : (
              <Pause aria-hidden="true" size={14} />
            ),
            onSelect: () => void pause(),
          },
        ]
      : []),
  ];
  return (
    <span className="flex w-full flex-wrap items-center gap-2">
      <Button variant="primary" onClick={() => navigate(objectHref(link, "model", node.id))}>
        <Code2 size={14} aria-hidden />
        Open model
      </Button>
      <RunMenu
        root={root}
        link={link}
        path={node.id}
        deployed={node.draft !== "new"}
        drafted={node.draft === "changed"}
        may={mayRun}
        extra={
          node.incremental
            ? [
                {
                  label: "Backfill…",
                  description: "Rewrites the days you pick, in UTC",
                  onSelect: onBackfill,
                },
              ]
            : []
        }
        full={Boolean(node.incremental)}
      />
      {more.length > 0 ? (
        <span className="ml-auto">
          <Menu
            label={<Ellipsis aria-hidden="true" size={16} />}
            ariaLabel={`More for ${node.id}`}
            align="end"
            triggerClassName="border border-line-control inline-flex size-8 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink"
            items={more}
          />
        </span>
      ) : null}
    </span>
  );
}

/** Settings: its description, where it lives, and its pause (decision 8). */
function SettingsTab({
  path,
  description,
  describable,
  onDescribe,
  row,
  repositoryOwned,
  mayTakeOver,
  onTakeOver,
  paused,
  heldBy,
  pause,
  mayPause,
  onPause,
  hasModels,
  parent,
}: {
  path: string;
  description: string;
  describable: boolean;
  onDescribe: (next: string) => void;
  row: ReturnType<typeof pipelineRows>[number] | undefined;
  repositoryOwned: boolean;
  mayTakeOver: boolean;
  onTakeOver: () => unknown;
  /** Its own pause. */
  paused: boolean;
  /** Not paused itself, but held by a paused workspace or instance. */
  heldBy?: "workspace" | "instance" | null | undefined;
  pause: { at: string; byName: string | null; reason: string } | undefined;
  mayPause: boolean;
  onPause: (paused: boolean) => void;
  hasModels: boolean;
  /** The paused pipeline above it that holds it (#763). */
  parent?: { name: string; href: string } | undefined;
}) {
  return (
    <div className="h-full min-h-0 overflow-y-auto pt-4">
      <div className="flex max-w-[48rem] flex-col">
        <SettingRow label="Description" keys="folder.yaml · description">
          <InPlaceText
            value={description}
            label="The pipeline's description"
            empty="Say what this pipeline is for"
            readOnly={!describable}
            onSave={onDescribe}
          />
          {!describable && description === "" ? (
            <span className="text-ink-subtle">None</span>
          ) : null}
        </SettingRow>
        <SettingRow label="Lives in">
          <span className="flex flex-col gap-2">
            {row ? <LivesIn row={row} /> : null}
            {repositoryOwned ? (
              <TakeOverBar
                noun="pipeline"
                name={path}
                how="kept"
                onTakeOver={mayTakeOver ? onTakeOver : undefined}
                more="Taking it over takes its folder.yaml alone. Each model is taken over in its editor."
              />
            ) : row?.livesIn === "both" ? (
              <span className="text-meta text-ink-muted">
                {counted(row.places.repository, "file")} in the repository,{" "}
                {counted(row.places.console, "file")} in the console.
              </span>
            ) : null}
          </span>
        </SettingRow>
        {hasModels ? (
          <SettingRow label="Pause">
            <span className="flex flex-col gap-1">
              <PipelinePause
                path={path}
                paused={paused}
                mayPause={mayPause}
                onChange={onPause}
                parent={parent}
              />
              {paused && pause ? (
                <span className="text-meta text-ink-muted">
                  Paused {pause.byName ? `by ${pause.byName} ` : ""}on {stamp(pause.at)}
                  {pause.reason ? `: ${pause.reason}` : "."}
                </span>
              ) : null}
              {heldBy ? (
                <span className="text-meta text-ink-muted">
                  {heldBy === "workspace"
                    ? "It waits now because this workspace is paused. Resuming the workspace starts it again."
                    : "It waits now because the instance is paused."}
                </span>
              ) : null}
            </span>
          </SettingRow>
        ) : null}
      </div>
    </div>
  );
}

function SettingRow({
  label,
  keys,
  children,
}: {
  label: string;
  /** The key it writes, said at its foot (decision 5). */
  keys?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2 border-line border-b py-4 md:grid-cols-[10rem_minmax(0,1fr)] md:gap-6">
      <span className="font-medium text-ink">{label}</span>
      <span className="flex min-w-0 flex-col gap-1">
        {children}
        {keys ? <span className="text-meta text-ink-subtle">Writes {keys}</span> : null}
      </span>
    </div>
  );
}

/**
 * What the deployed folder file says, to start a draft of it from: its description is not all it
 * says (decision 0031). Empty when there is none.
 */
async function deployedBody(
  root: string,
  at: string,
  file: { file: boolean; description: string | null } | undefined,
): Promise<Record<string, unknown>> {
  if (!file?.file) return {};
  try {
    return (await api.get<{ body: Record<string, unknown> }>(`${root}/resources/${at}`)).body;
  } catch {
    // Deployed before 0.13 as a pipeline's file: the next deploy makes it a folder's file.
    return file.description ? { description: file.description } : {};
  }
}

/** A pipeline's new name: lowercase parts with `/` between, as New pipeline asks. */
const PIPELINE_PATH = new RegExp(PATH_PATTERN);

/** The bodies of a pipeline's models and file, as a draft of each would hold them now. */
async function changesOf(
  root: string,
  paths: readonly { path: string; kind: "model" | typeof FOLDER_KIND }[],
): Promise<
  {
    path: string;
    kind: string;
    schemaVersion: number;
    body: Record<string, unknown>;
    revision?: number;
  }[]
> {
  return Promise.all(
    paths.map(async ({ path, kind }) => {
      const draft = await readDraft(root, path);
      if (draft)
        return {
          path,
          kind,
          schemaVersion: draft.schemaVersion,
          body: draft.body,
          revision: draft.revision,
        };
      const live = await api.get<{ schemaVersion?: number; body: Record<string, unknown> }>(
        `${root}/resources/${path}`,
      );
      return { path, kind, schemaVersion: live.schemaVersion ?? 1, body: live.body };
    }),
  );
}

/** Rename…: moves the pipeline's folder, each model and its file, as one draft (decision 0027 §7). */
function RenamePipeline({
  open,
  root,
  link,
  path,
  models,
  files,
  impact,
  onClose,
}: {
  open: boolean;
  root: string;
  link: string;
  path: string;
  models: PipelineNode[];
  /** Its folder.yaml and its sub-pipelines', which move with it (#763). */
  files: string[];
  impact: ImpactTable[];
  onClose: () => void;
}) {
  const [name, setName] = useState(path);
  const subs = new Set(models.map((one) => one.folder).filter((one) => one !== path)).size;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const next = name.trim();
  const removing = models.filter((one) => one.draft === "removed");
  const problem =
    next === path
      ? undefined
      : !PIPELINE_PATH.test(next)
        ? "Lowercase letters, digits, - and _, with / between parts."
        : undefined;
  const go = async () => {
    if (busy || problem || next === path || removing.length > 0) return;
    setBusy(true);
    setFailed(undefined);
    try {
      const changes = await changesOf(root, [
        ...models.map((one) => ({ path: one.id, kind: "model" as const })),
        ...files.map((one) => ({ path: one, kind: FOLDER_KIND as typeof FOLDER_KIND })),
      ]);
      await api.post(`${root}/drafts/batch`, {
        changes: changes.map((one) => ({
          ...one,
          to: `${next}/${one.path.slice(path.length + 1)}`,
        })),
      });
      notify.success(`Renamed ${path} to ${next} in a draft. Deploy it to move its tables.`);
      onClose();
      navigate(pipelineHref(link, next));
    } catch (caught) {
      setFailed(failureText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Rename ${path}`}
      description={
        models.length === 0
          ? "Its folder.yaml moves to the new name, as a draft you deploy."
          : subs > 0
            ? `Its models and its ${counted(subs, "sub-pipeline")} move with it, each table to the new name, as a draft you deploy.`
            : "Its models move with it, each table to the new name, as a draft you deploy."
      }
      size="wide"
      footer={
        <span className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={Boolean(problem) || next === path || removing.length > 0}
            onClick={() => void go()}
          >
            Rename in a draft
          </Button>
        </span>
      }
    >
      <div className="flex flex-col gap-4">
        <TextField
          name="pipeline-name"
          label="New name"
          value={name}
          onChange={setName}
          {...(problem ? { error: problem } : {})}
        />
        {removing.length > 0 ? (
          <Notice tone="attention">
            A draft removes {listOf(removing.map((one) => one.id))}. Deploy or discard that first.
          </Notice>
        ) : null}
        {failed ? <Notice tone="danger">{failed}</Notice> : null}
        <ImpactPreview action="rename" tables={impact} link={link} />
      </div>
    </Dialog>
  );
}

/** Delete…: a draft that deletes each model and the file, with what reads their tables first (F9, F13). */
function RemovePipeline({
  open,
  root,
  link,
  path,
  models,
  files,
  fileDeployed,
  impact,
  onClose,
}: {
  open: boolean;
  root: string;
  link: string;
  path: string;
  models: PipelineNode[];
  /** Its folder.yaml and its sub-pipelines', which are deleted with it (#763). */
  files: string[];
  fileDeployed: boolean;
  impact: ImpactTable[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const subs = new Set(models.map((one) => one.folder).filter((one) => one !== path)).size;
  // What a deploy would still change: a pipeline that was only ever a draft is gone at once.
  const tables = models.some((one) => one.draft !== "new");
  const [failed, setFailed] = useState<string>();
  const go = async () => {
    setBusy(true);
    setFailed(undefined);
    try {
      await api.post(`${root}/drafts/batch`, {
        changes: [
          ...models.map((one) => ({ path: one.id, kind: "model", deleted: true })),
          ...files.map((one) => ({ path: one, kind: FOLDER_KIND, deleted: true })),
        ],
      });
      notify.success(
        tables
          ? `Removed ${path} in a draft. Deploy it to drop its tables.`
          : fileDeployed
            ? `Removed ${path} in a draft. Deploy it to remove its folder.yaml.`
            : `Removed ${path}. It was only a draft, so nothing is left to deploy.`,
      );
      onClose();
      navigate(pipelinesHref(link, "list"));
    } catch (caught) {
      setFailed(failureText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Delete ${path}?`}
      description={
        models.length === 0
          ? "A draft deletes its folder.yaml. It has no model, so no table is dropped."
          : `A draft deletes its ${counted(models.length, "model")}${subs > 0 ? `, with those of its ${counted(subs, "sub-pipeline")}` : ""}${files.length === 0 ? "" : files.length === 1 ? ", and its folder.yaml" : `, and ${files.length} folder.yaml files`}. Once deployed, their tables are dropped.`
      }
      size="wide"
      footer={
        <span className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={() => void go()}>
            <Trash2 size={14} aria-hidden />
            Delete
          </Button>
        </span>
      }
    >
      <div className="flex flex-col gap-4">
        {failed ? <Notice tone="danger">{failed}</Notice> : null}
        <ImpactPreview action="remove" tables={impact} link={link} />
      </div>
    </Dialog>
  );
}
