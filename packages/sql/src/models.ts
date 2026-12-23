import {
  type BundleManifest,
  CODE_MODEL_FIELDS,
  codeSpan,
  type DescribedSourceTable,
  fileAt,
  fitsItsKind,
  HISTORY_COLUMNS,
  isCodeModel,
  isExtractModel,
  literal,
  lookbackParts,
  MODEL_KIND,
  MODEL_TEST_THIS,
  MODEL_WRITE_MODES,
  type ModelBody,
  type ModelExtract,
  type ModelPlace,
  type ModelWriteMode,
  outputColumns,
  SYSTEM_COLUMNS,
} from "@volvel/manifest";
import { extractShape } from "./extract.js";
import { type CheckedQuery, checkQuery, QueryRefused, type TableRead } from "./parse.js";

/**
 * The one check of models (#398). `volvel build` and `volvel deploy`, the
 * control plane's deploy route, a model saved alone and a draft all call
 * `checkModels`, and the console's editor will call it too, so a model is
 * refused with the same words wherever it is written.
 *
 * What it checks, beyond the kind's JSON Schema (which `KindRegistry` checks
 * first, everywhere):
 *
 * - the SQL is one SELECT that a query could run (decision 0003), and takes no
 *   parameters;
 * - each table it names is a table of the workspace, or another model's
 *   derived table, with the nearest names suggested when it is neither;
 * - it does not read its own table, and no models read each other in a circle;
 * - its path is not a custom table's: the derived table is at the model's path;
 * - a merge or a history has a key, and only they have one; a history names its own
 *   columns in `history`, and its SELECT does not give the columns the platform writes;
 * - an incremental model merges, replaces or keeps history, never appends (decision 0019 §4);
 * - the columns it gives are named, once each, with names a column may have,
 *   and none of them is `id`, `created_at` or `updated_at`;
 * - every column the body names (mergeKey, notes, display, indexes, rules, tests)
 *   is one the SELECT gives;
 * - a column refers to a table, never to a derived table; the rules of a
 *   derived table only let people read; its triggers can all hold at once;
 * - each SQL test is one SELECT a query could run, reading `this` and the
 *   tables the model may read, with a name no other test has (#629).
 *
 * A code model (`language: typescript`, decision 0017) is checked the same way, with its inputs
 * taken from `reads` and its columns from its declared `output`, typed by the one map of
 * `@volvel/manifest` (`outputColumns`): it has SQL or code, never both, and no field of the other.
 *
 * What it cannot know without the database is left to the deploy, which asks
 * Postgres to describe the SELECT (decision 0013, #399): the columns a `*`
 * gives, each column's type, and a type no column can hold.
 *
 * Every problem names the model and the field. When the model was read from a
 * file, it names the file and the line, and for the SQL the column too.
 */

/** A model to check. */
export interface ModelInput {
  path: string;
  body: ModelBody;
  /** Where the model's file puts each field, when it was read from one (`modelPlace`). */
  place?: ModelPlace;
  /** The file the model is kept in, when its lines are not known: named in each problem. */
  file?: string;
}

/** What the models are checked against. */
export interface ModelScope {
  /** The paths of the workspace's custom tables: what a model may read beside the models. */
  tables: ReadonlySet<string>;
  /**
   * The paths of models that are not being checked but whose derived tables are there to be
   * read: the workspace's other models, when one is checked alone.
   */
  models?: ReadonlySet<string>;
  /**
   * Take any name for a table, as for a draft, which is checked again with every other draft in
   * place when it is deployed. The SQL is still checked; what it names is not.
   */
  anyTable?: boolean;
  /**
   * A code model's output may not have been read from its code yet: the bundle is one made to
   * read it (a preview), so it is not refused for that. Its columns are then unknown.
   */
  unread?: boolean;
  /**
   * The tables and models are a repository's, as `volvel build` reads them, not a workspace's:
   * a table missing from it is said to be missing there.
   */
  repository?: boolean;
  /**
   * For an extract: the data sources declared, by path. Left out, any source is taken, as for a
   * draft, which is checked again when it is deployed.
   */
  sources?: ReadonlySet<string>;
  /**
   * For an extract: the data sources bound in the workspace. Left out when that is not known, as
   * in a repository, or not asked, as for a clone left unbound on purpose.
   */
  bound?: ReadonlySet<string>;
  /**
   * For an extract: its source table as a worker last read it, `null` when the source was read
   * and has no such table, and `undefined` when it has not been read. Left out, nothing is known
   * of the source's tables, as in a repository: the deploy checks them.
   */
  described?: (source: string, table: string) => DescribedSourceTable | null | undefined;
}

/** One thing wrong with a model. */
export interface ModelProblem {
  /** The model's path. */
  model: string;
  /** Where in the manifest, as a JSON pointer: `/body/sql`, `/body/mergeKey`, `/body/tests/2/column`. */
  field: string;
  message: string;
  /** Where in the SQL, from 1, when the problem is at a place in it. */
  sql?: { line: number; column: number };
  /**
   * The message quotes what the SQL says, in Postgres's words or the refusal's (`QueryRefused`):
   * shown in Markdown as text, escaped whole, never as formatting.
   */
  verbatim?: true;
  /** Where in the model's file, when it was read from one. `line` is missing when it is not known. */
  file?: { name: string; line?: number; column?: number };
}

/** A table a model reads, where its SQL names it, and what the table is. */
export interface ModelRead extends TableRead {
  /** A model's derived table, a custom table, or neither (a problem says so). */
  kind: "model" | "table" | "unknown";
}

/** One model on the graph: the model and the derived table it builds are one node. */
export interface ModelNode {
  /** The model's path, which is its derived table's path too. */
  path: string;
  /** The folder it is in, which is its pipeline: `sales` for `sales/daily`, and `""` at the top. */
  folder: string;
  writeMode: ModelWriteMode;
  /**
   * The tables its SQL reads, each where it names it first. None when the SQL could not be read.
   * A code model's are the tables it declares in `reads`, with no place in any SQL (line 0).
   */
  inputs: ModelRead[];
  /** The columns its SELECT gives, or its code's output declares, in order. Only set when known without the database. */
  columns?: string[];
  /** `typescript` for a code model (decision 0017). Left out for a SQL model. */
  language?: "typescript";
  /**
   * For an extract (decision 0018): the data source's table it copies, its one input. A source
   * is not a node: the graph draws it beside the model (#527).
   */
  source?: { path: string; table: string };
}

