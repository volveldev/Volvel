import { CompiledQuery, sql } from "@volvel/db";
import {
  type ColumnType,
  codeSpan,
  conversionSql,
  type DescribedSourceTable,
  type HISTORY_COLUMNS,
  isCodeModel,
  isExtractModel,
  MODEL_TEST_THIS,
  type ModelBody,
  type ModelExtract,
  type ModelTest,
  outputColumns,
  type SourceConversion,
  type SourceTypeAnswer,
  sourceColumnType,
  type TableBody,
  type TableColumn,
  untypedOutputField,
} from "@volvel/manifest";
import {
  type CheckedQuery,
  checkModels,
  checkQuery,
  type DirectTable,
  describedColumnProblems,
  extractShape,
  holdQuery,
  incrementalLookback,
  QueryRefused,
} from "@volvel/sql";
import type { ProblemIssue } from "../../problem.js";
import type { Trx } from "../audit.js";
import { badRequest } from "../errors.js";
import type { AppliedResource } from "../kinds.js";
import { modelIssue } from "../models.js";
import {
  applyTable,
  type DerivedTable,
  loadCatalog,
  type TableKey,
  workspaceSchema,
} from "./apply.js";
import type { CatalogTable, Step } from "./plan.js";
import { querySchema } from "./query/view-name.js";

/**
 * A model's derived table (decision 0013): a custom table whose columns are the ones its SELECT
 * gives. At deploy, in the deploy's transaction and the tenant's data store, Postgres describes
 * the SELECT, rebuilt to read its inputs where their rows are (decision 0012, section 2). The
 * description becomes a table's definition, and the table is changed to it by the same steps as
 * any table, with one difference: a type change that is not a widening retires the column, its
 * values kept, and adds it again, for the model's next run to fill.
 */

/** The columns every table has of its own, in front of the ones a definition gives. */
export const SYSTEM = ["id", "created_at", "updated_at"];

/** The temporary view a SELECT is described through: made and dropped in the deploy's transaction. */
const DESCRIBED = "vx_model_described";

/** A column of the SELECT, as Postgres describes it. */
export interface DescribedColumn {
  name: string;
  /** `pg_type.typname` of its base type: `int8`, `_text` for an array of text. */
  type: string;
  /** As Postgres writes the type for a person: `bigint`, `text[]`. */
  shown: string;
  /** `pg_type.typtype` of its base type: `e` for an enum. */
  typtype: string;
  /** `pg_type.typcategory` of its base type: `A` for an array. */
  category: string;
  /** The domain's own name, for a column whose type is a domain. */
  domain?: string;
}

/**
 * A column of a derived table to be, from either form of model: a SQL model's as Postgres
 * describes its SELECT, a code model's as its declared output gives it through the one map.
 */
export interface TypedColumn {
  name: string;
  /** The column type it becomes. None when no column can hold it: `unheld` says why. */
  type?: ColumnType;
  /** Its type as a person reads it: `bigint`, `text[]`, `integer`. */
  shown: string;
  /** Why no column can hold it, with what to write instead. */
  unheld?: string;
  /** Where a problem with it is said: `/body/sql`, or the output's property. */
  field: string;
}

/**
 * A SQL model's column, as Postgres described it, typed by the one type map (decision 0018 §6):
 * a type the map takes as it is becomes its column; one it converts is refused, with the
 * conversion to write in the SELECT, which an extract applies itself.
 */
export const fromSelect = (column: DescribedColumn): TypedColumn => {
  const answer = sourceColumnType(column);
  return {
    name: column.name,
    shown: column.shown,
    field: "/body/sql",
    ...(answer.type && !answer.conversion
      ? { type: answer.type }
      : { unheld: unheld(column, answer) }),
  };
};

/**
 * A code model's columns: its declared output's properties, in their order, through the one map
 * (decision 0017, section 2). Read from the manifest: no worker and no SELECT.
 */
