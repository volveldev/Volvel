/**
 * The extract model's own settings (#527, decision 0018): the data source and its table, the
 * columns it copies with their names and zones, and a preview of a few rows. The source's tables
 * and the preview's rows are read by the tenant's worker, never by the control plane: the list is
 * what a worker last read, with when, and a person can ask for it to be read again.
 */
import type { ChangeColumn, CopySuggestion, RowEstimate } from "@volvel/manifest";
import {
  Button,
  CheckboxField,
  EmptyState,
  type GridColumn,
  Notice,
  SelectField,
  TextField,
} from "@volvel/ui";
import { Play, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, useLoad } from "../api.ts";
import { failureText } from "../ask.tsx";
import { PermissionTo } from "../kit/Can.tsx";
import { CodeWords } from "../kit/CodeWords.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { count } from "../kit/format.ts";
import { Loading } from "../kit/LoadState.tsx";
import { SectionLabel } from "../kit/layout.tsx";
import { ReadTable } from "../kit/ReadTable.tsx";
import { ConnectSource, type SourceBinding } from "../kit/SourceForm.tsx";
import { SourceTableList } from "../kit/SourceTableList.tsx";
import { Code } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import {
  askingWords,
  NoWorkerNotice,
  poolWords,
  WorkerTriedNotice,
  workersHref,
} from "../kit/WorkerWait.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import { useTaskEnd } from "../tasks.ts";
import {
  type ModelExtract,
  type ModelIssue,
  PLATFORM_COLUMNS,
  platformRename,
  type SourceFindingMark,
} from "./model.ts";

/** A data source as `GET …/data-source-bindings` gives it: what the picker says of each. */
export interface SourceChoice
  extends Partial<Pick<SourceBinding, "connector" | "declaredConnector" | "readBy">> {
  path: string;
  description: string;
  defined: boolean;
  bound: boolean;
  health?: { ok: boolean; problem: string | null; checkedAt: string } | null;
}

/** A table of a source as a worker last read it: `GET …/data-source-reads/*`. */
export interface ReadTableOfSource {
  name: string;
  key: string | null;
  describedAt: string;
  columns: {
    name: string;
    sourceType: string;
    type: string | null;
    /** A time without a time zone, by any engine's name for one: its zone may be named. */
    zone: boolean;
    nullable: boolean;
  }[];
  /**
   * About how many rows it held at the worker's read (#672): null when not counted; absent from
   * a worker that does not say, and then no count is shown.
   */
  rows?: RowEstimate | null;
  /** The column that says when a row changed, or null. An older instance does not say. */
  changes?: ChangeColumn | null;
  /** How it is best copied, and why: `suggestCopy`'s answer, the same in the CLI. */
  suggestion?: CopySuggestion;
}

/** What a worker last read of a source's tables, and how its latest read went. */
export interface SourceReadAnswer {
  bound: boolean;
  pool: string | null;
  schema: string;
  describedAt: string | null;
  items: ReadTableOfSource[];
  gone: string[];
  reading: {
    taskId: string;
    status: "queued" | "running" | "succeeded" | "failed";
    error: string | null;
    noWorker: boolean;
  } | null;
  /** Workers of the source's pool are online and none reads its database (decision 0023 §9). */
  noReader?: string | null;
}

/** A description older than this is said to be old, with the way to read it again. */
const OLD_MS = 24 * 3_600_000;

/** The tenant's page of workers, from a workspace's link: the waiting piece's (#600). */
export { workersHref };

/**
 * A source whose database no online worker of its pool reads (decision 0023 §9): the words the
 * control plane says, the same on a model run and the Workers page, and where to look. The extract
 * editor and the source page show it (POLISH-002).
 */
export function NoSourceReader({ words, link }: { words: string; link: string }) {
  return (
    <Notice tone="attention">
      <span className="flex min-w-0 flex-col gap-1" data-source-no-reader>
        <span className="[overflow-wrap:anywhere]">{words}</span>
        <span>
          Its reads wait until one does. See the tenant's{" "}
          <Link to={workersHref(link)}>workers</Link>.
        </span>
      </span>
    </Notice>
  );
}

/**
 * The data sources of the workspace, and what a worker last read of the one chosen, with a way to
 * read its tables again and to follow that read until a worker answers or none does.
 */
