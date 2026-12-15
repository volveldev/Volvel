import { FOLDER_KIND, folderFilePath, PATH_PATTERN } from "@volvel/manifest";
import {
  Button,
  Dialog,
  EmptyState,
  iconClassesOf,
  SegmentedControl,
  TextAreaField,
  TextField,
} from "@volvel/ui";
import { ChevronRight, Pencil, Plus, Table2, Workflow } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText } from "../ask.tsx";
import { useMay, useNeeds } from "../kit/Can.tsx";
import { FolderTools } from "../kit/FolderTable.tsx";
import { countWords, type FolderOrder, foldersAbove, phonePath } from "../kit/folderTree.ts";
import { counted, fullTime, soonWords } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { FilterChips } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import { PageHeader } from "../kit/PageHeader.tsx";
import {
  type ModelStatus,
  ModelStatusPill,
  pipelineStatusOf,
  RunsUnknown,
  writeModeSentence,
} from "../kit/pipelines.tsx";
import { SearchBox } from "../kit/SearchBox.tsx";
import { Code, DraftMark, lookUp, OwnershipTag, StatePill } from "../kit/status.tsx";
import { listFactsOf, type ModelStatusList } from "../pipelines/graph.ts";
import { openNewModel } from "../pipelines/newModel.ts";
import {
  folderName,
  type ListGraph,
  lineageHref,
  type ModelResource,
  modelMatches,
  modelStartWords,
  needsAttention,
  type PipelineModel,
  type PipelineRow,
  pipelineHref,
  pipelineMatches,
  pipelineNeedsAttention,
  pipelineRows,
} from "../pipelines/pipelineRows.ts";
import { usePreference } from "../prefs.ts";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { useStreamConnected } from "../stream.ts";

type PipelineFilter = "all" | "attention" | "drafts";

/** A pipeline's key in the address (`?open=`): its path, and `~` for the models in none. */
const keyOf = (row: PipelineRow) => row.folder || "~";
const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** A pipeline's path, as the resources' paths are written. */
const PIPELINE_PATH = new RegExp(PATH_PATTERN);

/** The repository's way to write a pipeline, for the empty list. */
const DOCS = "/docs/develop/how-to/pipelines/write-a-model-in-the-repository";

/*
 * The table's columns, one grid for a pipeline's row and its models' rows, so they line up. Its
 * width, not the window's, decides the layout (#675):
 * - 64rem and wider: every column;
 * - 36rem to 64rem: Next run and Lives in fold into the row's second line;
 * - narrower: each pipeline is a card, its facts each on a line of their own under its name.
 */
const GRID =
  "grid grid-cols-[2rem_minmax(0,1fr)_auto] gap-x-3 @xl:grid-cols-[2rem_minmax(8rem,2fr)_minmax(5.5rem,1fr)_minmax(6rem,1fr)_minmax(5.5rem,1fr)_auto] @5xl:grid-cols-[2rem_minmax(13rem,1.6fr)_minmax(9rem,1.4fr)_minmax(8rem,1.1fr)_minmax(6.5rem,0.8fr)_minmax(7rem,1fr)_8.5rem_5.5rem]";
/** A cell that is a line of the card when narrow, and a column from 36rem. */
const LINE = "col-start-2 @xl:col-start-auto";
/** A cell that folds into the second line between 36rem and 64rem. */
const FOLDS = "col-start-2 @5xl:col-auto";
/** The last cell, Open or Edit: beside the name when narrow, at the end of the first line wider. */
const LAST =
  "col-start-3 row-start-1 justify-self-end @xl:col-start-6 @5xl:col-start-auto @5xl:row-start-auto";
/** A cell's column name, said in the cell where the column has no heading in view. */
const SAID = "text-ink-subtle @5xl:sr-only";

/**
 * Build › Pipelines (#405, #675): is every pipeline up to date, and what runs next? One row per
 * pipeline. Its chevron opens its models right under it, in the order they run, and only the rows
 * below move; Open goes to the pipeline. Which pipelines are open is kept in the address.
 */
