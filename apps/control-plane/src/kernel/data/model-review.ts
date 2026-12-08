import { CompiledQuery, sql } from "@volvel/db";
import {
  foundWhen,
  HISTORY_COLUMNS as HISTORY_NAMES,
  isCodeModel,
  isExtractModel,
  keepParts,
  MODEL_CODE_DEFAULTS,
  type ModelBody,
  type ModelWriteMode,
  modelBrokenWords,
  type TablePolicy,
} from "@volvel/manifest";
import { checkModels, extractShape } from "@volvel/sql";
import type { Trx } from "../audit.js";
import { firstKeptDay } from "../backfill.js";
import { workspaceReferences } from "../references.js";
import { loadCatalog, workspaceSchema } from "./apply.js";
import { numericColumns, rebuiltSelect } from "./derived.js";
import type { CatalogTable } from "./plan.js";
import { lastDescriptions, refKey, unansweredReads } from "./source-descriptions.js";
import { findingState, openFindings } from "./source-versions.js";

/**
 * The deploy review's part for models (#407): for each model a deploy changes, what changed in
 * it, what that does to its derived table (rebuilt, or carried on with the rows it holds), the
 * columns added, widened, changed or retired, and what reads the table. It warns when the table's
 * row rules are looser than an input's (the owner's access decision, 0.10): a model reads every
 * row of its inputs, and its table has row rules of its own. Where the rules differ and their
 * shapes do not say which is stricter, it notes it instead (#505).
 *
 * Worked out in the deploy's transaction once every table is in place, so a preview, which takes
 * the deploy back, says what the deploy would do. The console's release screen, its promotion and
 * the CLI's `deploy --preview` all show these words.
 */

type WriteMode = ModelWriteMode;

/** A model the deploy touches: from its manifest and what was deployed before. */
export interface ModelChange {
  path: string;
  /** The path it had, when the deploy renames it. */
  from?: string;
  change: "created" | "updated" | "renamed" | "deleted";
  /** What was deployed. None for a new model. */
  before?: ModelBody;
  /** What the deploy leaves. None for a removed model. */
  after?: ModelBody;
}

export interface ModelReader {
  kind: string;
  path: string;
  how: string;
}

export interface ModelReview {
  path: string;
  from?: string;
  /** `inputs`: the model did not change, but a table it reads did. */
  change: "created" | "updated" | "renamed" | "deleted" | "inputs";
  writeMode: WriteMode;
  mergeKey?: string[];
  /** What changed in the model, in words: "SQL", "write mode", "merge key". */
  changed: string[];
  /** How many rows its derived table holds now. Null when it has none yet. */
  rows: number | null;
  /** Whether its next run writes the table again from nothing: a replace model. */
  fromScratch: boolean;
  /** Why it is rebuilt, or that it carries on. */
  why: string;
  /** What the deploy does to the table's columns, one sentence each. */
  table: string[];
  /** What to check before deploying: rules looser than an input's, rows a new write mode drops. */
  warnings: string[];
  /**
   * What to check that the review cannot decide: row rules that differ from an input's in a way
   * their shapes do not settle. Softer than a warning.
   */
  notes: string[];
  /**
   * A full refresh is offered after the deploy: it reads only new rows, and the rows already there
   * were made by other SQL or read by another column (decision 0019 §5).
   */
  fullRefresh?: boolean;
  /** What reads its derived table once deployed: models, apps, dashboards, queries. */
  readers: ModelReader[];
}

/** A history's three columns (decision 0020 §2). */
const HISTORY_COLUMNS: ReadonlySet<string> = new Set(HISTORY_NAMES);

const modeOf = (body: ModelBody | undefined): WriteMode => body?.writeMode ?? "replace";
const keyOf = (body: ModelBody | undefined): string[] =>
  modeOf(body) === "merge" || modeOf(body) === "history" ? (body?.mergeKey ?? []) : [];
// The database keeps a body's keys in an order of its own: two are the same when their keys and
// values are, in whatever order they are written.
const ordered = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(ordered)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, one]) => [key, ordered(one)]),
        )
      : value;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(ordered(a ?? null)) === JSON.stringify(ordered(b ?? null));
const code = (name: string) => `\`${name}\``;
const codes = (names: readonly string[]) => listed(names.map(code));
const listed = (names: readonly string[]) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
const counted = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** A model's fields, each with how it is said when it changes. In the order a person reads them. */
const FIELDS: [field: keyof ModelBody, words: string][] = [
  ["language", "language"],
  ["sql", "SQL"],
  // A code model's (decision 0017). Its code itself is the bundle's, seen only when written in the console.
  ["source", "code"],
  ["output", "declared output"],
  ["reads", "tables it reads"],
  ["uses", "what its code uses"],
  ["worker", "worker pool"],
  ["timeoutSeconds", "time limit"],
  ["memoryMb", "memory"],
  ["retries", "retries"],
  // An extract's (decision 0018): the source table it copies, and how.
  ["extract", "source table"],
  ["writeMode", "write mode"],
  ["mergeKey", "merge key"],
  ["history", "how versions are kept"],
  ["incremental", "which rows it reads"],
  ["partition", "partitions"],
  ["keep", "partitions it keeps"],
  ["columns", "column notes"],
  ["rules", "row rules"],
  ["indexes", "indexes"],
  ["display", "display column"],
  ["triggers", "when it runs"],
  ["tests", "tests"],
  ["freshness", "freshness"],
  ["description", "description"],
];

/** What changed between two versions of a model, in words: "SQL", "write mode", "merge key". */
export function modelFieldsChanged(before: ModelBody, after: ModelBody): string[] {
  return FIELDS.filter(([field]) => {
    if (field === "writeMode") return modeOf(before) !== modeOf(after);
    if (field === "mergeKey") return !same(keyOf(before), keyOf(after));
    if (field === "sql") return (before.sql ?? "").trim() !== (after.sql ?? "").trim();
    if (field === "language") return (before.language ?? "sql") !== (after.language ?? "sql");
    return !same(before[field], after[field]);
  }).map(([, words]) => words);
}