export function outputTyped(body: ModelBody): TypedColumn[] {
  return outputColumns(body.output).map((column) => ({
    name: column.name,
    shown: column.type ?? "no type",
    field: `/body/output/properties/${column.name}`,
    ...(column.type
      ? { type: column.type }
      : { unheld: column.problem ?? untypedOutputField(column.name) }),
  }));
}

/**
 * An extract's columns: its source table's, as a worker last read them, through the one type map
 * (decision 0018 §6). Refused, every problem at once, when what it names is not there.
 */
export function extractTyped(
  path: string,
  body: ModelBody & { extract: ModelExtract },
  source: DescribedSourceTable,
): TypedColumn[] {
  const shape = extractShape(body.extract, source);
  if (shape.problems.length > 0) {
    throw badRequest(
      `The model "${path}" cannot build its table.`,
      shape.problems.map((problem) => issue(path, problem.field, problem.message)),
    );
  }
  return shape.columns.map((column) => ({
    name: column.name,
    type: column.type,
    shown: column.sourceType,
    field: "/body/extract",
  }));
}

/** Why a column of a type the table cannot hold is refused, with what to write instead. */
function unheld(column: DescribedColumn, answer: SourceTypeAnswer): string {
  // A column's name is the source's or the SELECT's: each is shown as itself (`codeSpan`).
  const write = (conversion: SourceConversion) => codeSpan(conversionSql(column.name, conversion));
  const name = codeSpan(column.name);
  const shown = column.shown;
  if (answer.conversion === "zone") {
    return `${name} is a time without a time zone. Say which time zone it is in: ${write("zone")}.`;
  }
  if (!answer.conversion) {
    return `${name} is ${shown}, which a table's column cannot hold. Leave it out of the SELECT, or cast it, as ${codeSpan(`encode(${column.name}, 'hex')`)} for text.`;
  }
  const cast =
    answer.conversion === "json"
      ? `${write("json")} for a json column, or ${codeSpan(`array_to_string(${column.name}, ', ')`)} for text`
      : write(answer.conversion);
  return `${name} is ${shown}, which a table's column cannot hold. Cast it, as ${cast}.`;
}

/** An issue of a model's deploy, in the shape of a model's other problems (`modelIssue`). */
const issue = (path: string, field: string, message: string): ProblemIssue =>
  modelIssue({ model: path, field, message });

/**
 * Each table of the catalog as a model reads it: straight from its rows, with its live columns
 * under the names they have now (decision 0012, section 2).
 */
export function directTables(
  catalog: readonly CatalogTable[],
  workspaceId: string,
): Map<string, DirectTable> {
  const schema = workspaceSchema(workspaceId);
  return new Map(
    catalog
      .filter((table) => table.status === "active")
      .map((table) => [
        table.name,
        {
          schema,
          table: table.physicalName,
          columns: [
            ...SYSTEM.map((name) => ({ name, physical: name })),
            ...table.columns
              .filter((column) => column.status === "active")
              .map((column) => ({ name: column.name, physical: column.physicalName })),
          ],
        },
      ]),
  );
}

/**
 * A model's SELECT checked and written again to read its inputs where their rows are. Refused
 * with the query's own words when it names what the workspace does not have.
 */
export async function rebuiltSelect(
  path: string,
  body: ModelBody,
  catalog: readonly CatalogTable[],
  workspaceId: string,
): Promise<CheckedQuery> {
  if (body.sql === undefined) {
    // A code model's rows come from its code, run on a worker (#517), never from a SELECT here.
    throw badRequest("The model is not valid.", [
      modelIssue({
        model: path,
        field: "/body/sql",
        message: isExtractModel(body)
          ? "An extract's rows are its data source's table, read by a worker: it has no SELECT."
          : "A code model's rows come from its code, run on a worker: it has no SELECT.",
      }),
    ]);
  }
  const direct = directTables(catalog, workspaceId);
  try {
    const checked = await checkQuery(body.sql, {
      schema: querySchema(workspaceId),
      tables: new Set(direct.keys()),
      direct,
    });
    return checked;
  } catch (error) {
    if (!(error instanceof QueryRefused)) throw error;
    // Said as the one model check says it, with the names it may have meant.
    const { problems } = await checkModels([{ path, body }], { tables: new Set(direct.keys()) });
    throw badRequest(
      "The model is not valid.",
      problems.length > 0
        ? problems.map(modelIssue)
        : [
            modelIssue({
              model: path,
              field: "/body/sql",
              message: error.message.replace("A query reads", "A model's SQL reads"),
              ...(error.line !== undefined && error.column !== undefined
                ? { sql: { line: error.line, column: error.column } }
                : {}),
            }),
          ],
    );
  }
}