/**
 * What the models read, as a graph. An edge goes from a model to the model that reads its
 * derived table. Custom tables are inputs, not nodes.
 */
export interface ModelGraph {
  models: ModelNode[];
  edges: { from: string; to: string }[];
  /**
   * The models in an order that runs and deploys each one after the models it reads, and by
   * path among those that could go either way. A model in a circle is left out.
   */
  order: string[];
}

export interface ModelCheck {
  problems: ModelProblem[];
  graph: ModelGraph;
}

/** The pattern of a column's name, as a table's. */
const COLUMN_NAME = /^[a-z][a-z0-9_]*$/;
const COLUMN_NAME_MAX = 55;
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const quoted = (names: readonly string[]) =>
  names.map((name) => `${codeSpan(String(name))}`).join(", ");
const listed = (names: readonly string[]) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** How many single-character edits make one name the other. */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The names among `known` nearest to `name`: a few edits away, or the same name in another folder. */
export function nearestNames(name: string, known: Iterable<string>, most = 3): string[] {
  const last = name.split("/").at(-1) ?? name;
  return [...known]
    .map((one) => ({
      one,
      score: Math.min(
        distance(name, one),
        (one.split("/").at(-1) ?? one) === last ? 1 : Number.POSITIVE_INFINITY,
      ),
    }))
    .filter(({ one, score }) => score <= Math.max(2, Math.floor(name.length / 3)) && one !== name)
    .sort((a, b) => a.score - b.score || (a.one < b.one ? -1 : 1))
    .slice(0, most)
    .map(({ one }) => one);
}

/**
 * Checks models together: each one's body and SQL, what they read, and the graph they make.
 * Every model of the workspace that can be is given at once, since a circle is only seen whole.
 */
export async function checkModels(
  models: readonly ModelInput[],
  scope: ModelScope,
): Promise<ModelCheck> {
  const problems: ModelProblem[] = [];
  const modelPaths = new Set([...(scope.models ?? []), ...models.map((model) => model.path)]);
  const known = new Set([...scope.tables, ...modelPaths]);
  const nodes: ModelNode[] = [];
  const reads = new Map<string, ModelRead[]>();

  for (const given of models) {
    // One without the shape of its kind has its problems said by the schema (`KindRegistry`), and
    // can hold anything: only what it reads is looked at, for the graph and the other models.
    const fits = fitsItsKind({ kind: MODEL_KIND, path: given.path, body: given.body });
    const model = fits ? given : { ...given, body: onlyItsInputs(given.body) };
    const say: Say = (field, message, sql, verbatim) => {
      if (!fits) return;
      const problem = located(model, field, message, sql);
      problems.push(verbatim ? { ...problem, verbatim: true } : problem);
    };
    const body = model.body;
    const writeMode = body.writeMode ?? "replace";
    checkBody(model, scope, modelPaths, say);
    await checkSqlTests(model, scope, known, say);
    if (!checkShape(model, say)) {
      reads.set(model.path, []);
      nodes.push({ path: model.path, folder: folderOf(model.path), writeMode, inputs: [] });
      continue;
    }
    if (isExtractModel(body)) {
      // An extract (decision 0018): its one input is its source's table, and its columns are what
      // a worker last read of it, through the one type map.
      const columns = checkExtract(model, body.extract, scope, say);
      reads.set(model.path, []);
      nodes.push({
        path: model.path,
        folder: folderOf(model.path),
        writeMode,
        inputs: [],
        source: { path: body.extract.source, table: body.extract.table },
        ...(columns ? { columns } : {}),
      });
      continue;
    }
    if (isCodeModel(body)) {
      // A code model (decision 0017): its inputs are what it declares it reads, and its columns
      // are its declared output's, typed by the one map.
      const inputs = codeReads(model, scope, modelPaths, known, say);
      const columns =
        scope.unread && model.body.output === undefined ? undefined : checkOutput(model, say);
      reads.set(model.path, inputs);
      nodes.push({
        path: model.path,
        folder: folderOf(model.path),
        writeMode,
        inputs,
        language: "typescript",
        ...(columns ? { columns } : {}),
      });
      continue;
    }
    const sql = body.sql as string;

    let checked: CheckedQuery | undefined;
    try {
      // Every name is taken here, so that each unknown one is said on its own line, with names to
      // suggest, and not only the first.
      checked = await checkQuery(sql, { schema: "q", tables: known, anyTable: true });
    } catch (error) {
      if (!(error instanceof QueryRefused)) throw error;
      say(
        "/body/sql",
        error.message.replace("A query reads", "A model's SQL reads"),
        error.line !== undefined && error.column !== undefined
          ? { line: error.line, column: error.column }
          : undefined,
        error.verbatim,
      );
    }
    const inputs: ModelRead[] = [];
    if (checked) {
      if (checked.parameters > 0) {
        say(
          "/body/sql",
          `A model is given nothing when it runs, so its SQL takes no parameters: it uses $${checked.parameters}.`,
        );
      }
      const seen = new Set<string>();
      for (const read of checked.reads) {
        const kind = modelPaths.has(read.name)
          ? "model"
          : scope.tables.has(read.name)
            ? "table"
            : "unknown";
        if (!seen.has(read.name)) inputs.push({ ...read, kind });
        seen.add(read.name);
        const at = { line: read.line, column: read.column };
        if (read.name === model.path) {
          say(
            "/body/sql",
            `A model may not read the table it builds, "${literal(String(read.name))}". Read the tables its rows come from.`,
            at,
          );
        } else if (kind === "unknown" && !scope.anyTable) {
          const near = nearestNames(read.name, known);
          say(
            "/body/sql",
            `${noTable(read.name, scope, near)} A table is named by its path, in double quotes when it has a "/" or a "-".`,
            at,
          );
        }
      }
      if (checked.columns) checkColumns(model, checked, say);
    }
    reads.set(model.path, inputs);
    nodes.push({
      path: model.path,
      folder: folderOf(model.path),
      writeMode,
      inputs,
      ...(checked?.columns ? { columns: checked.columns.map((column) => column.name) } : {}),
    });
  }

  const edges = nodes.flatMap((node) =>
    node.inputs
      .filter((input) => input.kind === "model" && input.name !== node.path)
      .map((input) => ({ from: input.name, to: node.path })),
  );
  const circles = circlesOf(
    nodes.map((node) => node.path),
    edges,
  );
  for (const circle of circles) {
    // Each model in it is told which model it reads that leads round, on the line that names it.
    for (const [index, path] of circle.entries()) {
      const model = models.find((one) => one.path === path);
      if (!model) continue;
      // From this model, each reads the one before it in the circle, back round to this one.
      const round = circle.map(
        (_, step) => circle[(index - step + circle.length) % circle.length] as string,
      );
      const read = reads.get(path)?.find((one) => one.name === round[1]);
      // A code model is told on the line of `reads` that names it, a SQL model in its SQL.
      const code = isCodeModel(model.body);
      const at = code ? (model.body.reads ?? []).indexOf(round[1] as string) : -1;
      problems.push(
        located(
          model,
          code ? (at === -1 ? "/body/reads" : `/body/reads/${at}`) : "/body/sql",
          `Models may not read each other in a circle: ${[...round, path]
            .map((one) => `"${literal(String(one))}"`)
            .join(", which reads ")
            .replace(
              ", which reads ",
              " reads ",
            )}. One of them has to read what the others read, not their tables.`,
          read && !code ? { line: read.line, column: read.column } : undefined,
        ),
      );
    }
  }
  const inCircle = new Set(circles.flat());
  return {
    problems,
    graph: {
      models: nodes.sort((a, b) => (a.path < b.path ? -1 : 1)),
      edges: edges.sort((a, b) =>
        a.from === b.from ? (a.to < b.to ? -1 : 1) : a.from < b.from ? -1 : 1,
      ),
      order: orderOf(
        nodes.map((node) => node.path).filter((path) => !inCircle.has(path)),
        edges,
      ),
    },
  };
}