export function useSourceReads(root: string, source: string | undefined) {
  const sources = useLoad<{ items: SourceChoice[] }>(`${root}/data-source-bindings`);
  const [asked, setAsked] = useState<{ source: string; taskId: string }>();
  const path = source ? `${root}/data-source-reads/${source}` : null;
  const pending = asked && asked.source === source ? asked.taskId : undefined;
  // Whether the last answer said a read goes: a whole schema is read in parts (#607).
  const [goes, setGoes] = useState(false);
  // While a read goes, the answer is asked again, so that one no worker took is given up on and said.
  const read = useLoad<SourceReadAnswer>(path, { every: pending || goes ? 3000 : undefined });
  const data = read.stale ? undefined : read.data;
  const going =
    data?.reading && (data.reading.status === "queued" || data.reading.status === "running")
      ? data.reading.taskId
      : undefined;
  useEffect(() => setGoes(going !== undefined), [going]);
  const following = pending ?? going;
  const reload = read.reload;
  const waiting = useTaskEnd(root, following, () => {
    setAsked(undefined);
    void reload();
  });
  const [askFailed, setAskFailed] = useState<string>();
  /** Asks a worker to read the source's tables again: all of them, or the one named. */
  const readAgain = useCallback(
    async (table?: string) => {
      if (!source) return;
      setAskFailed(undefined);
      try {
        const { taskId } = await api.post<{ taskId: string }>(
          `${root}/data-source-reads/${source}`,
          table ? { table } : {},
        );
        setAsked({ source, taskId });
      } catch (error) {
        setAskFailed(failureText(error));
      }
    },
    [root, source],
  );
  return {
    root,
    sources,
    read: { ...read, data },
    reading: following !== undefined,
    slow: waiting.slow,
    askFailed,
    readAgain,
  };
}

/**
 * A change in a data source that breaks this extract, or this model downstream of one (decision
 * 0026 §6), in the words the source page, the graph and the alert say it, with the way to the
 * source's table. Said the same in the extract's and the model's editors, the pipeline graph's
 * sheet and the source's own page (POLISH-013), which gives `here` on the table it is about, and
 * `more`: the extract and the models it breaks, to open. Every link it holds is a text link, in
 * one row that wraps (#651).
 */
export function FindingNotice({
  finding,
  link,
  here = false,
  more,
}: {
  finding: SourceFindingMark;
  link: string;
  /** Shown on the source's table itself: it does not offer to open what is open. */
  here?: boolean;
  /** More links, each a `FindingLink`: they join the row of the table's. */
  more?: ReactNode;
}) {
  const links = here ? (
    more
  ) : (
    <>
      <FindingLink
        to={`${link}/sources/${finding.source}?item=${encodeURIComponent(finding.table)}`}
      >
        Open {finding.source}.{finding.table}
      </FindingLink>
      {more}
    </>
  );
  return (
    <Notice tone="danger">
      <span className="flex min-w-0 flex-col gap-1">
        <span className="[overflow-wrap:anywhere]" data-finding={finding.is}>
          <CodeWords>{finding.text}</CodeWords>
        </span>
        {links ? (
          <span
            className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-body-sm"
            data-finding-links=""
          >
            {links}
          </span>
        ) : null}
      </span>
    </Notice>
  );
}

/** A link in a `FindingNotice`'s row: the console's text link, broken anywhere on a phone. */
export function FindingLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={`${TEXT_LINK} [overflow-wrap:anywhere]`}>
      {children}
    </Link>
  );
}

/**
 * An extract's data source that is not set up in the workspace (#574): the extract deploys to a
 * dev workspace, its runs fail, and what reads it is not run, until it is. Said the same in the
 * extract editor and the pipeline graph's sheet (POLISH-002).
 */
export function SourceNotSetUp({
  source,
  link,
  connect,
}: {
  source: string;
  link: string;
  /** Connects it in place, with the form Data sources uses (kit/SourceForm.tsx, POLISH-013). */
  connect?: ReactNode;
}) {
  return (
    <Notice tone="attention" {...(connect ? { action: connect } : {})}>
      {source} is not set up in this workspace, so a worker has nothing to read: the extract's runs
      fail, and the models that read it are not run.{" "}
      {connect ? (
        "Connect it here, then deploy again."
      ) : (
        <>
          Connect it on{" "}
          <Link to={`${link}/sources?setup=${encodeURIComponent(source)}`}>Data sources</Link>, then
          deploy again.
        </>
      )}
    </Notice>
  );
}