/**
 * A model's SQL test checked and written again to run (#629): `this` is the model's derived table,
 * read where its rows are and, with `where`, only the rows the run is writing, which the condition
 * (the platform's own text, calling the table `vx_t`) picks; any other name is a table the model
 * may read, read directly as the model's SELECT reads it (decision 0012 §2). Refused with the
 * query's own words, at the test's field.
 */
export async function rebuiltTest(
  path: string,
  index: number,
  test: Extract<ModelTest, { type: "sql" }>,
  catalog: readonly CatalogTable[],
  table: CatalogTable,
  workspaceId: string,
  where?: string,
): Promise<CheckedQuery> {
  const direct = directTables(
    catalog.filter((one) => one.id !== table.id),
    workspaceId,
  );
  const own = directTables([table], workspaceId).get(table.name) as DirectTable;
  direct.set(MODEL_TEST_THIS, where === undefined ? own : { ...own, where });
  const field = `/body/tests/${index}/sql`;
  let checked: CheckedQuery;
  try {
    checked = await checkQuery(test.sql, {
      schema: querySchema(workspaceId),
      tables: new Set(direct.keys()),
      direct,
    });
  } catch (error) {
    if (!(error instanceof QueryRefused)) throw error;
    throw badRequest("The model is not valid.", [
      modelIssue({
        model: path,
        field,
        message: error.message.replace("A query reads", "A test's SQL reads"),
        ...(error.line !== undefined && error.column !== undefined
          ? { sql: { line: error.line, column: error.column } }
          : {}),
      }),
    ]);
  }
  if (checked.parameters > 0) {
    throw badRequest("The model is not valid.", [
      issue(
        path,
        field,
        `A test is given nothing when it runs, so its SQL takes no parameters: it uses $${checked.parameters}.`,
      ),
    ]);
  }
  return checked;
}

/**
 * Each of a model's SQL tests described by Postgres against its derived table as the deploy left
 * it, in the deploy's transaction (#629): a test that names a column the table does not have, or
 * that Postgres cannot run for any other reason, refuses the deploy in Postgres's words, as a
 * model's SQL does. Nothing is read.
 */
async function describeTests(trx: Trx, resource: AppliedResource, body: ModelBody): Promise<void> {
  const tests = (body.tests ?? []).flatMap((test, index) =>
    test.type === "sql" ? [{ test, index }] : [],
  );
  if (tests.length === 0) return;
  const catalog = (await loadCatalog(trx, resource.workspaceId)).filter(
    (one) => one.status === "active",
  );
  const table = catalog.find((one) => one.name === resource.path);
  if (!table) return;
  const issues: ProblemIssue[] = [];
  for (const { test, index } of tests) {
    const checked = await rebuiltTest(
      resource.path,
      index,
      test,
      catalog,
      table,
      resource.workspaceId,
    );
    // In a savepoint: a test Postgres refuses must not end the deploy's transaction before every
    // test is said.
    await sql`savepoint vx_test_described`.execute(trx);
    try {
      await describeSelect(trx, checked.sql);
      await sql`release savepoint vx_test_described`.execute(trx);
    } catch (error) {
      await sql`rollback to savepoint vx_test_described`.execute(trx);
      await sql`release savepoint vx_test_described`.execute(trx);
      const { message } = error as { message?: string };
      issues.push(
        issue(
          resource.path,
          `/body/tests/${index}/sql`,
          `Postgres cannot run the test \`${test.name}\`: ${message ?? "it failed"}.`,
        ),
      );
    }
  }
  if (issues.length > 0) {
    throw badRequest(`The model "${resource.path}" cannot build its table.`, issues);
  }
}