/** What a model without the shape of its kind reads, as far as its body says it as a model does. */
function onlyItsInputs(body: unknown): ModelBody {
  const { sql, language, reads, writeMode, extract } = Object(body) as Record<string, unknown>;
  const { source, table } = Object(extract) as Record<string, unknown>;
  const mode = MODEL_WRITE_MODES.find((one) => one === writeMode);
  return {
    ...(typeof sql === "string" ? { sql } : {}),
    ...(language === "typescript" ? { language } : {}),
    ...(Array.isArray(reads) ? { reads: reads.filter((one) => typeof one === "string") } : {}),
    ...(typeof source === "string" && typeof table === "string"
      ? { extract: { source, table } }
      : {}),
    ...(mode ? { writeMode: mode } : {}),
  };
}

/**
 * Why a name is no table, in the words of where it was looked for: the workspace, or the
 * repository, which has a table made in the console once `volvel pull` has written it there.
 */
function noTable(name: string, scope: ModelScope, near: readonly string[] = [], built = true) {
  const where = scope.repository ? "this repository" : "this workspace";
  const suggested =
    near.length > 0
      ? ` Did you mean ${listed(near.map((one) => `"${literal(String(one))}"`))}?`
      : "";
  const pulled = scope.repository
    ? " A table made in the console is in the repository once `volvel pull` has written it."
    : "";
  return `There is no table "${literal(String(name))}" in ${where}${built ? ", and no model builds one" : ""}.${suggested}${pulled}`;
}

/** A problem placed where it is: in the file, when the model was read from one. */
/** How a check says a problem: where, in words, where in the SQL, and whether it quotes the SQL. */
type Say = (
  field: string,
  message: string,
  sql?: { line: number; column: number },
  verbatim?: boolean,
) => void;

function located(
  model: ModelInput,
  field: string,
  message: string,
  sql?: { line: number; column: number },
): ModelProblem {
  const problem: ModelProblem = { model: model.path, field, message, ...(sql ? { sql } : {}) };
  if (model.place) {
    // The field's own line; for one the file leaves out, the line that asks for it (a merge's
    // key is asked for by `writeMode`), else `body:`'s; and the first line for the path.
    const top = field.split("/")[2] ?? "";
    const fields = model.place.fields;
    const line =
      field === "/path"
        ? 1
        : (fields[top] ?? (top === "mergeKey" ? fields.writeMode : undefined) ?? fields[""]);
    // A SQL test's SQL is placed by its own block (#629); a test whose SQL is not a block, on
    // the line of `tests:`.
    const test = /^\/body\/tests\/(\d+)\/sql$/.exec(field);
    const testPlace = test ? model.place.tests?.[Number(test[1])] : undefined;
    problem.file =
      sql && testPlace
        ? { name: model.place.file, ...fileAt(testPlace, sql) }
        : sql && !test
          ? { name: model.place.file, ...fileAt(model.place, sql) }
          : { name: model.place.file, ...(line !== undefined ? { line } : {}) };
  } else if (model.file !== undefined) {
    problem.file = { name: model.file };
  }
  return problem;
}

/**
 * A problem as one line, as the CLI prints it and the deploy route returns it: the file and the
 * line when they are known, else the model's path and the field, then what is wrong.
 */
export function modelProblemText(problem: ModelProblem): string {
  const where = problem.sql
    ? ` line ${problem.sql.line}, column ${problem.sql.column} of the SQL:`
    : ":";
  if (problem.file?.line !== undefined) {
    const column = problem.file.column !== undefined ? `:${problem.file.column}` : "";
    return `${problem.file.name}:${problem.file.line}${column}: ${problem.message}`;
  }
  if (problem.file) {
    return `${problem.file.name} (model ${problem.model}): ${problem.field}${where} ${problem.message}`;
  }
  return `${problem.model} (model): ${problem.field}${where} ${problem.message}`;
}

