import { CompiledQuery, sql } from "@volvel/db";
import {
  MODEL_SQL_TEST_SAMPLE,
  MODEL_TEST_THIS,
  type ModelBody,
  type ModelTest,
} from "@volvel/manifest";
import { type CheckedQuery, checkQuery, holdQuery, QueryRefused } from "@volvel/sql";
import { HttpError } from "../../errors.js";
import type { RequestContext } from "../../http.js";
import type { Kernel } from "../../kernel.js";
import { testProblems } from "../../models.js";
import { currentColumnOf, loadCatalog, workspaceSchema } from "../apply.js";
import { type DataScope, scopeFor, withData } from "../rows.js";
import { reader } from "./reader.js";
import { readColumns, runQuery } from "./run.js";
import { viewName } from "./view-name.js";
import { ensureQueryViews, queryTables } from "./views.js";

/**
 * A model's tests tried on its preview (#669): each over the whole result of its SELECT, as the
 * caller reads it (their row rules), with `this` bound to that result, in a transaction that can
 * only read. Nothing is written. Each test is one statement of its own, in a savepoint, with the
 * SELECT as its CTE: one bad test is said on that test and the others still answer, and the time
 * left is known before each one, so a preview past the instance's SQL time limit says which
 * tests did not run. Every statement sees the one snapshot the transaction took.
 *
 * A test is counted as a run's `runTest` counts it on a replace's rows: the rows that break it
 * (for `unique`, the values held by more than one row), and the first few of them.
 */

/** What one test found on the preview. */
export interface PreviewTestResult {
  /** Where the test is in the list it was given in. */
  index: number;
  type: ModelTest["type"];
  /** A SQL test's name. */
  name?: string;
  passed: boolean;
  /** The rows that break it; for `unique`, the values held by more than one row. */
  broke: number;
  /** The first of them, up to `MODEL_SQL_TEST_SAMPLE`, each by its columns. */
  examples: Record<string, unknown>[];
  /** Why the test could not be answered: the deploy's refusal, or Postgres's words. */
  error: string | null;
  /** Whether it ran: false when the time limit was reached before it, or a refusal kept it from running. */
  ran: boolean;
}

export interface PreviewTestsRequest {
  tenantId: string;
  workspaceId: string;
  /** Who is asking, as a row read would be told. */
  scope: DataScope;
  /** The model's path, when it has one: the deploy's words name it. */
  path?: string | undefined;
  /** The model's SQL, as it was given, for the deploy's check of its tests. */
  text: string;
  /** The model's SELECT as the preview ran it, written again to read the workspace's views. */
  select: string;
  /** The columns its result gives. */
  columns: readonly string[];
  tests: readonly ModelTest[];
  /** Refuses, by throwing, when the caller may not read this table. */
  mayRead(table: { name: string; resourceId: string | null }): Promise<void>;
  /** When the preview's time is up, as `performance.now()` counts. */
  deadline: number;
}

/** The path a preview given none is checked under: one a model's path is unlikely to be. */
const NO_PATH = "vx_preview";
/** Less time than this left, and a test is not started: it could not finish. */
const LEAST_MS = 50;
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;
const THIS = q(MODEL_TEST_THIS);
/** Postgres's code for a statement stopped by its time limit. */
const CANCELED = "57014";

/** A test in a few words, for the audit log and the assistant: never its rows. */
export function testLabel(test: ModelTest): string {
  switch (test.type) {
    case "sql":
      return test.name;
    case "unique":
      return `unique (${test.columns.join(", ")})`;
    case "references":
      return `references ${test.column} → ${test.table}.${test.to ?? "id"}`;
    default:
      return `${test.type} ${test.column}`;
  }
}

interface Planned {
  /** The statement's text over `"this"`, giving `n` and `r` (a row as JSON text). */
  text: string;
  parameters: unknown[];
  /** For `references`: the same statement comparing the two columns as text, for two types `=` cannot compare. */
  asText?: { text: string; parameters: unknown[] };
  /** For `unique`: each row is a value and how many rows hold it. */
  unique?: boolean;
}