/**
 * The columns a SELECT gives, named and typed as Postgres describes them, through a temporary
 * view made and dropped in the caller's transaction. Making a view analyses the statement and
 * runs none of it, so nothing is read and nothing a row would raise is raised.
 */
async function describe(trx: Trx, path: string, select: string): Promise<DescribedColumn[]> {
  try {
    return await describeSelect(trx, select);
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    // A name given twice cannot be a view's column, as it cannot be a table's.
    const said =
      code === "42701"
        ? `${(message ?? "").replace(/^column "([^"]+)" specified more than once$/, "The SELECT gives `$1` twice")}. Name one of them otherwise with AS.`
        : `Postgres cannot run it: ${message ?? "it failed"}.`;
    throw badRequest(`The model "${path}" cannot build its table.`, [
      issue(path, "/body/sql", said),
    ]);
  }
}

/**
 * The columns a SELECT gives, as `describe` reads them, with Postgres's own error when it refuses
 * the SELECT: a change in a data source is checked against the models downstream this way
 * (decision 0026 §5), against stand-in tables in `pg_temp`.
 */
export async function describeSelect(trx: Trx, select: string): Promise<DescribedColumn[]> {
  // Its names are read as a query's are when it runs (run.ts): Postgres's own functions only, not
  // another schema's of the same name. The transaction's search path is put back after.
  const before = await sql<{ path: string }>`select current_setting('search_path') as path`.execute(
    trx,
  );
  await sql`select set_config('search_path', 'pg_catalog', true)`.execute(trx);
  try {
    return await describedSelect(trx, select);
  } finally {
    // When the SELECT is refused the transaction is over, and its setting goes with it.
    await sql`select set_config('search_path', ${before.rows[0]?.path ?? ""}, true)`
      .execute(trx)
      .catch(() => {});
  }
}

async function describedSelect(trx: Trx, select: string): Promise<DescribedColumn[]> {
  await sql`drop view if exists pg_temp.${sql.id(DESCRIBED)}`.execute(trx);
  // The SELECT is the one `checkQuery` wrote again from its tree, as a query runs it (run.ts),
  // held whole in its place (`holdQuery`).
  await trx.executeQuery(
    CompiledQuery.raw(
      await holdQuery(
        select,
        (query) => `create temporary view "${DESCRIBED}" as select * from (${query}) as vx_m`,
      ),
    ),
  );
  const described = await sql<DescribedColumn>`
    select a.attname::text as name, coalesce(bt.typname, t.typname)::text as type,
      format_type(a.atttypid, a.atttypmod) as shown,
      coalesce(bt.typtype, t.typtype)::text as typtype,
      coalesce(bt.typcategory, t.typcategory)::text as category,
      case when t.typtype = 'd' then t.typname::text end as domain
    from pg_attribute a join pg_type t on t.oid = a.atttypid
    -- A domain is read as its base type, as the one type map reads a source's column.
    left join pg_type bt on t.typtype = 'd' and bt.oid = t.typbasetype
    where a.attrelid = ${`pg_temp.${DESCRIBED}`}::regclass and a.attnum > 0 and not a.attisdropped
    order by a.attnum
  `.execute(trx);
  await sql`drop view pg_temp.${sql.id(DESCRIBED)}`.execute(trx);
  return described.rows;
}

/**
 * What a model's derived table is to be, from its SELECT as described: each column typed as the
 * table types it, with the model's notes, references, rules, display and indexes. Every problem is
 * said at once, in the words `checkModels` uses for the same ones.
 */