/** What a write mode does at each run, as the review says it. */
const MODE_WORDS: Record<WriteMode, string> = {
  replace: "replaces all its rows at each run",
  append: "adds rows at each run",
  merge: "merges rows at each run",
  history: "keeps each version of its rows",
};
const MODE_WORDS_BEFORE: Record<WriteMode, string> = {
  replace: "replaced all its rows at each run",
  append: "added rows at each run",
  merge: "merged rows at each run",
  history: "kept each version of its rows",
};

/** Whether a body reads only new rows (decision 0019). */
const incrementalOf = (body: ModelBody | undefined) =>
  body?.incremental?.by ? body.incremental : undefined;

/**
 * What a model's write does at each run: a replace that reads only new rows replaces the rows of
 * its window, not all of them (decision 0019 §4).
 */
const modeWords = (body: ModelBody | undefined, past = false): string => {
  const mode = modeOf(body);
  if (mode === "replace" && incrementalOf(body)) {
    return past
      ? "replaced the rows of its window at each run"
      : "replaces the rows of its window at each run";
  }
  return (past ? MODE_WORDS_BEFORE : MODE_WORDS)[mode];
};

/** "1 day", "6 hours", "1,000": a lookback as the model says it, its default when it says none. */
export const lookbackWords = (lookback: string | number | undefined): string =>
  lookback === undefined
    ? "1 day"
    : typeof lookback === "number"
      ? lookback.toLocaleString("en-US")
      : lookback;

/** The full refresh a person is offered after the deploy, in the words the CLI and the console use. */
const fullRefreshOf = (path: string) =>
  `Run a full refresh after the deploy to read every row again: \`volvel run ${path} --full-refresh\`, or "Run a full refresh…" on the model in the pipeline graph.`;

/**
 * What the deploy review says of a change to how a model reads and keeps its rows (decisions
 * 0019 §5 and 0020 §10): incremental turned on or off, its column or lookback changed, its SQL
 * changed while it reads only new rows, a history's settings, and a code model's output. `rows`
 * is what its table holds. Said before the deploy, with what to do: `fullRefresh` when one is
 * offered.
 */
export function readLines(
  path: string,
  before: ModelBody,
  after: ModelBody,
  rows: number,
  sqlChanged: boolean,
): { table: string[]; warnings: string[]; fullRefresh: boolean } {
  // What its rows are made by: an extract's are copied from its source table (decision 0018).
  const made = isExtractModel(after)
    ? {
        changes: "what it copies changes",
        old: "copied by the old extract",
        next: "copied by the new one",
      }
    : { changes: "its SQL changes", old: "made by the old SQL", next: "made by the new one" };
  const table: string[] = [];
  const warnings: string[] = [];
  let fullRefresh = false;
  const was = incrementalOf(before);
  const now = incrementalOf(after);
  if (!was && now) {
    table.push(
      rows === 0
        ? `It now reads only new rows, by ${code(now.by)}. Its table holds none, so its next run reads every row; each run after it reads from the highest ${code(now.by)} kept, less ${lookbackWords(now.lookback)}.`
        : `It now reads only new rows, by ${code(now.by)}: its next run reads from the highest ${code(now.by)} its table holds, less ${lookbackWords(now.lookback)}, to when it starts.`,
    );
    if (rows > 0 && sqlChanged) {
      fullRefresh = true;
      warnings.push(
        `${code(path)} now reads only new rows, and ${made.changes}: ${held(rows)} were ${made.old}, and only the rows of its next window are ${made.next}. ${fullRefreshOf(path)}`,
      );
    }
  } else if (was && !now) {
    table.push(
      `It no longer reads only new rows: its next run reads every row of what it reads${modeOf(after) === "merge" || modeOf(after) === "history" ? ", and the rows already there are kept" : ""}.`,
    );
  } else if (was && now) {
    if (was.by !== now.by) {
      table.push(
        `It reads new rows by ${code(now.by)} in place of ${code(was.by)}: its next run reads from the highest ${code(now.by)} its table holds, less ${lookbackWords(now.lookback)}.`,
      );
      if (rows > 0) {
        fullRefresh = true;
        warnings.push(
          `${code(path)} reads new rows by ${code(now.by)} in place of ${code(was.by)}: ${held(rows)} were read by ${code(was.by)}, and its next run reads only from the highest ${code(now.by)} among them. ${fullRefreshOf(path)}`,
        );
      }
    } else if (lookbackWords(was.lookback) !== lookbackWords(now.lookback)) {
      table.push(
        `It looks back ${lookbackWords(now.lookback)} in place of ${lookbackWords(was.lookback)} for rows that arrive late.`,
      );
    }
    if (sqlChanged && rows > 0 && was.by === now.by) {
      fullRefresh = true;
      warnings.push(
        `${code(path)} reads only new rows, and ${made.changes}: ${held(rows)} were ${made.old}, and only the rows of its next window are ${made.next}. ${fullRefreshOf(path)}`,
      );
    }
  }

  // A history's own settings (decision 0020 §10): versions already there stay as they were made.
  if (modeOf(before) === "history" && modeOf(after) === "history") {
    const was = before.history ?? {};
    const now = after.history ?? {};
    const changes: string[] = [];
    if (!same(keyOf(before), keyOf(after))) {
      changes.push(`Its key changes from ${codes(keyOf(before))} to ${codes(keyOf(after))}.`);
    }
    if (!same(was.track ?? null, now.track ?? null)) {
      changes.push(
        now.track && now.track.length > 0
          ? `A version now opens when ${codes(now.track)} ${now.track.length === 1 ? "changes" : "change"}; a change to another column is made in place.`
          : "A version now opens when any column but the key changes.",
      );
    }
    if ((was.at ?? null) !== (now.at ?? null)) {
      changes.push(
        now.at
          ? `Its versions are dated by ${code(now.at)} in place of ${was.at ? code(was.at) : "the time of the run"}.`
          : `Its versions are dated by the time of the run in place of ${code(was.at as string)}.`,
      );
    }
    if ((was.gone ?? "close") !== (now.gone ?? "close")) {
      changes.push(
        (now.gone ?? "close") === "keep"
          ? "A key a full read no longer gives is now kept current."
          : "A key a full read no longer gives now has its current version closed.",
      );
    }
    if (changes.length > 0) {
      table.push(...changes);
      if (rows > 0) table.push("Versions already there were made with the old setting.");
    }
  }

  // A code model's declared output (decision 0017): its table's columns follow it.
  if (isCodeModel(after) && !same(before.output, after.output)) {
    table.push(
      rows > 0
        ? "Its code declares a new output, and its table's columns follow it: the rows already there keep the values they have until a run writes them again."
        : "Its code declares a new output, and its table's columns follow it.",
    );
  }
  table.push(...codeLines(before, after));
  return { table, warnings, fullRefresh };
}

