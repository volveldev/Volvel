import { sql } from "@volvel/db";
import {
  isExtractModel,
  type ModelBody,
  type ModelWriteMode,
  type TablePolicy,
} from "@volvel/manifest";
import { checkModels, extractShape } from "@volvel/sql";
import type { Trx } from "../audit.js";
import { workspaceReferences } from "../references.js";
import { workspaceSchema } from "./apply.js";
import { numericColumns } from "./derived.js";
import type { CatalogTable } from "./plan.js";
import { lastDescriptions, refKey, unansweredReads } from "./source-descriptions.js";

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
  /** What reads its derived table once deployed: models, apps, dashboards, queries. */
  readers: ModelReader[];
}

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
  // An extract's (decision 0018): the source table it copies, and how.
  ["extract", "source table"],
  ["writeMode", "write mode"],
  ["mergeKey", "merge key"],
  ["history", "how versions are kept"],
  ["incremental", "which rows it reads"],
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
): string[] {
  if (!before) return [];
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
  change: ModelChange["change"] | "inputs",
  before: ModelBody | undefined,
  after: ModelBody,
  rows: number | null,
): { fromScratch: boolean; why: string; table: string[]; warnings: string[] } {
  const mode = modeOf(after);
  const table: string[] = [];
  const warnings: string[] = [];
  // A removed model's file restored: its table comes back, with the rows it kept when retired.
  if (change === "created" && rows !== null) {
    const key = keyOf(after);
    const next =
      mode === "replace"
        ? `its next run replaces ${rows === 1 ? "it" : "them"}`
        : mode === "append"
          ? "its next run adds to them"
          : `its next run merges into them${key.length > 0 ? ` on ${codes(key)}` : ""}`;
    return {
      fromScratch: mode === "replace",
      why:
        rows === 0
          ? `Its derived table is brought back, holding no rows; it ${MODE_WORDS[mode]}${key.length > 0 ? ` on ${codes(key)}` : ""}.`
          : `Its derived table is brought back with ${held(rows)}, and ${next}.`,
      table,
      warnings,
    };
  }
  if (change === "created" || rows === null) {
    const key = keyOf(after);
    return {
      fromScratch: false,
      why: `A new derived table: it ${MODE_WORDS[mode]}${key.length > 0 ? ` on ${codes(key)}` : ""}, and is empty until its first run.`,
      table,
      warnings,
    };
  }
  const was = modeOf(before);
  if (before && was !== mode) {
    table.push(`It ${MODE_WORDS_BEFORE[was]}, and now ${MODE_WORDS[mode]}.`);
    if (mode === "replace" && rows > 0) {
      warnings.push(
        `It now replaces all its rows: its next run writes the table again from its inputs, and ${held(rows)} ${rows === 1 ? "goes" : "go"}. Rows its inputs no longer give, such as an earlier day's, are not written again.`,
      );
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
  if (mode === "replace") {
    return {
      fromScratch: true,
      why: "A replace model writes every row again at its next run.",
      table,
      warnings,
    };
  }
  return {
    fromScratch: false,
    why:
      rows === 0
        ? `It carries on: it holds no rows yet, and its next run ${mode === "append" ? "adds them" : mode === "history" ? `opens a version of each ${codes(keyAfter)}` : `merges them on ${codes(keyAfter)}`}.`
        : `It carries on: ${held(rows)} ${rows === 1 ? "is" : "are"} kept, and its next run ${mode === "append" ? "adds to them" : mode === "history" ? `keeps a version of each ${codes(keyAfter)} that changes` : `merges into them on ${codes(keyAfter)}`}.`,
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
    const said = carry(one.change, one.before, one.after, rows);
    const columns = table ? columnSentences(modeOf(one.after), rows ?? 0, old, table) : [];
    // A numeric is kept as a number: said where the column is new, or its SQL is.
    const sqlChanged =
      !one.before || (one.before.sql ?? "").trim() !== (one.after.sql ?? "").trim();
    const numbers =
      sqlChanged || columns.length > 0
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
    const warnings = [...said.warnings.filter(Boolean)];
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
      table: [
        ...said.table,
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
  // An unchanged model is listed only when something about its table is worth saying.
  return reviews.filter(
    (one) =>
      one.change !== "inputs" ||
      one.table.length > 0 ||
      one.warnings.length > 0 ||
      one.notes.length > 0,
  );
}
