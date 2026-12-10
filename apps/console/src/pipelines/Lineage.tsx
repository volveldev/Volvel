import { Button, Notice } from "@volvel/ui";
import {
  ChevronRight,
  Database,
  Plus,
  Search,
  Table2,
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
import { useLoad } from "../api.ts";
import { useMay } from "../kit/Can.tsx";
import { counted } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { EmptyCanvas, useWide, WIDE } from "../kit/layout.tsx";
import { reducedMotion } from "../kit/motion.ts";
import { objectHref } from "../kit/objects.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import { pipelineStatusOf, RunsUnknown } from "../kit/pipelines.tsx";
import { Code, DraftMark, lookUp, StatePill } from "../kit/status.tsx";
import { useTitleObject } from "../kit/title.ts";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { PipelineFacts } from "../screens/Pipelines.tsx";
import { useStreamConnected } from "../stream.ts";
import { useDraftBodies } from "./draftBodies.ts";
import {
  buildPipeline,
  factsOf,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusList,
  type Pipeline,
  type TableAnswer,
} from "./graph.ts";
import {
  type Feed,
  type Lane,
  type Lineage as LineageData,
  lineageOf,
  searchMarks,
} from "./lineage.ts";
import { ModelCard, ModelChip } from "./ModelCard.tsx";
import { openNewModel } from "./newModel.ts";
import { type PipelinesViewName, PipelinesViewSwitch } from "./PipelinesView.tsx";
import { newPipelineHref, pipelineHref } from "./pipelineRows.ts";

/**
 * Workspace lineage (#677, decision 0028): which tables feed which pipelines, and whether any of
 * it is failing. Every pipeline is a lane, always in the same place, in the order of their
 * names; the tables and data sources they read are a column beside them, each card beside the
 * first lane that reads it, with an edge into each lane that does. A closed lane lists every
 * model as a chip with its status (F14); opening one grows it down from its own top over 200 ms
 * and shows its models as cards in run order. Only the lanes below move (F8). Nothing here is
 * laid out by a pass that could move what was clicked: the lanes and the column are plain DOM,
 * and the edges are drawn over them from where the cards are.
 */

/** How long a lane takes to grow or shrink: the board's 200 ms. */
const GROW_MS = 200;
const EASE = "cubic-bezier(0.2, 0, 0, 1)";

export function Lineage({
  root,
  link,
  editable,
  view,
  onView,
}: {
  root: string;
  link: string;
  /** A dev workspace: its drafts are drawn, dashed. */
  editable: boolean;
  view: PipelinesViewName;
  onView: (next: PipelinesViewName) => void;
}) {
  const wide = useWide(WIDE.panel);
  useTitleObject("Lineage");
  const [search, setSearch] = useUrlParam("q", "");
  const [openParam, setOpenParam] = useUrlParam("open");
  const opened = useMemo(
    () => new Set((openParam ?? "").split(",").filter((one) => one !== "")),
    [openParam],
  );

  const deployed = useLoad<ModelGraphAnswer>(`${root}/models/graph`);
  const drafted = useLoad<ModelGraphAnswer>(editable ? `${root}/models/graph?drafts=true` : null);
  const resources = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  const tables = useLoad<{ items: TableAnswer[] }>(
    `${root}/tables${editable ? "?drafts=true" : ""}`,
  );
  const streaming = useStreamConnected();
  const runner = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: streaming ? undefined : 10_000,
  });
  const unknown = Boolean(runner.error) && !runner.data;
  const may = useMay(root, "resource:write");
  const writable = editable && may("resource:write");
  const draftBodies = useDraftBodies(
    root,
    editable ? (drafted.data?.models.filter((one) => one.draft).map((one) => one.path) ?? []) : [],
  );
  const facts = useMemo(() => factsOf(runner.data), [runner.data]);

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
  const lineage = useMemo(
    () =>
      pipeline
        ? lineageOf(pipeline, {
            pipelines: (editable ? drafted.data : deployed.data)?.pipelines?.map((one) => ({
              ...one,
              keptIn: null,
            })),
            paused: runner.data?.pausedFolders ?? [],
            statusKnown: !unknown,
          })
        : undefined,
    [pipeline, editable, drafted.data, deployed.data, runner.data, unknown],
  );
  const marks = useMemo(
    () => (lineage ? searchMarks(lineage, search) : undefined),
    [lineage, search],
  );

  const toggle = (path: string) => {
    const next = new Set(opened);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setOpenParam([...next].join(","));
  };

  const pipelines = lineage?.lanes.filter((lane) => lane.path !== "").length ?? 0;
  const overall =
    lineage && !unknown
      ? pipelineStatusOf(
          lineage.lanes.flatMap((lane) =>
            lane.models.filter((one) => one.draft !== "new").map((one) => one.status ?? "fresh"),
          ),
        )
      : undefined;

  const actions = (
    <span className="flex flex-wrap items-center gap-2">
      <PipelinesViewSwitch value={view} onChange={onView} />
      {writable ? (
        <>
          <Button onClick={() => navigate(newPipelineHref(link))}>
            <Plus size={14} aria-hidden />
            New pipeline
          </Button>
          <Button variant="primary" onClick={() => openNewModel()}>
            <Plus size={14} aria-hidden />
            Model
          </Button>
        </>
      ) : null}
    </span>
  );
  // The same heading as the list's (#675): its title, facts and actions stay put when the view
  // changes (F7).
  const page = (children: ReactNode, meta?: ReactNode, toolbar?: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-line border-b px-4 py-3 md:px-6">
        <PageHeader
          title="Pipelines"
          description="Every pipeline in this workspace as a lane, with the tables they read. Open a lane to see its models."
          meta={meta}
          actions={actions}
          toolbar={toolbar}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-4 md:px-6">{children}</div>
    </div>
  );

  const error = deployed.error ?? drafted.error ?? resources.error;
  if (error)
    return page(
      <ErrorState
        error={error}
        what="the pipelines' lineage"
        onRetry={() => {
          deployed.reload();
          drafted.reload();
          resources.reload();
        }}
      />,
    );
  if (!lineage || !pipeline) return page(<Loading what="the pipelines' lineage" />);
  if (lineage.lanes.length === 0)
    return page(
      <EmptyCanvas
        title="No pipelines yet"
        text={
          <>
            A pipeline is a set of models that build tables from other tables. In the repository,
            add <Code>{"<pipeline>/<model>.model.yaml"}</Code> and run <Code>volvel deploy</Code>.
          </>
        }
        action={writable ? actions : undefined}
      />,
    );

  const nothingFound = marks !== undefined && marks.size === 0;
  // The list's facts (#675), the same words in either view.
  const factsLine = (
    <span data-lineage-facts="" className="contents">
      <PipelineFacts
        pipelines={pipelines}
        models={lineage.models}
        health={overall}
        next={undefined}
      />
    </span>
  );
  const toolbar = (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex h-8 w-72 max-w-full items-center gap-2 rounded-control border border-line bg-structure px-3 text-ink-subtle">
        <Search size={14} aria-hidden />
        <span className="sr-only">Find a pipeline, model or table</span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value || undefined)}
          placeholder="Find a pipeline, model or table"
          className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-ink-subtle"
        />
      </label>
      {marks && marks.size > 0 ? (
        <span className="text-meta text-ink-muted" aria-live="polite">
          {counted(marks.size, "match", "matches")} marked
        </span>
      ) : null}
    </div>
  );
  return page(
    <>
      {unknown && runner.error ? (
        <RunsUnknown error={runner.error} onRetry={() => void runner.reload()} />
      ) : null}
      {nothingFound ? (
        <Notice
          tone="plain"
          action={
            <Button size="small" onClick={() => setSearch(undefined)}>
              Clear the search
            </Button>
          }
        >
          No pipeline, model or table here is called “{search}”.
        </Notice>
      ) : null}
      <LanesPanel
        lineage={lineage}
        pipeline={pipeline}
        link={link}
        wide={wide}
        opened={opened}
        marks={marks}
        onToggle={toggle}
      />
    </>,
    factsLine,
    toolbar,
  );
}

