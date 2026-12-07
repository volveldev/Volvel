import { Button, Notice, SelectField, SideSheet } from "@volvel/ui";
import { type Edge, useReactFlow } from "@xyflow/react";
import { CirclePlay, Focus, FolderClosed, FolderOpen, Pause, Play, Workflow } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import type { Positions } from "../flowCanvas.ts";
import { BottomSheet } from "../kit/BottomSheet.tsx";
import { permissionTo, useMay } from "../kit/Can.tsx";
import { DataTable } from "../kit/DataTable.tsx";
import { count, counted, listOf } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import {
  EmptyCanvas,
  FilterChips,
  Inspector,
  KeyValues,
  MasterDetail,
  useWide,
  WIDE,
} from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import {
  DerivedTag,
  type ImpactAction,
  ImpactPreview,
  type ImpactTable,
  ModelStatusPill,
  NextRead,
  RunsUnknown,
  rebuiltFromScratch,
  WriteModeSentence,
} from "../kit/pipelines.tsx";
import { useReferences } from "../kit/references.tsx";
import { Code, DraftMark, OwnershipTag, type State } from "../kit/status.tsx";
import { useTitleObject } from "../kit/title.ts";
import { Page, when } from "../ListScreen.tsx";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { CanvasFrame, FIT, readableView } from "../screens/CanvasFrame.tsx";
import {
  type CanvasNode,
  EDGE_DRAFT,
  FolderActions,
  NodeRuns,
  NodeUnreached,
  type PipelineCardData,
  pipelineCardName,
} from "../screens/FlowCanvasParts.tsx";
import {
  FlowMiniMap,
  MiniMapToggle,
  miniMapClass,
  useMiniMapShown,
} from "../screens/flow/FlowMiniMap.tsx";
import { useStreamConnected } from "../stream.ts";
import { BackfillSheet } from "./Backfill.tsx";
import {
  buildPipeline,
  type DrawnGraph,
  type DrawnNode,
  drawnGraph,
  drawnSize,
  factsOf,
  folderBoxes,
  LARGE,
  layOut,
  layoutKey,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusList,
  matches,
  NEEDS_ATTENTION,
  neighbourhood,
  type Pipeline,
  type PipelineNode,
  runSet,
  startsOf,
  type TableAnswer,
  within,
} from "./graph.ts";

/**
 * The pipeline graph (#404, decision 0015): each model and the table it builds as one card, the
 * tables they read, and the order they run in, drawn by the flow canvas. A list view draws the
 * same graph for the keyboard and for screen readers; a phone has both, the drawer a sheet over
 * the graph's foot, and shows status only (#506). Selecting a card opens its drawer. Each status is the runner's (`GET /models/status`, kept current by the event stream,
 * #401); the run actions show what a run would change, and Run starts it.
 */

/** What a run asks for: `POST /models/run`. */
interface RunRequest {
  model: string;
  downstream?: boolean;
  to?: string[];
  /** A full refresh: every row read, the table replaced whole (decision 0019 §5). */
  full?: boolean;
}

/** What a person without the permission is told, where a control is held back. */
const MAY_NOT_RUN = `Starting a run of a model takes ${permissionTo("model_run:write")} in this workspace. Ask whoever manages roles in this tenant.`;
const MAY_NOT_PAUSE = `Pausing a model or a folder takes ${permissionTo("trigger:write")} in this workspace. Ask whoever manages roles in this tenant.`;

/** The levels a neighbourhood can show, each way. */
const LEVELS = ["1", "2", "3", "all"] as const;
type Level = (typeof LEVELS)[number];
const levelsOf = (level: Level) => (level === "all" ? Number.POSITIVE_INFINITY : Number(level));

/** A run being chosen: from a model, to the models chosen, or with everything downstream. */
interface Choosing {
  from: string;
  to: string[];
}

/** Layouts kept for this visit, by the graph they lay out: a graph is laid out once until it changes. */
const LAID_OUT = new Map<string, Positions>();
const remember = (key: string, positions: Positions) => {
  LAID_OUT.set(key, positions);
  if (LAID_OUT.size > 24) LAID_OUT.delete(LAID_OUT.keys().next().value as string);
};

/**
 * The positions of a drawn graph. Up to `LARGE` nodes as the page draws; above, in a Web Worker,
 * and undefined until it answers, so the screen does not stop (decision 0015, section 2).
 */
export function usePipelineLayout(graph: DrawnGraph): Positions | undefined {
  const key = useMemo(() => layoutKey(graph), [graph]);
  const large = graph.nodes.length > LARGE && typeof Worker !== "undefined";
  const [answered, setAnswered] = useState<{ key: string; positions: Positions }>();
  const now = useMemo(() => {
    const kept = LAID_OUT.get(key);
    if (kept || large) return kept;
    const positions = layOut(graph);
    remember(key, positions);
    return positions;
  }, [key, large, graph]);
  useEffect(() => {
    if (!large || LAID_OUT.has(key)) return;
    const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ key: string; positions: Positions }>) => {
      remember(event.data.key, event.data.positions);
      setAnswered(event.data);
      worker.terminate();
    };
    worker.postMessage({
      key,
      sizes: Object.fromEntries(graph.nodes.map((node) => [node.id, drawnSize(node)])),
      edges: graph.edges.map((edge) => ({ from: edge.from, to: edge.to })),
    });
    return () => worker.terminate();
  }, [key, large, graph]);
  return now ?? (answered?.key === key ? answered.positions : undefined);
}

/** The card's data, as the canvas's cards read it. */
function cardOf(node: DrawnNode): PipelineCardData {
  if (node.type === "folder")
    return {
      type: "folder",
      name: node.folder,
      models: node.models.length,
      draft: node.draft ? "changed" : null,
    };
  const one = node.node;
  return {
    type: node.type,
    name: one.id,
    starts: startsOf(one.triggers ?? []),
    ...(one.code ? { code: true } : {}),
    ...(one.dataSource
      ? {
          dataSource: one.dataSource.path,
          ...(one.kind === "input" ? { label: one.dataSource.table } : {}),
        }
      : {}),
    ...(one.writeMode ? { writeMode: one.writeMode } : {}),
    ...(one.mergeKey ? { mergeKey: one.mergeKey } : {}),
    rows: one.rows,
    tests: one.tests ?? 0,
    place: one.place,
    draft: one.draft,
    built: one.built ?? false,
    missing: one.missing ?? false,
  };
}

/**
 * Fits the graph in view when what is drawn changes: a focus, a folder opened, a filter. The
 * pipeline graph and a pipeline run's graph (#406) both fit by it; `testId` is the canvas's.
 */
