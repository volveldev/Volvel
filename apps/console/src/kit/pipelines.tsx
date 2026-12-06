/**
 * The pieces every pipelines screen shares (#402), so that the model editor (#403), the graph
 * (#404), Build › Pipelines (#405), run pages (#406), the deploy review (#407) and a derived
 * table's page (#408) say the same things in the same words (POLISH-002, POLISH-013):
 *
 * - a model's status, with what readers of its derived table see now;
 * - the Derived tag, and what a derived table says where its rows would be changed;
 * - the write-mode sentence;
 * - the impact preview, before a save, a run, a run with what reads it, a deploy or a rename.
 *
 * The draft mark and the ownership tag are in `status.tsx`, beside the other states and tags.
 *
 * Props are plain data, not the server's types: the model resource (#398), the runner (#401)
 * and the routes that serve them map their answers onto these shapes.
 */
import { Button, Notice } from "@volvel/ui";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import type { ApiError } from "../api.ts";
import { Link } from "../router.tsx";
import { PermissionTo } from "./Can.tsx";
import { count, counted, listOf, roughlyCounted } from "./format.ts";
import { Loading } from "./LoadState.tsx";
import { objectHref } from "./objects.tsx";
import { Code, type State, StatePill, Tag } from "./status.tsx";

// ----- Status -----

/** A model's status, as its node, its row and its derived table show it. */
export type ModelStatus =
  | "fresh"
  | "stale"
  | "queued"
  | "running"
  | "failed"
  | "tests_failing"
  | "blocked"
  | "never_built"
  | "paused";

/** Every model status, in the order a legend or a filter lists them. */
export const MODEL_STATUSES: readonly ModelStatus[] = [
  "fresh",
  "stale",
  "queued",
  "running",
  "failed",
  "tests_failing",
  "blocked",
  "never_built",
  "paused",
];

/**
 * A model run's status as the runner records it (decision 0014, section 1). The words people
 * see for each are `modelRunState`'s.
 */
export type ModelRunStatus =
  | "waiting"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "tests_failed"
  | "blocked"
  | "skipped"
  | "cancelled";

/**
 * The state a model run is shown in. A run waiting for the models it reads is Queued, as a run
 * waiting for a worker is; the record's own word is kept for anything this console does not know.
 */
export function modelRunState(status: string): State | (string & {}) {
  switch (status) {
    case "waiting":
      return "queued";
    case "tests_failed":
      return "tests_failing";
    case "cancelled":
      return "canceled";
    default:
      return status;
  }
}

/** What a model's status is worked out from. Each part comes from the server. */
export interface ModelFacts {
  /** The model's run that has not ended, if one has been started. */
  current?: { status: string } | null | undefined;
  /** The last run that ended, or null when it has never run. */
  last?: { status: string } | null | undefined;
  /** Whether an input changed after the last successful run read it (decision 0014, section 5). */
  inputsChanged?: boolean | undefined;
  /** Whether its schedule and "inputs changed" are paused. */
  paused?: boolean | undefined;
}

/**
 * A model's status from its runs, one rule for every screen: what is happening now first, then
 * what went wrong last, then a pause, then whether its inputs moved on.
 */
export function modelStatusOf(facts: ModelFacts): ModelStatus {
  const now = facts.current?.status;
  if (now === "running") return "running";
  if (now === "waiting" || now === "queued") return "queued";
  const last = facts.last?.status;
  if (last === "failed") return "failed";
  if (last === "tests_failed") return "tests_failing";
  if (last === "blocked") return "blocked";
  if (!facts.last) return facts.paused ? "paused" : "never_built";
  if (facts.paused) return "paused";
  return facts.inputsChanged ? "stale" : "fresh";
}

/**
 * Which status a pipeline (a folder of models) shows when its models differ: what needs a person
 * first, then what is behind, then what is happening now. First is worst. The list (#405) and
 * a folder collapsed on the graph (#404) both take it.
 */
const PIPELINE_ORDER: readonly ModelStatus[] = [
  "failed",
  "tests_failing",
  "blocked",
  "stale",
  "running",
  "queued",
  "paused",
  "never_built",
  "fresh",
];

/**
 * A pipeline's status from its models' (#405; a folder collapsed into one node on the graph, #404,
 * takes the same): the worst of them, and how many models have it. `undefined` with no models.
 */
export function pipelineStatusOf(
  statuses: readonly ModelStatus[],
): { status: ModelStatus; count: number } | undefined {
  const status = PIPELINE_ORDER.find((one) => statuses.includes(one));
  return status === undefined
    ? undefined
    : { status, count: statuses.filter((one) => one === status).length };
}

