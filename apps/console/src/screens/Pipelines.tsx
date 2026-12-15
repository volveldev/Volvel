import { FOLDER_KIND, folderFilePath, PATH_PATTERN } from "@volvel/manifest";
import { Button, Dialog, SegmentedControl, TextAreaField, TextField } from "@volvel/ui";
import { Network, Pencil, Plus, Table2, Workflow } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText } from "../ask.tsx";
import { useMay, useNeeds } from "../kit/Can.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import { useWhileHidden } from "../kit/DataTable.tsx";
import { useFolders } from "../kit/FolderTable.tsx";
import { countWords, type FolderNode, foldersAbove, nameOf } from "../kit/folderTree.ts";
import { counted, fullTime, soonWords } from "../kit/format.ts";
import { FilterChips } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import {
  type ModelStatus,
  ModelStatusPill,
  pipelineStatusOf,
  RunsUnknown,
  writeModeSentence,
} from "../kit/pipelines.tsx";
import { RowActionsCell, RowStrip } from "../kit/rowActions.tsx";
import { SearchBox } from "../kit/SearchBox.tsx";
import { Code, DraftMark, lookUp, OwnershipTag, StatePill } from "../kit/status.tsx";
import { Truncate } from "../kit/Truncate.tsx";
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
import { Link, navigate, useUrlParam } from "../router.tsx";
import { useStreamConnected } from "../stream.ts";

type PipelineFilter = "all" | "attention" | "drafts";

/** A model in the list: a row in its pipeline's folder. */
type ModelItem = PipelineModel & { folder: string };

/** A pipeline's path, as the resources' paths are written. */
const PIPELINE_PATH = new RegExp(PATH_PATTERN);

/** The repository's way to write a pipeline, for the empty list. */
const DOCS = "/docs/develop/how-to/pipelines/write-a-model-in-the-repository";

/** The columns, by place: a pipeline's row fills them with its own facts (`folderCell`). */
const WHAT = 1;
const STARTS = 2;
const LAST = 3;
const NEXT = 4;
const LIVES = 5;
const ACTIONS = 6;