export function FitsWhenChanged({
  token,
  on,
  testId = "pipeline-graph",
}: {
  token: string;
  on?: readonly string[] | undefined;
  testId?: string;
}) {
  const flow = useReactFlow<CanvasNode>();
  const last = useRef<string>(undefined);
  useEffect(() => {
    if (last.current === token) return;
    // The cards are measured a frame or two after they are drawn; the fit waits for them.
    let frame = 0;
    let tries = 0;
    const fit = () => {
      const cards = flow.getNodes();
      // The canvas must have its size (its styles come with the screen's code, and may arrive
      // after it), and its cards theirs. It is controlled: what it measured is on its own copy.
      const box = document.querySelector(`[data-testid="${testId}"]`)?.getBoundingClientRect();
      if (
        box &&
        box.width > 0 &&
        box.height > 0 &&
        cards.length > 0 &&
        cards.every((one) => flow.getInternalNode(one.id)?.measured?.width)
      ) {
        // The whole graph as every read-only canvas fits it: a graph wider than the canvas at a
        // size text can be read at opens on its first column, where what runs first is (#506).
        const whole =
          on && on.length > 0 ? undefined : readableView(flow.getNodesBounds(cards), box);
        const looking = whole
          ? flow.setViewport(whole).then(() => true)
          : flow.fitView({ ...FIT, nodes: (on ?? []).map((id) => ({ id })) });
        void looking.then(() => {
          const { x, y, zoom } = flow.getViewport();
          tries += 1;
          // A fit that could not be worked out is tried again on the next frame.
          if (![x, y, zoom].every(Number.isFinite)) {
            if (tries < 60) frame = requestAnimationFrame(fit);
            return;
          }
          last.current = token;
        });
        return;
      }
      tries += 1;
      if (tries < 60) frame = requestAnimationFrame(fit);
    };
    frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [token, flow, on, testId]);
  return null;
}

export function PipelineGraph({
  root,
  link,
  editable,
}: {
  root: string;
  link: string;
  /** A dev workspace, where drafts are made: its graph can show them. */
  editable: boolean;
}) {
  const tablet = useWide(WIDE.rail);
  const [mode, setMode] = useUrlParam<"deployed" | "drafts">("show", "deployed");
  const drafts = editable && mode === "drafts";
  const [view, setView] = useUrlParam<"graph" | "list">("view", "graph");
  const [search, setSearch] = useUrlParam("q", "");
  const [only, setOnly] = useUrlParam<"all" | "attention">("only", "all");
  const [focus, setFocus] = useUrlParam("focus");
  const [up, setUp] = useUrlParam<Level>("up", "1");
  const [down, setDown] = useUrlParam<Level>("down", "1");
  const [folder] = useUrlParam("folder");
  const [collapsedParam, setCollapsed] = useUrlParam("collapsed");
  const [chosen, setChosen] = useUrlParam("model", undefined, { push: true });
  const [choosing, setChoosing] = useState<Choosing>();
  const [preview, setPreview] = useState<{
    action: ImpactAction;
    title: string;
    paths: string[];
    request: RunRequest;
  }>();
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string>();
  // The model a backfill is being chosen for (#530): kept while its sheet slides shut.
  const [backfill, setBackfill] = useState<{ model: string; open: boolean; opening: number }>();
  const [mapShown, setMapShown] = useMiniMapShown();
  // A phone has the graph too, as the flow builder has (#506): the list is a view beside it.
  const showGraph = view === "graph";
  // On a phone the drawer is a sheet over the foot of the graph, as a step's settings are in the
  // flow builder (#159), so the graph above it stays in use. Running stays a wider screen's.
  const sheeted = !tablet && showGraph;
  const [sheetSize, setSheetSize] = useState<"half" | "full">("half");
  const lastDrawer = useRef<{
    label: string;
    title: ReactNode;
    eyebrow: string;
    footer: ReactNode;
    body: ReactNode;
  }>(undefined);

  const deployed = useLoad<ModelGraphAnswer>(`${root}/models/graph`);
  const drafted = useLoad<ModelGraphAnswer>(drafts ? `${root}/models/graph?drafts=true` : null);
  const resources = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  const tables = useLoad<{ items: TableAnswer[] }>(`${root}/tables${drafts ? "?drafts=true" : ""}`);
  const readers = useReferences(root, "table");
  // What the runner says of each model; the event stream marks it out of date, and while the
  // stream is down it is asked for every few seconds.
  const streaming = useStreamConnected();
  const runner = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: streaming ? undefined : 10_000,
  });
  // Without the runner's answer no model is known to be failing or stale: the filter for them is
  // not offered, and `RunsUnknown` above the graph says why (#494).
  const statusesUnknown = Boolean(runner.error) && !runner.data;
  const attentionOnly = only === "attention" && !statusesUnknown;
  const may = useMay(root, "model_run:write", "trigger:write");
  const mayRun = may("model_run:write");
  const mayPause = may("trigger:write");
  // The bodies of the models a draft changes: what starts them and their tests, as drafted.
  const draftBodies = useDraftBodies(
    root,
    drafts ? (drafted.data?.models.filter((one) => one.draft).map((one) => one.path) ?? []) : [],
  );
  const facts = useMemo(() => factsOf(runner.data), [runner.data]);
  const pausedFolders = useMemo(() => new Set(runner.data?.pausedFolders ?? []), [runner.data]);

  const pipeline = useMemo<Pipeline | undefined>(() => {
    if (!deployed.data || (drafts && !drafted.data)) return undefined;
    return buildPipeline({
      deployed: deployed.data,
      drafted: drafts ? drafted.data : undefined,
      resources: resources.data?.items ?? [],
      draftBodies,
      tables: tables.data?.items ?? [],
      facts,
      // The runner did not answer: no status is known (#494).
      factsKnown: !(runner.error && !runner.data),
    });
  }, [
    deployed.data,
    drafted.data,
    drafts,
    resources.data,
    tables.data,
    draftBodies,
    facts,
    runner.error,
    runner.data,
  ]);

  const folders = useMemo(
    () =>
      pipeline
        ? [
            ...new Set(
              [...pipeline.nodes.values()]
                .filter((one) => one.kind === "model" && one.folder)
                .map((one) => one.folder),
            ),
          ].sort()
        : [],
    [pipeline],
  );
  const models = pipeline ? [...pipeline.nodes.values()].filter((one) => one.kind === "model") : [];
  // A large graph opens with its folders collapsed; one opened on a folder, with the others.
  const collapsed = useMemo(() => {
    if (collapsedParam !== undefined)
      return new Set(collapsedParam.split(",").filter((one) => one !== ""));
    if (folder) return new Set(folders.filter((one) => one !== folder));
    return new Set(models.length > LARGE ? folders : []);
  }, [collapsedParam, folder, folders, models.length]);
  const toggleFolder = (name: string) => {
    const next = new Set(collapsed);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setCollapsed([...next].join(","));
  };

  // What is kept: a neighbourhood, or the models that need attention with what they read.
  const keep = useMemo(() => {
    if (!pipeline) return undefined;
    let kept: Set<string> | undefined;
    if (focus && pipeline.nodes.has(focus))
      kept = neighbourhood(pipeline.edges, focus, levelsOf(up as Level), levelsOf(down as Level));
    if (attentionOnly) {
      const attention = new Set<string>();
      for (const node of pipeline.nodes.values()) {
        if (node.kind !== "model" || !NEEDS_ATTENTION.includes(node.status ?? "never_built"))
          continue;
        attention.add(node.id);
        for (const read of node.reads) attention.add(read);
      }
      kept = kept ? new Set([...kept].filter((one) => attention.has(one))) : attention;
    }
    return kept;
  }, [pipeline, focus, up, down, attentionOnly]);

  const graph = useMemo(
    () => (pipeline ? drawnGraph(pipeline, { keep, collapsed }) : { nodes: [], edges: [] }),
    [pipeline, keep, collapsed],
  );
  const positions = usePipelineLayout(graph);

  const selected = chosen && pipeline?.nodes.has(chosen) ? pipeline.nodes.get(chosen) : undefined;
  const selectedFolder = chosen?.startsWith("folder:") ? chosen.slice("folder:".length) : undefined;
  useTitleObject(folder ?? undefined);

  // What is dimmed: outside what a run being chosen reaches, or what the search does not find.
  const reach = useMemo(
    () => (choosing && pipeline ? within(pipeline.edges, choosing.from, "down") : undefined),
    [choosing, pipeline],
  );
  /** What a run being chosen can go to: a deployed model the one it starts from reaches. */
  const runnable = useCallback(
    (id: string) => {
      const node = pipeline?.nodes.get(id);
      return Boolean(reach?.has(id) && node?.kind === "model" && node.draft !== "new");
    },
    [reach, pipeline],
  );
  const fitOn = useMemo(
    () => (choosing && reach ? [choosing.from, ...reach] : undefined),
    [choosing, reach],
  );
  const dimmed = useMemo(() => {
    const out = new Set<string>();
    for (const node of graph.nodes) {
      if (reach && choosing) {
        if (node.id !== choosing.from && !runnable(node.id)) out.add(node.id);
      } else if (search && node.type !== "folder" && !matches(node.node, search)) out.add(node.id);
      else if (
        search &&
        node.type === "folder" &&
        !node.folder.toLowerCase().includes(search.toLowerCase())
      )
        out.add(node.id);
    }
    return out;
  }, [graph, reach, choosing, search, runnable]);

  const statuses = useMemo(() => {
    const runs = new Map<string, { state: State }>();
    for (const node of graph.nodes) {
      // Without the runner's answer no status is known: a card shows none, not Never built (#494).
      if (node.type === "folder") {
        if (!(runner.error && !runner.data)) runs.set(node.id, { state: node.status });
      } else if (node.type === "model" && node.node.statusKnown !== false)
        runs.set(node.id, { state: node.node.status ?? "never_built" });
    }
    return runs;
  }, [graph, runner.data, runner.error]);

  const canvasNodes = useMemo<CanvasNode[]>(() => {
    if (!positions) return [];
    const boxes = folderBoxes(graph, positions).filter(() => folders.length > 0);
    const parentOf = new Map<string, { id: string; x: number; y: number }>();
    const drawn: CanvasNode[] = boxes.map((box) => {
      const id = `box:${box.folder}`;
      for (const model of box.models) parentOf.set(model, { id, x: box.x, y: box.y });
      return {
        id,
        type: "folderBox",
        position: { x: box.x, y: box.y },
        style: { width: box.width, height: box.height },
        selectable: false,
        focusable: false,
        draggable: false,
        data: { id, node: { type: "folderBox", name: box.folder } as never },
        ariaLabel: `The folder ${box.folder}, open`,
      };
    });
    for (const node of graph.nodes) {
      const at = positions[node.id];
      if (!at) continue;
      const parent = parentOf.get(node.id);
      const card = cardOf(node);
      const isChosen = choosing
        ? choosing.to.includes(node.id) || choosing.from === node.id
        : chosen === node.id;
      drawn.push({
        id: node.id,
        type: node.type,
        position: parent ? { x: at.x - parent.x, y: at.y - parent.y } : at,
        ...(parent ? { parentId: parent.id } : {}),
        data: { id: node.id, node: card as never },
        selected: isChosen,
        draggable: false,
        ariaLabel: pipelineCardName(card, statuses.get(node.id)?.state),
      });
    }
    return drawn;
  }, [graph, positions, folders.length, chosen, choosing, statuses]);

  const canvasEdges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: `${edge.from}->${edge.to}`,
        source: edge.from,
        target: edge.to,
        type: "flow",
        ...(edge.draft ? { style: EDGE_DRAFT } : {}),
        ariaLabel: `${edge.to.replace(/^folder:/, "folder ")} reads ${edge.from.replace(/^folder:/, "folder ")}${edge.draft ? ", only in a draft" : ""}`,
      })),
    [graph],
  );

  const pick = (id: string | undefined) => {
    if (!id) return setChosen(undefined);
    if (choosing && pipeline) {
      // Choosing what a run goes to: only what the model reaches can be chosen.
      if (id === choosing.from || !runnable(id)) return;
      setChoosing({
        ...choosing,
        to: choosing.to.includes(id)
          ? choosing.to.filter((one) => one !== id)
          : [...choosing.to, id],
      });
      return;
    }
    setChosen(id);
  };

  const title = folder ? `Pipeline ${folder}` : "Pipeline graph";
  const description =
    "Each model and the derived table it builds, with the tables it reads. A model runs after the models it reads.";

  if (deployed.error)
    return (
      <Page title={title}>
        <ErrorState error={deployed.error} what="the pipeline graph" onRetry={deployed.reload} />
      </Page>
    );
  if (drafted.error)
    return (
      <Page title={title}>
        <ErrorState
          error={drafted.error}
          what="the graph with its drafts"
          onRetry={drafted.reload}
        />
      </Page>
    );
  if (!pipeline)
    return (
      <Page title={title}>
        <Loading what="the pipeline graph" />
      </Page>
    );

  const startRun = async () => {
    if (!preview) return;
    setStarting(true);
    setRefused(undefined);
    try {
      const { pipelineRun } = await api.post<{ pipelineRun: { id: string } }>(
        `${root}/models/run`,
        preview.request,
      );
      setPreview(undefined);
      setChoosing(undefined);
      notify.success(`Started a run of ${counted(preview.paths.length, "model")}.`, {
        link: { label: "Open the run", href: `${link}/pipeline-runs/${pipelineRun.id}` },
      });
    } catch (caught) {
      // Said where the person is looking, not in a toast behind the sheet.
      setRefused(failureText(caught));
    } finally {
      setStarting(false);
    }
  };
  /** Pauses or resumes a model or a folder: its schedule and inputs-changed starts are held, not a person's Run. */
  const setPaused = async (path: string, paused: boolean, what: string) => {
    try {
      if (paused) await api.put(`${root}/models/pauses/${path}`, {});
      else await api.delete(`${root}/models/pauses/${path}`);
      notify.success(
        paused
          ? `Paused ${what}. It runs only when started by hand.`
          : `Resumed ${what}. It runs again when its schedule or its inputs say so.`,
      );
    } catch (caught) {
      notify.error(caught);
    }
  };

  const filtered = Boolean(focus) || attentionOnly;
  const listRows = pipeline.order
    .map((path) => pipeline.nodes.get(path) as PipelineNode)
    .filter((node) => node && (!keep || keep.has(node.id)) && matches(node, search ?? ""));

  const clearFilters = () => {
    setFocus(undefined);
    setOnly("all");
    setSearch("");
  };

  // What is chosen, said in the drawer beside the graph, or in the sheet over its foot on a phone.
  const drawer =
    selected || selectedFolder
      ? {
          label: selected
            ? `The ${selected.kind === "model" ? "model" : "table"} chosen`
            : "The folder chosen",
          title: <span className="font-mono">{selected?.id ?? selectedFolder}</span>,
          eyebrow: selected
            ? selected.kind === "model"
              ? selected.code
                ? "Code model and derived table"
                : selected.dataSource
                  ? "Extract and derived table"
                  : "Model and derived table"
              : selected.dataSource
                ? "A data source's table"
                : "Table"
            : "Folder",
          footer: selected ? (
            <DrawerFooter node={selected} link={link} />
          ) : selectedFolder ? (
            <Button
              variant="primary"
              onClick={() => {
                toggleFolder(selectedFolder);
                setChosen(undefined);
              }}
            >
              {collapsed.has(selectedFolder) ? "Open the folder" : "Collapse the folder"}
            </Button>
          ) : null,
          body: selected ? (
            <NodeDrawer
              link={link}
              node={selected}
              pipeline={pipeline}
              drafts={drafts}
              running={tablet}
              mayRun={mayRun}
              mayPause={mayPause}
              pausedFolder={pausedFolders.has(selected.folder)}
              onPause={(path, paused, what) => void setPaused(path, paused, what)}
              onPick={(id) => setChosen(id)}
              {...(showGraph && selected.folder
                ? {
                    onCollapse: () => {
                      toggleFolder(selected.folder);
                      setChosen(undefined);
                    },
                  }
                : {})}
              onFocus={(levels) => {
                setFocus(selected.id);
                setUp(levels.up === "1" ? undefined : levels.up);
                setDown(levels.down === "1" ? undefined : levels.down);
              }}
              onRun={(action) => {
                setRefused(undefined);
                if (action === "choose") {
                  setChoosing({ from: selected.id, to: [] });
                  setChosen(undefined);
                  if (!showGraph) setView(undefined);
                  return;
                }
                if (action === "backfill") {
                  setBackfill({
                    model: selected.id,
                    open: true,
                    opening: (backfill?.opening ?? 0) + 1,
                  });
                  return;
                }
                if (action === "full") {
                  setPreview({
                    action: "full_refresh",
                    title: "Run a full refresh",
                    paths: [selected.id],
                    request: { model: selected.id, full: true },
                  });
                  return;
                }
                setPreview({
                  action,
                  title: action === "run" ? "Run this model" : "Run with what reads it",
                  paths: runSet(pipeline, selected.id, action === "run" ? "alone" : "downstream"),
                  request:
                    action === "run"
                      ? { model: selected.id }
                      : { model: selected.id, downstream: true },
                });
              }}
            />
          ) : selectedFolder ? (
            <FolderDrawer
              folder={selectedFolder}
              pipeline={pipeline}
              onPick={(id) => setChosen(id)}
              paused={pausedFolders.has(selectedFolder)}
              mayPause={mayPause}
              onPause={(path, paused, what) => void setPaused(path, paused, what)}
            />
          ) : null,
        }
      : undefined;
  // The sheet slides shut showing what it showed.
  if (drawer) lastDrawer.current = drawer;
  /** When the sheet is put away, the focus goes back to the card it was opened from. */
  const backToCard = (id: string | undefined) => {
    if (!id) return;
    // After the graph has drawn its cards again without the one chosen.
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(
            `[data-testid="pipeline-graph"] .react-flow__node[data-id="${CSS.escape(id)}"]`,
          )
          ?.focus(),
      ),
    );
  };

  return (
    <Page title={title} description={description} fill>
      <div className="flex flex-wrap items-center gap-3" data-pipeline-toolbar="">
        {editable ? (
          <FilterChips<"deployed" | "drafts">
            label="What the graph shows"
            value={drafts ? "drafts" : "deployed"}
            onChange={(next) => setMode(next === "deployed" ? undefined : next)}
            options={[
              { value: "deployed", label: "Deployed" },
              { value: "drafts", label: "With drafts" },
            ]}
          />
        ) : null}
        <FilterChips<"graph" | "list">
          label="View"
          value={view}
          onChange={(next) => setView(next === "graph" ? undefined : next)}
          options={[
            { value: "graph", label: "Graph" },
            { value: "list", label: "List" },
          ]}
        />
        <label className="flex h-8 w-64 max-w-full items-center gap-2 rounded-control border border-line bg-structure px-3 text-ink-subtle">
          <span className="sr-only">Find a model or a table</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value || undefined)}
            placeholder="Find a model or a table"
            className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-ink-subtle"
          />
        </label>
        <FilterChips<"all" | "attention">
          label="Which models"
          value={attentionOnly ? "attention" : "all"}
          onChange={(next) => setOnly(next === "all" ? undefined : next)}
          options={[
            { value: "all", label: "All", count: models.length },
            ...(statusesUnknown
              ? []
              : [
                  {
                    value: "attention" as const,
                    label: "Only failing or stale",
                    count: models.filter((one) =>
                      NEEDS_ATTENTION.includes(one.status ?? "never_built"),
                    ).length,
                  },
                ]),
          ]}
        />
        {focus ? (
          <span
            className="inline-flex flex-wrap items-center gap-2 text-meta text-ink-muted"
            data-focus=""
          >
            <Focus size={14} aria-hidden />
            <span>
              Around <Code>{focus}</Code>: {up === "all" ? "all" : up} up,{" "}
              {down === "all" ? "all" : down} down.
            </span>
            <Button size="small" onClick={() => setFocus(undefined)}>
              Show all
            </Button>
          </span>
        ) : null}
        {showGraph && folders.length > 0 ? (
          <Button
            size="small"
            onClick={() => setCollapsed(collapsed.size === folders.length ? "" : folders.join(","))}
          >
            {collapsed.size === folders.length ? (
              <FolderOpen size={14} aria-hidden />
            ) : (
              <FolderClosed size={14} aria-hidden />
            )}
            {collapsed.size === folders.length ? "Open every folder" : "Collapse every folder"}
          </Button>
        ) : null}
      </div>
      {runner.error && !runner.data ? (
        <RunsUnknown error={runner.error} onRetry={() => void runner.reload()} />
      ) : null}
      {models.length === 0 ? (
        <EmptyCanvas
          title={drafts ? "No models, deployed or in a draft" : "No models yet"}
          text={
            <>
              A model is one SELECT over the workspace's tables, and the table it keeps built from
              it. Write one in your repository as <Code>&lt;path&gt;.model.yaml</Code>, with its SQL
              under <Code>sql: |</Code>; the folder it is in is its pipeline.
            </>
          }
        />
      ) : (
        <MasterDetail
          fill
          inspector={
            drawer && !sheeted ? (
              <Inspector
                open
                label={drawer.label}
                title={drawer.title}
                eyebrow={drawer.eyebrow}
                subject={chosen}
                onClose={() => setChosen(undefined)}
                footer={drawer.footer}
              >
                {drawer.body}
              </Inspector>
            ) : null
          }
        >
          {/* The graph takes the height left; on a phone too short for it and its legend, the
              two scroll, and a drag on the graph still moves the graph. */}
          <div className="flex min-h-0 flex-1 flex-col gap-2 max-md:overflow-y-auto">
            {choosing ? (
              <Notice
                tone="info"
                action={
                  <span className="flex flex-wrap gap-2">
                    <Button size="small" onClick={() => setChoosing(undefined)}>
                      Cancel
                    </Button>
                    <Button
                      size="small"
                      variant="primary"
                      disabled={choosing.to.length === 0}
                      onClick={() => {
                        setRefused(undefined);
                        setPreview({
                          action: "run_downstream",
                          title: "Run from here to the models chosen",
                          paths: runSet(pipeline, choosing.from, choosing.to),
                          request: { model: choosing.from, to: choosing.to },
                        });
                      }}
                    >
                      What this run changes
                    </Button>
                  </span>
                }
              >
                Run from <Code>{choosing.from}</Code> to the models you choose. What it reaches is
                highlighted; choose one or more of them.{" "}
                {choosing.to.length > 0
                  ? `${counted(choosing.to.length, "model")} chosen.`
                  : "None chosen yet."}
              </Notice>
            ) : null}
            {graph.nodes.length === 0 ? (
              <EmptyCanvas
                title={attentionOnly ? "No model is failing or stale" : "Nothing to show"}
                text={
                  attentionOnly
                    ? "Every model's last run kept its rows, and none has an input that changed since."
                    : "Nothing matches what is chosen."
                }
                action={
                  filtered ? <Button onClick={clearFilters}>Show every model</Button> : undefined
                }
              />
            ) : showGraph ? (
              positions ? (
                // biome-ignore lint/a11y/noStaticElementInteractions: Escape from the cards inside it, which hold the focus, puts the sheet away
                <div
                  className="relative flex min-h-[240px] flex-1 flex-col overflow-clip md:min-h-[360px]"
                  data-sheet-over={sheeted && drawer ? sheetSize : undefined}
                  // Under the sheet, Escape on the graph puts the sheet away, as in the flow
                  // builder (#159); the focus stays on the card.
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || event.defaultPrevented || !sheeted || !drawer)
                      return;
                    if (!(event.target as HTMLElement).closest?.(".react-flow")) return;
                    event.preventDefault();
                    setChosen(undefined);
                    backToCard(chosen);
                  }}
                >
                  <FolderActions.Provider value={{ toggle: toggleFolder }}>
                    <NodeRuns.Provider value={statuses}>
                      <NodeUnreached.Provider value={dimmed}>
                        <CanvasFrame
                          nodes={canvasNodes}
                          edges={canvasEdges}
                          label="The pipeline graph"
                          height="100%"
                          testId="pipeline-graph"
                          selectable
                          edgesFocusable={false}
                          onlyVisible={graph.nodes.length > LARGE}
                          onNodesChange={(changes) => {
                            for (const change of changes.toArray()) {
                              if (change.type === "select" && change.selected) pick(change.id);
                            }
                          }}
                          controls={
                            <MiniMapToggle
                              shown={mapShown}
                              onChange={setMapShown}
                              label="Map of the graph"
                            />
                          }
                        >
                          <FitsWhenChanged
                            token={`${layoutKey(graph)}|${choosing?.from ?? ""}`}
                            on={fitOn}
                          />
                          <FlowMiniMap className={miniMapClass(mapShown)} />
                        </CanvasFrame>
                      </NodeUnreached.Provider>
                    </NodeRuns.Provider>
                  </FolderActions.Provider>
                  {sheeted ? (
                    <BottomSheet
                      size={drawer ? sheetSize : "closed"}
                      onSize={(size) => {
                        if (size === "closed") setChosen(undefined);
                        else setSheetSize(size);
                      }}
                      label={(drawer ?? lastDrawer.current)?.label ?? "The node chosen"}
                      title={(drawer ?? lastDrawer.current)?.title}
                      what="the details"
                      onClose={() => backToCard(chosen)}
                    >
                      <div className="flex flex-col gap-4 p-4">
                        {(drawer ?? lastDrawer.current)?.eyebrow ? (
                          <p className="m-0 text-meta text-ink-subtle">
                            {(drawer ?? lastDrawer.current)?.eyebrow}
                          </p>
                        ) : null}
                        {(drawer ?? lastDrawer.current)?.body}
                        <span className="flex flex-wrap items-center gap-3">
                          {(drawer ?? lastDrawer.current)?.footer}
                        </span>
                      </div>
                    </BottomSheet>
                  ) : null}
                </div>
              ) : (
                <Loading what={`the layout of ${count(graph.nodes.length)} nodes`} />
              )
            ) : (
              <PipelineList
                rows={listRows}
                pipeline={pipeline}
                selected={chosen}
                onOpen={(row) => pick(row.id)}
                filtered={filtered || search ? clearFilters : undefined}
              />
            )}
            {showGraph ? (
              <Legend drafts={drafts} highlighting={Boolean(choosing) || Boolean(search)} />
            ) : null}
          </div>
        </MasterDetail>
      )}
      <SideSheet
        open={preview !== undefined}
        onClose={() => setPreview(undefined)}
        title={preview?.title ?? "Run"}
        size="wide"
        footer={
          <div className="flex flex-col gap-2">
            {drafts ? (
              <p className="m-0 text-meta text-ink-muted">
                A run runs what is deployed. A model in a draft runs as it is once it is deployed.
              </p>
            ) : null}
            {refused ? <Notice tone="danger">{refused}</Notice> : null}
            {mayRun ? null : (
              <p className="m-0 text-meta text-ink-muted" id="run-unavailable">
                {MAY_NOT_RUN}
              </p>
            )}
            <span className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={!mayRun || starting}
                {...(mayRun ? {} : { "aria-describedby": "run-unavailable", tooltip: MAY_NOT_RUN })}
                onClick={() => void startRun()}
              >
                <Play size={14} aria-hidden />
                {starting
                  ? "Starting…"
                  : preview?.request.full
                    ? "Run a full refresh"
                    : preview && preview.paths.length > 1
                      ? `Run ${counted(preview.paths.length, "model")}`
                      : "Run"}
              </Button>
              <Button onClick={() => setPreview(undefined)}>Close</Button>
            </span>
          </div>
        }
      >
        {preview ? (
          <ImpactPreview
            action={preview.action}
            tables={impactOf(pipeline, preview.paths, readers, preview.request.full === true)}
            link={link}
          />
        ) : null}
      </SideSheet>
      <BackfillSheet
        root={root}
        link={link}
        pipeline={pipeline}
        model={backfill?.model}
        opening={backfill?.opening ?? 0}
        open={backfill?.open === true}
        onClose={() => setBackfill((was) => (was ? { ...was, open: false } : was))}
        impactOf={(paths) => impactOf(pipeline, paths, readers)}
        drafts={drafts}
        mayRun={mayRun}
      />
    </Page>
  );
}

