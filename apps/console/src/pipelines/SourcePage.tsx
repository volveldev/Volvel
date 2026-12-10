/**
 * A data source's page (#599), apart from its rows: what the source is and how it is reached,
 * the extracts that copy its tables with their last copy and what is downstream of each, its
 * schema as a worker last read it with the history of each table (decision 0026, #597), and the
 * warning when a change in it breaks an extract or a model downstream, before the run fails.
 *
 * `screens/Data.tsx`'s `SourceView` lays these out around the table list and the rows. The words
 * of a finding are the server's (`findingWords`), drawn by the same `FindingNotice` the extract
 * and model editors and the pipeline graph's sheet use (POLISH-002, POLISH-013). An extract's last
 * run says what a derived table's history says of a run (`rowsWritten`, `WindowRead`).
 */
import { Button, EmptyState, Notice } from "@volvel/ui";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText } from "../ask.tsx";
import { CodeWords } from "../kit/CodeWords.tsx";
import { count, counted } from "../kit/format.ts";
import { Loading } from "../kit/LoadState.tsx";
import { objectHref } from "../kit/objects.tsx";
import { type OwnedIn, ownedIn } from "../kit/ownership.ts";
import { modelRunState, RunsUnknown, WindowRead } from "../kit/pipelines.tsx";
import { Code, OwnershipTag, StatePill, Tag } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import { rowsWritten } from "./DerivedTable.tsx";
import { FindingLink, FindingNotice, type useSourceReads } from "./ExtractEditor.tsx";
import {
  buildPipeline,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusAnswer,
  type ModelStatusList,
  startsOf,
  within,
} from "./graph.ts";
import type { SourceFindingMark } from "./model.ts";
import { folderOf, pipelineHref } from "./pipelineRows.ts";

// ----- What the server says -----

/** A change between two versions of a table, with its words (`GET …/data-source-schemas/*`). */
export interface SchemaChangeSaid {
  column?: string;
  change: string;
  from?: string;
  to?: string;
  /** For a column an extract copies: `breaks` the extract, a `note`, `offered`, or `none`. */
  weight: string;
  said: string;
}

/** A version of a table: what a read found different from the one before. */
export interface SchemaVersion {
  id: string;
  firstSeenAt: string;
  lastSeenAt: string;
  asked: "deploy" | "run" | "schedule" | "person";
  gone: boolean;
  changes: SchemaChangeSaid[];
}

/** A table of the source as a worker last read it, with its history. */
export interface SchemaTable {
  name: string;
  gone: boolean;
  readAt: string;
  /** Read for this workspace; false when borrowed from another of the tenant's. */
  here: boolean;
  key: string | null;
  columns: { name: string; sourceType: string; type: string | null; nullable: boolean }[];
  copiedBy: string[];
  versions: SchemaVersion[];
  moreVersions: boolean;
}

/** A change that breaks an extract, with the models downstream it breaks (decision 0026 §6). */
export interface SourceFinding {
  id: string;
  extract: string;
  source: string;
  table: string;
  foundAt: string;
  changes: SchemaChangeSaid[];
  breaks: { model: string; error: string }[];
  unchecked: { model: string; why: string; via?: string }[];
  words: { headline: string; changes: string[]; consequence: string; action: string; text: string };
}

export interface SourceSchemaAnswer {
  source: string;
  bound: boolean;
  readEveryHours: number;
  tables: SchemaTable[];
  findings: SourceFinding[];
}

/** The source's schema as last seen, its history and its open findings. */
export function useSourceSchema(root: string, source: string) {
  return useLoad<SourceSchemaAnswer>(`${root}/data-source-schemas/${source}`);
}

/** A finding as it marks a page: the shared `FindingNotice`'s shape, in the server's words. */
export const findingMark = (finding: SourceFinding): SourceFindingMark => ({
  id: finding.id,
  source: finding.source,
  table: finding.table,
  extract: finding.extract,
  is: "extract",
  headline: finding.words.headline,
  text: finding.words.text,
});

// ----- The warning -----

/** How many findings the top of the page shows before "and N more": the rows stay in sight. */
const FINDINGS_SHOWN = 1;

/**
 * The changes in the source that break an extract, at the top of its page (decision 0026 §6):
 * each in the words the editors, the graph and the alert say, with the extract and the models it
 * breaks to open. A long list folds, so the table and its rows stay in sight on a phone.
 */