/**
 * Build › Pipelines (#405, #675, #872): is every pipeline up to date, and what runs next? The
 * shared folder list every kind has (`CollectionView`, `FolderTable`): each pipeline is a folder
 * row that says what its card said (what it is for, its models and their status, what starts it,
 * its last and next run, where it lives) and opens in place to its models, then its
 * sub-pipelines. Its Open goes to the pipeline's page.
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
  const folders = useFolders(root, "model", editable);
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
  // New pipeline on lineage comes here with `?new=pipeline` (#677): the dialog opens at once.
  const [asked, setAsked] = useUrlParam("new", "");
  const [making, setMaking] = useState(asked === "pipeline");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is read once, then let go
  useEffect(() => {
    if (asked) setAsked(undefined);
  }, []);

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
  const byFolder = new Map(all.map((row) => [row.folder, row]));
  const models: ModelItem[] = all.flatMap((row) =>
    row.models.map((one) => ({ ...one, folder: row.folder })),
  );
  const words = search.trim().toLowerCase();
  // What a search or the filter finds: a pipeline found as a whole shows every model it has (that
  // the filter keeps), else the models found in it. A pipeline found with no model to show is its
  // folder row alone, as an empty pipeline is.
  const shownRows: ModelItem[] = [];
  const shownFolders: string[] = [];
  const found: PipelineRow[] = [];
  for (const row of all) {
    if (filter === "drafts" && row.drafted === 0) continue;
    if (filter === "attention" && (unknown || !pipelineNeedsAttention(row))) continue;
    const whole = !words || pipelineMatches(row, words);
    const hits = row.models.filter(
      (one) =>
        (filter !== "attention" || needsAttention(one)) && (whole || modelMatches(one, words)),
    );
    if (!whole && hits.length === 0) continue;
    found.push(row);
    for (const one of hits) shownRows.push({ ...one, folder: row.folder });
    if (hits.length === 0 && row.folder !== "") shownFolders.push(row.folder);
  }
  const narrowed = Boolean(words) || filter !== "all";
  const error = graph.error ?? deployed.error;
  const reload = () => {
    graph.reload();
    deployed.reload();
    runner.reload();
  };

  const pipelines = all.filter((row) => row.folder !== "");
  const live = models.filter((one) => one.draft !== "removed");
  const health = unknown ? undefined : pipelineStatusOf(live.map((one) => one.status));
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
  /** The nearest pipeline above a pipeline, if any: a sub-pipeline is in its parent's (#764). */
  const parentOf = (folder: string) =>
    foldersAbove(`${folder}/-`)
      .slice(0, -1)
      .reverse()
      .find((above) => byFolder.has(above));
  const editOf = (one: ModelItem) => editable && one.draft !== "removed";
  const hrefOf = (one: ModelItem) =>
    editOf(one) ? objectHref(link, "model", one.path) : pipelineHref(link, one.folder, one.path);

  /** A pipeline's own facts in its folder row's columns: what its card said (#872). */
  const pipelineCell = (node: FolderNode<ModelItem>, column: number): ReactNode | undefined => {
    const row = byFolder.get(node.path);
    if (!row) return undefined;
    const subPipelines = pipelines.filter((one) => parentOf(one.folder) === row.folder).length;
    switch (column) {
      case WHAT:
        return (
          <span data-folder-summary="" className="flex min-w-0 flex-col gap-0.5">
            {row.description ? (
              <span className="text-ink-muted [overflow-wrap:anywhere]">{row.description}</span>
            ) : null}
            <span className="text-meta text-ink-subtle">
              <StatusDots
                models={row.models}
                unknown={unknown}
                more={[
                  subPipelines > 0
                    ? countWords(subPipelines, ["sub-pipeline", "sub-pipelines"])
                    : "",
                  row.drafted > 0 ? countWords(row.drafted, ["draft", "drafts"]) : "",
                ]}
                after={
                  // When it runs next, here while its column is not shown (a tablet).
                  unknown || row.models.length === 0 ? null : (
                    <WhileHidden priority={3}> · {nextWords(row)}</WhileHidden>
                  )
                }
              />
            </span>
            {/* What starts it and where it lives, here while their columns are not shown. */}
            <Folded starts={row.starts} lives={<LivesIn row={row} />} />
            {row.models.length === 0 && subPipelines === 0 && writable ? (
              <span>
                <Button
                  size="small"
                  aria-label={`New model in ${node.title}`}
                  onClick={() => openNewModel({ pipeline: row.folder })}
                >
                  <Plus aria-hidden="true" size={14} />
                  Model
                </Button>
              </span>
            ) : null}
          </span>
        );
      case STARTS:
        return row.starts.length > 0 ? (
          <span className="flex min-w-0 flex-col text-ink-muted">
            {row.starts.map((one) => (
              <span key={one} className="[overflow-wrap:anywhere]">
                {one}
              </span>
            ))}
          </span>
        ) : (
          <span className="text-ink-subtle">—</span>
        );
      case LAST:
        return <PipelineLast row={row} unknown={unknown} />;
      case NEXT:
        return <NextRun row={row} unknown={unknown} />;
      case LIVES:
        return <LivesIn row={row} />;
      case ACTIONS:
        // Open shows on hover and on focus, as every list's row actions (#860).
        return (
          <RowStrip label={node.title}>
            <Button
              size="small"
              className="max-sm:hidden"
              aria-label={`Open ${node.title}`}
              onClick={() => navigate(pipelineHref(link, row.folder))}
            >
              Open
            </Button>
          </RowStrip>
        );
      default:
        return undefined;
    }
  };

  return (
    <>
      <CollectionView<ModelItem>
        title="Pipelines"
        description="Each pipeline is a set of models that build tables from other tables. Open one to see its models in order."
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
            {items && all.length > 0 ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
                <PipelineFacts
                  pipelines={pipelines.length}
                  models={live.length}
                  health={health}
                  next={next ? { name: folderName(next.row.folder), at: next.at } : undefined}
                />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <SearchBox
                label="Find a pipeline, model or table"
                placeholder="Find a pipeline, model or table"
                value={search}
                onChange={setSearch}
                {...(items
                  ? {
                      count: {
                        shown: found.filter((row) => row.folder !== "").length,
                        of: pipelines.length,
                      },
                    }
                  : {})}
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
            </div>
            {unknown && runner.error ? (
              <RunsUnknown error={runner.error} onRetry={() => void runner.reload()} />
            ) : null}
          </div>
        }
        folders={{
          folders,
          pathOf: (one) => one.path,
          all: models,
          noun: ["model", "models"],
          // Said under a pipeline's title where its columns are not shown (a phone): what else
          // it holds, and when it runs next.
          summary: (under, node) => {
            const row = byFolder.get(node.path);
            const drafts = row ? row.drafted : under.filter((one) => one.draft !== null).length;
            const subs = row
              ? pipelines.filter((one) => parentOf(one.folder) === row.folder).length
              : 0;
            return (
              [
                subs > 0 ? countWords(subs, ["sub-pipeline", "sub-pipelines"]) : "",
                drafts > 0 ? countWords(drafts, ["draft", "drafts"]) : "",
                row && !unknown ? nextWords(row) : "",
                row ? livesWords(row) : "",
              ]
                .filter(Boolean)
                .join(" · ") || undefined
            );
          },
          link,
          folderCell: pipelineCell,
          shownFolders: narrowed ? shownFolders : pipelines.map((row) => row.folder),
          // After Open folder and New model in …, before the edits (#859's order): with Open
          // folder, the ways to the pipeline's own pages. Kept where a folder cannot be edited.
          more: (node) =>
            byFolder.has(node.path)
              ? [
                  {
                    label: "Open pipeline",
                    icon: <Network aria-hidden="true" size={16} />,
                    onSelect: () => navigate(pipelineHref(link, node.path)),
                  },
                ]
              : [],
          ...(writable
            ? {
                newHere: {
                  label: "New model here",
                  start: (folder: string) => openNewModel({ pipeline: folder }),
                },
              }
            : {}),
        }}
        narrowed={narrowed}
        label="Pipelines"
        columns={[
          {
            header: "Pipeline",
            wide: "tablet",
            width: "w-[16rem]",
            cell: (one) => (
              <span className="flex min-w-0 items-center gap-2">
                <Table2 aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />
                {/* In its pipeline, a model shows its own name: the folder row says the rest. */}
                <Link
                  to={hrefOf(one)}
                  title={one.path}
                  className={`min-w-0 font-mono text-code no-underline hover:underline ${one.draft === "removed" ? "text-ink-subtle line-through" : "text-ink"}`}
                >
                  <Truncate mode="middle">{nameOf(one.path)}</Truncate>
                </Link>
                <DraftMark draft={one.draft} />
              </span>
            ),
          },
          {
            header: "What it does",
            priority: 2,
            cell: (one) => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ink-muted [overflow-wrap:anywhere]">
                  {one.writeMode
                    ? writeModeSentence(one.writeMode, {
                        key: one.mergeKey,
                        reads: one.incremental,
                        stored: one.stored,
                        copies: one.copies !== null,
                      })
                    : "A draft removes it."}
                </span>
                <Folded
                  starts={modelStartWords(one)}
                  lives={<OwnershipTag place={one.place} short />}
                />
              </span>
            ),
          },
          {
            header: "Starts",
            priority: 3,
            width: "w-44",
            cell: (one) => (
              <span className="flex min-w-0 flex-col text-ink-muted">
                {modelStartWords(one).map((words) => (
                  <span key={words} className="[overflow-wrap:anywhere]">
                    {words}
                  </span>
                ))}
              </span>
            ),
          },
          {
            header: "Last run",
            width: "w-36",
            cell: (one) =>
              unknown ? (
                <span className="text-ink-subtle">Not known</span>
              ) : one.draft === "new" ? (
                <span className="text-ink-subtle">Not deployed</span>
              ) : (
                <span className="flex flex-col items-start gap-1">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <ModelStatusPill status={one.status} built={one.built} />
                    <When at={one.lastAt} />
                  </span>
                  {/* Its tests, as its last run left them. */}
                  <Tests model={one} unknown={unknown} />
                </span>
              ),
          },
          {
            header: "Next run",
            priority: 3,
            width: "w-32",
            cell: (one) =>
              unknown ? (
                <span className="text-ink-subtle">Not known</span>
              ) : one.pausedBy ? (
                <span className="text-ink-muted">Paused</span>
              ) : one.nextRuns[0] ? (
                <When at={one.nextRuns[0]} />
              ) : one.waitsForInputs ? (
                <span className="text-ink-muted">On the next change</span>
              ) : (
                <span className="text-ink-subtle">Only by hand</span>
              ),
          },
          {
            header: "Lives in",
            priority: 3,
            width: "w-32",
            cell: (one) => <OwnershipTag place={one.place} short />,
          },
          {
            header: "",
            align: "end",
            width: "w-28",
            // On a phone only the ⋯ stays: a tap on the row opens the model, and Open pipeline is
            // in the folder's menu.
            narrowWidth: "max-sm:w-10",
            // Edit shows on hover and on focus, as every list's row actions (#860).
            cell: (one) =>
              editOf(one) && writable ? (
                <RowActionsCell>
                  <RowStrip label={one.path}>
                    <Button
                      size="small"
                      variant="quiet"
                      className="max-sm:hidden"
                      onClick={() => navigate(hrefOf(one))}
                      aria-label={`Edit ${one.path}`}
                    >
                      <Pencil aria-hidden="true" size={14} />
                      Edit
                    </Button>
                  </RowStrip>
                </RowActionsCell>
              ) : null,
          },
        ]}
        rows={items ? shownRows : undefined}
        rowKey={(one) => one.path}
        onSelect={(one) => navigate(hrefOf(one))}
        table={{ href: hrefOf }}
        error={error && !items ? error : undefined}
        onRetry={reload}
        loading={!items && !error}
        empty={
          all.length === 0
            ? {
                title: "No pipelines yet",
                text: editable ? (
                  <>
                    Or write <Code>{"<pipeline>/<model>.model.yaml"}</Code> in the repository and
                    run <Code>volvel deploy</Code>. <a href={DOCS}>How to write a model</a>
                  </>
                ) : (
                  <>
                    Pipelines reach a production workspace by promotion from its dev workspace, or
                    with <Code>volvel deploy</Code>. <a href={DOCS}>How to write a model</a>
                  </>
                ),
                action: writable ? (
                  <div className="flex flex-wrap gap-2">
                    {newPipeline}
                    {newModel}
                  </div>
                ) : (
                  <span hidden />
                ),
              }
            : {
                title: words ? `No pipelines match “${search.trim()}”` : "No pipeline matches",
                text: words
                  ? "No pipeline, model or table has a name near it. Check the spelling, or try fewer words."
                  : filter === "attention"
                    ? "No model needs attention: none failed, and none is behind."
                    : "No pipeline has a draft.",
                action: (
                  <Button
                    onClick={() => {
                      setSearch(undefined);
                      setFilter(undefined);
                    }}
                  >
                    Show every pipeline
                  </Button>
                ),
              }
        }
      />
      {editable ? (
        <NewPipeline
          open={making}
          root={root}
          taken={all.map((row) => row.folder)}
          onClose={() => setMaking(false)}
          onMade={() => {
            setMaking(false);
            setSearch(undefined);
            setFilter(undefined);
            graph.reload();
            void folders.reload?.();
          }}
        />
      ) : null}
    </>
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