/** The bodies of the models a draft changes, by path. */
function useDraftBodies(root: string, paths: string[]): ReadonlyMap<string, ModelResource["body"]> {
  const key = paths.join("\u0000");
  const [bodies, setBodies] = useState<ReadonlyMap<string, ModelResource["body"]>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the paths
  useEffect(() => {
    if (paths.length === 0) return setBodies(new Map());
    let live = true;
    void Promise.all(
      paths.map((path) =>
        api
          .get<{ body: ModelResource["body"]; deleted?: boolean }>(`${root}/drafts/${path}`)
          .then((draft) => [path, draft.body] as const)
          .catch(() => undefined),
      ),
    ).then((found) => {
      if (live) setBodies(new Map(found.filter((one) => one !== undefined)));
    });
    return () => {
      live = false;
    };
  }, [root, key]);
  return bodies;
}

/** What a run of these models changes, for the impact preview: the same set the graph highlights. */
function impactOf(
  pipeline: Pipeline,
  paths: readonly string[],
  readers: ReturnType<typeof useReferences>,
  full = false,
): ImpactTable[] {
  return paths.map((path) => {
    const node = pipeline.nodes.get(path) as PipelineNode;
    const mode = node.writeMode ?? "replace";
    const rebuilt = rebuiltFromScratch(mode, node.incremental, full);
    return {
      path,
      builtBy: path,
      rows: node.rows,
      ...rebuilt,
      // What an incremental model's run reads, said before it starts (decision 0019 §5), and what
      // a history's full refresh keeps (decision 0020 §11).
      ...((node.incremental && !full) || (full && mode === "history")
        ? {
            about: (
              <span className="flex flex-col gap-1">
                {node.incremental && !full ? (
                  <NextRead reads={node.incremental} rows={node.rows} kept={node.facts?.kept} />
                ) : null}
                {full && mode === "history" ? (
                  <span>
                    A history's full refresh reads every row and writes as history: every version is
                    kept, a key that changed is closed and opened again, and a key no longer given
                    is closed unless the model keeps it current.
                  </span>
                ) : null}
              </span>
            ),
          }
        : {}),
      readers: [
        ...node.readBy.map((by) => ({ kind: "model", path: by, how: "reads it in its SELECT" })),
        ...readers(path)
          .filter((one) => one.by.kind !== "model")
          .map((one) => ({
            kind: one.by.kind,
            path: one.by.path,
            how: one.how,
            ...(one.draft ? { draft: true } : {}),
          })),
      ],
    };
  });
}