export async function previewTests(
  kernel: Kernel,
  request: PreviewTestsRequest,
): Promise<PreviewTestResult[]> {
  const path = request.path ?? NO_PATH;
  const results: PreviewTestResult[] = request.tests.map((test, index) => ({
    index,
    type: test.type,
    ...(test.type === "sql" ? { name: test.name } : {}),
    passed: false,
    broke: 0,
    examples: [],
    error: null,
    ran: false,
  }));
  const refuse = (index: number, error: string) => {
    const result = results[index] as PreviewTestResult;
    result.error = error;
  };

  // The deploy's own check first, in its words: a SQL test that writes, calls what a query may
  // not, reads a table the model may not, or does not read `this`; a column the SELECT lacks.
  const refused = await testProblems(kernel.db, request.workspaceId, {
    path,
    body: { sql: request.text, tests: [...request.tests] } as ModelBody,
  });
  for (const [index, messages] of refused) refuse(index, messages.join(" "));

  const store = await kernel.data.forTenant(request.tenantId);
  const views = await queryTables(store.owner, request.workspaceId);
  const byView = new Map([...views.tables.keys()].map((one) => [viewName(one), one]));
  const viewOf = (table: string) => `${q(views.schema)}.${q(viewName(table))}`;
  const columns = new Set(request.columns);
  const reads = new Set<string>();
  const catalog = request.tests.some((test) => test.type === "references")
    ? await loadCatalog(store.owner, request.workspaceId)
    : [];

  const planned = new Map<number, Planned>();
  for (const [index, test] of request.tests.entries()) {
    if (refused.has(index)) continue;
    try {
      planned.set(index, await plan(test));
    } catch (error) {
      if (error instanceof HttpError) refuse(index, error.message);
      else if (error instanceof QueryRefused) {
        refuse(index, error.message.replace("A query reads", "A test's SQL reads"));
      } else throw error;
    }
  }

  async function plan(test: ModelTest): Promise<Planned> {
    const named = (column: string) => {
      if (!columns.has(column)) {
        throw new HttpError(
          400,
          "validation_failed",
          `A test names "${column}", which the SELECT gives no column for.`,
        );
      }
      return `vx_t.${q(column)}`;
    };
    const read = async (table: string) => {
      await request.mayRead({
        name: table,
        resourceId: views.tables.get(table)?.resourceId ?? null,
      });
      reads.add(table);
    };
    const rows = (where: string) =>
      `select count(*) over () as n, row_to_json(vx_t)::text as r from ${THIS} as vx_t where ${where} limit ${MODEL_SQL_TEST_SAMPLE}`;
    switch (test.type) {
      case "sql": {
        // `this` is the SELECT's result, defined around the test; any other name is a table the
        // caller may read, through its view, with their row rules.
        const checked: CheckedQuery = await checkQuery(test.sql, {
          schema: views.schema,
          tables: new Set(byView.keys()),
          defined: new Set([MODEL_TEST_THIS]),
        });
        for (const name of checked.tables) await read(byView.get(name) ?? name);
        return {
          text: await holdQuery(
            checked.sql,
            (query) =>
              `select count(*) over () as n, row_to_json(vx_s)::text as r from (${query}) as vx_s limit ${MODEL_SQL_TEST_SAMPLE}`,
          ),
          parameters: [],
        };
      }
      case "not_null":
        return { text: rows(`${named(test.column)} is null`), parameters: [] };
      case "accepted_values": {
        // As a run tests it: a number is matched as a number (1 is 1.0), and any value by how it is written.
        const column = named(test.column);
        return {
          text: rows(
            `${column} is not null and not (${column}::text = any($1::text[]) or $2::jsonb @> jsonb_build_array(to_jsonb(${column})))`,
          ),
          parameters: [test.values.map(String), JSON.stringify(test.values)],
        };
      }
      case "unique": {
        const keys = test.columns.map(named);
        const pairs = test.columns.map((name, at) => `${literal(name)}, ${keys[at]}`).join(", ");
        return {
          text: `select count(*) over () as n, json_build_object(${pairs})::text as r, count(*) as times from ${THIS} as vx_t group by ${keys.join(", ")} having count(*) > 1 order by count(*) desc limit ${MODEL_SQL_TEST_SAMPLE}`,
          parameters: [],
          unique: true,
        };
      }
      case "references": {
        const column = named(test.column);
        const other = catalog.find((one) => one.status === "active" && one.name === test.table);
        const to = test.to ?? "id";
        const system = to === "id" || to === "created_at" || to === "updated_at";
        const toColumn = system
          ? to
          : other?.columns.find((one) => one.status === "active" && one.name === to)?.name;
        if (!other || !toColumn || !views.tables.has(other.name)) {
          throw new HttpError(
            400,
            "validation_failed",
            other
              ? `A test of "${test.column}" names "${test.table}"'s "${to}", which that table has no column for.`
              : `A test of "${test.column}" names "${test.table}", which the workspace has no table for.`,
          );
        }
        await read(other.name);
        // A reference to a history's table is to its current versions, as a run's is.
        const current = await currentColumnOf(
          store.owner,
          workspaceSchema(request.workspaceId),
          other.physicalName,
        );
        const currentName = current
          ? other.columns.find((one) => one.physicalName === current)?.name
          : undefined;
        const theirs = `vx_o.${q(toColumn)}`;
        const exists = (left: string, right: string) =>
          rows(
            `${column} is not null and not exists (select 1 from ${viewOf(other.name)} as vx_o where ${left} = ${right}${currentName ? ` and vx_o.${q(currentName)}` : ""})`,
          );
        return {
          text: exists(theirs, column),
          parameters: [],
          asText: { text: exists(`${theirs}::text`, `${column}::text`), parameters: [] },
        };
      }
    }
  }

  if (planned.size === 0) return results;

  // The views of what the tests read are made as their tables are now, as a query's are.
  await ensureQueryViews(store.owner, store.role, request.workspaceId, views, [
    ...[...reads].map(viewName),
  ]);
  const timeoutMs = kernel.config.limits.sqlStatementTimeoutMs;
  const limitWords = `It did not run: the preview reached the instance's SQL time limit (${Math.round(timeoutMs / 1000)} seconds) first.`;

  await withData(
    kernel,
    { tenantId: request.tenantId, workspaceId: request.workspaceId },
    request.scope,
    async (trx) => {
      // Nothing here can write; and a name means Postgres's own, nobody else's.
      await sql`set transaction read only`.execute(trx);
      await sql`select set_config('search_path', 'pg_catalog', true)`.execute(trx);
      let outOfTime = false;
      for (const [index, one] of planned) {
        const result = results[index] as PreviewTestResult;
        const left = Math.floor(request.deadline - performance.now());
        if (outOfTime || left < LEAST_MS) {
          outOfTime = true;
          result.error = limitWords;
          continue;
        }
        await sql`select set_config('statement_timeout', ${String(left)}, true)`.execute(trx);
        const attempt = async (text: string, parameters: unknown[]) => {
          // The SELECT that was checked, held whole as `this` (`holdQuery`).
          const held = await holdQuery(
            request.select,
            (query) => `with ${THIS} as (${query}) ${text}`,
          );
          await sql`savepoint vx_preview_test`.execute(trx);
          try {
            const found = await trx.executeQuery<{ n: string; r: string; times?: string }>(
              CompiledQuery.raw(held, parameters),
            );
            await sql`release savepoint vx_preview_test`.execute(trx);
            return { found };
          } catch (error) {
            await sql`rollback to savepoint vx_preview_test`.execute(trx);
            await sql`release savepoint vx_preview_test`.execute(trx);
            return { error: error as { code?: string; message?: string } };
          }
        };
        let tried = await attempt(one.text, one.parameters);
        // Two columns whose types `=` cannot compare are compared as they are written.
        if (tried.error?.code === "42883" && one.asText) {
          tried = await attempt(one.asText.text, one.asText.parameters);
        }
        if (tried.error) {
          if (tried.error.code === CANCELED) {
            outOfTime = true;
            result.error = limitWords;
          } else {
            result.error = tried.error.message ?? "Postgres could not run it.";
          }
          continue;
        }
        const found = tried.found.rows;
        result.ran = true;
        result.broke = Number(found[0]?.n ?? 0);
        result.passed = result.broke === 0;
        result.examples = found.map((row) => ({
          ...Object.fromEntries(readColumns(row.r)),
          ...(one.unique ? { rows: Number(row.times) } : {}),
        }));
      }
    },
    { timeoutMs },
  );
  return results;
}