export function SourceFindings({
  findings,
  link,
  chosen,
}: {
  findings: readonly SourceFinding[];
  link: string;
  /** The open table: its finding does not offer to open it again. */
  chosen?: string | undefined;
}) {
  const [all, setAll] = useState(false);
  // On a phone the headline comes first, the whole of it on asking, so the rows stay in sight.
  const [whole, setWhole] = useState(false);
  // The button asked for it goes when the whole is shown: the keyboard goes on to its first link.
  const wholeAt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (whole) wholeAt.current?.querySelector<HTMLElement>("a, button")?.focus();
  }, [whole]);
  if (findings.length === 0) return null;
  // The open table's first: it is the one a person is looking at.
  const sorted = [...findings].sort(
    (a, b) => Number(b.table === chosen) - Number(a.table === chosen),
  );
  const shown = all ? sorted : sorted.slice(0, FINDINGS_SHOWN);
  return (
    <section aria-label="Changes that break an extract" className="flex min-w-0 flex-col gap-2">
      {whole ? null : (
        <div className="sm:hidden" data-finding-brief="">
          <Notice tone="danger">
            <span className="flex min-w-0 flex-col items-start gap-1">
              <span className="[overflow-wrap:anywhere]">
                {sorted[0]?.words.headline}
                {sorted.length > 1 ? ` And ${counted(sorted.length - 1, "more change")}.` : ""}
              </span>
              <button
                type="button"
                className={`text-body-sm ${TEXT_LINK}`}
                aria-expanded={false}
                onClick={() => setWhole(true)}
              >
                What it breaks, and what to do
              </button>
            </span>
          </Notice>
        </div>
      )}
      <div ref={wholeAt} className={`${whole ? "flex" : "hidden sm:flex"} min-w-0 flex-col gap-2`}>
        {shown.map((finding) => (
          <FindingNotice
            key={finding.id}
            finding={findingMark(finding)}
            link={link}
            here={finding.table === chosen}
            more={<FindingLinks finding={finding} link={link} />}
          />
        ))}
      </div>
      {sorted.length > FINDINGS_SHOWN ? (
        <button
          type="button"
          className={`${whole ? "" : "hidden sm:inline"} self-start text-body-sm text-action hover:underline`}
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all
            ? "Show fewer"
            : `and ${counted(sorted.length - FINDINGS_SHOWN, "more change")} that ${
                sorted.length - FINDINGS_SHOWN === 1 ? "breaks" : "break"
              } an extract`}
        </button>
      ) : null}
    </section>
  );
}

/** The extract a finding breaks and the models downstream it would break, each to open. */
function FindingLinks({ finding, link }: { finding: SourceFinding; link: string }) {
  return (
    <>
      <FindingLink to={objectHref(link, "model", finding.extract)}>
        Open {finding.extract}
      </FindingLink>
      {finding.breaks.map((one) => (
        <FindingLink key={one.model} to={objectHref(link, "model", one.model)}>
          Open {one.model}
        </FindingLink>
      ))}
    </>
  );
}

// ----- What it is -----

/**
 * What the source is, beside its name: its state and its last copy, always in sight, and what it
 * is, where it points and who reaches it on asking, so its rows keep their place at the top of
 * the page (P4-1: a workbench's first row within 160 px).
 */
export function SourceHeadline({
  state,
  lastCopy,
  open,
  onToggle,
}: {
  /** Its health as a pill, or that it is not set up here. */
  state: ReactNode;
  lastCopy: ReactNode;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <section
      aria-label="About this source"
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-body-sm"
    >
      {state}
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
        <span className="text-ink-subtle">Last copy</span>
        {lastCopy}
      </span>
      <button
        type="button"
        className="text-body-sm text-action hover:underline"
        aria-expanded={open}
        aria-controls="source-facts"
        onClick={onToggle}
      >
        {open ? "Less about it" : "More about it"}
      </button>
    </section>
  );
}