/** What the lines and the cards mean (decision 0015, section 4). */
function Legend({ drafts, highlighting }: { drafts: boolean; highlighting: boolean }) {
  const line = (dashed: boolean, color: string) => (
    <svg width="28" height="8" aria-hidden="true" className="shrink-0">
      <line
        x1="0"
        y1="4"
        x2="28"
        y2="4"
        stroke={color}
        strokeWidth="1.5"
        strokeDasharray={dashed ? "6 4" : undefined}
      />
    </svg>
  );
  const items: [ReactNode, string][] = [
    [
      line(false, "var(--vx-ink-muted)"),
      "Reads: the model on the right reads the table on the left",
    ],
    ...(drafts
      ? ([
          [line(true, "var(--vx-action)"), "Only in a draft"],
          [
            <span
              key="card"
              aria-hidden="true"
              className="inline-block h-3 w-5 shrink-0 rounded-inner border border-line-strong border-dashed"
            />,
            "A model only a draft makes",
          ],
        ] as [ReactNode, string][])
      : []),
    ...(highlighting
      ? ([
          [
            <span
              key="dim"
              aria-hidden="true"
              className="inline-block h-3 w-5 shrink-0 rounded-inner border border-line bg-raised opacity-40"
            />,
            "Outside what is highlighted",
          ],
        ] as [ReactNode, string][])
      : []),
  ];
  return (
    <ul
      aria-label="Legend"
      className="m-0 flex list-none flex-wrap items-center gap-x-5 gap-y-1 p-0 text-meta text-ink-muted"
    >
      {items.map(([mark, words]) => (
        <li key={words} className="inline-flex items-center gap-2">
          {mark}
          {words}
        </li>
      ))}
      <li className="inline-flex items-center gap-2">
        <span
          aria-hidden="true"
          className="inline-block h-3 w-5 shrink-0 rounded-inner border-2 border-ink-subtle"
        />
        A card's edge is in its status's colour
      </li>
    </ul>
  );
}