/**
 * A model's tests tried on its preview as a person would try them (#669): for the assistant,
 * which checks a test before it proposes it. As the preview route does, it needs `sql:read`, and
 * reads as the person, with their row rules. Undefined when they may not preview, or when the
 * SELECT cannot run: the check says why. Only counts and refusals are used, never the rows.
 */
export async function previewTestsAs(
  kernel: Kernel,
  caller: Pick<RequestContext, "principal" | "allowed">,
  workspace: { id: string; tenantId: string },
  model: { path: string; sql: string; tests: readonly ModelTest[] },
): Promise<PreviewTestResult[] | undefined> {
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  if (model.tests.length === 0 || !(await caller.allowed("sql:read", at))) return undefined;
  const scope = await scopeFor(
    kernel,
    workspace.tenantId,
    caller.principal,
    await caller.allowed("data_all:read", at),
  );
  const mayRead = reader(caller, { t: workspace.tenantId, w: workspace.id });
  const started = performance.now();
  let result: Awaited<ReturnType<typeof runQuery>>;
  try {
    result = await runQuery(kernel, {
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      scope,
      text: model.sql,
      limit: 1,
      mayRead,
    });
  } catch (error) {
    if (error instanceof HttpError) return undefined;
    throw error;
  }
  return previewTests(kernel, {
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    scope,
    path: model.path,
    text: model.sql,
    select: result.sql,
    columns: result.columns.map((one) => one.name),
    tests: model.tests,
    mayRead,
    deadline: started + kernel.config.limits.sqlStatementTimeoutMs,
  });
}