/**
 * What the people who read a model's derived table see now, for each status. `built` is false
 * when no run of it has ever kept its rows: the table is then empty, whatever the status.
 */
export function modelStatusSentence(status: ModelStatus, built = true): string {
  const rows = built ? "Readers see the rows of its last good run" : "Readers see an empty table";
  switch (status) {
    case "fresh":
      return "Up to date with its inputs. Readers see rows built from the newest ones.";
    case "stale":
      return `An input changed after its last run. ${rows} until it runs again.`;
    case "queued":
      return `Waiting for its turn, or for the models it reads. ${rows} until it ends.`;
    case "running":
      return `Running now. ${rows} until it ends, then the new ones all at once.`;
    case "failed":
      return `Its last run failed and changed nothing. ${rows}.`;
    case "tests_failing":
      return `Its last run's tests failed, so its rows were not kept. ${rows}.`;
    case "blocked":
      return `A model it reads failed, so it did not run. ${rows}.`;
    case "never_built":
      return "It has not run yet. Readers see an empty table.";
    case "paused":
      return `Its schedule is paused: it runs only when started by hand. ${rows}.`;
  }
}

/**
 * A model's status as a pill, with what readers see now after it when `explain` is set (a
 * header, a sheet), or as the pill alone in a cell or on a card.
 */
export function ModelStatusPill({
  status,
  built = true,
  explain = false,
}: {
  status: ModelStatus;
  built?: boolean;
  explain?: boolean;
}) {
  return (
    <StatePill state={status} detail={explain ? modelStatusSentence(status, built) : undefined} />
  );
}

// ----- Derived tables -----

/** Anything that may be a derived table: a table of the list, of the catalog, of a picker. */
export interface MaybeDerived {
  /** The path of the model that builds it, when it is a derived table (decision 0013). */
  builtBy?: string | null | undefined;
}

export const isDerived = (table: MaybeDerived): boolean => Boolean(table.builtBy);

/**
 * The Derived tag beside a table's name. It is fixed when the table is made, so a tag, not a
 * state (`status.tsx`).
 */
export function DerivedTag() {
  return <Tag tone="neutral">Derived</Tag>;
}

/** What a derived table says where its rows would be changed: one sentence, as the server's refusal says it. */
export const derivedNote = (builtBy: string): string =>
  `Built by ${builtBy}. Change the model, not the rows.`;

/**
 * The same sentence with the model's path set as code, for a place that draws it. A long path
 * breaks where it must, never past the edge of a phone's window (#408).
 */
export function DerivedNote({ builtBy, link }: { builtBy: string; link?: string | undefined }) {
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      Built by{" "}
      {link ? (
        <Link to={objectHref(link, "model", builtBy)} className="font-mono text-code">
          {builtBy}
        </Link>
      ) : (
        <Code>{builtBy}</Code>
      )}
      . Change the model, not the rows.
    </span>
  );
}

/**
 * The tables a picker that writes may offer: a form, an action that makes or changes a record,
 * a page's record, a reference. Derived tables are left out (the owner's decision on #412).
 */
export const writableTables = <T extends MaybeDerived>(tables: readonly T[]): T[] =>
  tables.filter((table) => !isDerived(table));

/**
 * The line under a picker that writes, when derived tables were left out of it, or nothing.
 */
export function derivedLeftOut(tables: readonly MaybeDerived[]): string | undefined {
  const left = tables.filter(isDerived).length;
  if (left === 0) return undefined;
  return `${left === 1 ? "1 derived table is" : `${count(left)} derived tables are`} left out: a model builds ${left === 1 ? "its" : "their"} rows, and only the model changes them.`;
}

/** `derivedLeftOut` as a field's `hint`, spread into the field: `{...leftOutHint(tables)}`. */
export function leftOutHint(tables: readonly MaybeDerived[]): { hint?: string } {
  const said = derivedLeftOut(tables);
  return said ? { hint: said } : {};
}

// ----- Write modes -----

/** How a model writes its derived table (decision 0012), and `history` keeps each version (decision 0020). */
export type WriteMode = "replace" | "append" | "merge" | "history";

/** What the last run wrote, as the runner records it (decision 0012, "Counts"). */
export interface WriteCounts {
  inserted: number;
  updated?: number | undefined;
  deleted?: number | undefined;
  /** For a history: versions closed for a change, and for a key no longer given. */
  closed?: number | undefined;
  gone?: number | undefined;
}