/** The same graph as a table, in run order: the keyboard's and screen reader's form, and a phone's. */
function PipelineList({
  rows,
  pipeline,
  selected,
  onOpen,
  filtered,
}: {
  rows: PipelineNode[];
  pipeline: Pipeline;
  selected: string | undefined;
  onOpen: (row: PipelineNode) => void;
  filtered: (() => void) | undefined;
}) {
  const names = (ids: string[]) =>
    ids.length === 0 ? (
      <span className="text-ink-subtle">Nothing</span>
    ) : (
      <span className="flex min-w-0 flex-col">
        {ids.map((id) => (
          <span key={id} className="font-mono text-code [overflow-wrap:anywhere]">
            {id}
            {pipeline.nodes.get(id)?.dataSource && pipeline.nodes.get(id)?.kind === "input" ? (
              <span className="text-ink-subtle"> (data source)</span>
            ) : pipeline.nodes.get(id)?.kind === "input" ? (
              <span className="text-ink-subtle"> (table)</span>
            ) : null}
          </span>
        ))}
      </span>
    );
  return (
    <DataTable<PipelineNode>
      label="Models in run order"
      fill
      rows={rows}
      rowKey={(row) => row.id}
      selected={selected}
      onOpen={onOpen}
      {...(filtered ? { filtered: { onClear: filtered } } : {})}
      empty={{ title: "No model matches", text: "Try another word, or show every model." }}
      columns={[
        {
          header: "Model",
          wide: true,
          cell: (row) => (
            <span className="flex min-w-0 flex-col gap-1">
              <span className="font-mono text-code [overflow-wrap:anywhere]">{row.id}</span>
              {row.code ? <span className="text-meta text-ink-muted">Code model</span> : null}
              {row.dataSource ? (
                <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                  Extract from {row.dataSource.path}
                </span>
              ) : null}
              <DraftMark draft={row.draft} />
            </span>
          ),
        },
        {
          header: "Folder",
          priority: 3,
          width: "w-[9rem]",
          cell: (row) =>
            row.folder ? (
              <Code wrap>{row.folder}</Code>
            ) : (
              <span className="text-ink-subtle">At the top</span>
            ),
        },
        {
          header: "Status",
          width: "w-[9rem]",
          cell: (row) =>
            row.statusKnown !== false ? (
              <ModelStatusPill status={row.status ?? "never_built"} built={row.built ?? false} />
            ) : (
              <span className="text-ink-subtle">Not known</span>
            ),
        },
        { header: "Reads", priority: 2, cell: (row) => names(row.reads) },
        { header: "Read by", priority: 2, cell: (row) => names(row.readBy) },
        {
          header: "Last run",
          width: "w-[6rem]",
          priority: 3,
          cell: (row) =>
            row.facts?.lastFinishedAt ? (
              when(row.facts.lastFinishedAt)
            ) : (
              <span className="text-ink-subtle">Never</span>
            ),
        },
      ]}
    />
  );
}