/** A partitioned model's grain, as a run writes it: "days", "weeks", "months". */
const grains = (grain: string) => `${grain}s`;

/** A day as the review says it: "1 December 2024". */
const dayWords = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** How long a `keep` is, to compare two: in days, a month as 31. */
const keepDays = (keep: string | undefined) => {
  const parts = keep ? keepParts(keep) : undefined;
  if (!parts) return Number.POSITIVE_INFINITY;
  return parts.amount * (parts.unit === "month" ? 31 : parts.unit === "week" ? 7 : 1);
};

/**
 * What the deploy review says of a model's partitions (decision 0021): how a partitioned model's
 * runs write, what turning `partition` on, off or to another grain does to their records (it
 * changes no row), and what `keep` deletes. `firstKept` is the first day `keep` keeps today, and
 * `deletes` the rows before it the next run deletes, counted from the table: said when `keep` is
 * added or shortened.
 */
export function partitionLines(
  path: string,
  before: ModelBody | undefined,
  after: ModelBody,
  firstKept: string | undefined,
  deletes: number,
): { table: string[]; warnings: string[] } {
  const table: string[] = [];
  const warnings: string[] = [];
  const was = before?.partition;
  const now = after.partition;
  const by = after.incremental?.by ?? before?.incremental?.by ?? "";
  const how = (grain: string) =>
    `each run rewrites whole ${grains(grain)}, from the start of the ${grain} that holds its highest ${code(by)} less ${lookbackWords(after.incremental?.lookback)}, and a backfill runs a ${grain} at a time${grain === "day" ? "" : `. With that lookback, a run early in a ${grain} rewrites the ${grain} before it too`}.`;
  if (now && !was) {
    table.push(
      before
        ? `It is now partitioned by ${now}: ${how(now)} No row of its table changes; its partitions with rows show as built, with no record, until a run writes them.`
        : `It is partitioned by ${now}: ${how(now)}`,
    );
  } else if (was && !now) {
    table.push(
      "It is no longer partitioned: the records of its partitions are removed. No row of its table changes.",
    );
  } else if (was && now && was !== now) {
    table.push(
      `It is partitioned by ${now} in place of ${was}: ${how(now)} The records of its partitions start again, from the rows there are. No row of its table changes.`,
    );
  }
  if (now && after.keep && firstKept) {
    const shorter = keepDays(after.keep) < keepDays(before?.keep);
    if (before?.keep !== after.keep) {
      table.push(
        `It keeps ${after.keep}: each run first deletes the rows whose ${code(by)} is before the oldest ${now} kept, ${dayWords(firstKept)} today.`,
      );
    }
    if (shorter && deletes > 0) {
      warnings.push(
        `${code(path)} keeps ${after.keep}: its next run deletes the rows before ${dayWords(firstKept)}, about ${counted(deletes, "row")}. The deploy itself deletes none.`,
      );
    }
  } else if (before?.keep && !after.keep && now) {
    table.push(
      "It no longer deletes old partitions: what its runs deleted stays deleted, and nothing more is.",
    );
  }
  if (now && before?.keep && after.keep && keepDays(after.keep) > keepDays(before.keep)) {
    table.push(
      "Rows its runs already deleted are not brought back: a backfill of their range writes them again.",
    );
  }
  return { table, warnings };
}

const USES: [key: keyof NonNullable<ModelBody["uses"]>, one: string, many: string][] = [
  ["connections", "connection", "connections"],
  ["connectionGroups", "connection group", "connection groups"],
  ["secrets", "secret", "secrets"],
  ["variables", "variable", "variables"],
  ["sources", "data source", "data sources"],
];

const poolOf = (body: ModelBody) =>
  body.worker ? `the ${code(body.worker)} pool` : "the default pool";

const retriesOf = (body: ModelBody) => body.retries?.limit ?? MODEL_CODE_DEFAULTS.retries.limit;

/**
 * What the deploy review says of a change to a code model's code settings (decision 0017, #517):
 * it becomes code or SQL, the tables its code may read, what it uses, the pool it runs on, and its
 * limits. Its output is said in `readLines`; its code itself is the bundle's.
 */