/**
 * A model's SQL tests (#629): each one SELECT that a query could run, checked as the model's own
 * SQL is, reading `this` (the rows the run is writing) and the tables the model may read, with no
 * parameters; and each with a name of its own among the model's tests. The columns it names are
 * the database's to know: the deploy describes it.
 */
async function checkSqlTests(
  model: ModelInput,
  scope: ModelScope,
  known: ReadonlySet<string>,
  say: Say,
): Promise<void> {
  const names = new Set<string>();
  for (const [index, test] of (model.body.tests ?? []).entries()) {
    if (test.type !== "sql") continue;
    if (names.has(test.name)) {
      say(
        `/body/tests/${index}/name`,
        `Two tests are called ${codeSpan(String(test.name))}. Give each SQL test a name of its own.`,
      );
    }
    names.add(test.name);
    const field = `/body/tests/${index}/sql`;
    let checked: CheckedQuery;
    try {
      checked = await checkQuery(test.sql, {
        schema: "q",
        tables: new Set([...known, MODEL_TEST_THIS]),
        anyTable: true,
      });
    } catch (error) {
      if (!(error instanceof QueryRefused)) throw error;
      say(
        field,
        error.message.replace("A query reads", "A test's SQL reads"),
        error.line !== undefined && error.column !== undefined
          ? { line: error.line, column: error.column }
          : undefined,
        error.verbatim,
      );
      continue;
    }
    if (checked.parameters > 0) {
      say(
        field,
        `A test is given nothing when it runs, so its SQL takes no parameters: it uses $${checked.parameters}.`,
      );
    }
    if (!checked.tables.includes(MODEL_TEST_THIS)) {
      say(
        field,
        "A SQL test reads `this`, the rows the run is writing, and gives the ones that break its rule: `select … from this where …`.",
      );
    }
    for (const read of checked.reads) {
      const at = { line: read.line, column: read.column };
      if (read.name === MODEL_TEST_THIS) continue;
      if (read.name === model.path) {
        say(
          field,
          `A test reads the rows the run is writing as \`this\`, not by the model's path "${literal(String(read.name))}".`,
          at,
        );
      } else if (!known.has(read.name) && !scope.anyTable) {
        say(
          field,
          `${noTable(read.name, scope, nearestNames(read.name, known))} A table is named by its path, in double quotes when it has a "/" or a "-".`,
          at,
        );
      }
    }
  }
}