/** A model's or a table's drawer. */
function NodeDrawer({
  link,
  node,
  pipeline,
  drafts,
  running,
  onPick,
  onFocus,
  onRun,
  onCollapse,
  mayRun,
  mayPause,
  pausedFolder,
  onPause,
}: {
  link: string;
  node: PipelineNode;
  /** Whether this person may start runs and pause models here. */
  mayRun: boolean;
  mayPause: boolean;
  /** Whether the model's folder is paused as a whole. */
  pausedFolder: boolean;
  onPause: (path: string, paused: boolean, what: string) => void;
  pipeline: Pipeline;
  drafts: boolean;
  /** Collapses the model's folder into one card, on the graph. */
  onCollapse?: () => void;
  /** Running is offered from a tablet's width up; a phone shows status only, and says so (#506). */
  running: boolean;
  onPick: (id: string) => void;
  onFocus: (levels: { up: Level; down: Level }) => void;
  onRun: (action: "run" | "run_downstream" | "choose" | "full" | "backfill") => void;
}) {
  const [up, setUp] = useState<Level>("1");
  const [down, setDown] = useState<Level>("1");
  const reaches = within(pipeline.edges, node.id, "down").size;
  const linked = (ids: string[], none: string) =>
    ids.length === 0 ? (
      <span className="text-ink-subtle">{none}</span>
    ) : (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {ids.map((id) => (
          <li key={id}>
            <button
              type="button"
              className="text-left font-mono text-code text-action hover:underline [overflow-wrap:anywhere]"
              onClick={() => onPick(id)}
            >
              {id}
            </button>
            {pipeline.nodes.get(id)?.dataSource && pipeline.nodes.get(id)?.kind === "input" ? (
              <span className="text-meta text-ink-subtle"> data source's table</span>
            ) : pipeline.nodes.get(id)?.kind === "input" ? (
              <span className="text-meta text-ink-subtle"> table</span>
            ) : null}
          </li>
        ))}
      </ul>
    );
  return (
    <div className="flex flex-col gap-4">
      {node.kind === "model" ? (
        <>
          <span className="flex flex-wrap items-center gap-2">
            <DerivedTag />
            {node.place ? <OwnershipTag place={node.place} /> : null}
            <DraftMark draft={node.draft} />
          </span>
          {node.statusKnown !== false ? (
            <ModelStatusPill
              status={node.status ?? "never_built"}
              built={node.built ?? false}
              explain
            />
          ) : null}
          {node.description ? <p className="m-0 text-ink-muted">{node.description}</p> : null}
          {node.facts?.lastError &&
          (node.status === "failed" ||
            node.status === "blocked" ||
            node.status === "tests_failing") ? (
            <Notice tone="danger">{node.facts.lastError}</Notice>
          ) : null}
          <KeyValues
            rows={[
              ...(node.facts?.lastFinishedAt
                ? [{ label: "Last run", value: when(node.facts.lastFinishedAt) }]
                : []),
              ...(node.facts?.nextRunAt
                ? [{ label: "Next run", value: when(node.facts.nextRunAt) }]
                : []),
              {
                label: "Written in",
                value: node.code
                  ? "Code, run on a worker"
                  : node.dataSource
                    ? "An extract, read by a worker"
                    : "SQL",
              },
              ...(node.dataSource
                ? [
                    {
                      label: "Copies",
                      value: (
                        <Link
                          to={`${link}/sources/${node.dataSource.path}?item=${encodeURIComponent(node.dataSource.table)}`}
                          className="font-mono text-code [overflow-wrap:anywhere]"
                        >
                          {node.dataSource.path}.{node.dataSource.table}
                        </Link>
                      ),
                    },
                  ]
                : []),
              { label: "Folder", value: node.folder || "At the top", mono: Boolean(node.folder) },
              {
                label: "Writes",
                value: (
                  <WriteModeSentence
                    mode={node.writeMode ?? "replace"}
                    keys={node.mergeKey ?? []}
                    reads={node.incremental}
                    copies={node.dataSource !== undefined}
                    last={node.facts?.lastRows ?? null}
                    // No facts: a model only a draft makes has not run; otherwise its runs could
                    // not be read, and nothing is said of them (#494).
                    ran={
                      node.facts
                        ? Boolean(node.facts.lastFinishedAt)
                        : node.draft === "new"
                          ? false
                          : undefined
                    }
                  />
                ),
              },
              {
                label: "Rows",
                value: typeof node.rows === "number" ? count(node.rows) : "No table yet",
              },
              { label: "Tests", value: node.tests ? counted(node.tests, "test") : "None" },
              { label: "Starts", value: listOf(startsOf(node.triggers ?? [])) },
            ]}
          />
        </>
      ) : (
        <>
          <span className="flex flex-wrap items-center gap-2">
            {node.place ? <OwnershipTag place={node.place} /> : null}
          </span>
          {node.missing ? (
            <Notice tone="danger">
              A model reads it, but the workspace has no table at this path
              {drafts ? ", deployed or in a draft" : ""}.
            </Notice>
          ) : node.dataSource ? (
            <p className="m-0 text-ink-muted">
              A table of the data source{" "}
              <Link
                to={`${link}/sources/${node.dataSource.path}?item=${encodeURIComponent(node.dataSource.table)}`}
                className="font-mono text-code [overflow-wrap:anywhere]"
              >
                {node.dataSource.path}
              </Link>
              , outside Volvel. A worker reads it each time an extract that copies it runs.
            </p>
          ) : (
            <KeyValues
              rows={[
                {
                  label: "Rows",
                  value: typeof node.rows === "number" ? count(node.rows) : "Unknown",
                },
              ]}
            />
          )}
        </>
      )}
      <section aria-label="What it reads" className="flex flex-col gap-1.5">
        {node.kind === "model" ? (
          <h3 className="m-0 text-label text-ink-subtle uppercase">Reads</h3>
        ) : null}
        {node.kind === "model" ? linked(node.reads, "Nothing") : null}
      </section>
      <section aria-label="What reads it" className="flex flex-col gap-1.5">
        <h3 className="m-0 text-label text-ink-subtle uppercase">Read by</h3>
        {linked(node.readBy, "No model reads it")}
      </section>
      <section aria-label="Its neighborhood" className="flex flex-col gap-2">
        <h3 className="m-0 text-label text-ink-subtle uppercase">Show only its neighborhood</h3>
        <span className="grid grid-cols-2 gap-2">
          <SelectField
            name="levels-up"
            label="Levels up"
            value={up}
            onChange={(value) => setUp(value as Level)}
            options={LEVELS.map((one) => ({ value: one, label: one === "all" ? "All" : one }))}
          />
          <SelectField
            name="levels-down"
            label="Levels down"
            value={down}
            onChange={(value) => setDown(value as Level)}
            options={LEVELS.map((one) => ({ value: one, label: one === "all" ? "All" : one }))}
          />
        </span>
        <span>
          <Button size="small" onClick={() => onFocus({ up, down })}>
            <Focus size={14} aria-hidden />
            Focus here
          </Button>
        </span>
      </section>
      {onCollapse ? (
        <span>
          <Button size="small" onClick={onCollapse}>
            <FolderClosed size={14} aria-hidden />
            Collapse the folder {node.folder}
          </Button>
        </span>
      ) : null}
      {node.kind === "model" && node.draft !== "new" ? (
        <PauseControl
          node={node}
          mayPause={mayPause}
          pausedFolder={pausedFolder}
          onPause={onPause}
        />
      ) : null}
      {node.kind === "model" && running && node.draft === "new" ? (
        <p className="m-0 text-meta text-ink-muted">
          Only a draft makes this model: it can be run once it is deployed.
        </p>
      ) : node.kind === "model" && running ? (
        <section aria-label="Run" className="flex flex-col gap-2">
          <h3 className="m-0 text-label text-ink-subtle uppercase">Run</h3>
          <p className="m-0 text-meta text-ink-muted">
            Each shows what the run would change first.
            {mayRun ? "" : ` ${MAY_NOT_RUN}`}
          </p>
          <span className="flex flex-wrap gap-2">
            <Button size="small" onClick={() => onRun("run")} disabled={!mayRun}>
              Run…
            </Button>
            <Button
              size="small"
              onClick={() => onRun("run_downstream")}
              disabled={reaches === 0 || !mayRun}
            >
              Run with what reads it…
            </Button>
            <Button
              size="small"
              onClick={() => onRun("choose")}
              disabled={reaches === 0 || !mayRun}
            >
              Run from here to…
            </Button>
            {/* Only a model that reads new rows has a window to set aside (decision 0019 §5). */}
            {node.incremental ? (
              <Button size="small" onClick={() => onRun("full")} disabled={!mayRun}>
                Run a full refresh…
              </Button>
            ) : null}
            {/* Only a model that reads new rows has days to backfill (decision 0019 §6). */}
            {node.incremental ? (
              <Button size="small" onClick={() => onRun("backfill")} disabled={!mayRun}>
                Backfill…
              </Button>
            ) : null}
          </span>
          {reaches === 0 ? (
            <p className="m-0 text-meta text-ink-subtle">No model reads it, so it runs alone.</p>
          ) : null}
        </section>
      ) : node.kind === "model" && !running ? (
        // #404 kept a phone to status on purpose, and #506 kept it so: say it, not leave it missing.
        <p className="m-0 text-meta text-ink-muted" data-status-only="">
          On a phone the graph shows status only. A run or a backfill is started from a wider
          screen, where what it would change can be read first.
        </p>
      ) : null}
    </div>
  );
}