/**
 * One dot per model, colored by its status, beside how many models a pipeline has, and what else
 * it holds ("1 sub-pipeline", "2 drafts").
 */
function StatusDots({
  models,
  unknown,
  more = [],
  after,
}: {
  models: PipelineModel[];
  unknown: boolean;
  more?: readonly string[];
  /** Said after the words, before the dots. */
  after?: ReactNode;
}) {
  const said = [models.length === 0 ? "No models" : counted(models.length, "model"), ...more]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        {said}
        {after}
      </span>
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

/** A pipeline's last run: its worst model's status and when its last run ended. */
function PipelineLast({ row, unknown }: { row: PipelineRow; unknown: boolean }) {
  if (unknown) return <span className="text-ink-subtle">Not known</span>;
  if (!row.paused && !row.health) return <span className="text-ink-subtle">Not run</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      {row.paused ? (
        <StatePill state="paused" />
      ) : row.health ? (
        <ModelStatusPill status={row.health.status} />
      ) : null}
      <When at={row.lastAt} />
    </span>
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

/** What shows only while the table does not show the columns of a priority. */
function WhileHidden({ priority, children }: { priority: 1 | 2 | 3; children: ReactNode }) {
  return <span className={useWhileHidden(priority)}>{children}</span>;
}

/**
 * What starts a row and where it lives, in its What it does cell while the Starts and Lives in
 * columns are not shown (a tablet): nothing a row says is only in a hidden column.
 */
function Folded({ starts, lives }: { starts: readonly string[]; lives: ReactNode }) {
  return (
    <WhileHidden priority={3}>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-subtle">
        {starts.length > 0 ? <span>Starts: {starts.join(", ")}</span> : null}
        {lives}
      </span>
    </WhileHidden>
  );
}

/** When a pipeline runs next, in a few words for its summary on a phone. */
function nextWords(row: PipelineRow): string {
  if (row.paused) return "paused";
  if (row.models.length === 0) return "";
  if (row.next && "at" in row.next) return `next ${soonWords(row.next.at)}`;
  return row.next ? "runs on the next change" : "only by hand";
}

/** Where a pipeline lives, in a few words for its summary on a phone. */
function livesWords(row: PipelineRow): string {
  if (row.models.length === 0 && !row.file) return "";
  return row.livesIn === "both"
    ? "in the repository and the console"
    : row.livesIn === "repository"
      ? "in the repository"
      : "in the console";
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