export function Pipelines({
  root,
  link,
  editable = false,
  viewSwitch,
}: {
  root: string;
  link: string;
  /** Whether models can be written here: true in a dev workspace. */
  editable?: boolean;
  /** `List | Lineage` (`PipelinesViewSwitch`, #677), kept with the tenant's choice. */
  viewSwitch?: ReactNode;
}) {
  // In a dev workspace the list is the pipelines as the drafts will make them, with what they
  // change marked, as the Flows and Scripts lists show their drafts.
  const graph = useLoad<ListGraph>(`${root}/models/graph${editable ? "?drafts=true" : ""}`);
  const deployed = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  // Each model's runs (#401), live on the workspace's stream; polled only while it is down. A
  // person who may not read model runs sees the pipelines without their health.
  const streaming = useStreamConnected();
  const runner = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: streaming ? undefined : 10_000,
  });
  // Without the runner's answer no status is known: none is shown, rather than Never built (#494).
  const unknown = Boolean(runner.error) && !runner.data;
  // A model is written here only with resource:write, which the editor's Save takes too: without
  // it nothing offers a new model or pipeline (#494).
  const may = useMay(root, "resource:write");
  const writable = editable && may("resource:write");
  const { line } = useNeeds({
    base: root,
    permission: "resource:write",
    what: "this workspace's models",
  });
  const [filterParam, setFilter] = useUrlParam<string>("filter", "all");
  const filter: PipelineFilter =
    filterParam === "attention" || filterParam === "drafts" ? filterParam : "all";
  const [search, setSearch] = useUrlParam("q", "");
  const [openParam, setOpen] = useUrlParam("open", "");
  const opened = new Set(openParam.split(",").filter(Boolean));
  // A pipeline a search or a filter opens is closed again by its chevron until they change.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  // New pipeline on lineage comes here with `?new=pipeline` (#677): the dialog opens at once.
  const [asked, setAsked] = useUrlParam("new", "");
  const [making, setMaking] = useState(asked === "pipeline");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is read once, then let go
  useEffect(() => {
    if (asked) setAsked(undefined);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search or filter opens what it finds again
  useEffect(() => setShut(new Set()), [search, filter]);

  const items =
    graph.data && deployed.data
      ? pipelineRows(graph.data, deployed.data.items, listFactsOf(runner.data), {
          pausedFolders: runner.data?.pausedFolders ?? [],
          ...(runner.data?.pipelines
            ? {
                deployedFiles: runner.data.pipelines
                  .filter((one) => one.file)
                  .map((one) => one.path),
              }
            : {}),
        })
      : undefined;
  const all = items ?? [];
  const words = search.trim().toLowerCase();
  // What a search or the filter finds inside a pipeline: its models, marked, and the pipeline opened.
  const marked = new Set<string>();
  const found = new Set<string>();
  const rows = all.filter((row) => {
    if (filter === "drafts" && row.drafted === 0) return false;
    if (filter === "attention" && (unknown || !pipelineNeedsAttention(row))) return false;
    const hits = row.models.filter(
      (one) =>
        (filter !== "attention" || needsAttention(one)) && (!words || modelMatches(one, words)),
    );
    const inside = Boolean(words) || filter === "attention";
    if (inside) for (const one of hits) marked.add(one.path);
    if (hits.length > 0 && inside) found.add(keyOf(row));
    return !words || pipelineMatches(row, words) || hits.length > 0;
  });
  // The pipelines in the workspace's folders (#764): a sub-pipeline is a row under its parent's,
  // which opens in place. What a search or a filter finds is shown with the pipelines above it,
  // opened to it.
  const known = new Set(all.map((row) => row.folder));
  const narrowing = Boolean(words) || filter !== "all";
  const shownRows = new Set(rows.map((row) => row.folder));
  for (const row of rows) {
    for (const above of foldersAbove(`${row.folder}/x`).slice(0, -1)) {
      if (!known.has(above)) continue;
      shownRows.add(above);
      if (narrowing) found.add(above);
    }
  }
  const nested = all.filter((row) => shownRows.has(row.folder));
  /** The nearest pipeline above a pipeline, if any: its parent row. */
  const parentRow = (folder: string) =>
    folder === ""
      ? undefined
      : foldersAbove(`${folder}/x`)
          .slice(0, -1)
          .reverse()
          .find((above) => known.has(above));
  const titles = new Map((graph.data?.pipelines ?? []).map((one) => [one.path, one.title ?? null]));
  // Your order | A–Z, as on every folder list (#858): A–Z sorts each level by name, for this
  // person only.
  const [kept, keep] = usePreference<string>("folders.order:pipelines", "yours");
  const order: FolderOrder = kept === "az" ? "az" : "yours";
  const nameOfRow = (row: PipelineRow) => titles.get(row.folder) || folderName(row.folder);
  const childrenOf = (folder: string | undefined) =>
    nested
      .filter((row) => parentRow(row.folder) === folder)
      // The models in no pipeline come last, as the items at the top of every kind's list do.
      .sort(
        (a, b) =>
          (a.folder === "" ? 1 : 0) - (b.folder === "" ? 1 : 0) ||
          (order === "az" ? byName.compare(nameOfRow(a), nameOfRow(b)) : 0),
      );
  const isOpen = (key: string) => opened.has(key) || (found.has(key) && !shut.has(key));
  // Expand all and Collapse all, the one button that says what it will do next (#858).
  const anyClosed = nested.some((row) => !isOpen(keyOf(row)));
  const openAll = (open: boolean) => {
    if (open) {
      setShut(new Set());
      setOpen(nested.map(keyOf).join(",") || undefined);
    } else {
      setShut(new Set(found));
      setOpen(undefined);
    }
  };
  const toggle = (key: string) => {
    if (isOpen(key)) {
      if (found.has(key)) setShut(new Set([...shut, key]));
      opened.delete(key);
    } else {
      setShut(new Set([...shut].filter((one) => one !== key)));
      opened.add(key);
    }
    setOpen([...opened].join(",") || undefined);
  };
  const error = graph.error ?? deployed.error;
  const reload = () => {
    graph.reload();
    deployed.reload();
    runner.reload();
  };

  const pipelines = all.filter((row) => row.folder !== "");
  const models = all.flatMap((row) => row.models.filter((one) => one.draft !== "removed"));
  const health = unknown ? undefined : pipelineStatusOf(models.map((one) => one.status));
  const next = all
    .filter((row) => !row.paused && row.next && "at" in row.next)
    .map((row) => ({ row, at: (row.next as { at: string }).at }))
    .sort((a, b) => a.at.localeCompare(b.at))[0];

  const newModel = (
    <Button variant="primary" aria-label="New model" onClick={() => openNewModel()}>
      <Plus aria-hidden="true" size={16} />
      Model
    </Button>
  );
  const newPipeline = (
    <Button onClick={() => setMaking(true)}>
      <Plus aria-hidden="true" size={16} />
      New pipeline
    </Button>
  );
  const offer = (children: ReactNode) =>
    writable ? (
      children
    ) : editable ? (
      <fieldset disabled className="contents">
        {children}
      </fieldset>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-line border-b px-4 py-3 md:px-6">
        <PageHeader
          title="Pipelines"
          description="Each pipeline is a set of models that build tables from other tables. Open one to see its models in order."
          meta={
            items && all.length > 0 ? (
              <PipelineFacts
                pipelines={pipelines.length}
                models={models.length}
                health={health}
                next={next ? { name: folderName(next.row.folder), at: next.at } : undefined}
              />
            ) : undefined
          }
          actions={
            <>
              {viewSwitch ?? (
                <SegmentedControl<"list" | "lineage">
                  label="View"
                  value="list"
                  options={[
                    { value: "list", label: "List" },
                    { value: "lineage", label: "Lineage" },
                  ]}
                  onChange={(view) => {
                    if (view === "lineage") navigate(lineageHref(link));
                  }}
                />
              )}
              {offer(
                <>
                  {newPipeline}
                  {newModel}
                </>,
              )}
            </>
          }
          toolbar={
            <div className="flex flex-col gap-3">
              {line}
              <div className="flex flex-wrap items-center gap-3">
                <SearchBox
                  label="Find a pipeline, model or table"
                  placeholder="Find a pipeline, model or table"
                  value={search}
                  onChange={setSearch}
                  {...(items ? { count: { shown: rows.length, of: pipelines.length } } : {})}
                  width="w-80"
                />
                <FilterChips<PipelineFilter>
                  label="Show"
                  value={filter}
                  onChange={(value) => setFilter(value === "all" ? undefined : value)}
                  options={[
                    { value: "all", label: "All", count: items ? pipelines.length : null },
                    ...(unknown
                      ? []
                      : [
                          {
                            value: "attention" as const,
                            label: "Needs attention",
                            count: items ? all.filter(pipelineNeedsAttention).length : null,
                          },
                        ]),
                    {
                      value: "drafts",
                      label: "Has drafts",
                      count: items ? all.filter((row) => row.drafted > 0).length : null,
                    },
                  ]}
                />
                {items && nested.length > 0 ? (
                  <span className="ms-auto">
                    <FolderTools
                      order={order}
                      onOrder={(next) => keep(next === "yours" ? undefined : next)}
                      anyClosed={anyClosed}
                      onAll={openAll}
                      label="Pipelines"
                    />
                  </span>
                ) : null}
              </div>
              {unknown && runner.error ? (
                <RunsUnknown error={runner.error} onRetry={() => void runner.reload()} />
              ) : null}
            </div>
          }
        />
      </div>
      <div className="@container min-h-0 flex-1 overflow-y-auto px-4 pb-6 md:px-6">
        {error && !items ? (
          <div className="pt-4">
            <ErrorState error={error} what="the pipelines" onRetry={reload} />
          </div>
        ) : !items ? (
          <div className="pt-4">
            <Loading what="the pipelines" />
          </div>
        ) : all.length === 0 ? (
          <div className="pt-4">
            <EmptyState
              title="No pipelines yet"
              action={
                writable ? (
                  <div className="flex flex-wrap gap-2">
                    {newPipeline}
                    {newModel}
                  </div>
                ) : undefined
              }
            >
              {editable ? (
                <>
                  Or write <Code>{"<pipeline>/<model>.model.yaml"}</Code> in the repository and run{" "}
                  <Code>volvel deploy</Code>. <a href={DOCS}>How to write a model</a>
                </>
              ) : (
                <>
                  Pipelines reach a production workspace by promotion from its dev workspace, or
                  with <Code>volvel deploy</Code>. <a href={DOCS}>How to write a model</a>
                </>
              )}
            </EmptyState>
          </div>
        ) : rows.length === 0 ? (
          <div className="pt-4">
            <EmptyState
              title={words ? `No pipelines match “${search.trim()}”` : "No pipeline matches"}
              action={
                <Button
                  onClick={() => {
                    setSearch(undefined);
                    setFilter(undefined);
                  }}
                >
                  Show every pipeline
                </Button>
              }
            >
              {words
                ? "No pipeline, model or table has a name near it. Check the spelling, or try fewer words."
                : filter === "attention"
                  ? "No model needs attention: none failed, and none is behind."
                  : "No pipeline has a draft."}
            </EmptyState>
          </div>
        ) : (
          <div className="min-w-0">
            {/* The columns' names, for the eye: each cell says its own to a screen reader. */}
            <div
              aria-hidden="true"
              className={`${GRID} sticky top-0 layer-sticky hidden border-line border-b bg-canvas py-2 text-meta text-ink-subtle @xl:grid`}
            >
              <span />
              <span>Pipeline</span>
              <span>Models</span>
              <span>Starts</span>
              <span>Last run</span>
              <span className="hidden @5xl:block">Next run</span>
              <span className="hidden @5xl:block">Lives in</span>
              <span />
            </div>
            <ul aria-label="Pipelines" className="m-0 list-none p-0">
              {(() => {
                const draw = (row: PipelineRow, depth: number): ReactNode => {
                  const subs = row.folder === "" ? [] : childrenOf(row.folder);
                  return (
                    <PipelineRows
                      key={keyOf(row)}
                      row={row}
                      title={titles.get(row.folder) ?? null}
                      depth={depth}
                      link={link}
                      editable={editable}
                      writable={writable}
                      unknown={unknown}
                      open={isOpen(keyOf(row))}
                      onToggle={() => toggle(keyOf(row))}
                      marked={marked}
                      subPipelines={subs.length}
                    >
                      {subs.map((one) => draw(one, depth + 1))}
                    </PipelineRows>
                  );
                };
                return childrenOf(undefined).map((row) => draw(row, 0));
              })()}
            </ul>
          </div>
        )}
      </div>
      {editable ? (
        <NewPipeline
          open={making}
          root={root}
          taken={all.map((row) => row.folder)}
          onClose={() => setMaking(false)}
          onMade={(path) => {
            setMaking(false);
            setSearch(undefined);
            setFilter(undefined);
            setOpen([...new Set([...opened, path])].join(","));
            graph.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** The line under the title: how many, whether all are fresh, and what runs next. */
export function PipelineFacts({
  pipelines,
  models,
  health,
  next,
}: {
  pipelines: number;
  models: number;
  health: { status: ModelStatus; count: number } | undefined;
  next: { name: string; at: string } | undefined;
}) {
  const soon = next ? soonWords(next.at) : "";
  return (
    <>
      <span className="inline-flex items-center gap-1.5 text-ink-muted">
        <Workflow aria-hidden="true" size={14} />
        {counted(pipelines, "pipeline")}
      </span>
      <span className="inline-flex items-center gap-1.5 text-ink-muted">
        <Table2 aria-hidden="true" size={14} />
        {counted(models, "model")}
      </span>
      {health ? (
        <span className="inline-flex items-center gap-1.5 text-ink-muted">
          <StatePill state={health.status} />
          {health.status === "fresh"
            ? health.count === 1
              ? "the one there is"
              : "all of them"
            : `${health.count} of ${models}`}
        </span>
      ) : null}
      {next ? (
        <span className="text-ink-muted" title={fullTime(next.at)}>
          Next: <span className="font-mono text-code">{next.name}</span>{" "}
          {/^\d/.test(soon) ? `at ${soon}` : soon.charAt(0).toLowerCase() + soon.slice(1)}
        </span>
      ) : null}
    </>
  );
}

/** A time near now in a cell, with the whole of it on hover. */
function When({ at }: { at: string | null }) {
  if (!at) return null;
  return (
    <time dateTime={at} title={fullTime(at)} className="font-mono text-code text-ink-muted">
      {soonWords(at)}
    </time>
  );
}

/** One dot per model, colored by its status, beside how many models a pipeline has. */
function StatusDots({ models, unknown }: { models: PipelineModel[]; unknown: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>{models.length === 0 ? "No models" : counted(models.length, "model")}</span>
      {unknown || models.length === 0 ? null : (
        <span className="inline-flex flex-wrap gap-1" aria-hidden="true">
          {models.map((one) => (
            <span
              key={one.path}
              title={`${one.name}: ${lookUp(one.status)[0]}`}
              className={`size-2 rounded-full bg-current ${one.draft === "removed" ? "opacity-40" : ""} ${lookUp(one.status)[2]}`}
            />
          ))}
        </span>
      )}
    </span>
  );
}

/** A pipeline's row, and its models' rows under it, opened in place. */
function PipelineRows({
  row,
  title,
  depth,
  subPipelines,
  children,
  link,
  editable,
  writable,
  unknown,
  open,
  onToggle,
  marked,
}: {
  row: PipelineRow;
  /** The title its `folder.yaml` gives it, shown with its path beside (decision 0031). */
  title: string | null;
  /** How many pipelines it is under: a sub-pipeline is indented under its parent (#764). */
  depth: number;
  /** How many sub-pipelines it has, which open in place after its own models. */
  subPipelines: number;
  children: ReactNode;
  link: string;
  editable: boolean;
  writable: boolean;
  unknown: boolean;
  open: boolean;
  onToggle: () => void;
  marked: ReadonlySet<string>;
}) {
  const id = useId();
  const name = title || folderName(row.folder);
  const hasPage = row.folder !== "";
  return (
    <li className={depth === 0 ? "border-line border-b" : "border-line border-t"}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the chevron's button is the row's keyboard path; a press elsewhere on the row is the mouse's shortcut to it */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the same: the button is what the keyboard and a screen reader use */}
      <div
        // A press anywhere on the row opens it too; its links and buttons do what they say.
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("a, button, input")) onToggle();
        }}
        className={`${GRID} cursor-pointer items-start gap-y-1.5 py-3 hover:bg-sunken/60 @xl:items-center`}
      >
        <span className="flex items-center">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={`${open ? "Hide" : "Show"} the ${subPipelines > 0 ? "models and sub-pipelines" : "models"} of ${name}`}
            onClick={onToggle}
            className={iconClassesOf("quiet", "small")}
          >
            <ChevronRight
              aria-hidden="true"
              size={16}
              className={`transition-transform motion-fast ${open ? "rotate-90" : ""}`}
            />
          </button>
        </span>
        <span
          data-depth={depth}
          style={{ "--depth": depth, "--phone-depth": Math.min(depth, 2) } as CSSProperties}
          className="flex min-w-0 flex-col gap-0.5 ps-[calc(var(--phone-depth)*1rem)] sm:ps-[calc(var(--depth)*1.25rem)]"
        >
          <span className="flex min-w-0 items-start gap-2">
            <Workflow aria-hidden="true" size={14} className="mt-[3px] shrink-0 text-action" />
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {hasPage ? (
                <>
                  <Link
                    to={pipelineHref(link, row.folder)}
                    className={`min-w-0 text-ink no-underline [overflow-wrap:anywhere] hover:underline ${title ? "font-medium" : "font-mono text-code"}`}
                  >
                    {name}
                  </Link>
                  {title ? (
                    <>
                      <span className="hidden min-w-0 font-mono text-code text-ink-subtle [overflow-wrap:anywhere] sm:inline">
                        {row.folder}
                      </span>
                      <span className="min-w-0 font-mono text-code text-ink-subtle [overflow-wrap:anywhere] sm:hidden">
                        {phonePath(row.folder, depth)}
                      </span>
                    </>
                  ) : null}
                  {subPipelines > 0 ? (
                    <span className="text-meta text-ink-subtle">
                      {countWords(subPipelines, ["sub-pipeline", "sub-pipelines"])}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-ink-muted">{name}</span>
              )}
              {row.fileDraft || row.drafted > 0 ? (
                <DraftMark
                  draft={row.fileDraft === "new" && row.models.length === 0 ? "new" : true}
                />
              ) : null}
            </span>
          </span>
          {row.description ? (
            <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">
              {row.description}
            </span>
          ) : null}
        </span>
        <span className={LINE}>
          <span className="sr-only">Models: </span>
          <StatusDots models={row.models} unknown={unknown} />
        </span>
        <span className={`${LINE} flex min-w-0 flex-col text-ink-muted`}>
          {row.starts.length > 0 ? (
            row.starts.map((one) => (
              <span key={one} className="[overflow-wrap:anywhere]">
                <span className={`${SAID} @xl:sr-only`}>Starts </span>
                {one}
              </span>
            ))
          ) : (
            <span className="text-ink-subtle">
              <span className={`${SAID} @xl:sr-only`}>Starts </span>—
            </span>
          )}
        </span>
        <span
          className={`${LINE} flex flex-wrap items-center gap-x-2 @xl:flex-col @xl:items-start`}
        >
          <span className={`${SAID} @xl:sr-only`}>Last run</span>
          {unknown ? (
            <span className="text-ink-subtle">Not known</span>
          ) : row.paused ? (
            <>
              <StatePill state="paused" />
              <When at={row.lastAt} />
            </>
          ) : row.health ? (
            <>
              <ModelStatusPill status={row.health.status} />
              <When at={row.lastAt} />
            </>
          ) : (
            <span className="text-ink-subtle">Not run</span>
          )}
        </span>
        <span className={`${FOLDS} @xl:col-[2/span_2] flex flex-wrap items-baseline gap-x-2`}>
          <span className={SAID}>Next run</span>
          <NextRun row={row} unknown={unknown} />
        </span>
        <span className={`${FOLDS} @xl:col-[4/span_2] flex flex-wrap items-center gap-x-2`}>
          <span className={SAID}>Lives in</span>
          <LivesIn row={row} />
        </span>
        <span className={LAST}>
          {hasPage ? (
            <Button size="small" onClick={() => navigate(pipelineHref(link, row.folder))}>
              Open
            </Button>
          ) : null}
        </span>
      </div>
      <div
        id={id}
        // The models slide open under the row: only the rows below move (POLISH-008).
        className={`grid transition-[grid-template-rows] motion-base ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
        inert={!open}
        aria-hidden={!open}
      >
        <ul
          aria-label={`The models of ${name}`}
          className="m-0 min-h-0 list-none overflow-hidden p-0"
        >
          {row.models.length === 0 && subPipelines > 0 ? null : row.models.length === 0 ? (
            <li className={`${GRID} border-line border-t bg-sunken/40 py-3`}>
              <span />
              <span className="flex flex-wrap items-center gap-3 text-ink-muted @xl:col-span-4">
                Add its first model.
                {writable ? (
                  <Button
                    size="small"
                    aria-label={`New model in ${name}`}
                    onClick={() => openNewModel({ pipeline: row.folder })}
                  >
                    <Plus aria-hidden="true" size={14} />
                    Model
                  </Button>
                ) : null}
              </span>
            </li>
          ) : (
            row.models.map((one) => (
              <ModelRow
                key={one.path}
                model={one}
                folder={row.folder}
                link={link}
                editable={editable}
                writable={writable}
                unknown={unknown}
                marked={marked.has(one.path)}
                depth={depth}
              />
            ))
          )}
          {/* Its sub-pipelines, each a row that opens in place, under its models (#764). */}
          {children}
        </ul>
      </div>
    </li>
  );
}

/** When a pipeline runs next: the soonest of its models' schedules, or on the next change. */
function NextRun({ row, unknown }: { row: PipelineRow; unknown: boolean }) {
  if (row.paused) return <span className="text-ink-muted">Paused</span>;
  if (unknown) return <span className="text-ink-subtle">Not known</span>;
  if (row.models.length === 0) return <span className="text-ink-subtle">—</span>;
  if (row.next && "at" in row.next) return <When at={row.next.at} />;
  if (row.next) return <span className="text-ink-muted">On the next change</span>;
  return <span className="text-ink-subtle">Only by hand</span>;
}

/** Where a pipeline lives: its file's place and its models', or Both, saying which are where. */
export function LivesIn({ row }: { row: PipelineRow }) {
  if (row.models.length === 0 && !row.file) return null;
  const { console: here, repository } = row.places;
  const said =
    row.livesIn === "both"
      ? `${counted(repository, "file")} in the repository, ${counted(here, "file")} in the console${row.file ? ", its folder.yaml among them" : ""}`
      : undefined;
  return (
    <span title={said} className="inline-flex">
      <OwnershipTag place={row.livesIn} short />
      {said ? <span className="sr-only">: {said}</span> : null}
    </span>
  );
}

/** One model under its pipeline: what it does, what starts it, its last run and its tests. */
function ModelRow({
  model,
  folder,
  link,
  editable,
  writable,
  unknown,
  marked,
  depth,
}: {
  model: PipelineModel;
  /** How many pipelines its own is under: it is indented with its pipeline (#764). */
  depth: number;
  folder: string;
  link: string;
  editable: boolean;
  writable: boolean;
  unknown: boolean;
  marked: boolean;
}) {
  const edits = editable && model.draft !== "removed";
  const to = edits ? objectHref(link, "model", model.path) : pipelineHref(link, folder, model.path);
  return (
    <li
      data-marked={marked ? "" : undefined}
      className={`${GRID} items-start gap-y-1 border-line border-t py-2 text-body-sm @xl:items-center ${marked ? "bg-action-soft/60" : "bg-sunken/40"}`}
    >
      <span />
      <span
        style={{ "--depth": depth, "--phone-depth": Math.min(depth, 2) } as CSSProperties}
        className="ms-[calc(var(--phone-depth)*1rem)] flex min-w-0 items-start gap-2 pl-2 sm:ms-[calc(var(--depth)*1.25rem)] @xl:pl-5"
      >
        <Table2 aria-hidden="true" size={14} className="mt-[3px] shrink-0 text-ink-subtle" />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to={to}
            className={`min-w-0 font-mono text-code no-underline [overflow-wrap:anywhere] hover:underline ${model.draft === "removed" ? "text-ink-subtle line-through" : "text-ink"}`}
          >
            {model.path}
          </Link>
          <DraftMark draft={model.draft} />
        </span>
      </span>
      <span className={`${LINE} text-ink-muted [overflow-wrap:anywhere]`}>
        <span className="sr-only">What it does: </span>
        {model.writeMode
          ? writeModeSentence(model.writeMode, {
              key: model.mergeKey,
              reads: model.incremental,
              stored: model.stored,
              copies: model.copies !== null,
            })
          : "A draft removes it."}
      </span>
      <span className={`${LINE} flex min-w-0 flex-col text-ink-muted`}>
        {modelStartWords(model).map((one) => (
          <span key={one} className="[overflow-wrap:anywhere]">
            <span className={`${SAID} @xl:sr-only`}>Starts </span>
            {one}
          </span>
        ))}
      </span>
      <span className={`${LINE} flex flex-wrap items-center gap-x-2 @xl:flex-col @xl:items-start`}>
        <span className={`${SAID} @xl:sr-only`}>Last run</span>
        {unknown ? (
          <span className="text-ink-subtle">Not known</span>
        ) : model.draft === "new" ? (
          <span className="text-ink-subtle">Not deployed</span>
        ) : (
          <>
            <ModelStatusPill status={model.status} built={model.built} />
            <When at={model.lastAt} />
          </>
        )}
      </span>
      <span className={`${FOLDS} @xl:col-[2/span_4]`}>
        <Tests model={model} unknown={unknown} />
      </span>
      <span className="hidden @5xl:block" />
      <span className={LAST}>
        {edits && writable ? (
          <Button
            size="small"
            variant="quiet"
            onClick={() => navigate(to)}
            aria-label={`Edit ${model.path}`}
          >
            <Pencil aria-hidden="true" size={14} />
            Edit
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/** A model's tests, as its last run left them. */
function Tests({ model, unknown }: { model: PipelineModel; unknown: boolean }) {
  if (model.tests === 0) return <span className="text-ink-subtle">No tests</span>;
  const tests = counted(model.tests, "test");
  if (!unknown && model.status === "tests_failing") {
    return <StatePill state="tests_failing">Tests fail</StatePill>;
  }
  if (
    !unknown &&
    model.built &&
    ["fresh", "stale", "paused", "running", "queued"].includes(model.status)
  ) {
    return (
      <StatePill state="fresh">{`${tests} ${model.tests === 1 ? "passes" : "pass"}`}</StatePill>
    );
  }
  return <span className="text-ink-muted">{tests}</span>;
}

/**
 * New pipeline (#675): a name and what it is for, saved as the draft of its folder's
 * `folder.yaml` (decision 0031). It is opened in the list, empty, with the way to add its first model.
 */
function NewPipeline({
  open,
  root,
  taken,
  onClose,
  onMade,
}: {
  open: boolean;
  root: string;
  /** The pipelines there are, by path. */
  taken: readonly string[];
  onClose: () => void;
  onMade: (path: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName("");
    setDescription("");
    setFailed(undefined);
    setTried(false);
  }, [open]);
  const path = name.trim();
  const problem =
    path === ""
      ? tried
        ? "Give the pipeline a name."
        : undefined
      : !PIPELINE_PATH.test(path)
        ? "Lowercase letters, digits, - and _, with / between parts."
        : taken.includes(path)
          ? `There is a pipeline ${path} already.`
          : undefined;
  const make = async () => {
    setTried(true);
    if (path === "" || problem || busy) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await api.put(`${root}/drafts/${folderFilePath(path)}`, {
        kind: FOLDER_KIND,
        schemaVersion: 1,
        body: description.trim() ? { description: description.trim() } : {},
        create: true,
      });
      onMade(path);
    } catch (error) {
      setFailed(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New pipeline"
      description="Its models build tables from other tables, in order. It is saved as a draft of its folder.yaml."
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="new-pipeline" disabled={busy}>
            Create draft and open
          </Button>
        </div>
      }
    >
      <form
        id="new-pipeline"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <TextField
          name="name"
          label="Name"
          value={name}
          maxLength={200}
          hint="Its models are named under it: vetbase/visits is in vetbase."
          {...(problem ? { error: problem } : {})}
          onChange={setName}
        />
        <TextAreaField
          name="description"
          label="What it is for"
          rows={3}
          required={false}
          maxLength={500}
          value={description}
          onChange={setDescription}
        />
        {failed ? (
          <p role="alert" className="m-0 text-danger">
            {failed}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