export function derivedBody(
  path: string,
  body: ModelBody,
  described: readonly TypedColumn[],
): TableBody {
  const issues: ProblemIssue[] = describedColumnProblems(
    { path, body },
    described.map((column) => column.name),
  ).map(modelIssue);
  const columns: Record<string, TableColumn> = {};
  for (const column of described) {
    if (columns[column.name] || SYSTEM.includes(column.name)) continue;
    const type = column.type;
    if (!type) {
      issues.push(issue(path, column.field, column.unheld ?? `\`${column.name}\` has no type.`));
      continue;
    }
    const note = body.columns?.[column.name];
    const references = note?.references;
    if (references !== undefined && type !== "uuid") {
      issues.push(
        issue(
          path,
          `/body/columns/${column.name}/references`,
          `\`${column.name}\` is ${column.shown}: only a uuid column holds the IDs of another table's rows.`,
        ),
      );
    }
    columns[column.name] = {
      type: references !== undefined && type === "uuid" ? "reference" : type,
      ...(note?.description ? { description: note.description } : {}),
      // A derived table never stops a row of what it reads being deleted (decision 0013, 5).
      ...(references !== undefined && type === "uuid"
        ? { references, onDelete: "set_null" as const }
        : {}),
    };
  }
  if (body.writeMode === "history") {
    const at = body.history?.at;
    const dated = at === undefined ? undefined : described.find((column) => column.name === at);
    if (dated?.type && dated.type !== "timestamp" && dated.type !== "date") {
      issues.push(
        issue(
          path,
          "/body/history/at",
          `\`${at}\` is ${dated.shown}: a change is dated by a timestamp or a date column.`,
        ),
      );
    }
    // Written by the platform, after the SELECT's columns: catalog columns, so every reader of
    // the table's columns has them with nothing new (decision 0020 §2).
    Object.assign(columns, historyColumns());
  }
  if (body.incremental) {
    // Its type is known only now: a timestamp, a date or an integer, with a lookback that fits it.
    const by = described.find((column) => column.name === body.incremental?.by);
    const type = by?.type;
    if (by && type) {
      const found = incrementalLookback(body.incremental, type, by.shown);
      for (const problem of found.problems)
        issues.push(issue(path, problem.field, problem.message));
      // A partition is a range of days of `by` (decision 0021 §1).
      if (
        body.partition &&
        found.problems.length === 0 &&
        type !== "timestamp" &&
        type !== "date"
      ) {
        issues.push(
          issue(
            path,
            "/body/partition",
            `\`${by.name}\` is ${by.shown}, and a partition is a range of days: partition a model whose \`incremental.by\` is a date or a timestamp, or take \`partition\` out.`,
          ),
        );
      }
    }
  }
  if (issues.length > 0) {
    throw badRequest(`The model "${path}" cannot build its table.`, issues);
  }
  const indexes = modelIndexes(body);
  return {
    columns,
    ...(body.description ? { description: body.description } : {}),
    ...(body.rules ? { policy: body.rules } : {}),
    ...(indexes.length > 0 ? { indexes } : {}),
    ...(body.display ? { display: body.display } : {}),
    ...(body.renamedFrom ? { renamedFrom: body.renamedFrom } : {}),
  };
}

/** The three columns of a history model's table, as the table defines them (decision 0020 §2). */
export function historyColumns(): Record<HistoryColumn, TableColumn> {
  return {
    valid_from: {
      type: "timestamp",
      description: "When this version began to be true. Set by Volvel.",
    },
    valid_to: {
      type: "timestamp",
      description:
        "When this version stopped being true; empty while it is current. Set by Volvel.",
    },
    is_current: {
      type: "boolean",
      required: true,
      description: "Whether this is the key's current version. Set by Volvel.",
    },
  };
}

type HistoryColumn = (typeof HISTORY_COLUMNS)[number];

/**
 * What a history model's table holds in the rows already there when its three columns are added:
 * a merge or another mode becoming a history (decision 0020 §10). Each is a constant default, so
 * Postgres adds the column without writing a row; the default is dropped again at once.
 */