/** What the body says that the SQL has no part in. */
function checkBody(
  model: ModelInput,
  scope: ModelScope,
  modelPaths: ReadonlySet<string>,
  say: (field: string, message: string) => void,
): void {
  const body = model.body;
  const writeMode = body.writeMode ?? "replace";
  if (scope.tables.has(model.path)) {
    say(
      "/path",
      `"${literal(String(model.path))}" is a custom table's path. A model builds the table at its own path, so it may not have a table's: give the model another path, or remove the table.`,
    );
  }
  const keyed = writeMode === "merge" || writeMode === "history";
  if (writeMode === "merge" && (body.mergeKey?.length ?? 0) === 0) {
    say(
      "/body/mergeKey",
      `A merge needs a key: the columns that say which row a row ${isCodeModel(body) ? "its code gives" : "of the SELECT"} is, as \`mergeKey: [day, region]\`.`,
    );
  }
  if (writeMode === "history" && (body.mergeKey?.length ?? 0) === 0) {
    say(
      "/body/mergeKey",
      "A history needs a key: the columns that say which row a row of the SELECT is, so that its versions are kept together, as `mergeKey: [code]`.",
    );
  }
  if (!keyed && body.mergeKey !== undefined) {
    say(
      "/body/mergeKey",
      `Only a merge or a history takes a key. This model ${writeMode === "append" ? "appends" : "replaces"} its rows: take \`mergeKey\` out, or make it \`writeMode: merge\`.`,
    );
  }
  if (writeMode !== "history" && body.history !== undefined) {
    say(
      "/body/history",
      "Only a history model keeps versions. Take `history` out, or make it `writeMode: history`.",
    );
  }
  if (writeMode === "history" && body.history) {
    const { at, track } = body.history;
    const key = new Set(body.mergeKey ?? []);
    if (at !== undefined && key.has(at)) {
      say(
        "/body/history/at",
        `${codeSpan(String(at))} is part of the key, so it cannot also date a change. Name the column that says when a row changed.`,
      );
    } else if (at !== undefined && (HISTORY_COLUMNS as readonly string[]).includes(at)) {
      say(
        "/body/history/at",
        `${codeSpan(String(at))} is a column Volvel writes for each version. Name a column of the SELECT that says when a row changed.`,
      );
    }
    (track ?? []).forEach((name, index) => {
      const why = key.has(name)
        ? "is part of the key, which says which row a row is: a change to it is another key, not a new version"
        : name === at
          ? "dates a change (`at`), so tracking it would open a version every time a row is read again"
          : name === body.incremental?.by
            ? "is what an incremental model reads new rows by (`incremental.by`), and moves on each time a row is read again: it is changed in place, never as a new version"
            : (HISTORY_COLUMNS as readonly string[]).includes(name)
              ? "is a column Volvel writes for each version"
              : undefined;
      if (why)
        say(
          `/body/history/track/${index}`,
          `${codeSpan(String(name))} ${why}. Take it out of \`track\`.`,
        );
    });
  }
  if (body.incremental && isCodeModel(body)) {
    say(
      "/body/incremental",
      "Only a SQL model reads incrementally for now: Volvel narrows a SELECT to the rows past its highest value, and a code model's rows come from its code. Take `incremental` out, and have the code read only the rows it needs.",
    );
  } else if (body.incremental && writeMode === "append") {
    say(
      "/body/incremental",
      "An incremental model merges or replaces the rows it reads: appending them would add again each row its lookback reads again. Make it `writeMode: merge`, with a `mergeKey`, or `writeMode: replace` to replace the rows of each run's window.",
    );
  }
  // Partitions are slices of one table, on `incremental.by` (decision 0021 §1). Whether `by` is a
  // date or a timestamp is known once Postgres describes the SELECT, at the deploy.
  if (body.partition !== undefined) {
    if (isCodeModel(body) || isExtractModel(body)) {
      say(
        "/body/partition",
        `Only a SQL model is partitioned for now: Volvel rewrites a partition by narrowing a SELECT to its days, and ${isCodeModel(body) ? "a code model's rows come from its code" : "an extract's rows are copied from its source"}. Take \`partition\` out.`,
      );
    } else if (!body.incremental) {
      say(
        "/body/partition",
        "A partition is a range of the column a model reads new rows by, so a partitioned model is incremental: add `incremental: { by: <a date or timestamp column> }`, or take `partition` out.",
      );
    } else if (writeMode !== "replace" && writeMode !== "merge") {
      say(
        "/body/partition",
        writeMode === "history"
          ? "A history is never partitioned: its versions are kept in the order they change, not rewritten a partition at a time. Take `partition` out, or make it `writeMode: replace` or `merge`."
          : "A partitioned model replaces or merges the rows of each partition it runs. Make it `writeMode: replace` or `merge`, or take `partition` out.",
      );
    }
  }
  if (body.keep !== undefined && body.partition === undefined) {
    say(
      "/body/keep",
      "`keep` says how many partitions a model keeps, so it needs `partition`: add `partition: day`, `week` or `month`, or take `keep` out.",
    );
  }
  for (const [name, column] of Object.entries(body.columns ?? {})) {
    const target = column.references;
    if (target === undefined) continue;
    if (modelPaths.has(target)) {
      say(
        `/body/columns/${name}/references`,
        `"${literal(String(target))}" is the table a model builds. Nothing may refer to a derived table: its rows are made again, with new IDs, when the model runs.`,
      );
    } else if (!scope.tables.has(target) && !scope.anyTable) {
      say(`/body/columns/${name}/references`, noTable(target, scope, [], false));
    }
  }
  if (body.rules?.type === "rules") {
    body.rules.rules.forEach((rule, index) => {
      if (rule.allow !== "read") {
        say(
          `/body/rules/rules/${index}/allow`,
          "A derived table is written only by its model, so a rule of it allows `read`.",
        );
      }
    });
  }
  const triggers = body.triggers ?? [];
  for (const type of ["manual", "inputs"] as const) {
    const at = triggers.flatMap((one, index) => (one.type === type ? [index] : []));
    for (const index of at.slice(1)) {
      say(`/body/triggers/${index}`, `A model has one ${codeSpan(String(type))} trigger at most.`);
    }
  }
  const manual = triggers.findIndex((one) => one.type === "manual");
  if (manual !== -1 && triggers.length > 1) {
    say(
      `/body/triggers/${manual}`,
      "`manual` says that only a person, the CLI or the API starts the model, so it is the only trigger. Take it out to keep the others.",
    );
  }
  triggers.forEach((trigger, index) => {
    if (
      trigger.type === "inputs" &&
      trigger.quietSeconds !== undefined &&
      trigger.longestWaitSeconds !== undefined &&
      trigger.longestWaitSeconds < trigger.quietSeconds
    ) {
      say(
        `/body/triggers/${index}/longestWaitSeconds`,
        "The longest wait is shorter than the quiet time, so the model would never wait for its inputs to be quiet. Make it as long as `quietSeconds` at least.",
      );
    }
  });
  (body.tests ?? []).forEach((test, index) => {
    if (test.type !== "references") return;
    if (!scope.tables.has(test.table) && !modelPaths.has(test.table) && !scope.anyTable) {
      say(`/body/tests/${index}/table`, noTable(test.table, scope));
    }
  });
  if (body.renamedFrom !== undefined && modelPaths.has(body.renamedFrom)) {
    say(
      "/body/renamedFrom",
      `"${literal(String(body.renamedFrom))}" is still a model, so it cannot also be this model's old path.`,
    );
  }
}

/**
 * An extract's own checks (decision 0018): it has no SQL; its source is declared and bound; it
 * has no `inputs` trigger, since a source has no change marks; and, once a worker has read its
 * source table, the table and columns are there, and every name the body gives is a column it
 * copies. The derived table's columns, in order, when they are known.
 */
function checkExtract(
  model: ModelInput,
  extract: ModelExtract,
  scope: ModelScope,
  say: (field: string, message: string) => void,
): string[] | undefined {
  const body = model.body;
  const where = scope.repository ? "this repository" : "this workspace";
  if (scope.sources && !scope.sources.has(extract.source)) {
    const near = nearestNames(extract.source, scope.sources);
    say(
      "/body/extract/source",
      `There is no data source "${literal(String(extract.source))}" in ${where}.${near.length > 0 ? ` Did you mean ${listed(near.map((one) => `"${literal(String(one))}"`))}?` : ""}`,
    );
    return undefined;
  }
  if (scope.bound && !scope.bound.has(extract.source)) {
    say(
      "/body/extract/source",
      `The data source "${literal(String(extract.source))}" is not set up in ${where}: a worker has nothing to read. Set up its connection under Data, Data sources.`,
    );
  }
  (body.triggers ?? []).forEach((trigger, index) => {
    if (trigger.type === "inputs") {
      say(
        `/body/triggers/${index}`,
        "A data source does not say when its tables change, so an extract cannot run when its inputs change. Run it on a schedule, as `type: schedule`, or by hand.",
      );
    }
  });
  const table = scope.described?.(extract.source, extract.table);
  if (table === null) {
    say(
      "/body/extract/table",
      `There is no table "${literal(String(extract.table))}" in the data source "${literal(String(extract.source))}", as a worker last read it.`,
    );
    return undefined;
  }
  if (!table) return undefined;
  const shape = extractShape(extract, table);
  for (const problem of shape.problems) say(problem.field, problem.message);
  const names = shape.columns.map((column) => column.name);
  checkColumns(
    model,
    {
      sql: "",
      tables: [],
      reads: [],
      parameters: 0,
      columns: names.map((name) => ({ name, named: true })),
    },
    say,
  );
  if (body.incremental) {
    const by = shape.columns.find((column) => column.name === body.incremental?.by);
    if (by) {
      const found = incrementalLookback(body.incremental, by.type, by.sourceType);
      for (const problem of found.problems) say(problem.field, problem.message);
    }
  }
  return names;
}