export function codeLines(before: ModelBody, after: ModelBody): string[] {
  const wasCode = isCodeModel(before);
  const isCode = isCodeModel(after);
  if (!wasCode && !isCode) return [];
  if (!wasCode) {
    return [
      `Its rows now come from its TypeScript, run on a worker of ${poolOf(after)}, in place of ${isExtractModel(before) ? "an extract" : "a SELECT"}.`,
    ];
  }
  if (!isCode) {
    return [
      `Its rows now come from ${isExtractModel(after) ? "an extract" : "a SELECT"}, in place of its TypeScript run on a worker.`,
    ];
  }
  const lines: string[] = [];
  const was = new Set(before.reads ?? []);
  const now = new Set(after.reads ?? []);
  const added = [...now].filter((one) => !was.has(one));
  const gone = [...was].filter((one) => !now.has(one));
  if (added.length > 0) {
    lines.push(`Its code may now read ${codes(added)}.`);
  }
  if (gone.length > 0) {
    lines.push(
      `Its code no longer reads ${codes(gone)}: a call to ${gone.length === 1 ? "it" : "one of them"} fails its run.`,
    );
  }
  for (const [key, one, many] of USES) {
    const had = new Set(before.uses?.[key] ?? []);
    const has = new Set(after.uses?.[key] ?? []);
    const more = [...has].filter((name) => !had.has(name));
    const less = [...had].filter((name) => !has.has(name));
    if (more.length > 0) {
      lines.push(
        `Its code now uses the ${more.length === 1 ? one : many} ${codes(more)}: in a production workspace, the deploy is refused until ${more.length === 1 ? "it is" : "they are"} set there.`,
      );
    }
    if (less.length > 0) {
      lines.push(`Its code no longer uses the ${less.length === 1 ? one : many} ${codes(less)}.`);
    }
  }
  if ((before.worker ?? null) !== (after.worker ?? null)) {
    lines.push(
      `Its code runs on a worker of ${poolOf(after)} in place of ${poolOf(before)}. With no worker of it, a run fails after 10 minutes.`,
    );
  }
  const limit = (body: ModelBody) => body.timeoutSeconds ?? MODEL_CODE_DEFAULTS.timeoutSeconds;
  if (limit(before) !== limit(after)) {
    lines.push(
      `Its code may run for ${counted(limit(after), "second")} in place of ${counted(limit(before), "second")}.`,
    );
  }
  const memory = (body: ModelBody) => body.memoryMb ?? MODEL_CODE_DEFAULTS.memoryMb;
  if (memory(before) !== memory(after)) {
    lines.push(`Its code may use ${memory(after)} MB of memory in place of ${memory(before)} MB.`);
  }
  if (retriesOf(before) !== retriesOf(after)) {
    lines.push(
      retriesOf(after) === 0
        ? "A run whose code fails is no longer tried again."
        : `A run whose code fails is tried again up to ${counted(retriesOf(after), "time")}, each time from nothing.`,
    );
  }
  return lines;
}

/** A node of `explain (format json)`, as far as where a window lands needs it. */
export interface WindowPlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  Filter?: string;
  Plans?: WindowPlanNode[];
}

/**
 * Where Postgres put a run's window, from its plan with sequential scans off (decision 0019 §3):
 * in an index's condition (`index`), in the filter of a scan of an input, which reads every row to
 * find it (`scan`), or in a filter above the SELECT, applied after it has read everything (`after`).
 * The window's bound is the plan's only `$1`.
 */
export function windowPlace(plan: WindowPlanNode): "index" | "scan" | "after" {
  const nodes: WindowPlanNode[] = [];
  const walk = (node: WindowPlanNode) => {
    nodes.push(node);
    for (const child of node.Plans ?? []) walk(child);
  };
  walk(plan);
  const bound = (text: string | undefined) => text?.includes("$1") ?? false;
  if (nodes.some((node) => bound(node["Index Cond"]) || bound(node["Recheck Cond"]))) {
    return "index";
  }
  if (nodes.some((node) => node["Relation Name"] && bound(node.Filter))) return "scan";
  return "after";
}

/** The column types a window's bounds are cast to, by the catalog's type. */
const BOUND_TYPES: Record<string, string> = {
  timestamp: "timestamptz",
  date: "date",
  integer: "bigint",
};

/**
 * The deploy review's sentence on how fast a run finds its window (decision 0019 §3, #511): the
 * window placed over the model's SELECT as a run places it, planned by Postgres with its bound
 * left unknown and sequential scans off, so that an index is used wherever one can be. Nothing is
 * read. Nothing is said when the plan cannot be made: the run's own check says what is wrong.
 */
async function windowReach(
  data: Trx,
  path: string,
  body: ModelBody,
  table: CatalogTable,
  workspaceId: string,
): Promise<string | undefined> {
  const by = body.incremental?.by;
  const column = table.columns.find((one) => one.name === by && one.status === "active");
  const type = column ? BOUND_TYPES[column.type] : undefined;
  if (!by || !type || body.sql === undefined) return undefined;
  try {
    const catalog = await loadCatalog(data, workspaceId);
    const select = await rebuiltSelect(
      path,
      body,
      catalog.filter((one) => one.name !== path),
      workspaceId,
    );
    const name = `"${by.replaceAll('"', '""')}"`;
    // In a savepoint: a plan Postgres refuses must not end the deploy's transaction.
    await sql`savepoint vx_window_reach`.execute(data);
    let plan: WindowPlanNode | undefined;
    try {
      await sql`set local enable_seqscan = off`.execute(data);
      const found = await data.executeQuery<{ "QUERY PLAN": { Plan: WindowPlanNode }[] }>(
        CompiledQuery.raw(
          `explain (format json, generic_plan) select * from (${select.sql}) as vx_q where vx_q.${name} >= $1::${type}`,
        ),
      );
      plan = found.rows[0]?.["QUERY PLAN"][0]?.Plan;
    } finally {
      // Back as it was, the setting with it.
      await sql`rollback to savepoint vx_window_reach`.execute(data);
      await sql`release savepoint vx_window_reach`.execute(data);
    }
    if (!plan) return undefined;
    const place = windowPlace(plan);
    if (place === "index") {
      return `An index finds its window: each run reads only the rows from the highest ${code(by)} kept, less its lookback.`;
    }
    if (place === "scan") {
      return `No index serves its window, so each run reads every row of what it reads to find it. When ${code(by)} passes an input's column through, an index on that column (\`indexes:\` of its table) serves it; a value worked out from a column, by \`date_trunc\` or a cast, is served by none.`;
    }
    return `Its window is applied after its SELECT: ${code(by)} is worked out (by a grouping, a window function or \`distinct on\`), so each run reads every row of what it reads, and writes only the window's. A model that keeps ${code(by)} as a column, read by this one, lets a run read only the window.`;
  } catch {
    return undefined;
  }
}

/** What a model reads at its first run, and at each run after: said of a new incremental model. */
const firstReadLine = (body: ModelBody): string[] => {
  const by = incrementalOf(body);
  return by
    ? [
        `Its first run reads every row; each run after it reads only new rows, from the highest ${code(by.by)} kept, less ${lookbackWords(by.lookback)}.`,
      ]
    : [];
};

/** "the 1,204 rows it holds", or nothing to keep. */
const held = (rows: number) =>
  rows === 1 ? "the 1 row it holds" : `the ${counted(rows, "row")} it holds`;