/** The problems the check found with one setting of the extract: `/body/extract/table`. */
const problemAt = (problems: readonly ModelIssue[], field: string) => {
  const found = problems.find((one) => one.field === field);
  return found ? (found.sentence ?? found.message) : undefined;
};

/**
 * The data source and its table: a source of the workspace, with whether it is set up and how it
 * was last found, then one of its tables as a worker last read them (POLISH-001, POLISH-009).
 */
export function ExtractSourceFields({
  link,
  reads,
  source,
  table,
  readOnly,
  problems = [],
  onSource,
  onTable,
}: {
  link: string;
  reads: ReturnType<typeof useSourceReads>;
  source: string;
  table: string;
  readOnly: boolean;
  problems?: readonly ModelIssue[];
  onSource: (source: string) => void;
  onTable: (table: ReadTableOfSource | undefined, name: string) => void;
}) {
  const { sources } = reads;
  const items = (sources.data?.items ?? []).filter((one) => one.defined || one.bound);
  const chosen = items.find((one) => one.path === source);
  const sourcePage = `${link}/sources`;
  if (sources.error) {
    return (
      <Notice tone={sources.error.status === 403 ? "plain" : "danger"}>
        {sources.error.status === 403 ? (
          <>
            Choosing a data source takes <PermissionTo permission="data_source:read" />. Ask whoever
            manages roles in this tenant.
          </>
        ) : (
          <>The data sources could not be read: {sources.error.message}</>
        )}
      </Notice>
    );
  }
  if (!sources.data) return <Loading what="the data sources" />;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {items.length === 0 ? (
        <Notice tone="attention">
          This workspace has no data source to copy from. Declare one and set up its connection
          under <Link to={sourcePage}>Data sources</Link>.
        </Notice>
      ) : (
        <SelectField
          name="source"
          label="Data source"
          value={source}
          disabled={readOnly}
          hint={chosen?.description || "A database outside Volvel, read by the tenant's worker."}
          {...(problemAt(problems, "/body/extract/source")
            ? { error: problemAt(problems, "/body/extract/source") }
            : {})}
          options={[
            ...(source ? [] : [{ value: "", label: "Choose a data source" }]),
            ...items.map((one) => ({
              value: one.path,
              label: one.bound
                ? one.health && !one.health.ok
                  ? `${one.path} (not reached when last checked)`
                  : one.path
                : `${one.path} (not set up here)`,
            })),
            ...(source && !chosen ? [{ value: source, label: `${source} (not found)` }] : []),
          ]}
          onChange={onSource}
        />
      )}
      {chosen && !chosen.bound ? (
        <SourceNotSetUp
          source={chosen.path}
          link={link}
          {...(readOnly
            ? {}
            : {
                connect: (
                  <ConnectSource
                    root={reads.root}
                    row={chosen}
                    onDone={() => void reads.sources.reload()}
                  />
                ),
              })}
        />
      ) : chosen?.health && !chosen.health.ok ? (
        <Notice tone="attention">
          {chosen.path} could not be reached when it was last checked,{" "}
          <Time value={chosen.health.checkedAt} mode="ago" />: {chosen.health.problem}{" "}
          <Link to={`${link}/sources/${chosen.path}`}>Open {chosen.path}</Link> to test or change
          it.
        </Notice>
      ) : null}
      {chosen?.bound ? (
        <SourceTablePicker
          link={link}
          reads={reads}
          source={chosen.path}
          table={table}
          readOnly={readOnly}
          error={problemAt(problems, "/body/extract/table")}
          said={chosen.health && !chosen.health.ok ? chosen.health.problem : undefined}
          onTable={onTable}
        />
      ) : null}
    </div>
  );
}

/** Asks a worker to read the source's tables again, busy while a read goes. */
export function ReadTablesButton({
  reads,
  read,
}: {
  reads: ReturnType<typeof useSourceReads>;
  /** Whether anything was read before: "Read the tables again", else "Read the tables". */
  read: boolean;
}) {
  return (
    <Button size="small" loading={reads.reading} onClick={() => void reads.readAgain()}>
      <RefreshCw aria-hidden="true" size={14} />{" "}
      {read ? "Read the tables again" : "Read the tables"}
    </Button>
  );
}