/**
 * Whether a model is a SQL model, a code model or an extract, and only one: `sql`,
 * `language: typescript` with its code, or `extract`. A field only another has is refused on its
 * line. False when the model is none, or more than one, so that nothing more is said of what it
 * reads.
 */
function checkShape(model: ModelInput, say: (field: string, message: string) => void): boolean {
  const body = model.body;
  const hasSql = typeof body.sql === "string";
  if (isExtractModel(body)) {
    let fine = true;
    if (hasSql) {
      fine = false;
      say(
        "/body/sql",
        "An extract's rows are its data source's table, so it has no `sql`. Take `sql` out, or take `extract` out to make it a SQL model.",
      );
    }
    if (isCodeModel(body)) {
      fine = false;
      say(
        "/body/language",
        "An extract's rows are its data source's table, so it has no code. Take `language` out, or take `extract` out to make it a code model.",
      );
    }
    for (const field of CODE_MODEL_FIELDS) {
      if (body[field] === undefined || isCodeModel(body)) continue;
      fine = false;
      say(
        `/body/${field}`,
        `${codeSpan(String(field))} is only a code model's (\`language: typescript\`). An extract's columns are its source table's: take ${codeSpan(String(field))} out.`,
      );
    }
    return fine;
  }
  if (isCodeModel(body)) {
    if (hasSql) {
      say(
        "/body/sql",
        "A code model's rows come from its code, so it has no `sql`. Take `sql` out, or take `language: typescript` out to make it a SQL model.",
      );
      return false;
    }
    return true;
  }
  if (!hasSql) {
    say(
      "/body/sql",
      "A model needs where its rows come from: one SELECT, as `sql: |` with the SQL on the lines below it, code, as `language: typescript` with its code beside the file, or a data source's table, as `extract: { source, table }`.",
    );
    return false;
  }
  let fine = true;
  for (const field of CODE_MODEL_FIELDS) {
    if (body[field] === undefined) continue;
    fine = false;
    say(
      `/body/${field}`,
      field === "entry" || field === "source"
        ? `${codeSpan(String(field))} is a code model's, and this model has \`sql\`. A model has SQL or code, never both: take one out, and say \`language: typescript\` for code.`
        : `${codeSpan(String(field))} is only a code model's (\`language: typescript\`). A SQL model's inputs and columns are its SELECT's: take ${codeSpan(String(field))} out.`,
    );
  }
  return fine;
}

/**
 * A code model's inputs: the tables and derived tables it declares in `reads`, each checked as a
 * SQL model's table names are, on the line of `reads`.
 */
function codeReads(
  model: ModelInput,
  scope: ModelScope,
  modelPaths: ReadonlySet<string>,
  known: ReadonlySet<string>,
  say: (field: string, message: string) => void,
): ModelRead[] {
  const inputs: ModelRead[] = [];
  (model.body.reads ?? []).forEach((name, index) => {
    const kind = modelPaths.has(name) ? "model" : scope.tables.has(name) ? "table" : "unknown";
    inputs.push({ name, line: 0, column: 0, kind });
    if (name === model.path) {
      say(
        `/body/reads/${index}`,
        `A model may not read the table it builds, "${literal(String(name))}". Read the tables its rows come from.`,
      );
    } else if (kind === "unknown" && !scope.anyTable) {
      say(`/body/reads/${index}`, noTable(name, scope, nearestNames(name, known)));
    }
  });
  return inputs;
}

/**
 * A code model's declared output: an object schema whose properties are its columns, each of a
 * type the one map gives a column. Its columns' names, and the body's names of them, are checked
 * as a SQL model's are. The names, in order, when there is an output to read them from.
 */
function checkOutput(model: ModelInput, say: Say): string[] | undefined {
  const output = model.body.output;
  if (output === undefined) {
    say(
      "/body/output",
      "The model's `output` has not been read from its code. Export `output`, a z.object of one row, from the code: it is read when the code is saved, once a worker is available.",
    );
    return undefined;
  }
  const columns = outputColumns(output);
  if (columns.length === 0) {
    say(
      "/body/output",
      "A code model's `output` is a z.object with a field for each column of its table, and it declares none.",
    );
    return undefined;
  }
  for (const column of columns) {
    if (column.problem) say(`/body/output/properties/${column.name}`, column.problem);
  }
  const names = columns.map((column) => column.name);
  checkColumns(
    model,
    {
      sql: "",
      tables: [],
      reads: [],
      parameters: 0,
      columns: names.map((name) => ({ name, named: true })),
    },
    say,
  );
  return names;
}

/**
 * The same checks of a model's columns as `checkModels` makes, on the names Postgres gives
 * them when the model is deployed (#399): for a SELECT with a `*`, whose columns are known only
 * then, and for any other, as the last word.
 */
export function describedColumnProblems(
  model: ModelInput,
  names: readonly string[],
): ModelProblem[] {
  const problems: ModelProblem[] = [];
  checkColumns(
    model,
    {
      sql: "",
      tables: [],
      reads: [],
      parameters: 0,
      columns: names.map((name) => ({ name, named: true })),
    },
    (field, message, sql) => problems.push(located(model, field, message, sql)),
  );
  return problems;
}