/** The rest of what the source is, opened from its headline. */
export function SourceFacts({
  connector,
  kept,
  pointsTo,
  reachedBy,
  state,
  open,
}: {
  /** "PostgreSQL", "MySQL", "SQL Server". */
  connector: string;
  /** Where its declaration is kept; null when no resource of the workspace declares it. */
  kept: OwnedIn | null;
  /** Its database, host, who it signs in as and its encryption; null when not set up here. */
  pointsTo: ReactNode;
  /** The instance, or the workers of a pool (decision 0024). */
  reachedBy: ReactNode;
  /** Its health in full: when it was tested, and why it failed or is not checked. */
  state: ReactNode;
  open: boolean;
}) {
  if (!open) return null;
  const fact = (label: string, value: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-meta text-ink-subtle">{label}</dt>
      <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
  return (
    <section
      id="source-facts"
      aria-label="What it is and where it points"
      className="min-w-0 shrink-0"
    >
      <dl className="m-0 grid min-w-0 grid-cols-1 gap-x-6 gap-y-2 text-body-sm sm:grid-cols-2 lg:grid-cols-4">
        {fact("State", state)}
        {fact(
          "What it is",
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{connector}</span>
            {kept ? <OwnershipTag place={kept} /> : null}
          </span>,
        )}
        {fact("Points to", pointsTo ?? <span className="text-ink-muted">Not set up here</span>)}
        {fact("Reached by", reachedBy)}
      </dl>
    </section>
  );
}

/** Where a source's declaration is kept, from `GET …/resources?kind=data_source`. */
export function useSourceKept(root: string, source: string): OwnedIn | null {
  const found = useLoad<{ items: { path: string; ownership: string }[] }>(
    `${root}/resources?kind=data_source`,
  );
  const one = found.data?.items?.find((item) => item.path === source);
  return one ? ownedIn(one.ownership) : null;
}

// ----- What reads it -----

/** An extract that copies one of the source's tables, with its last copy and what reads it. */
export interface SourceExtract {
  path: string;
  table: string;
  /** Only in a draft: not deployed, so never run. */
  draft: boolean;
  /** "On schedule every day at 06:00", "When its inputs change", "By hand". */
  starts: string[];
  /** What the runner says of it; undefined while it has not answered. */
  facts: ModelStatusAnswer | undefined;
  /** The models downstream of it, nearest first. */
  downstream: string[];
  finding: SourceFindingMark | undefined;
}

/**
 * The extracts that copy the source's tables (#527), drafts too, with their schedules, their last
 * runs and what reads their tables downstream, from the pipeline graph's data and the runner's.
 */
export function useSourceExtracts(root: string, source: string) {
  const graph = useLoad<ModelGraphAnswer>(`${root}/models/graph?drafts=true`);
  const resources = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  const [going, setGoing] = useState(false);
  // While one of them runs, asked again: its last copy is said when it ends.
  const status = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: going ? 5000 : undefined,
  });
  const items = useMemo((): SourceExtract[] => {
    // An answer with less in it (an older instance, a test) is read for what it has.
    const given = graph.data;
    if (!given?.models) return [];
    const answer: ModelGraphAnswer = {
      models: given.models.map((one) => ({ ...one, inputs: one.inputs ?? [] })),
      edges: given.edges ?? [],
      order: given.order ?? [],
    };
    const edges = buildPipeline({ deployed: answer }).edges;
    const models = new Set(answer.models.map((one) => one.path));
    return answer.models
      .filter((one) => one.source?.path === source)
      .map((one) => ({
        path: one.path,
        table: one.source?.table ?? "",
        draft: one.draft === true,
        starts: startsOf(
          resources.data?.items?.find((resource) => resource.path === one.path)?.body?.triggers ??
            [],
        ),
        facts: status.data?.models?.find((model) => model.path === one.path),
        downstream: [...within(edges, one.path, "down")].filter((id) => models.has(id)),
        finding: one.finding,
      }))
      .sort((a, b) => a.table.localeCompare(b.table) || a.path.localeCompare(b.path));
  }, [graph.data, resources.data, status.data, source]);
  const anyGoing = items.some((one) => one.facts?.current);
  useEffect(() => setGoing(anyGoing), [anyGoing]);
  return {
    items,
    loaded: Boolean(graph.data),
    error: graph.error,
    status,
  };
}

/** The extract whose copy of the source ended last, with that run. */
export function lastCopyOf(extracts: readonly SourceExtract[]) {
  let found: { extract: SourceExtract; last: NonNullable<ModelStatusAnswer["last"]> } | undefined;
  for (const extract of extracts) {
    const last = extract.facts?.last;
    if (!last?.finishedAt) continue;
    if (!found?.last.finishedAt || last.finishedAt > found.last.finishedAt) {
      found = { extract, last };
    }
  }
  return found;
}

