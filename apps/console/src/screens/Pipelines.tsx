import { Button } from "@volvel/ui";
import { useLoad } from "../api.ts";
import { useMay } from "../kit/Can.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import { ago, counted } from "../kit/format.ts";
import { FilterChips, Inspector, KeyValues } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import { ModelStatusPill, RunsUnknown } from "../kit/pipelines.tsx";
import { STARTED_BY } from "../kit/starts.ts";
import { Code, DraftMark, OwnershipTag } from "../kit/status.tsx";
import { Truncate } from "../kit/Truncate.tsx";
import { listFactsOf, type ModelStatusList } from "../pipelines/graph.ts";
import {
  folderName,
  type GraphModel,
  type GraphPipeline,
  isBehind,
  isFailing,
  type ModelResource,
  newModelHref,
  type PipelineRow,
  pipelineHref,
  pipelineRows,
} from "../pipelines/pipelineRows.ts";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { useStreamConnected } from "../stream.ts";
import { timeWords } from "./scheduleWords.ts";

type PipelineFilter = "all" | "failing" | "behind" | "draft";

/** A pipeline's key in the address (`?item=`): its folder, and `~` for the top level. */
const keyOf = (row: PipelineRow) => row.folder || "~";

/**
 * Build › Pipelines (#405): one row per folder of models, with its health, where its models are
 * kept, its last cascade and what starts it. A row opens the folder's graph (#404).
 */