/** The rows already there, for a sentence about a column they have no value in. */
const already = (rows: number) =>
  rows === 1 ? "The 1 row already there has" : `The ${counted(rows, "row")} already there have`;

/** How a policy is said in a warning: whose rows each person sees. */
function policyWords(policy: TablePolicy): string {
  if (policy.type === "owner")
    return `whose rows each person sees only their own of (by ${code(policy.column)})`;
  if (policy.type === "rules") return "whose row rules decide who sees which rows";
  return "whose rows everyone with `data:read` sees";
}

/** Whether a policy shows every row to everyone with `data:read`: open, or a rule for everyone. */
const showsAll = (policy: TablePolicy) =>
  policy.type === "open" ||
  (policy.type === "rules" && policy.rules.some((rule) => "everyone" in rule.when));

/**
 * What the review says about a derived table's row rules against an input's (#395, #505). Each
 * rule lets a person read the rows it matches, whatever else it allows, so a table's rules are a
 * list of conditions any one of which shows a row.
 *
 * - A `warning` when the table may show someone rows the input hides: it shows every row while
 *   the input does not, or it has rules over an input whose rows each person sees only their own of.
 * - A `note`, softer, when both have rules and the table's are not among the input's: whether they
 *   are as strict cannot be told from their shapes (a derived table's columns are not the input's).
 * - Nothing when the input shows every row, or each of the table's rules is one of the input's.
 */
export function rulesCheck(
  model: string,
  modelPolicy: TablePolicy,
  input: string,
  inputPolicy: TablePolicy,
): { warning: string } | { note: string } | undefined {
  if (showsAll(inputPolicy)) return undefined;
  const reads = `A model reads every row of what it reads, so its table is built from rows some people cannot see in ${code(input)}.`;
  if (showsAll(modelPolicy)) {
    const sees =
      modelPolicy.type === "open"
        ? "everyone with `data:read` sees every row of its table"
        : "a row rule of its table lets everyone see every row";
    return {
      warning: `${code(model)}: ${sees}, and it reads ${code(input)}, ${policyWords(inputPolicy)}. ${reads} Give it row rules as strict as those of ${code(input)}.`,
    };
  }
  if (modelPolicy.type === "rules" && inputPolicy.type === "owner") {
    return {
      warning: `${code(model)}: its table has row rules, and it reads ${code(input)}, ${policyWords(inputPolicy)}. ${reads} Check that its rules show no one what ${code(input)} would hide.`,
    };
  }
  if (modelPolicy.type === "rules" && inputPolicy.type === "rules") {
    const among = modelPolicy.rules.every((rule) =>
      inputPolicy.rules.some((one) => same(one.when, rule.when)),
    );
    if (among) return undefined;
    return {
      note: `${code(model)}: its row rules differ from those of ${code(input)}, and the review cannot tell whether they are as strict. Check that they show no one what those of ${code(input)} would hide.`,
    };
  }
  return undefined;
}

/** The sentences for a derived table's columns: the catalog before the deploy against after. */
function columnSentences(
  mode: WriteMode,
  rows: number,
  before: CatalogTable | undefined,
  after: CatalogTable,
  /** Columns said elsewhere: a history's three, added or retired with its mode. */
  skip?: ReadonlySet<string>,
): string[] {
  if (!before) return [];
  if (skip) {
    const keep = (table: CatalogTable) => ({
      ...table,
      columns: table.columns.filter((column) => !skip.has(column.name)),
    });
    return columnSentences(mode, rows, keep(before), keep(after));
  }
  const out: string[] = [];
  const was = new Map(before.columns.map((column) => [column.id, column]));
  const added = after.columns.filter((column) => !was.has(column.id) && column.status === "active");
  // A column whose type changed is retired and added again under its name (decision 0013).
  const retyped = new Map(
    after.columns.flatMap((column) => {
      const previous = was.get(column.id);
      const again = added.find((one) => one.name === column.name);
      return previous?.status === "active" && column.status === "retired" && again
        ? [[column.name, { from: previous.type, to: again.type }] as const]
        : [];
    }),
  );
  // Rows that a run does not write again keep no value in a new column.
  const empty =
    rows === 0 || mode === "replace"
      ? undefined
      : mode === "append"
        ? `${already(rows)} no value in it; rows added from now on do.`
        : `${already(rows)} no value in it until a run merges into ${rows === 1 ? "it" : "them"}.`;
  for (const column of added) {
    const change = retyped.get(column.name);
    if (change) {
      out.push(
        mode === "replace" || rows === 0
          ? `Column ${code(column.name)} changes from ${change.from} to ${change.to}: its next run fills it.`
          : `Column ${code(column.name)} changes from ${change.from} to ${change.to}. Its values on ${held(rows)} move to a retired column, kept and hidden, and the new ${code(column.name)} starts empty. ${empty}`,
      );
      continue;
    }
    out.push(
      empty
        ? `Column ${code(column.name)} is added. ${empty}`
        : `Column ${code(column.name)} is added: its next run fills it.`,
    );
  }
  for (const column of after.columns) {
    const previous = was.get(column.id);
    if (!previous || retyped.has(column.name)) continue;
    if (previous.status === "active" && column.status === "retired") {
      out.push(
        `Column ${code(column.name)} is no longer in the SELECT. It is retired, its values kept.`,
      );
    } else if (previous.status === "retired" && column.status === "active") {
      out.push(`Column ${code(column.name)} is back in the SELECT, with the values it had.`);
    } else if (previous.type !== column.type && column.status === "active") {
      out.push(
        `Column ${code(column.name)} changes from ${previous.type} to ${column.type}, and keeps its values.`,
      );
    }
  }
  return out;
}