/** The columns the SELECT gives, and the body's names of them. */
function checkColumns(model: ModelInput, checked: CheckedQuery, say: Say): void {
  const columns = checked.columns ?? [];
  const where = (column: { line?: number; column?: number }) =>
    column.line !== undefined && column.column !== undefined
      ? { line: column.line, column: column.column }
      : undefined;
  const reserved = new Set<string>(SYSTEM_COLUMNS);
  // A history model's table has three columns more of the platform's (decision 0020 §2). In
  // another mode the names are free, so no model deployed before them breaks.
  const versioned = (model.body.writeMode ?? "replace") === "history";
  const counted = new Map<string, number>();
  // A code model's columns are its output's fields, renamed in its code; a SQL model's, with AS.
  const code = isCodeModel(model.body);
  const inBody = code ? "/body/output" : "/body/sql";
  for (const column of columns) {
    const count = (counted.get(column.name) ?? 0) + 1;
    counted.set(column.name, count);
    if (column.name === "?column?") {
      say(
        inBody,
        "This column has no name. Name it with AS, as the derived table's column is to be called: `… as total`.",
        where(column),
      );
    } else if (reserved.has(column.name)) {
      say(
        inBody,
        `${codeSpan(String(column.name))} is a column every derived table has of its own. ${code ? "Give this field of its `output` another name." : "Give this one another name with AS."}`,
        where(column),
      );
    } else if (versioned && (HISTORY_COLUMNS as readonly string[]).includes(column.name)) {
      say(
        inBody,
        `${codeSpan(String(column.name))} is a column Volvel writes for each version of a history model's rows. ${code ? "Give this field of its `output` another name." : "Give this one another name with AS."}`,
        where(column),
      );
    } else if (!COLUMN_NAME.test(column.name) || column.name.length > COLUMN_NAME_MAX) {
      say(
        inBody,
        `"${literal(String(column.name))}" cannot be a column's name: a name is small letters, digits and \`_\`, from a letter, at most ${COLUMN_NAME_MAX}. ${code ? "Rename the field in its `output`." : "Name it with AS."}`,
        where(column),
      );
    } else if (count === 2) {
      say(
        inBody,
        `The SELECT gives ${codeSpan(String(column.name))} twice. Name one of them otherwise with AS.`,
        where(column),
      );
    }
  }
  // A history's table has its own three columns too, which its indexes, tests and rules may name.
  const given = new Set([
    ...columns.map((column) => column.name),
    ...(versioned ? HISTORY_COLUMNS : []),
  ]);
  const names = [...new Set(columns.map((column) => column.name))].filter(
    (name) => name !== "?column?",
  );
  const missing = (field: string, name: string) => {
    if (given.has(name)) return;
    const near = nearestNames(name, names, 1);
    const extract = isExtractModel(model.body);
    const [not, it] = code
      ? ["its output does not declare", "It declares"]
      : extract
        ? ["the extract does not copy", "It copies"]
        : ["the SELECT does not give", "It gives"];
    say(
      field,
      `names ${codeSpan(String(name))}, which ${not}.${near.length > 0 ? ` Did you mean ${codeSpan(String(near[0]))}?` : ""} ${it} ${quoted(names)}.`,
    );
  };
  const body = model.body;
  for (const [index, name] of (body.mergeKey ?? []).entries()) {
    missing(`/body/mergeKey/${index}`, name);
  }
  if (body.history?.at !== undefined) missing("/body/history/at", body.history.at);
  for (const [index, name] of (body.history?.track ?? []).entries()) {
    missing(`/body/history/track/${index}`, name);
  }
  for (const name of Object.keys(body.columns ?? {})) missing(`/body/columns/${name}`, name);
  if (body.display !== undefined) missing("/body/display", body.display);
  if (body.incremental && !code) missing("/body/incremental/by", body.incremental.by);
  for (const [at, index] of (body.indexes ?? []).entries()) {
    for (const [place, name] of index.entries()) missing(`/body/indexes/${at}/${place}`, name);
  }
  if (body.rules?.type === "owner") missing("/body/rules/column", body.rules.column);
  if (body.rules?.type === "rules") {
    body.rules.rules.forEach((rule, index) => {
      if (!("column" in rule.when)) return;
      // A path through a reference starts at a column of this table: `client.code`.
      missing(
        `/body/rules/rules/${index}/when/column`,
        rule.when.column.split(".")[0] ?? rule.when.column,
      );
    });
  }
  (body.tests ?? []).forEach((test, index) => {
    if (test.type === "unique") {
      for (const [place, name] of test.columns.entries()) {
        missing(`/body/tests/${index}/columns/${place}`, name);
      }
    } else if (test.type !== "sql") {
      missing(`/body/tests/${index}/column`, test.column);
    }
  });
}

/** The column types an incremental model may read by (decision 0019 §1). */
export const INCREMENTAL_TYPES = ["timestamp", "date", "integer"] as const;
export type IncrementalType = (typeof INCREMENTAL_TYPES)[number];

/** What a run of an incremental model reads again below the highest value, as Postgres takes it. */
export type Lookback =
  | { type: "timestamp"; interval: string }
  | { type: "date"; days: number }
  | { type: "integer"; by: number };

/**
 * An incremental model's `by` and `lookback` against the type its column has, which is known once
 * Postgres describes the SELECT (at deploy) or reads the table (at a run): the lookback a run
 * reads again, or the problems, each with the field it is about. `type` is the table's column type
 * (`timestamp`, `date`, `integer`, `number`, `text`…), and `shown` how Postgres writes it.
 */