function DrawerFooter({ node, link }: { node: PipelineNode; link: string }) {
  if (node.kind === "input" && node.dataSource) {
    return (
      <Button
        variant="primary"
        onClick={() =>
          navigate(
            `${link}/sources/${node.dataSource?.path}?item=${encodeURIComponent(node.dataSource?.table ?? "")}`,
          )
        }
      >
        Open the data source
      </Button>
    );
  }
  if (node.kind === "input") {
    return node.missing ? null : (
      <Button variant="primary" onClick={() => navigate(objectHref(link, "table", node.id))}>
        Open the table
      </Button>
    );
  }
  return (
    <>
      <Button variant="primary" onClick={() => navigate(objectHref(link, "model", node.id))}>
        <Workflow size={14} aria-hidden />
        Open editor
      </Button>
      {typeof node.rows === "number" ? (
        <Link to={objectHref(link, "table", node.id)} className="self-center text-meta">
          Open its table
        </Link>
      ) : null}
    </>
  );
}

/** A collapsed folder's drawer: its models, and their statuses. */
function FolderDrawer({
  folder,
  pipeline,
  onPick,
  paused,
  mayPause,
  onPause,
}: {
  folder: string;
  pipeline: Pipeline;
  onPick: (id: string) => void;
  paused: boolean;
  mayPause: boolean;
  onPause: (path: string, paused: boolean, what: string) => void;
}) {
  const models = pipeline.order
    .map((path) => pipeline.nodes.get(path) as PipelineNode)
    .filter((node) => node?.folder === folder);
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-ink-muted">
        {counted(models.length, "model")} in this folder, in the order they run.
      </p>
      <FolderPause folder={folder} paused={paused} mayPause={mayPause} onPause={onPause} />
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {models.map((model) => (
          <li key={model.id} className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="text-left font-mono text-code text-action hover:underline [overflow-wrap:anywhere]"
              onClick={() => onPick(model.id)}
            >
              {model.id}
            </button>
            {model.statusKnown !== false ? (
              <ModelStatusPill status={model.status ?? "never_built"} />
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Pause or resume of a whole folder: one control, one sentence, in the drawer of a folder and of a model in it. */
function FolderPause({
  folder,
  paused,
  mayPause,
  onPause,
}: {
  folder: string;
  paused: boolean;
  mayPause: boolean;
  onPause: (path: string, paused: boolean, what: string) => void;
}) {
  if (!folder) return null;
  return (
    <section aria-label="The folder's schedule" className="flex flex-col gap-2">
      <p className="m-0 text-meta text-ink-muted">
        {paused
          ? "This folder is paused: none of its models runs on a schedule or when its inputs change. A person's Run still runs."
          : "Pausing the folder holds the schedule and the inputs-changed starts of every model in it. A person's Run still runs."}
        {mayPause ? "" : ` ${MAY_NOT_PAUSE}`}
      </p>
      <span>
        <Button
          size="small"
          disabled={!mayPause}
          onClick={() => onPause(folder, !paused, `the folder ${folder}`)}
        >
          {paused ? <CirclePlay size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
          {paused ? "Resume the folder" : "Pause the folder"}
        </Button>
      </span>
    </section>
  );
}

/** Pause or resume of one model, and what holds it when its folder or the workspace does. */
function PauseControl({
  node,
  mayPause,
  pausedFolder,
  onPause,
}: {
  node: PipelineNode;
  mayPause: boolean;
  pausedFolder: boolean;
  onPause: (path: string, paused: boolean, what: string) => void;
}) {
  const by = node.facts?.pausedBy ?? null;
  const own = by === "model";
  if (by === "workspace" || by === "instance")
    return (
      <p className="m-0 text-meta text-ink-muted">
        {by === "workspace"
          ? "Every model in this workspace is paused."
          : "Every model on this instance is paused."}{" "}
        It is resumed where it was paused.
      </p>
    );
  return (
    <section aria-label="Its schedule" className="flex flex-col gap-2">
      <h3 className="m-0 text-label text-ink-subtle uppercase">Schedule</h3>
      <p className="m-0 text-meta text-ink-muted">
        {own
          ? "Paused: it does not run on a schedule or when its inputs change. A person's Run still runs."
          : by === "folder"
            ? "Its folder is paused, so it does not run on a schedule or when its inputs change."
            : "Pausing holds its schedule and its inputs-changed starts. A person's Run still runs."}
        {mayPause ? "" : ` ${MAY_NOT_PAUSE}`}
      </p>
      <span className="flex flex-wrap gap-2">
        {by === "folder" ? null : (
          <Button size="small" disabled={!mayPause} onClick={() => onPause(node.id, !own, node.id)}>
            {own ? <CirclePlay size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
            {own ? "Resume" : "Pause"}
          </Button>
        )}
        {node.folder ? (
          <Button
            size="small"
            disabled={!mayPause}
            onClick={() => onPause(node.folder, !pausedFolder, `the folder ${node.folder}`)}
          >
            {pausedFolder ? <CirclePlay size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
            {pausedFolder ? "Resume the folder" : "Pause the folder"}
          </Button>
        ) : null}
      </span>
    </section>
  );
}