/** What happens to the rows a model's table holds: rebuilt at its next run, or carried on. */
function carry(
  path: string,
  change: ModelChange["change"] | "inputs",
  before: ModelBody | undefined,
  after: ModelBody,
  rows: number | null,
  /** A history's closed versions, before the deploy: what a replace would drop. */
  closed = 0,
): { fromScratch: boolean; why: string; table: string[]; warnings: string[] } {
  const mode = modeOf(after);
  // A replace that reads only new rows replaces its window's rows, and keeps the rest (decision 0019 §4).
  const windowed = mode === "replace" && incrementalOf(after) !== undefined;
  const scratch = mode === "replace" && !windowed;
  const table: string[] = [];
  const warnings: string[] = [];
  // A removed model's file restored: its table comes back, with the rows it kept when retired.
  if (change === "created" && rows !== null) {
    const key = keyOf(after);
    const next =
      mode === "replace"
        ? windowed
          ? "its next run replaces the rows of its window"
          : `its next run replaces ${rows === 1 ? "it" : "them"}`
        : mode === "append"
          ? "its next run adds to them"
          : mode === "history"
            ? `its next run keeps a version of each ${codes(key)} that changes`
            : `its next run merges into them${key.length > 0 ? ` on ${codes(key)}` : ""}`;
    return {
      fromScratch: scratch,
      why:
        rows === 0
          ? `Its derived table is brought back, holding no rows; it ${modeWords(after)}${key.length > 0 ? ` on ${codes(key)}` : ""}.`
          : `Its derived table is brought back with ${held(rows)}, and ${next}.`,
      table,
      warnings,
    };
  }
  if (change === "created" || rows === null) {
    const key = keyOf(after);
    return {
      fromScratch: false,
      why: `A new derived table: it ${modeWords(after)}${key.length > 0 ? ` on ${codes(key)}` : ""}, and is empty until its first run.`,
      table: firstReadLine(after),
      warnings,
    };
  }
  const was = modeOf(before);
  if (before && was !== mode) {
    table.push(`It ${modeWords(before, true)}, and now ${modeWords(after)}.`);
    if (scratch && rows > 0) {
      warnings.push(
        `${code(path)} now replaces all its rows: its next run writes the table again from its inputs, and ${held(rows)} ${rows === 1 ? "goes" : "go"}. Rows its inputs no longer give, such as an earlier day's, are not written again.${was === "history" && closed > 0 ? ` Its ${counted(closed, "closed version")} ${closed === 1 ? "goes" : "go"} with them.` : ""}`,
      );
    }
    if (windowed && rows > 0) {
      table.push(
        `Its next run deletes the rows whose ${code(incrementalOf(after)?.by ?? "")} is in its window and writes them again from its inputs; the rest are kept.`,
      );
      if (was === "history" && closed > 0) {
        warnings.push(
          `${code(path)} no longer keeps versions: its runs replace the rows of their window, closed versions among them. Its ${counted(closed, "closed version")} outside a window ${closed === 1 ? "stays" : "stay"}, and ${closed === 1 ? "is" : "are"} no longer told apart from current rows.`,
        );
      }
    }
    if (was === "history" && mode !== "history") {
      // Decision 0020 §10: the three columns are retired, their values kept (decision 0013).
      table.push(
        "It no longer keeps versions: `valid_from`, `valid_to` and `is_current` are retired, their values kept.",
      );
      if (mode === "append" && closed > 0) {
        table.push(
          `Its ${counted(closed, "closed version")} ${closed === 1 ? "stays" : "stay"} among its rows, no longer told apart from current ones.`,
        );
      }
    }
    if (mode === "history" && rows > 0) {
      // Decision 0020 §10: the columns are added with constant defaults, so no row is rewritten.
      table.push(
        "The rows already there become current versions, valid from this deploy. Their history before it is not known.",
      );
    }
  }
  const keyBefore = keyOf(before);
  const keyAfter = keyOf(after);
  if (before && was === "merge" && mode === "merge" && !same(keyBefore, keyAfter)) {
    table.push(
      `Its merge key changes from ${codes(keyBefore)} to ${codes(keyAfter)}.${rows > 0 ? ` The ${counted(rows, "row")} it holds ${rows === 1 ? "is" : "are"} kept, and its next run merges on the new key.` : ""}`,
    );
  }
  if (scratch) {
    return {
      fromScratch: true,
      why: "A replace model writes every row again at its next run.",
      table,
      warnings,
    };
  }
  const by = incrementalOf(after)?.by ?? "";
  return {
    fromScratch: false,
    why:
      rows === 0
        ? `It carries on: it holds no rows yet, and its next run ${mode === "append" ? "adds them" : mode === "history" ? `opens a version of each ${codes(keyAfter)}` : windowed ? "reads every row" : `merges them on ${codes(keyAfter)}`}.`
        : `It carries on: ${held(rows)} ${rows === 1 ? "is" : "are"} kept, and its next run ${mode === "append" ? "adds to them" : mode === "history" ? `keeps a version of each ${codes(keyAfter)} that changes` : windowed ? `replaces the rows of its window by ${code(by)}` : `merges into them on ${codes(keyAfter)}`}.`,
    table,
    warnings,
  };
}

/**
 * The review of each model a deploy changes, and of each model whose table changed because a
 * table it reads did. `data` is the tenant's data store, in the deploy's transaction; `trx` the
 * platform's. `before` and `after` are the catalogs either side of the deploy.
 */