/** The parts of the sentence: the mode, the merge key, and what the last run wrote. */
function writeModeParts(
  mode: WriteMode,
  key: readonly string[],
  last: WriteCounts | null | undefined,
  ran: boolean | undefined,
): { lead: string; keys: readonly string[]; after: string } {
  const lastRun = (said: string) => ` Last run: ${said}.`;
  // Only a model known not to have run says so. One that ran without a row count (a run that
  // failed), and one whose runs the caller does not know, say nothing of its runs (#494).
  const never = ran === false ? " Not run yet." : "";
  if (mode === "merge") {
    return {
      lead: key.length > 0 ? "Merges on" : "Merges on its key",
      keys: key,
      after: `.${last ? lastRun(`${count(last.inserted)} new, ${count(last.updated ?? 0)} changed`) : never}`,
    };
  }
  if (mode === "history") {
    const closed = (last?.closed ?? 0) + (last?.gone ?? 0);
    return {
      lead: key.length > 0 ? "Keeps each version by" : "Keeps each version by its key",
      keys: key,
      after: `.${last ? lastRun(`${count(last.inserted)} opened, ${count(closed)} closed`) : never}`,
    };
  }
  if (mode === "append") {
    return {
      lead: "Adds rows.",
      keys: [],
      after: last ? lastRun(`${count(last.inserted)} added`) : never,
    };
  }
  return {
    lead: "Replaces all rows.",
    keys: [],
    after: last ? lastRun(counted(last.inserted, "row")) : never,
  };
}

/**
 * What a history's run wrote (decision 0020 §8): "Opened 11,000 versions (1,000 new keys). Closed
 * 10,000 that changed and 1,000 no longer given. 989,000 unchanged." Versions opened for a changed
 * key are as many as it closed for a change; the rest are new keys. With `given`, the keys it read
 * and left as they were are counted too. One place for the run page and the table's page.
 */
export function historyWritten(rows: {
  given?: number | undefined;
  inserted: number;
  updated?: number | undefined;
  closed?: number | undefined;
  gone?: number | undefined;
}): string {
  const closed = rows.closed ?? 0;
  const gone = rows.gone ?? 0;
  const updated = rows.updated ?? 0;
  const fresh = Math.max(rows.inserted - closed, 0);
  const versions = (n: number) => (n === 1 ? "1 version" : `${count(n)} versions`);
  const parts: string[] = [];
  if (rows.inserted > 0) {
    parts.push(
      `Opened ${versions(rows.inserted)}${fresh > 0 ? ` (${fresh === 1 ? "1 new key" : `${count(fresh)} new keys`})` : ""}.`,
    );
  }
  if (closed + gone > 0) {
    const why = listOf(
      [
        closed > 0 ? `${count(closed)} that changed` : "",
        gone > 0 ? `${count(gone)} no longer given` : "",
      ].filter(Boolean),
    );
    parts.push(`Closed ${why}.`);
  }
  if (updated > 0) parts.push(`Changed ${count(updated)} in place.`);
  if (rows.given !== undefined) {
    const unchanged = Math.max(rows.given - rows.inserted - updated, 0);
    if (unchanged > 0 || parts.length === 0) parts.push(`${count(unchanged)} unchanged.`);
  }
  return parts.length === 0 ? "No version changed." : parts.join(" ");
}

/**
 * "Replaces all rows. Last run: 1,204 rows.", "Merges on day. Last run: 32 new, 118 changed.",
 * "Adds rows. Last run: 40 added.": how a model writes, and what its last run wrote, as text.
 */
export function writeModeSentence(
  mode: WriteMode,
  options: { key?: readonly string[]; last?: WriteCounts | null; ran?: boolean } = {},
): string {
  const parts = writeModeParts(mode, options.key ?? [], options.last, options.ran);
  return `${parts.lead}${parts.keys.length > 0 ? ` ${listOf([...parts.keys])}` : ""}${parts.after}`;
}

/** The same sentence, with the merge key's columns set as code. */
export function WriteModeSentence({
  mode,
  keys = [],
  last,
  ran,
}: {
  mode: WriteMode;
  keys?: readonly string[];
  last?: WriteCounts | null | undefined;
  /**
   * Whether it has run, whatever the last run wrote. Only `false` says "Not run yet": left out,
   * nothing is said of its runs unless `last` is given.
   */
  ran?: boolean | undefined;
}) {
  const parts = writeModeParts(mode, keys, last, ran);
  return (
    <span data-write-mode={mode}>
      {parts.lead}
      {parts.keys.map((one, index) => (
        <span key={one}>
          {index === 0 ? " " : index === parts.keys.length - 1 ? " and " : ", "}
          <Code>{one}</Code>
        </span>
      ))}
      {parts.after}
    </span>
  );
}

// ----- When the runner's answer is missing -----