export function Pipelines({
  root,
  link,
  editable = false,
}: {
  root: string;
  link: string;
  /** Whether models can be written here: true in a dev workspace. */
  editable?: boolean;
}) {
  // In a dev workspace the list is the graph as the drafts will make it, with what they change
  // marked, as the Flows and Scripts lists show their drafts.
  const graph = useLoad<{ models: GraphModel[]; pipelines?: GraphPipeline[] }>(
    `${root}/models/graph${editable ? "?drafts=true" : ""}`,
  );
  const deployed = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  // Each model's runs (#401), live on the workspace's stream; polled only while it is down. A
  // person who may not read model runs sees the folders without their health.
  const streaming = useStreamConnected();
  const runner = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: streaming ? undefined : 10_000,
  });
  // Without the runner's answer no status is known: none is shown, rather than Never built (#494).
  const unknown = Boolean(runner.error) && !runner.data;
  // A model is written here only with resource:write, which the editor's Save takes too: without
  // it nothing offers a new model (#494).
  const may = useMay(root, "resource:write");
  const writable = editable && may("resource:write");
  const [filter, setFilter] = useUrlParam<PipelineFilter>("filter", "all");
  const [search, setSearch] = useUrlParam("q", "");
  const [chosen, setChosen] = useUrlParam("item", undefined, { push: true });
  const items =
    graph.data && deployed.data
      ? pipelineRows(graph.data, deployed.data.items, listFactsOf(runner.data))
      : undefined;
  const all = items ?? [];
  const wanted = search.trim().toLowerCase();
  const rows = all.filter(
    (row) =>
      (filter === "all" ||
        (filter === "failing" && isFailing(row)) ||
        (filter === "behind" && isBehind(row)) ||
        (filter === "draft" && row.drafted > 0)) &&
      (!wanted ||
        row.folder.toLowerCase().includes(wanted) ||
        row.description.toLowerCase().includes(wanted) ||
        row.models.some((one) => one.path.toLowerCase().includes(wanted))),
  );
  const open = all.find((row) => keyOf(row) === chosen);
  const error = graph.error ?? deployed.error;
  const reload = () => {
    graph.reload();
    deployed.reload();
    runner.reload();
  };
  const newModel = (folder?: string) => (
    <Button variant="primary" onClick={() => navigate(newModelHref(link, folder))}>
      New model
    </Button>
  );

  return (
    <CollectionView<PipelineRow>
      title="Pipelines"
      needs={{ base: root, permission: "resource:write", what: "this workspace's models" }}
      description="A pipeline is the models in one folder, and what its pipeline.yaml says of them. A model is a SQL query whose result Volvel keeps in a derived table, and runs after the models it reads."
      actions={writable ? newModel() : undefined}
      toolbar={
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex h-8 w-64 max-w-full items-center gap-2 rounded-control border border-line bg-structure px-3 text-ink-subtle">
            <span className="sr-only">Find a pipeline</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find by folder or model"
              className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-ink-subtle"
            />
          </label>
          <FilterChips<PipelineFilter>
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All", count: items ? all.length : null },
              ...(unknown
                ? []
                : [
                    {
                      value: "failing" as const,
                      label: "Failing",
                      count: items ? all.filter(isFailing).length : null,
                    },
                    {
                      value: "behind" as const,
                      label: "Stale or never built",
                      count: items ? all.filter(isBehind).length : null,
                    },
                  ]),
              {
                value: "draft",
                label: "Drafted",
                count: items ? all.filter((row) => row.drafted > 0).length : null,
              },
            ]}
          />
          {unknown && runner.error ? (
            <div className="w-full">
              <RunsUnknown error={runner.error} onRetry={() => void runner.reload()} />
            </div>
          ) : null}
        </div>
      }
      columns={[
        {
          header: "Pipeline",
          wide: true,
          cell: (row) => (
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <Link
                  to={pipelineHref(link, row.folder)}
                  className={`min-w-0 text-ink no-underline ${row.folder ? "font-mono text-code" : ""}`}
                >
                  <Truncate mode="middle">{folderName(row.folder)}</Truncate>
                </Link>
                <DraftMark draft={row.drafted > 0} />
              </span>
              {row.description ? (
                <span className="line-clamp-2 text-meta text-ink-muted">{row.description}</span>
              ) : null}
              <span className="truncate text-meta text-ink-subtle">
                {counted(row.models.length, "model")}
                {row.drafted > 0 ? ` · ${row.drafted} in a draft` : ""}
              </span>
            </span>
          ),
        },
        {
          header: "Health",
          cell: (row) =>
            unknown ? (
              <span className="text-ink-subtle">Not known</span>
            ) : (
              <span className="flex flex-col items-start">
                <ModelStatusPill status={row.health.status} />
                {row.models.length > 1 ? (
                  <span className="text-meta text-ink-subtle">
                    {row.health.count === row.models.length
                      ? `All ${row.models.length}`
                      : `${row.health.count} of ${row.models.length}`}
                  </span>
                ) : null}
              </span>
            ),
        },
        {
          header: "Last cascade",
          priority: 2,
          cell: (row) =>
            unknown ? (
              <span className="text-ink-subtle">Not known</span>
            ) : row.lastCascade ? (
              <span className="text-ink-muted">{ago(row.lastCascade)}</span>
            ) : (
              <span className="text-ink-subtle">Never</span>
            ),
        },
        {
          header: "Started by",
          priority: 3,
          cell: (row) => <Starts row={row} />,
        },
        {
          header: "Kept",
          priority: 3,
          cell: (row) => <Places row={row} />,
        },
      ]}
      rows={items ? rows : undefined}
      rowKey={keyOf}
      selected={chosen}
      onSelect={(row) => setChosen(keyOf(row))}
      error={error}
      onRetry={reload}
      empty={
        all.length > 0
          ? { title: "No pipeline matches", text: "Try another word, or show every pipeline." }
          : {
              title: "No pipelines yet",
              text: (
                <span className="flex flex-col gap-2">
                  <span>
                    A model keeps a table derived from others current: a daily total, a join, a
                    clean copy. Apps, scripts and flows write the sources of truth; models write
                    derived tables.
                  </span>
                  <span>
                    {writable ? (
                      <>
                        Write a model here, or add a <Code>{"<path>.model.yaml"}</Code> file to your
                        repository's resources folder and run <Code>volvel deploy</Code>. A folder
                        of models is a pipeline.
                      </>
                    ) : editable ? (
                      <>
                        Models are added from the tenant's repository, as{" "}
                        <Code>{"<path>.model.yaml"}</Code> files and <Code>volvel deploy</Code>, or
                        here by someone who may change this workspace's resources. A folder of
                        models is a pipeline.
                      </>
                    ) : (
                      <>
                        Models reach a production workspace by promotion from its dev workspace, or
                        with <Code>volvel deploy</Code> from the tenant's repository.
                      </>
                    )}
                  </span>
                </span>
              ),
              ...(writable ? { action: newModel() } : {}),
            }
      }
      inspector={
        open ? (
          <Inspector
            open
            label="The chosen pipeline"
            title={folderName(open.folder)}
            eyebrow="Pipeline"
            subject={keyOf(open)}
            onClose={() => setChosen(undefined)}
            footer={
              <>
                <Button variant="primary" onClick={() => navigate(pipelineHref(link, open.folder))}>
                  Open the graph
                </Button>
                {writable ? (
                  <Button onClick={() => navigate(newModelHref(link, open.folder))}>
                    New model here
                  </Button>
                ) : null}
              </>
            }
          >
            <div className="flex flex-col gap-4">
              {open.description ? (
                <p className="m-0 break-words text-ink-muted">{open.description}</p>
              ) : null}
              {unknown && runner.error ? (
                <RunsUnknown error={runner.error} onRetry={() => void runner.reload()} />
              ) : (
                <div className="flex flex-col items-start gap-1">
                  <ModelStatusPill
                    status={open.health.status}
                    built={open.models.some(
                      (one) => one.status === open.health.status && one.built,
                    )}
                    explain
                  />
                  {open.models.length > 1 ? (
                    <span className="text-meta text-ink-subtle">
                      {open.health.count === open.models.length
                        ? `All ${open.models.length} models`
                        : `${open.health.count} of ${open.models.length} models`}
                    </span>
                  ) : null}
                </div>
              )}
              <KeyValues
                rows={[
                  { label: "Models", value: String(open.models.length), mono: true },
                  { label: "Kept", value: <Places row={open} /> },
                  {
                    label: "Last cascade",
                    value: unknown
                      ? "Not known"
                      : open.lastCascade
                        ? ago(open.lastCascade)
                        : "Never",
                  },
                  { label: "Started by", value: <Starts row={open} /> },
                ]}
              />
              <div className="flex flex-col gap-1.5">
                <span className="text-label text-ink-subtle uppercase">Its models</span>
                <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Its models">
                  {open.models.map((one) => (
                    <li key={one.path} className="flex min-w-0 flex-col gap-1">
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <Link
                          to={
                            editable && one.draft !== "removed"
                              ? objectHref(link, "model", one.path)
                              : pipelineHref(link, open.folder, one.path)
                          }
                          className="min-w-0 break-all font-mono text-code"
                        >
                          {one.name}
                        </Link>
                        {unknown ? null : <ModelStatusPill status={one.status} />}
                        <DraftMark draft={one.draft} />
                      </span>
                      {one.description ? (
                        <span className="text-meta text-ink-subtle">{one.description}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </Inspector>
        ) : null
      }
    />
  );
}

/** Where a pipeline's models are kept: one tag, or both with how many in each. */
function Places({ row }: { row: PipelineRow }) {
  const { console: here, repository } = row.places;
  if (repository === 0) return <OwnershipTag place="console" />;
  if (here === 0) return <OwnershipTag place="repository" />;
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="flex items-center gap-1.5">
        <OwnershipTag place="console" />
        <span className="font-mono text-code text-ink-subtle">{here}</span>
      </span>
      <span className="flex items-center gap-1.5">
        <OwnershipTag place="repository" />
        <span className="font-mono text-code text-ink-subtle">{repository}</span>
      </span>
    </span>
  );
}

/** What starts a pipeline's models on their own, as the Flows list says what starts a flow. */
function Starts({ row }: { row: PipelineRow }) {
  if (row.starts.length === 0) return <span className="text-ink-muted">{STARTED_BY.manual}</span>;
  return (
    <span className="flex flex-col text-ink-muted">
      {row.starts.map((one) => (
        <span key={`${one.type}-${one.detail}`} className="break-words">
          {STARTED_BY[one.type] ?? one.type}
          {one.detail ? (
            <span className="text-ink-subtle">
              {" · "}
              {timeWords(one.detail) ?? <span className="font-mono text-code">{one.detail}</span>}
            </span>
          ) : null}
        </span>
      ))}
    </span>
  );
}