/**
 * How a worker's read of a source's tables goes: asked, waiting for a worker of its pool, failed
 * for want of one or in the source's words. The extract editor's table picker and the source page
 * of a source only workers reach show it (POLISH-002, POLISH-013).
 */
export function SourceReadState({
  link,
  reads,
  source,
  said,
  onSourcePage = false,
  offline = false,
}: {
  link: string;
  reads: ReturnType<typeof useSourceReads>;
  source: string;
  /** What the source's last check said is wrong, already shown: not said twice. */
  said?: string | null | undefined;
  /** On the source's own page: a failure does not offer to open it. */
  onSourcePage?: boolean;
  /**
   * The screen already says no worker of the pool is online: a read waiting for one is not said
   * to be asking one (#600).
   */
  offline?: boolean;
}) {
  const { read, reading, slow, askFailed } = reads;
  const data = read.data;
  const pool = data?.pool ?? null;
  const failure = data?.reading?.status === "failed" ? data.reading : undefined;
  // A read that failed for the reason the source's check gives is said once, by that notice.
  const failed =
    failure && !failure.noWorker && said && failure.error?.trim() === said.trim()
      ? undefined
      : failure;
  // What is still shown of the tables while no worker answers, with its age.
  const kept = data?.describedAt ? { what: "the tables", at: data.describedAt } : undefined;
  return (
    <>
      {data?.noReader ? <NoSourceReader words={data.noReader} link={link} /> : null}
      {reading && !offline ? (
        <p className="m-0 text-body-sm text-ink-muted" role="status">
          {slow
            ? `No worker has answered yet. The tables are read once a worker of ${poolWords(pool)} takes it.`
            : askingWords(pool, `to read the tables of ${source}`)}
        </p>
      ) : null}
      {askFailed ? <Notice tone="danger">{askFailed}</Notice> : null}
      {failed && !reading ? (
        <span className="contents" data-read-failure={failed.noWorker ? "no_worker" : "source"}>
          {failed.noWorker ? (
            <NoWorkerNotice
              pool={pool}
              link={link}
              words={failed.error}
              kept={kept}
              onRetry={() => void reads.readAgain()}
            />
          ) : (
            <WorkerTriedNotice
              pool={pool}
              words={failed.error ?? `The worker could not read "${source}".`}
              source={source}
              link={link}
              sourceLink={!onSourcePage}
              onRetry={() => void reads.readAgain()}
            />
          )}
        </span>
      ) : null}
    </>
  );
}

/** Whether the latest read of a source's tables failed, and was not said by its check already. */
const readFailed = (reads: ReturnType<typeof useSourceReads>) =>
  reads.read.data?.reading?.status === "failed";