/** The page of one model run: its pipeline run, open at it. */
const runHref = (link: string, last: { id: string; pipelineRunId: string | null }) =>
  last.pipelineRunId ? `${link}/pipeline-runs/${last.pipelineRunId}/models/${last.id}` : undefined;

/**
 * The source's last copy in one line, for the band at the top: when, by which extract, how it
 * ended, and the way to its run. What no extract or no run has done is said as such.
 */
export function LastCopy({
  link,
  source,
  extracts,
}: {
  link: string;
  source: string;
  extracts: ReturnType<typeof useSourceExtracts>;
}) {
  if (extracts.error) return <span className="text-ink-muted">Not known</span>;
  if (!extracts.loaded) return <span className="text-ink-muted">…</span>;
  if (extracts.items.length === 0) {
    return (
      <span className="text-ink-muted">
        No extract copies it.{" "}
        <Link
          to={`${link}/pipelines/new?language=extract&source=${encodeURIComponent(source)}`}
          className="text-action underline"
        >
          Make an extract
        </Link>
      </span>
    );
  }
  const now = extracts.items.find((one) => one.facts?.current);
  if (now?.facts?.current) {
    return (
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <StatePill state={modelRunState(now.facts.current.status)} />
        <span className="text-ink-muted">{now.path}</span>
      </span>
    );
  }
  const found = lastCopyOf(extracts.items);
  if (extracts.status.error) return <span className="text-ink-muted">Not known</span>;
  if (!found) return <span className="text-ink-muted">Never copied</span>;
  const href = runHref(link, found.last);
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
      <StatePill state={modelRunState(found.last.status)} />
      {href ? (
        <Link to={href} className="text-action">
          <Time value={found.last.finishedAt as string} mode="ago" />
        </Link>
      ) : (
        <Time value={found.last.finishedAt as string} mode="ago" />
      )}
      <span className="min-w-0 text-ink-muted [overflow-wrap:anywhere]">
        by {found.extract.path}
      </span>
    </span>
  );
}

/** How an extract's read was one moment, or not (decision 0023 §5), as its run recorded it. */
export function consistencyWords(snapshot: { isolation?: string } | null | undefined): string {
  switch (snapshot?.isolation) {
    case "read committed":
      return "Row by row (read committed): rows changed during the copy may be mixed";
    case "read committed snapshot":
      return "One moment (read committed snapshot)";
    case "snapshot":
      return "One moment (snapshot)";
    default:
      return "One moment (snapshot)";
  }
}

/**
 * The extract on its pipeline's page, focused on it and everything that reads it (#677). An
 * extract in no pipeline has no page: its editor opens.
 */
const graphAt = (link: string, path: string) =>
  folderOf(path)
    ? `${pipelineHref(link, folderOf(path), path)}&${new URLSearchParams({ focus: path, up: "1", down: "all" })}`
    : pipelineHref(link, "", path);

/**
 * The extracts that copy the source's tables: those of the open table first, then the others.
 * Each says its schedule, its last copy (when, rows read and written, the window, how the read was
 * one moment, why it failed) with its run to open, and how many models are downstream of it,
 * which opens its pipeline's page there (POLISH-006).
 */