/** The panel: the column of tables, the lanes, and the edges between them. One scroll region. */
function LanesPanel({
  lineage,
  pipeline,
  link,
  wide,
  opened,
  marks,
  onToggle,
}: {
  lineage: LineageData;
  pipeline: Pipeline;
  link: string;
  wide: boolean;
  opened: ReadonlySet<string>;
  marks: ReadonlySet<string> | undefined;
  onToggle: (path: string) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const edges = useEdges(holder, lineage, wide);
  return (
    <div
      data-lineage=""
      data-canvas=""
      // panel-allowed: lineage's canvas is the one scroll region of the screen, not a card.
      className="relative min-h-0 flex-1 overflow-y-auto rounded-panel border border-line bg-structure p-4 md:p-8"
    >
      {wide ? null : <FeedChips feeds={lineage.feeds} link={link} marks={marks} />}
      <div
        ref={holder}
        className={`relative grid items-start gap-y-3 ${
          wide ? "grid-cols-[minmax(12rem,16rem)_3rem_minmax(0,1fr)_2rem]" : "grid-cols-1"
        }`}
      >
        {wide ? (
          <>
            <h2 className="m-0 mb-1 text-label text-ink-subtle uppercase">Tables and sources</h2>
            <span />
            <h2 className="m-0 mb-1 text-label text-ink-subtle uppercase">Pipelines</h2>
            <span />
          </>
        ) : (
          <h2 className="m-0 mb-1 text-label text-ink-subtle uppercase">Pipelines</h2>
        )}
        {lineage.lanes.map((lane) => (
          <LaneRow
            key={lane.path || "~"}
            lane={lane}
            feeds={lineage.feedsBeside.get(lane.path) ?? []}
            pipeline={pipeline}
            link={link}
            wide={wide}
            open={opened.has(lane.path || "~")}
            marks={marks}
            onToggle={() => onToggle(lane.path || "~")}
          />
        ))}
        {wide ? (
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          >
            {edges.map((edge) => (
              <path
                key={edge.key}
                d={edge.d}
                fill="none"
                strokeWidth={marks && edge.marked ? 2 : 1.25}
                className={marks && edge.marked ? "stroke-action" : "stroke-line-strong"}
              />
            ))}
          </svg>
        ) : null}
      </div>
    </div>
  );
}

/** The edges from each table to the lanes that read it, and between lanes, from where they are. */
function useEdges(
  holder: RefObject<HTMLDivElement | null>,
  lineage: LineageData,
  wide: boolean,
): { key: string; d: string; marked: boolean }[] {
  const [edges, setEdges] = useState<{ key: string; d: string; marked: boolean }[]>([]);
  const measure = useCallback(() => {
    const node = holder.current;
    // An answer that is the same as the last keeps the last, or each render would ask for another.
    if (!node || !wide) return setEdges((was) => (was.length === 0 ? was : []));
    const origin = node.getBoundingClientRect();
    const box = (selector: string) =>
      node.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
    const found: { key: string; d: string; marked: boolean }[] = [];
    for (const feed of lineage.feeds) {
      const from = box(`[data-feed="${CSS.escape(feed.id)}"]`);
      if (!from) continue;
      const x1 = from.right - origin.left;
      const y1 = from.top + from.height / 2 - origin.top;
      const feedMarked = node
        .querySelector(`[data-feed="${CSS.escape(feed.id)}"]`)
        ?.hasAttribute("data-marked");
      for (const path of feed.lanes) {
        const to = box(`[data-lane-head="${CSS.escape(path || "~")}"]`);
        if (!to) continue;
        const x2 = to.left - origin.left;
        const y2 = to.top + to.height / 2 - origin.top;
        const bend = (x2 - x1) / 2;
        found.push({
          key: `${feed.id}>${path}`,
          d: `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
          marked: Boolean(feedMarked),
        });
      }
    }
    for (const lane of lineage.lanes) {
      const to = box(`[data-lane-head="${CSS.escape(lane.path || "~")}"]`);
      if (!to) continue;
      for (const path of lane.readsLanes) {
        const from = box(`[data-lane-head="${CSS.escape(path || "~")}"]`);
        if (!from) continue;
        const x = Math.max(from.right, to.right) - origin.left;
        const y1 = from.top + from.height / 2 - origin.top;
        const y2 = to.top + to.height / 2 - origin.top;
        found.push({
          key: `${path}>${lane.path}`,
          d: `M ${x} ${y1} C ${x + 24} ${y1}, ${x + 24} ${y2}, ${x} ${y2}`,
          marked: false,
        });
      }
    }
    setEdges((was) =>
      was.length === found.length && was.every((one, at) => one.d === found[at]?.d) ? was : found,
    );
  }, [holder, lineage, wide]);
  useLayoutEffect(() => {
    measure();
    const node = holder.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    // A lane that grows changes the holder's height every frame of its motion; the edges follow.
    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    for (const lane of node.querySelectorAll("[data-lane]")) observer.observe(lane);
    return () => observer.disconnect();
  });
  return edges;
}

/** At a tablet's width the tables are a row of chips above the lanes, and each lane says what it reads. */
function FeedChips({
  feeds,
  link,
  marks,
}: {
  feeds: readonly Feed[];
  link: string;
  marks: ReadonlySet<string> | undefined;
}) {
  if (feeds.length === 0) return null;
  return (
    <section aria-label="Tables and sources" className="mb-4 flex flex-col gap-2">
      <h2 className="m-0 text-label text-ink-subtle uppercase">Tables and sources</h2>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {feeds.map((feed) => (
          <li key={feed.id}>
            <FeedLink feed={feed} link={link} marked={marks?.has(`feed:${feed.id}`)} compact />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where a table or a data source's table opens: its page, or the source's page on it. */
const feedHref = (feed: Feed, link: string) =>
  feed.kind === "source"
    ? `${link}/sources/${feed.source}?item=${encodeURIComponent(feed.name)}`
    : objectHref(link, "table", feed.id);

/** What a table card says under its name. */
function feedWords(feed: Feed): string {
  if (feed.kind === "source")
    return `Data source · ${feed.source}${feed.setUp === false ? " · Not set up here" : ""}`;
  if (feed.missing) return "Table · Not in this workspace";
  return `Table${feed.rows === null ? "" : ` · ${counted(feed.rows, "row")}`}`;
}

function FeedLink({
  feed,
  link,
  marked,
  compact = false,
}: {
  feed: Feed;
  link: string;
  marked?: boolean | undefined;
  compact?: boolean;
}) {
  const Icon = feed.kind === "source" ? Database : Table2;
  const warn = feed.missing || feed.setUp === false;
  const body = (
    <>
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-control bg-structure text-ink-subtle"
      >
        {warn ? <TriangleAlert size={16} className="text-attention" /> : <Icon size={16} />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="break-all font-mono text-code text-ink">{feed.name}</span>
        <span className="text-meta text-ink-muted">{feedWords(feed)}</span>
      </span>
    </>
  );
  const className = `flex min-w-0 items-center gap-3 rounded-control border bg-surface ${
    compact ? "px-2 py-1" : "p-3"
  } ${warn ? "border-attention" : "border-line"} ${marked ? "ring-2 ring-action" : ""}`;
  // The console's Link draws only an anchor, so the marks the edges are drawn from sit on a box
  // around it.
  return (
    <div data-feed={feed.id} data-marked={marked ? "" : undefined} className="min-w-0">
      {feed.missing ? (
        <span className={className}>{body}</span>
      ) : (
        <Link to={feedHref(feed, link)} className={`${className} no-underline hover:border-action`}>
          {body}
        </Link>
      )}
    </div>
  );
}

/** One row of the panel: the tables drawn beside this lane, and the lane. */
function LaneRow({
  lane,
  feeds,
  pipeline,
  link,
  wide,
  open,
  marks,
  onToggle,
}: {
  lane: Lane;
  feeds: readonly Feed[];
  pipeline: Pipeline;
  link: string;
  wide: boolean;
  open: boolean;
  marks: ReadonlySet<string> | undefined;
  onToggle: () => void;
}) {
  return (
    <>
      {wide ? (
        <ul
          className="m-0 flex list-none flex-col gap-3 p-0"
          aria-label={`What ${lane.path || "the models in no pipeline"} reads first`}
        >
          {feeds.map((feed) => (
            <li key={feed.id}>
              <FeedLink feed={feed} link={link} marked={marks?.has(`feed:${feed.id}`)} />
            </li>
          ))}
        </ul>
      ) : null}
      {wide ? <span /> : null}
      <LaneBox
        lane={lane}
        pipeline={pipeline}
        link={link}
        wide={wide}
        open={open}
        marks={marks}
        onToggle={onToggle}
      />
      {wide ? <span /> : null}
    </>
  );
}

function LaneBox({
  lane,
  pipeline,
  link,
  wide,
  open,
  marks,
  onToggle,
}: {
  lane: Lane;
  pipeline: Pipeline;
  link: string;
  wide: boolean;
  open: boolean;
  marks: ReadonlySet<string> | undefined;
  onToggle: () => void;
}) {
  const key = lane.path || "~";
  const name = lane.path || "Not in a pipeline";
  const body = useRef<HTMLDivElement>(null);
  const before = useRef<number | undefined>(undefined);
  // The lane grows from its own top: its height moves from what it was to what it is now, and the
  // lanes below are carried down by it. Its top never moves (F8).
  useLayoutEffect(() => {
    const node = body.current;
    const from = before.current;
    before.current = undefined;
    if (!node || from === undefined || reducedMotion()) return;
    const to = node.offsetHeight;
    if (Math.abs(to - from) < 1) return;
    node.style.overflow = "hidden";
    const played = node.animate?.([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: GROW_MS,
      easing: EASE,
    });
    const done = () => {
      node.style.overflow = "";
    };
    if (played) played.finished.then(done, done);
    else done();
  });
  const marked = marks?.has(`lane:${lane.path}`);
  const toggle = () => {
    before.current = body.current?.offsetHeight;
    onToggle();
  };
  const reads = wide
    ? []
    : [
        ...lane.feeds.map((id) => pipeline.nodes.get(id)?.dataSource?.table ?? id),
        ...lane.readsLanes,
      ];
  return (
    <section
      data-lane={key}
      data-open={open ? "" : undefined}
      aria-label={`Pipeline ${name}`}
      className={`flex min-w-0 flex-col rounded-panel border bg-surface ${
        open ? "border-action/60" : lane.paused ? "border-attention/60" : "border-line"
      } ${marked ? "ring-2 ring-action" : ""}`}
    >
      <div
        data-lane-head={key}
        className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`lane-body-${key}`}
          onClick={toggle}
          className="-ml-1 inline-flex min-w-0 items-center gap-2 rounded-control px-1 py-1 text-left text-ink hover:bg-structure focus-visible:outline-2 focus-visible:outline-focus"
        >
          <ChevronRight
            size={16}
            aria-hidden
            className={`shrink-0 text-ink-subtle motion-base transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          />
          <Workflow size={16} aria-hidden className="shrink-0 text-action" />
          <span
            className={`min-w-0 break-all font-semibold ${lane.path ? "font-mono text-code" : ""}`}
          >
            {name}
          </span>
          <span className="sr-only">{open ? ", open" : ", closed"}</span>
        </button>
        <span className="text-meta text-ink-subtle">{counted(lane.models.length, "model")}</span>
        {lane.paused ? (
          <StatePill state="paused" />
        ) : lane.status ? (
          <StatePill state={lane.status.status}>
            {lane.status.status === "fresh" || lane.models.length === 1
              ? undefined
              : `${lookUp(lane.status.status)[0]} · ${lane.status.count} of ${lane.models.length}`}
          </StatePill>
        ) : null}
        {lane.draft ? <DraftMark draft /> : null}
        {lane.path ? (
          <Link
            to={pipelineHref(link, lane.path)}
            className="ml-auto text-meta text-ink no-underline hover:underline"
          >
            Open pipeline
          </Link>
        ) : (
          <span className="ml-auto text-meta text-ink-subtle">No pipeline page</span>
        )}
      </div>
      {lane.description ? (
        <p className="m-0 -mt-1 px-3 pb-2 pl-11 text-meta text-ink-muted">{lane.description}</p>
      ) : null}
      {reads.length > 0 ? (
        <p className="m-0 -mt-1 px-3 pb-2 pl-11 text-meta text-ink-muted">
          Reads <span className="font-mono">{reads.join(", ")}</span>
        </p>
      ) : null}
      <div ref={body} id={`lane-body-${key}`}>
        {open ? (
          <ol
            aria-label={`${name}'s models, in run order`}
            className={`m-0 flex list-none flex-wrap items-stretch gap-y-3 px-3 pt-1 pb-3 pl-11 ${
              wide ? "" : "gap-x-3"
            }`}
          >
            {lane.models.map((model, index) => {
              const next = lane.models[index + 1];
              const feedsNext = next?.reads.includes(model.id);
              return (
                <li key={model.id} className="flex items-stretch">
                  <ModelCard
                    node={model}
                    pipeline={pipeline}
                    href={pipelineHref(link, lane.path, model.id)}
                    marked={marks?.has(model.id)}
                  />
                  {next && wide ? (
                    <span
                      aria-hidden
                      className={`mx-1 block h-px w-6 self-center ${feedsNext ? "bg-line-strong" : ""}`}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <ul
            aria-label={`${name}'s models`}
            onKeyDown={chipKeys}
            className="m-0 flex list-none flex-wrap gap-2 px-3 pt-1 pb-3 pl-11"
          >
            {lane.models.map((model) => (
              <li key={model.id} className="min-w-0 max-w-full">
                <ModelChip
                  node={model}
                  href={pipelineHref(link, lane.path, model.id)}
                  marked={marks?.has(model.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function chipKeys(event: KeyboardEvent<HTMLUListElement>) {
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
  const chips = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-model-chip] > a")];
  const at = chips.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  chips[
    Math.min(chips.length - 1, Math.max(0, at + (event.key === "ArrowRight" ? 1 : -1)))
  ]?.focus();
}