/**
 * Said where the models' statuses would be when `GET …/models/status` did not answer: without
 * the permission to read model runs, or because the request failed. A status worked out from no
 * runs would say Never built, which is untrue (#494). The pipeline graph and Build › Pipelines
 * both say it.
 */
export function RunsUnknown({ error, onRetry }: { error: Error; onRetry: () => void }) {
  if ((error as Partial<ApiError>).status === 403) {
    return (
      <Notice tone="plain">
        Each model's status and last run are not shown: they take{" "}
        <PermissionTo permission="model_run:read" /> in this workspace. Ask whoever manages roles in
        this tenant.
      </Notice>
    );
  }
  return (
    <Notice
      tone="danger"
      action={
        <Button size="small" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      The runs of these models could not be read, so their statuses are not known. Try again.
    </Notice>
  );
}

// ----- Impact -----

/** What is about to happen, and so what the preview's first sentence says. */
export type ImpactAction = "save" | "write" | "run" | "run_downstream" | "deploy" | "rename";

/** Something that reads a table that changes: a model, an app, a dashboard, a query, a script. */
export interface ImpactReader {
  kind: string;
  path: string;
  /** How it reads it, as `references` says it ("reads it in its SELECT"). */
  how?: string | undefined;
  /** In a draft, not deployed yet. */
  draft?: boolean | undefined;
}

/** One table the action changes. */
export interface ImpactTable extends MaybeDerived {
  path: string;
  /** About how many rows it holds now, when known. */
  rows?: number | null | undefined;
  /** Whether it is written again from nothing: a replace model. A changed merge key keeps the rows. */
  fromScratch?: boolean | undefined;
  /** Why it is rebuilt from scratch ("A replace model writes every row again at its next run."). */
  why?: string | undefined;
  /** More about what happens to it, under its name: the deploy review's lines for its model. */
  about?: ReactNode;
  /** What reads it, models first. Empty when nothing does. */
  readers: readonly ImpactReader[];
}

const LEAD: Record<ImpactAction, string> = {
  save: "Once deployed, this draft changes",
  // A deployed model with no draft: what each of its runs writes.
  write: "Each run of this model writes",
  run: "This run changes",
  run_downstream: "This run and the models after it change",
  deploy: "This deploy changes",
  rename: "This rename moves",
};

/** The kinds a reader can be, plural, in the order they are counted. */
const READER_KINDS: [kind: string, one: string, many: string][] = [
  ["model", "model", "models"],
  ["app", "app", "apps"],
  ["interface", "app", "apps"],
  ["dashboard", "dashboard", "dashboards"],
  ["query", "query", "queries"],
  ["script", "script", "scripts"],
  ["flow", "flow", "flows"],
];

/** "2 models, 1 app and 3 dashboards": what reads, counted by kind, each named once. */
export function readersCounted(readers: readonly ImpactReader[]): string {
  const unique = [...new Map(readers.map((one) => [`${one.kind}:${one.path}`, one])).values()];
  const by = new Map<string, { one: string; many: string; n: number }>();
  for (const reader of unique) {
    const known = READER_KINDS.find(([kind]) => kind === reader.kind);
    const [one, many] = known
      ? [known[1], known[2]]
      : [reader.kind.replaceAll("_", " "), `${reader.kind.replaceAll("_", " ")}s`];
    const at = by.get(one) ?? { one, many, n: 0 };
    at.n += 1;
    by.set(one, at);
  }
  // Models first, then apps, dashboards, queries: the order of READER_KINDS, the rest after.
  const rank = (one: string) => {
    const at = READER_KINDS.findIndex(([, word]) => word === one);
    return at === -1 ? READER_KINDS.length : at;
  };
  return listOf(
    [...by.values()]
      .sort((a, b) => rank(a.one) - rank(b.one))
      .map((one) => counted(one.n, one.one, one.many)),
  );
}

/**
 * The first sentence of an impact: how many tables change and how large they are, how many are
 * rebuilt from scratch, and what reads them.
 */
export function impactSummary(action: ImpactAction, tables: readonly ImpactTable[]): string {
  if (tables.length === 0) return "No table changes.";
  const known = tables.filter((one) => typeof one.rows === "number");
  const rows = known.reduce((sum, one) => sum + (one.rows ?? 0), 0);
  const size =
    known.length === 0
      ? ""
      : `, ${known.length < tables.length ? "at least " : ""}${roughlyCounted(rows, "row")}`;
  const scratch = tables.filter((one) => one.fromScratch).length;
  const readers = tables.flatMap((one) => one.readers);
  return [
    `${LEAD[action]} ${counted(tables.length, "table")}${size}.`,
    scratch === 0
      ? null
      : scratch === tables.length
        ? tables.length === 1
          ? "It is rebuilt from scratch."
          : "Each is rebuilt from scratch."
        : `${count(scratch)} of them ${scratch === 1 ? "is" : "are"} rebuilt from scratch.`,
    readers.length === 0
      ? tables.length === 1
        ? "Nothing reads it."
        : "Nothing reads them."
      : `Read by ${readersCounted(readers)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The impact preview: before a save, a run, a run with what reads it, a deploy or a rename,
 * the tables that will change, about how many rows each holds, which are rebuilt from scratch,
 * and what reads each one (models, apps, dashboards, queries). The same set the graph lights
 * up (#404).
 *
 * `tables` is undefined while it is worked out, and `error` says when it could not be.
 */
export function ImpactPreview({
  action,
  tables,
  error,
  onRetry,
  link,
}: {
  action: ImpactAction;
  tables: readonly ImpactTable[] | undefined;
  error?: string | undefined;
  onRetry?: (() => void) | undefined;
  /** The workspace's console address: readers and tables become links to their pages. */
  link?: string | undefined;
}) {
  if (error) {
    return (
      <Notice
        tone="danger"
        action={
          onRetry ? (
            <Button size="small" onClick={onRetry}>
              Try again
            </Button>
          ) : undefined
        }
      >
        What this changes could not be worked out: {error}
      </Notice>
    );
  }
  if (!tables) return <Loading what="what this changes" lines={2} />;
  return (
    <section data-impact="" aria-label="What this changes" className="flex min-w-0 flex-col gap-3">
      <p className="m-0">{impactSummary(action, tables)}</p>
      {tables.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {tables.map((table) => (
            <ImpactRow key={table.path} table={table} link={link} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ImpactRow({ table, link }: { table: ImpactTable; link?: string | undefined }) {
  // A reader that reads it twice in the same way is named once.
  const readers = [
    ...new Map(
      table.readers.map((one) => [`${one.kind}:${one.path}:${one.how ?? ""}`, one]),
    ).values(),
  ];
  const name: ReactNode = link ? (
    <Link
      to={objectHref(link, "table", table.path)}
      className="font-mono text-code [overflow-wrap:anywhere]"
    >
      {table.path}
    </Link>
  ) : (
    <Code wrap>{table.path}</Code>
  );
  return (
    <li className="flex min-w-0 flex-col gap-1 border-line border-t pt-3 first:border-t-0 first:pt-0">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0">{name}</span>
        {isDerived(table) ? <DerivedTag /> : null}
        {typeof table.rows === "number" ? (
          <span className="text-meta text-ink-muted">{roughlyCounted(table.rows, "row")}</span>
        ) : null}
      </span>
      {table.fromScratch ? (
        <span className="inline-flex items-start gap-1.5 text-body-sm text-attention">
          <RotateCcw aria-hidden="true" size={14} className="mt-[3px] shrink-0" />
          <span>Rebuilt from scratch.{table.why ? ` ${table.why}` : ""}</span>
        </span>
      ) : null}
      {table.about ? <div className="min-w-0 text-body-sm">{table.about}</div> : null}
      {readers.length === 0 ? (
        <span className="text-body-sm text-ink-subtle">Nothing reads it.</span>
      ) : (
        <ul
          aria-label={`What reads ${table.path}`}
          className="m-0 flex list-none flex-col gap-1 p-0 text-body-sm"
        >
          {readers.map((reader) => (
            <li
              key={`${reader.kind}:${reader.path}:${reader.how ?? ""}`}
              className="flex min-w-0 flex-wrap items-baseline gap-x-2"
            >
              <span className="w-20 shrink-0 text-meta text-ink-subtle">
                {readerKind(reader.kind)}
              </span>
              {link ? (
                <Link
                  to={objectHref(link, reader.kind, reader.path)}
                  className="min-w-0 font-mono text-code [overflow-wrap:anywhere]"
                >
                  {reader.path}
                </Link>
              ) : (
                <span className="min-w-0 font-mono text-code [overflow-wrap:anywhere]">
                  {reader.path}
                </span>
              )}
              {reader.how ? <span className="text-ink-muted">{reader.how}</span> : null}
              {reader.draft ? <span className="text-meta text-attention">in a draft</span> : null}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** A reader's kind, as one word: Model, App, Dashboard. */
function readerKind(kind: string): string {
  const one = READER_KINDS.find(([known]) => known === kind)?.[1] ?? kind.replaceAll("_", " ");
  return `${one[0]?.toUpperCase() ?? ""}${one.slice(1)}`;
}