/** One table of the source, from what a worker last read, with the read's time and its states. */
function SourceTablePicker({
  link,
  reads,
  source,
  table,
  readOnly,
  error,
  said,
  onTable,
}: {
  link: string;
  reads: ReturnType<typeof useSourceReads>;
  source: string;
  table: string;
  readOnly: boolean;
  error?: string | undefined;
  /** What the source's last check said is wrong, already shown above: not said twice. */
  said?: string | null | undefined;
  onTable: (table: ReadTableOfSource | undefined, name: string) => void;
}) {
  const { read, reading } = reads;
  const data = read.data;
  const failed = readFailed(reads);
  const old =
    data?.describedAt !== null &&
    data?.describedAt !== undefined &&
    Date.now() - new Date(data.describedAt).getTime() > OLD_MS;
  const again = (
    <ReadTablesButton reads={reads} read={Boolean(data?.items.length || data?.gone.length)} />
  );
  const gone = table !== "" && (data?.gone ?? []).includes(table);
  const known = data?.items.find((one) => one.name === table);
  return (
    <section aria-label="Its table" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <SectionLabel>Table</SectionLabel>
        {data ? again : null}
      </div>
      {read.error ? (
        <Notice
          tone="danger"
          action={<Button onClick={() => void read.reload()}>Try again</Button>}
        >
          What a worker read of {source} could not be shown: {read.error.message}
        </Notice>
      ) : !data ? (
        <Loading what={`the tables of ${source}`} />
      ) : null}
      <SourceReadState link={link} reads={reads} source={source} said={said} />
      {data && data.items.length === 0 && !reading ? (
        <EmptyState title={`No worker has read the tables of ${source} yet`}>
          A worker of {poolWords(data.pool)} reads them from the source, as an extract will.{" "}
          {failed ? null : "Read the tables to choose one."}
        </EmptyState>
      ) : null}
      {data && data.items.length > 0 ? (
        <>
          <p className={`m-0 text-body-sm ${old ? "text-attention" : "text-ink-muted"}`}>
            {data.describedAt ? (
              <>
                As a worker read them <Time value={data.describedAt} mode="ago" />
                {old ? ". They may have changed since: read them again to see." : "."}
              </>
            ) : null}
          </p>
          <SourceTableList
            label={`Tables of ${source}`}
            className="max-h-64"
            schema={data.schema}
            disabled={readOnly}
            tables={data.items.map((one) => ({
              name: one.name,
              columns: one.columns.length,
              rows: one.rows,
              key: one.key,
              changes: one.changes,
            }))}
            chosen={table || undefined}
            onChoose={(name) =>
              onTable(
                data.items.find((one) => one.name === name),
                name,
              )
            }
          />
        </>
      ) : null}
      {gone ? (
        <Notice tone="danger">
          The table <Code wrap>{table}</Code> is gone from {source}, as a worker last read it.
          Choose another, or read the tables again once it is back.
        </Notice>
      ) : data && table !== "" && !known && !reading && data.items.length > 0 ? (
        <Notice tone="attention">
          No worker has read the table <Code wrap>{table}</Code> of {source}. Read the tables again
          to see it.
        </Notice>
      ) : error ? (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The columns it copies (decision 0018 §6): every column a table can hold, or those chosen, each
 * with the type it becomes, a name of its own in the derived table, and, for a time without a time
 * zone, the zone it is read in. A column of a type no table can hold is left out, and says so.
 */
export function ExtractColumnFields({
  extract,
  table,
  readOnly,
  problems,
  lines,
  onChange,
}: {
  extract: ModelExtract;
  table: ReadTableOfSource;
  readOnly: boolean;
  problems: readonly ModelIssue[];
  /** What the deploy review will say of the types, from the check. */
  lines: readonly string[];
  onChange: (next: ModelExtract, label: string, key?: string) => void;
}) {
  const holdable = table.columns.filter((one) => one.type !== null).map((one) => one.name);
  const copied = new Set(extract.columns ?? holdable);
  const toggle = (name: string, on: boolean) => {
    const next = holdable.filter((one) => (one === name ? on : copied.has(one)));
    const all = next.length === holdable.length;
    const drop = (map: Record<string, string> | undefined) =>
      on || !map ? map : Object.fromEntries(Object.entries(map).filter(([from]) => from !== name));
    onChange(
      {
        ...extract,
        columns: all ? undefined : next,
        rename: drop(extract.rename),
        zones: drop(extract.zones),
      },
      on ? `copying ${name}` : `not copying ${name}`,
    );
  };
  const chosenCount = holdable.filter((one) => copied.has(one)).length;
  return (
    <section aria-label="Its columns from the source" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <SectionLabel>Columns</SectionLabel>
        <span className="text-meta text-ink-muted">
          {extract.columns ? `${count(chosenCount)} of ${count(holdable.length)}` : "All of them"}
        </span>
      </div>
      {problemAt(problems, "/body/extract/columns/0") || problemAt(problems, "/body/extract") ? (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {problemAt(problems, "/body/extract/columns/0") ?? problemAt(problems, "/body/extract")}
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {table.columns.map((column) => {
          const on = column.type !== null && copied.has(column.name);
          const renameError = problemAt(problems, `/body/extract/rename/${column.name}`);
          const zoneError = problemAt(problems, `/body/extract/zones/${column.name}`);
          const reserved = (PLATFORM_COLUMNS as readonly string[]).includes(column.name);
          return (
            <li
              key={column.name}
              data-column={column.name}
              className="flex min-w-0 flex-col gap-2 rounded-control border border-line px-3 py-2"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <CheckboxField
                    name={`copy-${column.name}`}
                    label={column.name}
                    checked={on}
                    disabled={readOnly || column.type === null}
                    onChange={(next) => toggle(column.name, next)}
                  />
                </span>
                <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                  {column.sourceType}
                  {column.type === null
                    ? ", which a table cannot hold: left out"
                    : column.type !== column.sourceType
                      ? ` → ${column.type}`
                      : ""}
                  {table.key === column.name ? " · its key" : ""}
                </span>
              </div>
              {on ? (
                <div className="flex min-w-0 flex-wrap gap-2">
                  <div className="min-w-0 flex-[1_1_10rem]">
                    <TextField
                      name={`rename-${column.name}`}
                      label={`Name of ${column.name} in the table`}
                      required={false}
                      maxLength={55}
                      disabled={readOnly}
                      placeholder={reserved ? platformRename(column.name, table.name) : column.name}
                      value={extract.rename?.[column.name] ?? ""}
                      {...(reserved && !extract.rename?.[column.name]
                        ? {
                            hint: `Every table has a ${column.name} of its own: give this one another name.`,
                          }
                        : {})}
                      {...(renameError ? { error: renameError } : {})}
                      onChange={(text) =>
                        onChange(
                          {
                            ...extract,
                            rename: { ...extract.rename, [column.name]: text },
                          },
                          `the name of ${column.name}`,
                          `rename-${column.name}`,
                        )
                      }
                    />
                  </div>
                  {column.zone ? (
                    <div className="min-w-0 flex-[1_1_10rem]">
                      <TextField
                        name={`zone-${column.name}`}
                        label={`Time zone of ${column.name}`}
                        required={false}
                        maxLength={64}
                        disabled={readOnly}
                        placeholder="UTC"
                        hint="Its times have no zone: they are read in this one. An IANA name, as Europe/Madrid."
                        value={extract.zones?.[column.name] ?? ""}
                        {...(zoneError ? { error: zoneError } : {})}
                        onChange={(text) =>
                          onChange(
                            {
                              ...extract,
                              zones: { ...extract.zones, [column.name]: text.trim() },
                            },
                            `the zone of ${column.name}`,
                            `zone-${column.name}`,
                          )
                        }
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="m-0 text-meta text-ink-muted">
        Volvel adds {PLATFORM_COLUMNS.join(", ")} to every row.
      </p>
      {lines.length > 0 ? (
        <section
          aria-label="What the deploy review says of its types"
          className="flex flex-col gap-1"
        >
          <h3 className="m-0 text-body-sm font-semibold">
            What the deploy review says of its types
          </h3>
          <ul className="m-0 flex list-disc flex-col gap-1 ps-5 text-body-sm text-ink-muted">
            {lines.map((line) => (
              <li key={line} className="[overflow-wrap:anywhere]">
                {line.replaceAll("`", "")}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}

/** What the preview route answers. */
interface ExtractPreviewAnswer {
  status: "queued" | "running" | "succeeded" | "failed";
  columns: { name: string; source: string; type: string }[];
  rows: (string | null)[][] | null;
  error: string | null;
  noWorker: boolean;
  readAt: string | null;
}

/** The preview's state, kept by the editor so that it stays when the view changes. */
export function useExtractPreview(root: string) {
  const [state, setState] = useState<{
    taskId?: string;
    /** The extract the preview is of: one changed since says so. */
    of?: string;
    started?: string;
    answer?: ExtractPreviewAnswer;
    refused?: string;
  }>({});
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const taskId = state.taskId;
  const waiting =
    taskId !== undefined && (!state.answer || ["queued", "running"].includes(state.answer.status));
  useEffect(() => {
    if (!taskId || !waiting) return;
    let current = true;
    const look = async () => {
      const answer = await api
        .get<ExtractPreviewAnswer>(`${root}/extract-previews/${taskId}`)
        .catch(() => undefined);
      if (!current || !answer) return;
      setState((now) => (now.taskId === taskId ? { ...now, answer } : now));
    };
    void look();
    const timer = setInterval(() => void look(), 1500);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [root, taskId, waiting]);
  const run = async (extract: ModelExtract) => {
    if (waiting) return;
    const of = JSON.stringify(extract);
    setState({ of, started: new Date().toISOString() });
    try {
      const { taskId: id } = await api.post<{ taskId: string }>(`${root}/extract-previews`, {
        extract,
      });
      if (live.current) setState((now) => (now.of === of ? { ...now, taskId: id } : now));
    } catch (error) {
      if (!live.current) return;
      setState({
        of,
        refused:
          error instanceof ApiError && error.status === 403 ? "forbidden" : failureText(error),
      });
    }
  };
  return {
    state,
    run,
    waiting: waiting || (state.started !== undefined && !state.taskId && !state.refused),
  };
}

/** A few rows of the source table, read by a worker as the extract will read them (POLISH-012). */
export function ExtractPreview({
  preview,
  extract,
  ready,
  pool,
  link,
}: {
  preview: ReturnType<typeof useExtractPreview>;
  extract: ModelExtract;
  /** Why it cannot be previewed yet, or nothing when it can. */
  ready: string | undefined;
  pool: string | null;
  link: string;
}) {
  const { state, waiting } = preview;
  const answer = state.answer;
  const changed = state.of !== undefined && state.of !== JSON.stringify(extract);
  const grid: GridColumn[] = (answer?.columns ?? []).map((column) => ({
    name: column.name,
    type: column.type === "number" || column.type === "integer" ? "number" : "text",
  }));
  const rows = (answer?.rows ?? []).map((row, at) => ({
    ...Object.fromEntries(
      (answer?.columns ?? []).map((column, index) => [column.name, row[index]]),
    ),
    __at: String(at),
  }));
  return (
    <section aria-label="Preview" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          loading={waiting}
          disabled={ready !== undefined}
          {...(ready ? { tooltip: ready } : {})}
          onClick={() => void preview.run(extract)}
        >
          <Play aria-hidden="true" size={16} /> Preview
        </Button>
        <p className="m-0 text-body-sm text-ink-muted" aria-live="polite">
          {waiting && state.started ? (
            answer?.status === "running" ? (
              <>
                A worker is reading the table, for <Elapsed from={state.started} />.
              </>
            ) : (
              <>
                {askingWords(pool)} <Elapsed from={state.started} />
              </>
            )
          ) : ready ? (
            ready
          ) : (
            "A worker reads the first 20 rows, as the extract reads them. Nothing is written."
          )}
        </p>
      </div>
      {changed && (answer || state.refused) ? (
        <p className="m-0 text-body-sm text-attention">
          The extract changed since this preview. Preview again to see what it copies now.
        </p>
      ) : null}
      {state.refused === "forbidden" ? (
        <Notice tone="plain">
          A preview reads the source's rows, which takes{" "}
          <PermissionTo permission="data_source:read" />. Ask whoever manages roles in this tenant.
        </Notice>
      ) : state.refused ? (
        <Notice tone="danger">{state.refused}</Notice>
      ) : null}
      {answer?.status === "failed" ? (
        // The same words as the source page's and the table list's (#600, POLISH-013).
        <span className="contents" data-preview-failure={answer.noWorker ? "no_worker" : "source"}>
          {answer.noWorker ? (
            <NoWorkerNotice
              pool={pool}
              link={link}
              words={answer.error}
              onRetry={() => void preview.run(extract)}
            />
          ) : (
            <WorkerTriedNotice
              pool={pool}
              words={answer.error ?? `The worker could not read "${extract.source}".`}
              source={extract.source}
              link={link}
              onRetry={() => void preview.run(extract)}
            />
          )}
        </span>
      ) : null}
      {answer?.status === "succeeded" && answer.rows ? (
        <>
          <p className="m-0 text-body-sm text-ink-muted">
            {answer.rows.length === 1 ? "1 row" : `${count(answer.rows.length)} rows`}
            {answer.readAt ? (
              <>
                , read <Time value={answer.readAt} mode="ago" />
              </>
            ) : null}
            . Values are the source's own text: the write turns them into each column's type.
          </p>
          {answer.rows.length === 0 ? (
            <p className="m-0 rounded-panel border border-line border-dashed px-4 py-3 text-ink-muted">
              The table has no rows. Its copy would be empty.
            </p>
          ) : (
            <ReadTable
              label="A sample of the rows it copies"
              columns={grid}
              rows={rows}
              rowKey={(row) => String(row.__at)}
            />
          )}
        </>
      ) : null}
    </section>
  );
}