export function SourceExtracts({
  link,
  source,
  table,
  extracts,
  note,
}: {
  link: string;
  source: string;
  table: string | undefined;
  extracts: ReturnType<typeof useSourceExtracts>;
  /** How the source is copied, when there is something to say (SQL Server, decision 0023 §5). */
  note?: string | undefined;
}) {
  // Said once, above the extracts it is about: a run that said the same does not repeat it.
  const told = note ? <Notice tone="attention">{note}</Notice> : null;
  if (extracts.error) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {told}
        <Notice tone={extracts.error.status === 403 ? "plain" : "danger"}>
          {extracts.error.status === 403
            ? "The extracts that copy it are not shown: reading the workspace's models is not allowed here."
            : `The extracts that copy it could not be read: ${extracts.error.message}`}
        </Notice>
      </div>
    );
  }
  if (!extracts.loaded) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {told}
        <Loading what="the extracts that copy it" />
      </div>
    );
  }
  const make = (
    <Link
      to={`${link}/pipelines/new?language=extract&source=${encodeURIComponent(source)}`}
      className="text-action underline"
    >
      Make an extract
    </Link>
  );
  if (extracts.items.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {told}
        <EmptyState title="No extract copies it">
          An extract copies one of its tables into the workspace, where models read it. {make}
        </EmptyState>
      </div>
    );
  }
  const these = extracts.items.filter((one) => one.table === table);
  const others = extracts.items.filter((one) => one.table !== table);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {told}
      {extracts.status.error ? (
        <RunsUnknown error={extracts.status.error} onRetry={extracts.status.reload} />
      ) : null}
      {table ? (
        <section aria-label={`Extracts of ${table}`} className="flex min-w-0 flex-col gap-2">
          <h2 className="m-0 text-label text-ink-subtle uppercase">
            Copying <span className="normal-case">{table}</span>
          </h2>
          {these.length === 0 ? (
            <p className="m-0 text-body-sm text-ink-muted">No extract copies this table. {make}</p>
          ) : (
            <ExtractList link={link} items={these} known={!extracts.status.error} said={note} />
          )}
        </section>
      ) : null}
      {others.length > 0 ? (
        <section
          aria-label={table ? "Extracts of its other tables" : "Extracts"}
          className="flex min-w-0 flex-col gap-2"
        >
          <h2 className="m-0 text-label text-ink-subtle uppercase">
            {table ? "Copying its other tables" : "Extracts"}
          </h2>
          <ExtractList link={link} items={others} known={!extracts.status.error} said={note} />
        </section>
      ) : null}
    </div>
  );
}