export const HISTORY_FILL: NonNullable<DerivedTable["fill"]> = {
  valid_from: "now",
  is_current: "true",
};

/**
 * The indexes a model's derived table keeps: the ones it lists, and for an incremental model one
 * on its `by`, which serves the `max` each run reads, a replace's delete of its window, and the
 * models that read the table by it (decision 0019 §3). Read at deploy and at an import's restore.
 */
export function modelIndexes(body: Pick<ModelBody, "indexes" | "incremental">): string[][] {
  const listed = body.indexes ?? [];
  const by = body.incremental?.by;
  if (!by || listed.some((one) => one.length === 1 && one[0] === by)) return listed;
  return [...listed, [by]];
}

/**
 * Creates or changes a model's derived table to what its SELECT gives now, in the caller's
 * transaction and data store. The tables it reads, and the derived tables of the models it
 * reads, must be in place first: a deploy applies models in the graph's order, after tables.
 */
export async function applyDerivedTable(
  trx: Trx,
  role: string,
  resource: AppliedResource,
  /** For an extract: its source table as a worker last read it (decision 0018 §5). */
  source?: DescribedSourceTable,
): Promise<Step[]> {
  const body = resource.body as unknown as ModelBody;
  let typed: TypedColumn[];
  if (isExtractModel(body)) {
    // An extract's columns are its source table's, as a worker last read them: the control plane
    // never reads the source itself (decision 0018).
    if (!source) throw new Error(`No description of the source table of ${resource.path}.`);
    typed = extractTyped(resource.path, body, source);
  } else if (isCodeModel(body)) {
    // A code model's columns are on its manifest: the deploy waits on no worker (decision 0017).
    typed = outputTyped(body);
  } else {
    const catalog = await loadCatalog(trx, resource.workspaceId);
    // Its own table is not one it reads: `checkModels` refuses a model that reads itself.
    const inputs = catalog.filter(
      (table) => table.name !== resource.path && table.resourceId !== resource.id,
    );
    const select = await rebuiltSelect(resource.path, body, inputs, resource.workspaceId);
    typed = (await describe(trx, resource.path, select.sql)).map(fromSelect);
  }
  const table = derivedBody(resource.path, body, typed);
  const steps = await applyTable(trx, role, resource, {
    body: table,
    key: modelKey(body),
    ...(body.writeMode === "history" ? { fill: HISTORY_FILL } : {}),
  });
  // Its SQL tests are described against the table as it now is (#629).
  await describeTests(trx, resource, body);
  return steps;
}

/**
 * A model's key as its table's unique index holds it: a merge's on every row, a history's among
 * its current versions (decision 0020 §2). Read at deploy and at an import's restore.
 */
export function modelKey(body: Pick<ModelBody, "writeMode" | "mergeKey">): TableKey | null {
  const mode = body.writeMode ?? "replace";
  if ((mode !== "merge" && mode !== "history") || !body.mergeKey) return null;
  return {
    columns: body.mergeKey,
    ...(mode === "history" ? { current: "is_current" satisfies HistoryColumn } : {}),
  };
}

/**
 * The columns of a model's SELECT that Postgres gives as `numeric` and its table keeps as a
 * `number` (owner, 0.10): said in the deploy review, since a number keeps about 15 significant
 * digits. Described again as the deploy described them, in the caller's transaction, once every
 * table is in place.
 */
export async function numericColumns(
  trx: Trx,
  path: string,
  body: ModelBody,
  workspaceId: string,
): Promise<string[]> {
  // A code model's numbers are declared as numbers: nothing is narrowed from a numeric. An
  // extract's are said with its other columns' lines (`extractShape`).
  if (isCodeModel(body) || isExtractModel(body)) return [];
  const catalog = await loadCatalog(trx, workspaceId);
  const inputs = catalog.filter((table) => table.name !== path);
  const select = await rebuiltSelect(path, body, inputs, workspaceId);
  const described = await describe(trx, path, select.sql);
  return described.filter((column) => column.type === "numeric").map((column) => column.name);
}