export async function reviewModels(
  trx: Trx,
  data: Trx,
  workspaceId: string,
  changes: readonly ModelChange[],
  unchanged: readonly { path: string; body: ModelBody }[],
  before: readonly CatalogTable[],
  after: readonly CatalogTable[],
): Promise<ModelReview[]> {
  const was = new Map(before.map((table) => [table.id, table]));
  const active = after.filter((table) => table.status === "active");
  const byName = new Map(active.map((table) => [table.name, table]));
  const policyChanged = new Set(
    active
      .filter((table) => {
        const old = was.get(table.id);
        return old !== undefined && !same(old.policy, table.policy);
      })
      .map((table) => table.name),
  );
  const derivedOf = (path: string) =>
    active.find((table) => table.builtBy === path || table.name === path);
  // The models whose table changed though they did not: a table they read lost or changed a column.
  const touched = unchanged.filter((one) => {
    const table = derivedOf(one.path);
    const old = table ? was.get(table.id) : undefined;
    return table && old && !same(old.columns, table.columns);
  });
  const present = [
    ...changes.filter((one) => one.after),
    ...unchanged.map((one) => ({ path: one.path, after: one.body })),
  ];
  if (present.length === 0 && changes.length === 0) return [];
  // What each model reads, once deployed: one parse each.
  const { graph } = await checkModels(
    present.map((one) => ({ path: one.path, body: one.after as ModelBody })),
    { tables: new Set(), anyTable: true },
  );
  const inputsOf = new Map(
    graph.models.map((node) => [node.path, node.inputs.map((input) => input.name)]),
  );
  // Models that read a table whose rules this deploy changed are checked again too.
  const rulesTouched = unchanged.filter((one) =>
    (inputsOf.get(one.path) ?? []).some((input) => policyChanged.has(input)),
  );
  const references = await workspaceReferences(trx, workspaceId);
  const readersOf = (path: string): ModelReader[] => {
    const found = references
      .filter((one) => one.target.kind === "table" && one.target.name === path)
      .map((one) => ({ kind: one.by.kind, path: one.by.path, how: one.how }));
    // Models first, as the impact preview lists them.
    return found.sort(
      (a, b) =>
        (a.kind === "model" ? 0 : 1) - (b.kind === "model" ? 0 : 1) || (a.path < b.path ? -1 : 1),
    );
  };
  const schema = workspaceSchema(workspaceId);
  const rowsIn = async (table: CatalogTable | undefined) => {
    if (!table) return null;
    const count = await sql<{
      n: string;
    }>`select count(*) as n from ${sql.id(schema, table.physicalName)}`.execute(data);
    return Number(count.rows[0]?.n ?? 0);
  };
  /** A history's closed versions: its rows whose `is_current` is false. */
  const closedIn = async (table: CatalogTable) => {
    const current = table.columns.find(
      (column) => column.name === "is_current" && column.status === "active",
    );
    if (!current) return 0;
    const count = await sql<{
      n: string;
    }>`select count(*) as n from ${sql.id(schema, table.physicalName)} where not ${sql.ref(current.physicalName)}`.execute(
      data,
    );
    return Number(count.rows[0]?.n ?? 0);
  };

  /** A partitioned model's lines, with the rows its next run deletes for a `keep` added or shortened. */
  const partitionsSaid = async (
    path: string,
    previous: ModelBody | undefined,
    body: ModelBody,
    table: CatalogTable | undefined,
    rows: number | null,
  ) => {
    const kept = body.partition && body.keep ? keepParts(body.keep) : undefined;
    const firstKept =
      kept && body.partition ? firstKeptDay(kept, body.partition, new Date()) : undefined;
    let deletes = 0;
    const by = table?.columns.find(
      (column) => column.name === body.incremental?.by && column.status === "active",
    );
    const dated = by?.type === "date" || by?.type === "timestamp";
    if (firstKept && by && dated && rows && previous?.keep !== body.keep) {
      const count = await sql<{ n: string }>`
        select count(*) as n from ${sql.id(schema, (table as CatalogTable).physicalName)}
        where ${sql.id(by.physicalName)} < ${firstKept}::date::${sql.raw(by.type === "date" ? "date" : "timestamptz")}
      `.execute(data);
      deletes = Number(count.rows[0]?.n ?? 0);
    }
    return partitionLines(path, previous, body, firstKept, deletes);
  };

  // What a worker last read of the source tables the extracts name (decision 0018 §5).
  const extracts = present.flatMap((one) =>
    one.after?.extract
      ? [{ source: one.after.extract.source, table: one.after.extract.table }]
      : [],
  );
  const tenant =
    extracts.length > 0
      ? (
          await trx
            .selectFrom("workspace")
            .select("tenant_id")
            .where("id", "=", workspaceId)
            .executeTakeFirstOrThrow()
        ).tenant_id
      : "";
  const at = { tenantId: tenant, workspaceId };
  const described = await lastDescriptions(trx, at, extracts);
  const unanswered = await unansweredReads(trx, at, extracts);
  const extractLines = async (body: ModelBody) => {
    if (!isExtractModel(body)) return undefined;
    const ref = { source: body.extract.source, table: body.extract.table };
    const last = described.get(refKey(ref));
    if (!last?.table) return undefined;
    const notes: string[] = [];
    const day = last.at.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
    const missed = unanswered.get(refKey(ref));
    if (missed) {
      notes.push(
        `Columns as last read from ${ref.source} on ${day}; ${missed.status === "failed" ? `a worker could not read them again: ${missed.error ?? "it failed"}` : "no worker answered to read them again"}.`,
      );
    } else if (!last.here) {
      notes.push(
        `Columns as read from ${ref.source} for another workspace on ${day}: a worker of this workspace has not read them.`,
      );
    }
    return { table: extractShape(body.extract, last.table).lines, notes };
  };

  const reviews: ModelReview[] = [];
  const seen = new Set<string>();
  const review = async (
    one: ModelChange | { path: string; change: "inputs"; before: ModelBody; after: ModelBody },
  ) => {
    if (seen.has(one.path)) return;
    seen.add(one.path);
    if (!one.after) {
      // A removed model: its table is retired with its rows (the deploy's cautions say how many).
      const old = before.find(
        (table) =>
          table.status === "active" && (table.builtBy === one.path || table.name === one.path),
      );
      reviews.push({
        path: one.path,
        change: "deleted",
        writeMode: modeOf(one.before),
        ...(keyOf(one.before).length > 0 ? { mergeKey: keyOf(one.before) } : {}),
        changed: [],
        rows: await rowsIn(old),
        fromScratch: false,
        why: "Nothing builds its derived table any more: the table is retired, its rows kept.",
        table: [],
        warnings: [],
        notes: [],
        readers: readersOf(one.path),
      });
      return;
    }
    const table = derivedOf(one.path);
    const old = table ? was.get(table.id) : undefined;
    const rows = old ? await rowsIn(table) : null;
    const wasHistory = modeOf(one.before) === "history";
    const isHistory = modeOf(one.after) === "history";
    const closed = wasHistory && old && rows ? await closedIn(old) : 0;
    const said = carry(one.path, one.change, one.before, one.after, rows, closed);
    // A history's three columns, added or retired with the mode, are said by the mode's lines
    // (decision 0020 §10): they are filled at the deploy, not by a run.
    const columns = table
      ? columnSentences(
          modeOf(one.after),
          rows ?? 0,
          old,
          table,
          one.before && wasHistory !== isHistory ? HISTORY_COLUMNS : undefined,
        )
      : [];
    // A numeric is kept as a number: said where the column is new, or its SQL is.
    const sqlChanged =
      !one.before || (one.before.sql ?? "").trim() !== (one.after.sql ?? "").trim();
    // An extract's rows change with what it copies, as a SQL model's change with its SQL.
    const madeChanged = isExtractModel(one.after)
      ? !one.before || !same(one.before.extract ?? null, one.after.extract)
      : sqlChanged;
    const read =
      one.before && one.change !== "inputs" && rows !== null
        ? readLines(one.path, one.before, one.after, rows, madeChanged)
        : { table: [], warnings: [], fullRefresh: false };
    // Its partitions, and what `keep` deletes at its next run (decision 0021 §2, §7).
    const parted =
      one.change === "inputs"
        ? { table: [], warnings: [] }
        : await partitionsSaid(one.path, one.before, one.after, table, rows);
    // Where its window is placed, when that may have changed (decision 0019 §3).
    const by = incrementalOf(one.after);
    // An extract's window is read from its source by a worker, not placed in a SELECT here.
    const reach =
      by &&
      table &&
      !isExtractModel(one.after) &&
      one.change !== "inputs" &&
      (sqlChanged || !same(incrementalOf(one.before), by))
        ? await windowReach(data, one.path, one.after, table, workspaceId)
        : undefined;
    const numbers =
      table && (sqlChanged || columns.length > 0)
        ? await numericColumns(data, one.path, one.after, workspaceId)
        : [];
    const fresh = new Set(
      table && old
        ? table.columns
            .filter((column) => !old.columns.some((prior) => prior.id === column.id))
            .map((column) => column.name)
        : (table?.columns.map((column) => column.name) ?? []),
    );
    const numeric = numbers.filter((name) => fresh.has(name) || sqlChanged);
    const warnings = [...said.warnings.filter(Boolean), ...read.warnings, ...parted.warnings];
    // No table yet: an extract whose source is not set up here, and was never read, or a model
    // that reads one (#574). A deploy once the source is set up makes it.
    if (!table) {
      const waiting = (inputsOf.get(one.path) ?? []).find(
        (input) => present.some((model) => model.path === input) && !derivedOf(input),
      );
      if (isExtractModel(one.after)) {
        warnings.push(
          `It has no table yet: the data source "${one.after.extract.source}" is not set up in this workspace, and no worker has read its table ${one.after.extract.table}. Set up the source, then deploy again to make the table.`,
        );
      } else if (waiting) {
        warnings.push(
          `It has no table yet: "${waiting}", which it reads, has none until its data source is set up in this workspace. Deploy again once it is.`,
        );
      }
    }
    const notes: string[] = [];
    if (table) {
      for (const input of inputsOf.get(one.path) ?? []) {
        const read = byName.get(input);
        if (!read) continue;
        const check = rulesCheck(one.path, table.policy, input, read.policy);
        if (check && "warning" in check) warnings.push(check.warning);
        if (check && "note" in check) notes.push(check.note);
      }
    }
    // An extract's lines: how its source's types are kept, and how old what it was made from is.
    // Its input, the source, has no row rules: whoever may read the source reads every row of it,
    // as its pages show it, so its table's rules are never looser than the source's (#505).
    const extracted = one.change === "inputs" ? undefined : await extractLines(one.after);
    if (extracted) notes.push(...extracted.notes);
    reviews.push({
      path: one.path,
      ...("from" in one && one.from !== undefined ? { from: one.from } : {}),
      change: one.change,
      writeMode: modeOf(one.after),
      ...(keyOf(one.after).length > 0 ? { mergeKey: keyOf(one.after) } : {}),
      changed: one.before ? modelFieldsChanged(one.before, one.after) : [],
      rows,
      fromScratch: said.fromScratch,
      why: said.why,
      ...(read.fullRefresh ? { fullRefresh: true } : {}),
      table: [
        ...said.table,
        ...read.table,
        ...parted.table,
        ...(reach ? [reach] : []),
        ...columns,
        ...(numeric.length > 0
          ? [
              `${numeric.length === 1 ? "Column" : "Columns"} ${codes(numeric)} ${numeric.length === 1 ? "is" : "are"} numeric in the SQL and kept as a number, which holds about 15 significant digits. Where every digit matters, round ${numeric.length === 1 ? "it" : "them"} in the SQL, or cast to text.`,
            ]
          : []),
        ...(extracted?.table ?? []),
      ],
      warnings,
      notes,
      readers: readersOf(one.path),
    });
  };
  for (const one of changes) await review(one);
  for (const one of [...touched, ...rulesTouched]) {
    await review({ path: one.path, change: "inputs", before: one.body, after: one.body });
  }
  // A change found in a data source (decision 0026 §6). An extract whose table this deploy built
  // from a version that no longer breaks it takes the change, and says so: its models downstream
  // were described by this deploy against the new table, and one that broke would have refused it.
  // One that does not take it (no worker read the table again) says the finding, in its words, as
  // does each model downstream it breaks.
  for (const finding of await openFindings(trx, workspaceId)) {
    const extract = reviews.find((one) => one.path === finding.extract);
    const state = await findingState(trx, workspaceId, finding);
    if (state === "deployed") {
      extract?.table.push(
        `It takes the change found in ${finding.source} on ${foundWhen(finding.foundAt)}: ${finding.words.changes.join(" ")}`,
      );
      continue;
    }
    if (state === "removed") continue;
    extract?.warnings.push(finding.words.text);
    for (const broken of finding.breaks) {
      reviews
        .find((one) => one.path === broken.model)
        ?.warnings.push(modelBrokenWords(finding.source, broken.error));
    }
  }
  // An unchanged model is listed only when something about its table is worth saying.
  return reviews.filter(
    (one) =>
      one.change !== "inputs" ||
      one.table.length > 0 ||
      one.warnings.length > 0 ||
      one.notes.length > 0,
  );
}