function ExtractList({
  link,
  items,
  known,
  said,
}: {
  link: string;
  items: readonly SourceExtract[];
  /** The source's note, already said above the list. */
  said?: string | undefined;
  /** Whether the runner answered: without it, no run is said. */
  known: boolean;
}) {
  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-md border border-line p-0">
      {items.map((one) => (
        <li
          key={one.path}
          data-extract={one.path}
          className="flex min-w-0 flex-col gap-2 px-3 py-2"
        >
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <Link
              to={objectHref(link, "model", one.path)}
              className="font-mono text-code text-action [overflow-wrap:anywhere]"
            >
              {one.path}
            </Link>
            <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">
              copies {one.table}
            </span>
            {one.draft ? <Tag tone="attention">Draft</Tag> : null}
            {one.finding ? <Tag tone="danger">A change breaks it</Tag> : null}
          </span>
          <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body-sm">
            <dt className="text-ink-subtle">Runs</dt>
            <dd className="m-0 min-w-0 text-ink-muted">{one.starts.join(", ")}</dd>
            <dt className="text-ink-subtle">Last copy</dt>
            <dd className="m-0 min-w-0">
              {one.draft ? (
                <span className="text-ink-muted">Not deployed yet, so never run</span>
              ) : known ? (
                <LastRun link={link} facts={one.facts} said={said} />
              ) : (
                <span className="text-ink-muted">Not known</span>
              )}
            </dd>
            <dt className="text-ink-subtle">Downstream</dt>
            <dd className="m-0 min-w-0">
              {one.downstream.length === 0 ? (
                <span className="text-ink-muted">No model reads its table yet</span>
              ) : (
                <Link to={graphAt(link, one.path)} className="text-action">
                  {counted(one.downstream.length, "model")} read it
                </Link>
              )}
            </dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

/** An extract's run going, or its last that ended: when, rows, window, consistency, failure. */
function LastRun({
  link,
  facts,
  said,
}: {
  link: string;
  facts: ModelStatusAnswer | undefined;
  said?: string | undefined;
}) {
  if (facts?.current) {
    return (
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <StatePill state={modelRunState(facts.current.status)} />
        {facts.current.pipelineRunId ? (
          <Link to={`${link}/pipeline-runs/${facts.current.pipelineRunId}`} className="text-action">
            Open the run
          </Link>
        ) : null}
      </span>
    );
  }
  const last = facts?.last;
  if (!last) return <span className="text-ink-muted">Never run</span>;
  const href = runHref(link, last);
  const read = last.snapshot?.rows;
  return (
    <span className="flex min-w-0 flex-col gap-0.5" data-last-copy={last.status}>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
        <StatePill state={modelRunState(last.status)} />
        {last.finishedAt ? <Time value={last.finishedAt} mode="ago" /> : null}
        {href ? (
          <Link to={href} className="text-action">
            Open the run
          </Link>
        ) : null}
      </span>
      {last.status === "succeeded" || last.rows ? (
        <span className="text-ink-muted">
          {typeof read === "number" ? `${counted(read, "row")} read, ` : ""}
          {rowsWritten(last.rows).replace(/^./, (first) =>
            typeof read === "number" ? first.toLowerCase() : first,
          )}
        </span>
      ) : null}
      {last.window ? (
        <span className="text-ink-muted">
          <WindowRead window={last.window} full={false} />
        </span>
      ) : null}
      {last.snapshot && last.snapshot.at !== null ? (
        <span className="text-ink-muted">{consistencyWords(last.snapshot)}</span>
      ) : null}
      {last.snapshot?.note && last.snapshot.note.trim() !== said?.trim() ? (
        <span className="text-ink-muted [overflow-wrap:anywhere]">{last.snapshot.note}</span>
      ) : null}
      {last.error ? (
        <span className="text-danger [overflow-wrap:anywhere]">{last.error.message}</span>
      ) : null}
    </span>
  );
}

// ----- Its schema as last seen -----

/** What asked a worker to read a table, in a sentence. */
const ASKED: Record<SchemaVersion["asked"], string> = {
  deploy: "a deploy",
  run: "an extract's run",
  schedule: "the schedule",
  person: "a person",
};

/** A schema read longer ago than this is said to be old, with its age. */
const OLD_HOURS = 24;

/**
 * One table's schema as a worker last read it (decision 0026): its columns, with the type each
 * has in the source and the column type it becomes; when it was last read and what asked; a way
 * to read it again; and its history, each change with its date, newest first. A change that
 * breaks an extract is said in the shared finding's words above it.
 */
export function SourceSchema({
  root,
  source,
  table,
  schema,
  reads,
}: {
  root: string;
  source: string;
  table: string;
  schema: ReturnType<typeof useSourceSchema>;
  reads: ReturnType<typeof useSourceReads>;
}) {
  if (schema.error) {
    return (
      <Notice tone="danger" action={<Button onClick={schema.reload}>Try again</Button>}>
        Its schema as last seen could not be read: {schema.error.message}
      </Notice>
    );
  }
  if (!schema.data) return <Loading what="its schema as last seen" />;
  const read = (schema.data.tables ?? []).find((one) => one.name === table);
  const findings = (schema.data.findings ?? []).filter((one) => one.table === table);
  const again = (
    <Button size="small" loading={reads.reading} onClick={() => void reads.readAgain(table)}>
      <RefreshCw aria-hidden="true" size={14} /> {read ? "Read again" : "Read it"}
      <span className="sr-only">: {table}</span>
    </Button>
  );
  if (!read) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <EmptyState title="Not read yet">
          No worker has read {table} for its schema. A table an extract copies is read at its deploy
          and every {counted(schema.data.readEveryHours, "hour")}; read it now to keep its history
          from here.
        </EmptyState>
        <div>{again}</div>
        {reads.askFailed ? <Notice tone="danger">{reads.askFailed}</Notice> : null}
      </div>
    );
  }
  const hours = (Date.now() - new Date(read.readAt).getTime()) / 3_600_000;
  const old = hours > Math.max(OLD_HOURS, schema.data.readEveryHours);
  // What the newest version said of each column: its last change, beside it.
  const latest = new Map<string, SchemaChangeSaid>();
  for (const change of read.versions[0]?.changes ?? []) {
    if (change.column && change.change !== "first read") latest.set(change.column, change);
  }
  const breaking = new Set(
    findings.flatMap((one) =>
      one.changes.filter((change) => change.weight === "breaks").map((change) => change.column),
    ),
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-body-sm text-ink-muted" data-schema-read={old ? "old" : "recent"}>
          {read.gone ? (
            <>
              Not found when it was last read, <Time value={read.readAt} mode="ago" />.
            </>
          ) : (
            <>
              As a worker read it <Time value={read.readAt} mode="ago" />
              {read.versions[0] ? `, asked by ${ASKED[read.versions[0].asked]}` : ""}.
              {old ? " It may have changed since: read it again to know." : ""}
            </>
          )}
          {read.here ? "" : " Read for another workspace of the tenant: not yet for this one."}
        </p>
        {again}
      </div>
      {reads.askFailed ? <Notice tone="danger">{reads.askFailed}</Notice> : null}
      {read.gone ? null : (
        <section aria-label={`Columns of ${table}`} className="flex min-w-0 flex-col gap-2">
          <h2 className="m-0 text-label text-ink-subtle uppercase">
            {counted(read.columns.length, "column")}
          </h2>
          <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-md border border-line p-0">
            {read.columns.map((column) => {
              const change = latest.get(column.name);
              return (
                <li
                  key={column.name}
                  data-column={column.name}
                  className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2"
                >
                  <span className="min-w-0 font-mono text-code [overflow-wrap:anywhere]">
                    {column.name}
                    {column.name === read.key ? (
                      <span className="ml-2 font-sans text-meta text-ink-muted">key</span>
                    ) : null}
                  </span>
                  <span className="min-w-0 text-meta text-ink-muted [overflow-wrap:anywhere]">
                    <Code>{column.sourceType}</Code>
                    {column.type
                      ? ` becomes ${column.type}`
                      : ", left out: no column type takes it"}
                    {column.nullable ? ", may be empty" : ""}
                  </span>
                  {change ? (
                    <span
                      className={`basis-full text-meta ${breaking.has(column.name) ? "text-danger" : "text-ink-muted"}`}
                    >
                      <CodeWords>{change.said}</CodeWords>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <SchemaHistory root={root} source={source} table={read} />
    </div>
  );
}

/** A table's versions, newest first, each change with its date, older ones on asking. */
function SchemaHistory({
  root,
  source,
  table,
}: {
  root: string;
  source: string;
  table: SchemaTable;
}) {
  const [older, setOlder] = useState<{ versions: SchemaVersion[]; more: boolean }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  // A table read again starts its history again from what the server says.
  const first = table.versions[0]?.id;
  const was = useRef(first);
  useEffect(() => {
    if (was.current !== first) setOlder(undefined);
    was.current = first;
  }, [first]);
  const versions = [...table.versions, ...(older?.versions ?? [])];
  const more = older ? older.more : table.moreVersions;
  const showOlder = async () => {
    const before = versions.at(-1)?.id;
    if (!before) return;
    setBusy(true);
    setFailed(undefined);
    try {
      const answer = await api.get<SourceSchemaAnswer>(
        `${root}/data-source-schemas/${source}?${new URLSearchParams({ table: table.name, before, limit: "20" })}`,
      );
      const next = answer.tables[0];
      setOlder({
        versions: [...(older?.versions ?? []), ...(next?.versions ?? [])],
        more: next?.moreVersions ?? false,
      });
    } catch (error) {
      setFailed(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label={`History of ${table.name}`} className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 text-label text-ink-subtle uppercase">History</h2>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {versions.map((version) => (
          <li key={version.id} data-version={version.id} className="flex min-w-0 flex-col gap-0.5">
            <span className="text-body-sm">
              <Time value={version.firstSeenAt} mode="stamp" />
              <span className="text-ink-muted">, found by {ASKED[version.asked]}</span>
            </span>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-body-sm">
              {version.changes.length === 0 ? (
                <li className="text-ink-muted">No change from the version before.</li>
              ) : (
                version.changes.map((change) => (
                  <li
                    key={`${change.change}-${change.column ?? ""}`}
                    data-weight={change.weight}
                    className={`[overflow-wrap:anywhere] ${change.weight === "breaks" ? "text-danger" : "text-ink-muted"}`}
                  >
                    <CodeWords>{change.said}</CodeWords>
                  </li>
                ))
              )}
            </ul>
          </li>
        ))}
      </ol>
      {more ? (
        <Button size="small" loading={busy} onClick={() => void showOlder()}>
          Show older changes
        </Button>
      ) : null}
      {failed ? <Notice tone="danger">{failed}</Notice> : null}
      {!more && versions.length > 0 ? (
        <p className="m-0 text-meta text-ink-muted">
          {count(versions.length) === "1" ? "One version" : `${count(versions.length)} versions`},
          since it was first read.
        </p>
      ) : null}
    </section>
  );
}