export function incrementalLookback(
  incremental: NonNullable<ModelBody["incremental"]>,
  type: string,
  shown = type,
): { lookback: Lookback; problems: [] } | { problems: { field: string; message: string }[] } {
  const { by, lookback } = incremental;
  if (!(INCREMENTAL_TYPES as readonly string[]).includes(type)) {
    return {
      problems: [
        {
          field: "/body/incremental/by",
          message: `${codeSpan(String(by))} is ${shown}. A model reads past the highest value of a timestamp, a date or an integer column: choose one of those, or cast it, as ${codeSpan(`${by}::date`)}.`,
        },
      ],
    };
  }
  const refuse = (message: string) => ({
    problems: [{ field: "/body/incremental/lookback", message }],
  });
  if (type === "integer") {
    if (lookback === undefined) {
      return refuse(
        `${codeSpan(String(by))} is an integer, which has no lookback of its own: say how far below the highest value a run reads again, for rows that arrive late, as \`lookback: 1000\`.`,
      );
    }
    if (typeof lookback !== "number") {
      return refuse(
        `${codeSpan(String(by))} is an integer, so its lookback is a number, as \`lookback: 1000\`, not "${literal(String(lookback))}".`,
      );
    }
    return { lookback: { type: "integer", by: lookback }, problems: [] };
  }
  const parts = typeof lookback === "string" ? lookbackParts(lookback) : undefined;
  if (lookback !== undefined && !parts) {
    return refuse(
      `${codeSpan(String(by))} is a ${type}, so its lookback is a duration, as \`lookback: 2 days\`${type === "timestamp" ? " or `6 hours`" : ""}, not ${JSON.stringify(lookback)}.`,
    );
  }
  const { amount, unit } = parts ?? { amount: 1, unit: "day" as const };
  if (type === "date") {
    if (unit !== "day" && unit !== "week") {
      return refuse(
        `${codeSpan(String(by))} is a date, which has no hours: look back by days, as \`lookback: 2 days\`.`,
      );
    }
    return {
      lookback: { type: "date", days: unit === "week" ? amount * 7 : amount },
      problems: [],
    };
  }
  return { lookback: { type: "timestamp", interval: `${amount} ${unit}s` }, problems: [] };
}

/**
 * The circles among the models, each as the paths in it in the order they read each other: in
 * `[a, b, c]`, b reads a, c reads b and a reads c. Found as Tarjan's strongly connected parts.
 */
function circlesOf(paths: readonly string[], edges: readonly { from: string; to: string }[]) {
  const next = new Map<string, string[]>();
  for (const edge of edges) next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const parts: string[][] = [];
  let counter = 0;
  const visit = (path: string) => {
    index.set(path, counter);
    low.set(path, counter);
    counter++;
    stack.push(path);
    onStack.add(path);
    for (const to of next.get(path) ?? []) {
      if (!index.has(to)) {
        visit(to);
        low.set(path, Math.min(low.get(path) ?? 0, low.get(to) ?? 0));
      } else if (onStack.has(to)) {
        low.set(path, Math.min(low.get(path) ?? 0, index.get(to) ?? 0));
      }
    }
    if (low.get(path) === index.get(path)) {
      const part: string[] = [];
      let top: string | undefined;
      do {
        top = stack.pop();
        if (top === undefined) break;
        onStack.delete(top);
        part.push(top);
      } while (top !== path);
      if (part.length > 1) parts.push(part);
    }
  };
  for (const path of [...paths].sort()) if (!index.has(path)) visit(path);
  // Each part in the order its models read each other, from its first path.
  return parts.map((part) => {
    const members = new Set(part);
    const start = [...part].sort()[0] as string;
    const circle = [start];
    const visited = new Set(circle);
    let at = start;
    for (;;) {
      const to = (next.get(at) ?? []).filter((one) => members.has(one)).sort();
      const onward = to.find((one) => !visited.has(one));
      if (onward === undefined) break;
      circle.push(onward);
      visited.add(onward);
      at = onward;
    }
    return circle;
  });
}

/** The paths in an order where each comes after the models it reads, and by path otherwise. */
function orderOf(paths: readonly string[], edges: readonly { from: string; to: string }[]) {
  const included = new Set(paths);
  const waiting = new Map(paths.map((path) => [path, 0]));
  for (const edge of edges) {
    if (included.has(edge.from) && included.has(edge.to)) {
      waiting.set(edge.to, (waiting.get(edge.to) ?? 0) + 1);
    }
  }
  const ready = paths.filter((path) => waiting.get(path) === 0).sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const path = ready.shift() as string;
    order.push(path);
    for (const edge of edges) {
      if (edge.from !== path || !included.has(edge.to)) continue;
      const left = (waiting.get(edge.to) ?? 0) - 1;
      waiting.set(edge.to, left);
      if (left === 0) {
        ready.push(edge.to);
        ready.sort();
      }
    }
  }
  return order;
}

/**
 * The models of a set of manifests, as `checkModels` takes them, and the tables they may read:
 * the custom tables among the manifests, and any the caller knows of beside them.
 */
export function modelsOf(
  manifests: readonly Pick<BundleManifest, "kind" | "path" | "body">[],
  options: {
    /** The place of each model read from a file, by its path. */
    places?: ReadonlyMap<string, ModelPlace>;
    /** The file each model is kept in, by its path, when its lines are not known. */
    files?: ReadonlyMap<string, string>;
    /** Custom tables there are beside the manifests: a workspace's, which a bundle need not carry. */
    tables?: Iterable<string>;
    /** Models there are beside the manifests, whose derived tables may be read. */
    models?: Iterable<string>;
    /** The manifests are a repository's: see `ModelScope.repository`. */
    repository?: boolean;
  } = {},
): { models: ModelInput[]; scope: ModelScope } {
  const models = manifests
    .filter((manifest) => manifest.kind === MODEL_KIND)
    .map((manifest) => {
      const place = options.places?.get(manifest.path);
      const file = options.files?.get(manifest.path);
      return {
        path: manifest.path,
        body: manifest.body as unknown as ModelBody,
        ...(place ? { place } : file !== undefined ? { file } : {}),
      };
    });
  // What the manifests say of a path is what it is: what is beside them only fills the rest.
  const paths = new Set(manifests.map((manifest) => manifest.path));
  const tables = new Set([
    ...manifests.filter((manifest) => manifest.kind === "table").map((manifest) => manifest.path),
    ...[...(options.tables ?? [])].filter((path) => !paths.has(path)),
  ]);
  const beside = [...(options.models ?? [])].filter((path) => !paths.has(path));
  // The data sources an extract may name: the ones the manifests declare.
  const sources = new Set(
    manifests.filter((manifest) => manifest.kind === "data_source").map((one) => one.path),
  );
  return {
    models,
    scope: {
      tables,
      sources,
      ...(beside.length > 0 ? { models: new Set(beside) } : {}),
      ...(options.repository ? { repository: true } : {}),
    },
  };
}
