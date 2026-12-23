import { createHash } from "node:crypto";
import { changeTrigger, newId, POLICY_NAMES, sql } from "@volvel/db";
import {
  type ColumnType,
  conditionColumn,
  conditionOwnColumn,
  isEnumType,
  isLooseDefaultTime,
  type OnDelete,
  ROW_RULE_ATTRIBUTE_PATTERN,
  type RowRule,
  RULE_PATH_MAX_STEPS,
  rulePath,
  rulePathProblem,
  type TableBody,
  type TablePolicy,
} from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import type { AppliedResource } from "../kinds.js";
import { type CatalogTable, type KeptValue, type NewColumn, planTable, type Step } from "./plan.js";
import { querySchema, queryViewsLock, workspaceSchemaLock } from "./query/view-name.js";

/** The database role that requests for tenant data switch to. Row policies apply to it. */

export const workspaceSchema = (workspaceId: string) => `ws_${workspaceId.replaceAll("-", "")}`;

/** The Postgres type a column of each type is made as. */
export const SQL_TYPE: Record<ColumnType, string> = {
  text: "text",
  integer: "bigint",
  number: "double precision",
  boolean: "boolean",
  timestamp: "timestamptz",
  date: "date",
  json: "jsonb",
  uuid: "uuid",
  reference: "uuid",
  file: "uuid",
  // Held to the column's values by a check, not by a Postgres enum, which cannot lose a value.
  enum: "text",
  enum_list: "text[]",
};

/** Every table and column a workspace has, active or retired. */
export async function loadCatalog(db: Db | Trx, workspaceId: string): Promise<CatalogTable[]> {
  const tables = await db
    .selectFrom("data_table")
    .selectAll()
    .where("workspace_id", "=", workspaceId)
    .orderBy("name")
    .execute();
  if (tables.length === 0) return [];
  const columns = await db
    .selectFrom("data_column")
    .selectAll()
    .where(
      "table_id",
      "in",
      tables.map((table) => table.id),
    )
    .orderBy(sql`coalesce(position, 0)`)
    .orderBy("created_at")
    .orderBy("name")
    .execute();
  return tables.map((table) => ({
    id: table.id,
    resourceId: table.resource_id,
    name: table.name,
    physicalName: table.physical_name,
    status: table.status,
    policy: table.policy,
    previousNames: table.previous_names,
    managedIn: table.managed_in,
    builtBy: table.built_by,
    columns: columns
      .filter((column) => column.table_id === table.id)
      .map((column) => ({
        id: column.id,
        name: column.name,
        physicalName: column.physical_name,
        type: column.type,
        required: column.required,
        unique: column.is_unique,
        default: column.default_value,
        referenceTable: column.reference_table,
        onDelete: column.on_delete as OnDelete | null,
        options: column.options,
        previousNames: column.previous_names,
        status: column.status,
      })),
    display: table.display_column,
  }));
}

const textArray = (values: readonly string[]) =>
  values.length === 0
    ? sql`'{}'::text[]`
    : sql`array[${sql.join(values.map((value) => sql.lit(value)))}]::text[]`;

function literal(type: ColumnType, value: unknown) {
  if (type === "json") return sql`${sql.lit(JSON.stringify(value))}::jsonb`;
  if (type === "enum_list") return textArray(value as string[]);
  return sql`${sql.lit(value as string | number | boolean)}::${sql.raw(SQL_TYPE[type])}`;
}

function columnDefinition(column: NewColumn) {
  const parts = [sql`${sql.id(column.physicalName)} ${sql.raw(SQL_TYPE[column.type])}`];
  if (column.default !== null && column.default !== undefined) {
    parts.push(sql`default ${literal(column.type, column.default)}`);
  }
  if (column.required) parts.push(sql`not null`);
  return sql.join(parts, sql` `);
}

export const constraintName = (prefix: string, table: string, column: string) =>
  `${prefix}_${createHash("sha256").update(`${table}.${column}`).digest("hex").slice(0, 16)}`;

/**
 * Holds an enum column to its values: the ones it has, and the ones it had
 * and rows may still hold. With no values the column is held to nothing.
 */
async function setValuesCheck(
  trx: Trx,
  schema: string,
  table: string,
  column: { physicalName: string; type: string },
  allowed: readonly string[] | null,
) {
  const name = sql.id(constraintName("ev", table, column.physicalName));
  const target = sql.id(schema, table);
  await sql`alter table ${target} drop constraint if exists ${name}`.execute(trx);
  if (allowed === null) return;
  const physical = sql.id(column.physicalName);
  const check =
    column.type === "enum_list"
      ? sql`${physical} <@ ${textArray(allowed)}`
      : sql`${physical} = any (${textArray(allowed)})`;
  await sql`alter table ${target} add constraint ${name} check (${check})`.execute(trx);
}

/** Every value an enum column allows in a row: those it offers and those it has retired. */
const allowedValues = (
  options: { values?: KeptValue[]; retired?: string[] } | null | undefined,
) => [...(options?.values ?? []).map((one) => one.value), ...(options?.retired ?? [])];

/** Lifts the rule that a column must have a value, in whichever form it was put in place. */
async function dropRequired(
  trx: Trx,
  target: ReturnType<typeof sql.id>,
  table: string,
  column: string,
) {
  await sql`alter table ${target} alter column ${sql.id(column)} drop not null`.execute(trx);
  await sql`alter table ${target} drop constraint if exists ${sql.id(constraintName("nn", table, column))}`.execute(
    trx,
  );
}

/** A problem with the data already in a table, which the author has to resolve. */
const refuse = (table: string, column: string, message: string) =>
  conflict(`The table "${table}" cannot be changed: column "${column}" ${message}`);

/** What makes a table a derived one (decision 0013): the definition its model's SELECT gives. */
export interface DerivedTable {
  /** The table its SELECT describes, with the model's rules, display, indexes and references. */
  body: TableBody;
  /** For a merge or a history: its key, held unique with nulls taken as equal. */
  key: TableKey | null;
  /**
   * What the rows already there hold in a column the change adds or brings back, by the column's
   * name: the deploy's time, or a value. A history model's columns, when a table becomes one.
   */
  fill?: Partial<Record<string, keyof typeof FILLS>>;
}

/** What a column the change adds or brings back is filled with, as SQL: a fixed few. */
const FILLS = { now: "now()", true: "true" } as const;

/** A model's key, as its table's unique index holds it (decision 0013 §5, decision 0020 §2). */
export interface TableKey {
  /** The key's columns, by name. */
  columns: readonly string[];
  /**
   * For a history: the boolean column, by name, whose true rows the key is unique among. The
   * index is partial, `where <current>`, so a key holds many versions and one current one.
   */
  current?: string;
}

/**
 * Makes sure that the schema of a workspace's tables is there, and that the data role may use it.
 *
 * Tables of one workspace may be made at the same moment, by two people or a script.
 * Postgres refuses the second of two transactions that make one schema or change its rights, even
 * when the right is there already. So nothing is written when nothing is missing, and those that
 * find it missing take turns.
 */
async function ensureWorkspaceSchema(trx: Trx, role: string, workspaceId: string) {
  const schema = workspaceSchema(workspaceId);
  const ready = async () =>
    (
      await sql`
        select 1 from pg_namespace
        where nspname = ${schema} and has_schema_privilege(${role}, oid, 'usage')
      `.execute(trx)
    ).rows.length > 0;
  if (await ready()) return;
  await sql`select pg_advisory_xact_lock(${workspaceSchemaLock(workspaceId)}::bigint)`.execute(trx);
  // Another transaction may have made it while this one waited.
  if (await ready()) return;
  await sql`create schema if not exists ${sql.id(schema)}`.execute(trx);
  await sql`grant usage on schema ${sql.id(schema)} to ${sql.id(role)}`.execute(trx);
}

/**
 * Changes a workspace's tables to match one table's definition, in the
 * caller's transaction. Schema changes are transactional in Postgres, so if
 * anything later in the deploy fails, none of this happened. A model's derived
 * table is changed by the same steps (`derived`), marked as its model's.
 */
export async function applyTable(
  trx: Trx,
  role: string,
  resource: AppliedResource,
  derived?: DerivedTable,
): Promise<Step[]> {
  const body = derived?.body ?? (resource.body as unknown as TableBody);
  const catalog = await loadCatalog(trx, resource.workspaceId);
  const plan = planTable(catalog, resource.path, body, resource.id, { derived: !!derived });
  refuseCrossing(catalog, plan.steps, resource.path, !!derived);
  if (plan.issues.length > 0) {
    throw badRequest(
      `The table "${resource.path}" cannot be changed as its definition asks.`,
      plan.issues,
    );
  }
  const schema = workspaceSchema(resource.workspaceId);
  await ensureWorkspaceSchema(trx, role, resource.workspaceId);

  // A policy names its column, and Postgres will not change the type of a column a policy
  // names. Policies are lifted for a widen and put back after, unless the save sets another.
  const widening = plan.steps.some((step) => step.op === "widen_column");
  const before = widening
    ? await trx
        .selectFrom("data_table")
        .select(["id", "physical_name", "policy"])
        .where("resource_id", "=", resource.id)
        .where("status", "=", "active")
        .executeTakeFirst()
    : undefined;
  if (before) {
    for (const name of POLICY_NAMES) {
      await sql`drop policy if exists ${sql.id(name)} on ${sql.id(schema, before.physical_name)}`.execute(
        trx,
      );
    }
  }

  for (const step of plan.steps) await applyStep(trx, role, resource, schema, step, derived?.fill);

  if (before && !plan.steps.some((step) => step.op === "set_policy")) {
    await setPolicy(trx, role, schema, before, before.policy as TablePolicy);
  }

  // The catalog row always points at the resource that declares the table, and a derived one
  // at the model that builds it: renamed with it, and refused by every row write (decision 0013).
  await trx
    .updateTable("data_table")
    .set({ resource_id: resource.id, built_by: derived ? resource.path : null })
    .where("workspace_id", "=", resource.workspaceId)
    .where("name", "=", resource.path)
    .where("status", "=", "active")
    .execute();
  if (derived) {
    // Its write rules let in only its own model's run (decision 0012 §4), now that it is marked.
    const table = await activeTable(trx, resource.workspaceId, resource.path);
    await setPolicy(trx, role, schema, table, table.policy as TablePolicy);
  }
  await reconcileIndexes(trx, resource.workspaceId, resource.path, body.indexes ?? []);
  await reconcileKey(trx, resource.workspaceId, resource.path, derived?.key ?? null);
  await reconcileReferences(trx, resource.workspaceId, false);
  return plan.steps;
}

/**
 * Refuses a plan that would give a model a table people and apps wrote, or give a table the rows
 * a model built: one that was retired, or renamed from, at the path. A derived table is never
 * made editable (decision 0013, open question 2), and a model builds a table of its own.
 */
function refuseCrossing(catalog: CatalogTable[], steps: Step[], path: string, derived: boolean) {
  for (const step of steps) {
    if (step.op !== "rename_table" && step.op !== "restore_table") continue;
    const table = catalog.find((candidate) => candidate.id === step.tableId);
    if (!table || !!table.builtBy === derived) continue;
    throw conflict(
      table.builtBy
        ? `The table "${path}" cannot take the place of "${table.name}", which the model "${table.builtBy}" built: its rows are the model's, and are never changed by hand. Give the table another path, or delete "${table.name}" for good first.`
        : `The model "${path}" cannot build the table "${table.name}": its rows were written by people and apps, and a model builds a table of its own. Give the model another path, or delete "${table.name}" for good first.`,
    );
  }
}

async function activeTable(trx: Trx, workspaceId: string, name: string) {
  return trx
    .selectFrom("data_table")
    .selectAll()
    .where("workspace_id", "=", workspaceId)
    .where("name", "=", name)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
}

async function hasRows(trx: Trx, schema: string, table: string): Promise<boolean> {
  const found = await sql`select 1 from ${sql.id(schema, table)} limit 1`.execute(trx);
  return found.rows.length > 0;
}

/**
 * Drops the query views that read a table, before a change Postgres refuses while a view reads
 * what it changes: a column's type, a column or a table dropped. The views are noted as out of
 * date, and the next query makes them again (query/views.ts, Decision 0012, section 7).
 */
async function dropQueryViews(trx: Trx, workspaceId: string, schema: string, physical: string) {
  const views = querySchema(workspaceId);
  const reading = await sql<{ name: string }>`
    select distinct v.relname as name
    from pg_depend d
    join pg_rewrite r on r.oid = d.objid
    join pg_class v on v.oid = r.ev_class
    join pg_namespace vn on vn.oid = v.relnamespace
    join pg_class t on t.oid = d.refobjid
    join pg_namespace tn on tn.oid = t.relnamespace
    where d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
      and tn.nspname = ${schema} and t.relname = ${physical} and vn.nspname = ${views}
  `.execute(trx);
  if (reading.rows.length === 0) return;
  await sql`select pg_advisory_xact_lock(${queryViewsLock(workspaceId)}::bigint)`.execute(trx);
  for (const { name } of reading.rows) {
    await sql`drop view if exists ${sql.id(views, name)}`.execute(trx);
  }
  await sql`comment on schema ${sql.id(views)} is null`.execute(trx);
}

async function applyStep(
  trx: Trx,
  role: string,
  resource: AppliedResource,
  schema: string,
  step: Step,
  fill?: DerivedTable["fill"],
) {
  const { workspaceId, tenantId } = resource;

  if (step.op === "create_table") {
    const target = sql.id(schema, step.physicalName);
    await sql`
      create table ${target} (
        id uuid primary key,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
        ${step.columns.length > 0 ? sql`, ${sql.join(step.columns.map(columnDefinition))}` : sql``}
      )
    `.execute(trx);
    // The platform's own role owns the table and is not subject to its policies.
    // Requests for data switch to the data role, which is.
    await sql`alter table ${target} enable row level security`.execute(trx);
    await sql`grant select, insert, update, delete on ${target} to ${sql.id(role)}`.execute(trx);
    const tableId = newId();
    // Every write to it, whoever makes it, marks it changed (#423).
    await changeTrigger(schema, step.physicalName, tableId).execute(trx);
    await trx
      .insertInto("data_table")
      .values({
        id: tableId,
        tenant_id: tenantId,
        workspace_id: workspaceId,
        resource_id: resource.id,
        name: step.name,
        physical_name: step.physicalName,
        status: "active",
      })
      .execute();
    for (const column of step.columns) {
      await insertColumn(trx, tableId, column);
      if (column.unique) await setUnique(trx, schema, step.physicalName, column.physicalName, true);
      if (column.values) {
        await setValuesCheck(
          trx,
          schema,
          step.physicalName,
          column,
          column.values.map((one) => one.value),
        );
      }
    }
    return;
  }

  if (step.op === "rename_table") {
    await trx
      .updateTable("data_table")
      .set({
        name: step.to,
        previous_names: sql`array_append(array_remove(previous_names, ${step.to}), ${step.from})`,
      })
      .where("id", "=", step.tableId)
      .execute();
    return;
  }
  if (step.op === "restore_table") {
    await trx
      .updateTable("data_table")
      .set({ status: "active", retired_at: null })
      .where("id", "=", step.tableId)
      .execute();
    return;
  }

  const table = await activeTable(trx, workspaceId, step.table);
  const target = sql.id(schema, table.physical_name);

  if (step.op === "set_policy") {
    await setPolicy(trx, role, schema, table, step.policy);
    return;
  }
  if (step.op === "set_display") {
    await trx
      .updateTable("data_table")
      .set({ display_column: step.display })
      .where("id", "=", table.id)
      .execute();
    return;
  }

  if (step.op === "add_column") {
    const { column } = step;
    const filled = fill?.[column.name];
    if (filled !== undefined) {
      // A constant default: Postgres keeps it beside the table and writes no row, so readers
      // wait only for the moment the column is added (decision 0020 §10). Dropped at once: the
      // rows written from now on are given their value by whoever writes them.
      const value = sql.raw(FILLS[filled]);
      await sql`alter table ${target} add column ${columnDefinition(column)} default ${value}`.execute(
        trx,
      );
      await sql`alter table ${target} alter column ${sql.id(column.physicalName)} drop default`.execute(
        trx,
      );
      await insertColumn(trx, table.id, column);
      return;
    }
    if (column.required && (column.default === null || column.default === undefined)) {
      if (await hasRows(trx, schema, table.physical_name)) {
        throw refuse(
          step.table,
          column.name,
          "is required and the table already has rows. Give it a default, so existing rows have a value.",
        );
      }
    }
    if (column.unique && column.default !== null && column.default !== undefined) {
      const several = await sql`select 1 from ${target} offset 1 limit 1`.execute(trx);
      if (several.rows.length > 0) {
        throw refuse(
          step.table,
          column.name,
          "is unique and has a default, so every row the table already has would get the same value. Add the column with no default, or fill it row by row first.",
        );
      }
    }
    await sql`alter table ${target} add column ${columnDefinition(column)}`.execute(trx);
    await insertColumn(trx, table.id, column);
    if (column.unique) await setUnique(trx, schema, table.physical_name, column.physicalName, true);
    if (column.values) {
      await setValuesCheck(
        trx,
        schema,
        table.physical_name,
        column,
        column.values.map((one) => one.value),
      );
    }
    return;
  }

  const column = await trx
    .selectFrom("data_column")
    .selectAll()
    .where("id", "=", step.columnId)
    .executeTakeFirstOrThrow();
  const physical = sql.id(column.physical_name);

  switch (step.op) {
    case "rename_column":
      await trx
        .updateTable("data_column")
        .set({
          name: step.to,
          previous_names: sql`array_append(array_remove(previous_names, ${step.to}), ${step.from})`,
        })
        .where("id", "=", column.id)
        .execute();
      break;
    case "restore_column": {
      if (column.default_value !== null && column.default_value !== undefined) {
        await sql`alter table ${target} alter column ${physical} set default ${literal(column.type as ColumnType, column.default_value)}`.execute(
          trx,
        );
      }
      await trx
        .updateTable("data_column")
        .set({ status: "active", retired_at: null })
        .where("id", "=", column.id)
        .execute();
      const restored = fill?.[step.name];
      if (restored !== undefined) {
        // Rows written while it was retired hold nothing in it: a history model that was
        // another mode for a while. Only those rows are written.
        const value = sql.raw(FILLS[restored]);
        await sql`update ${target} set ${physical} = ${value} where ${physical} is null`.execute(
          trx,
        );
      }
      break;
    }
    case "retire_column":
      // The data stays. The rules go, so that rows can still be written without it.
      await dropRequired(trx, target, table.physical_name, column.physical_name);
      await setUnique(trx, schema, table.physical_name, column.physical_name, false);
      await sql`alter table ${target} drop constraint if exists ${sql.id(constraintName("fk", table.physical_name, column.physical_name))}`.execute(
        trx,
      );
      // Rows written from now on get no value for it. The catalog keeps the default, to put back.
      await sql`alter table ${target} alter column ${physical} drop default`.execute(trx);
      await trx
        .updateTable("data_column")
        .set({ status: "retired", retired_at: new Date(), required: false, is_unique: false })
        .where("id", "=", column.id)
        .execute();
      break;
    case "widen_column":
      // An enum that becomes text is let go of its list.
      await setValuesCheck(
        trx,
        schema,
        table.physical_name,
        { physicalName: column.physical_name, type: column.type },
        null,
      );
      await trx
        .updateTable("data_column")
        .set({ options: null })
        .where("id", "=", column.id)
        .execute();
      await dropQueryViews(trx, workspaceId, schema, table.physical_name);
      await sql`
        alter table ${target} alter column ${physical} type ${sql.raw(SQL_TYPE[step.to])}
        using ${physical}::${sql.raw(SQL_TYPE[step.to])}
      `.execute(trx);
      await trx
        .updateTable("data_column")
        .set({ type: step.to })
        .where("id", "=", column.id)
        .execute();
      break;
    case "set_default":
      if (step.default === null || step.default === undefined) {
        await sql`alter table ${target} alter column ${physical} drop default`.execute(trx);
      } else {
        await sql`alter table ${target} alter column ${physical} set default ${literal(column.type as ColumnType, step.default)}`.execute(
          trx,
        );
      }
      await trx
        .updateTable("data_column")
        .set({
          default_value:
            step.default === null || step.default === undefined
              ? null
              : JSON.stringify(step.default),
        })
        .where("id", "=", column.id)
        .execute();
      break;
    case "set_required":
      if (step.required) {
        const fallback = (
          await trx
            .selectFrom("data_column")
            .select("default_value")
            .where("id", "=", column.id)
            .executeTakeFirstOrThrow()
        ).default_value;
        if (fallback !== null && fallback !== undefined) {
          await sql`update ${target} set ${physical} = ${literal(column.type as ColumnType, fallback)} where ${physical} is null`.execute(
            trx,
          );
        }
        const missing =
          await sql`select 1 from ${target} where ${physical} is null limit 1`.execute(trx);
        const lenient = sql.id(constraintName("nn", table.physical_name, column.physical_name));
        await sql`alter table ${target} drop constraint if exists ${lenient}`.execute(trx);
        if (missing.rows.length === 0) {
          await sql`alter table ${target} alter column ${physical} set not null`.execute(trx);
        } else if (step.restored) {
          // Rows written while the column was retired have no value for it. Going back to
          // an earlier definition must always be possible, so the column comes back required
          // for every row written from now on, and those rows keep their gap.
          await sql`alter table ${target} add constraint ${lenient} check (${physical} is not null) not valid`.execute(
            trx,
          );
        } else {
          throw refuse(
            step.table,
            step.name,
            "is now required, and some rows have no value for it. Give it a default, or fill those rows first.",
          );
        }
      } else {
        await dropRequired(trx, target, table.physical_name, column.physical_name);
      }
      await trx
        .updateTable("data_column")
        .set({ required: step.required })
        .where("id", "=", column.id)
        .execute();
      break;
    case "set_unique":
      if (step.unique) {
        const repeated = await sql<{ value: string; n: string }>`
          select ${physical}::text as value, count(*) as n from ${target}
          where ${physical} is not null group by ${physical} having count(*) > 1
          order by count(*) desc, ${physical}::text limit 4
        `.execute(trx);
        if (repeated.rows.length > 0) {
          // Name the values, so the person knows which rows to change.
          const shown = repeated.rows.slice(0, 3).map((row) => {
            const text = row.value.length > 40 ? `${row.value.slice(0, 40)}...` : row.value;
            return `"${text}" is in ${row.n} rows`;
          });
          throw refuse(
            step.table,
            step.name,
            `is now unique, and some rows share a value: ${shown.join(", ")}${repeated.rows.length > 3 ? " and more" : ""}. Make the values distinct first.`,
          );
        }
      }
      await setUnique(trx, schema, table.physical_name, column.physical_name, step.unique);
      await trx
        .updateTable("data_column")
        .set({ is_unique: step.unique })
        .where("id", "=", column.id)
        .execute();
      break;
    case "set_reference":
      await trx
        .updateTable("data_column")
        .set({ reference_table: step.referenceTable })
        .where("id", "=", column.id)
        .execute();
      break;
    case "set_on_delete":
      // The constraint itself is made again by `reconcileReferences`, which compares it with this.
      await trx
        .updateTable("data_column")
        .set({ on_delete: step.onDelete })
        .where("id", "=", column.id)
        .execute();
      break;
    case "to_enum": {
      const values = step.values.map((one) => one.value);
      const others = await sql<{ value: string }>`
        select distinct ${physical} as value from ${target}
        where ${physical} is not null and not (${physical} = any (${textArray(values)}))
        limit 6
      `.execute(trx);
      if (others.rows.length > 0) {
        const named = others.rows.slice(0, 5).map((row) => `"${row.value}"`);
        throw refuse(
          step.table,
          column.name,
          `cannot become an enum while rows hold other values: ${named.join(", ")}${
            others.rows.length > 5 ? " and more" : ""
          }. Add them to its values, or change those rows first.`,
        );
      }
      await setValuesCheck(
        trx,
        schema,
        table.physical_name,
        { physicalName: column.physical_name, type: "enum" },
        values,
      );
      await trx
        .updateTable("data_column")
        .set({ type: "enum", options: JSON.stringify({ values: step.values, retired: [] }) })
        .where("id", "=", column.id)
        .execute();
      break;
    }
    case "set_values": {
      const before = column.options ?? {};
      const now = step.values.map((one) => one.value);
      const renamed = new Set(step.renames.map((one) => one.from));
      // What the column had and no longer offers stays allowed, so no row is in the wrong.
      const retired = allowedValues(before).filter(
        (value) => !now.includes(value) && !renamed.has(value),
      );
      const held = { physicalName: column.physical_name, type: column.type };
      await setValuesCheck(trx, schema, table.physical_name, held, null);
      for (const { from, to } of step.renames) {
        if (column.type === "enum_list") {
          await sql`
            update ${target} set ${physical} = array_replace(${physical}, ${from}, ${to})
            where ${physical} @> array[${from}]::text[]
          `.execute(trx);
        } else {
          await sql`update ${target} set ${physical} = ${to} where ${physical} = ${from}`.execute(
            trx,
          );
        }
      }
      await setValuesCheck(trx, schema, table.physical_name, held, [...now, ...retired]);
      await trx
        .updateTable("data_column")
        .set({ options: JSON.stringify({ values: step.values, retired }) })
        .where("id", "=", column.id)
        .execute();
      break;
    }
  }
}

async function insertColumn(trx: Trx, tableId: string, column: NewColumn) {
  // After the table's other columns, in the order the definition gave them.
  const last = await trx
    .selectFrom("data_column")
    .select(sql<number | null>`max(coalesce(position, 0))`.as("last"))
    .where("table_id", "=", tableId)
    .executeTakeFirst();
  await trx
    .insertInto("data_column")
    .values({
      id: newId(),
      table_id: tableId,
      name: column.name,
      physical_name: column.physicalName,
      type: column.type,
      required: column.required,
      is_unique: column.unique,
      default_value:
        column.default === null || column.default === undefined
          ? null
          : JSON.stringify(column.default),
      reference_table: column.referenceTable,
      on_delete: column.onDelete,
      options: column.values ? JSON.stringify({ values: column.values, retired: [] }) : null,
      status: "active",
      position: last?.last === null || last?.last === undefined ? 0 : Number(last.last) + 1,
    })
    .execute();
}

async function setUnique(trx: Trx, schema: string, table: string, column: string, unique: boolean) {
  const name = sql.id(constraintName("uq", table, column));
  await sql`alter table ${sql.id(schema, table)} drop constraint if exists ${name}`.execute(trx);
  if (unique) {
    await sql`alter table ${sql.id(schema, table)} add constraint ${name} unique (${sql.id(column)})`.execute(
      trx,
    );
  }
}

/**
 * Who is asking, from the claim `withData` signs for the transaction. Written
 * as a subquery so that it is checked and read once for a statement, not once
 * for every row.
 */
const CLAIM = sql`(select vx.claim())`;
const PRINCIPAL = sql`(${CLAIM} ->> 'principal')`;
/** Who is asking, when someone is: no one is nobody's, so a request from no person owns no row. */
const SOMEONE = sql`coalesce(${PRINCIPAL}, '') <> ''`;
/** What the database writes for `SOMEONE` in a stored policy, to find the policies compiled before it. */
const SOMEONE_STORED = "->> 'principal'::text), ''::text) <> ''::text";
const GROUPS = sql`(select jsonb_array_elements_text(coalesce(${CLAIM} -> 'groups', '[]'::jsonb)))`;
const attribute = (name: string) => sql`(${CLAIM} -> 'attrs' ->> ${sql.lit(name)})`;

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A workspace and the tenant it is in, which a table's policies name. */
type Place = { tenantId: string; workspaceId: string };

/**
 * The words that keep a table's rows to its own workspace (decision 0032): the claim names the
 * table's workspace and its tenant. Every policy the platform makes holds them, beside what the
 * table's own rules say. A claim that names another workspace, or none, is let through nowhere.
 * Written into the policy as text, so each ID is checked to be a UUID first.
 */
export function inWorkspace(at: Place) {
  if (!UUID_TEXT.test(at.workspaceId) || !UUID_TEXT.test(at.tenantId)) {
    throw new Error(
      `A workspace's or tenant's ID is not a UUID: ${at.workspaceId}, ${at.tenantId}`,
    );
  }
  return sql`((${CLAIM} ->> 'workspace') = ${sql.lit(at.workspaceId)} and (${CLAIM} ->> 'tenant') = ${sql.lit(at.tenantId)})`;
}
/** What the database writes for `inWorkspace` in a stored policy, to find the policies made before it. */
const IN_WORKSPACE_STORED = "->> 'workspace'::text) =";
/** The same words, as `inWorkspace` writes them into the body of a function. */
const inWorkspaceText = (claim: string, at: Place) =>
  `(${claim} ->> 'workspace') = ${literalText(at.workspaceId)} and (${claim} ->> 'tenant') = ${literalText(at.tenantId)}`;

/** A name in SQL written out by hand, for the body of a function. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** A text value in SQL written out by hand, for the body of a function. */
const literalText = (value: string) => `'${value.replaceAll("'", "''")}'`;

const ATTRIBUTE_NAME = new RegExp(ROW_RULE_ATTRIBUTE_PATTERN);
/**
 * The name of the attribute a rule compares a column with, as the rule's schema allows it: a
 * plain name. It is written into the policy and into a function's body, so a rule that names
 * anything else is refused here, whoever compiles it.
 */
function attributeName(name: unknown): string {
  if (typeof name !== "string" || !ATTRIBUTE_NAME.test(name)) {
    throw badRequest(
      "A row rule names an attribute that is not a plain name. Use lowercase letters, digits and _, and start with a letter.",
    );
  }
  return name;
}

/**
 * What is wrong, in words, with the parts of stored row rules that are written into SQL as text:
 * the name of each attribute a rule compares with. Nothing when they are as a deploy checks them.
 * Rules stored before they were checked are read with this before they are compiled again.
 */
export function storedRuleProblem(policy: unknown): string | undefined {
  const { type, rules } = (policy ?? {}) as { type?: unknown; rules?: unknown };
  if (type !== "rules") return undefined;
  if (!Array.isArray(rules)) return "its rules are not a list";
  for (const [index, rule] of rules.entries()) {
    const when = (rule as { when?: unknown } | null)?.when;
    if (typeof when !== "object" || when === null || !("equals" in when)) continue;
    const name = (when.equals as { attribute?: unknown } | null)?.attribute;
    if (typeof name !== "string" || !ATTRIBUTE_NAME.test(name)) {
      return `rule ${index + 1} compares with an attribute whose name is not a plain name`;
    }
  }
  return undefined;
}

/** The tag that opens and closes the body of a rule's function. */
const BODY_TAG = "$rr$";
/** The body of a rule's function between its tags, refused if it holds its own tag. */
export function functionBody(text: string) {
  if (text.includes(BODY_TAG)) {
    throw new Error("A row rule's function could not be written.");
  }
  return sql.raw(`${BODY_TAG} ${text} ${BODY_TAG}`);
}

/**
 * The clause for a rule that reads a column of the row a reference points to, such as
 * `client.code`. The rows of the other table that match are found once for a statement, by a
 * function that reads that table as the platform does, past its own row rules: whether a person
 * may see the pet is the pet's rule, and must not depend on whether they may see the client. The
 * function takes no argument: it reads who is asking from the signed claim, as a policy does, and
 * returns only the IDs of the rows that person's own rule matches. Called any other way, it tells
 * nobody more than their rule gives them.
 * The row is then kept when its reference is one of those IDs, which the reference's index finds.
 *
 * A path may follow a further reference, `pet.client.code`: the function then joins the pets to
 * their clients, in one query, and returns the IDs of the pets whose client matches. The clause
 * is the same, and is still read once for a statement.
 *
 * While a table or column on the way is not in place, as part way through a deploy, the rule
 * lets nothing through. `checkRulePaths` refuses a deploy that ends that way.
 */
async function throughReference(
  trx: Trx,
  role: string,
  schema: string,
  tableId: string,
  path: string,
  when: Exclude<RowRule["when"], { everyone: true }>,
) {
  const steps = path.split(".");
  const own = await trx
    .selectFrom("data_column")
    .innerJoin("data_table", "data_table.id", "data_column.table_id")
    .select([
      "data_column.physical_name",
      "data_column.reference_table",
      "data_table.workspace_id",
      "data_table.tenant_id",
    ])
    .where("data_column.table_id", "=", tableId)
    .where("data_column.name", "=", steps[0] as string)
    .where("data_column.status", "=", "active")
    .executeTakeFirst();
  if (!own?.reference_table || steps.length > RULE_PATH_MAX_STEPS) return sql`false`;
  // Each table the path passes, and the column of it each step reads: every step but the last
  // is a reference of the table it reaches, and leads to the next.
  const passed: { table: string; column: string }[] = [];
  let next: string | null = own.reference_table;
  for (const step of steps.slice(1)) {
    const found:
      | { table_physical: string; column_physical: string; reference_table: string | null }
      | undefined =
      next === null
        ? undefined
        : await trx
            .selectFrom("data_table")
            .innerJoin("data_column", "data_column.table_id", "data_table.id")
            .select([
              "data_table.physical_name as table_physical",
              "data_column.physical_name as column_physical",
              "data_column.reference_table",
            ])
            .where("data_table.workspace_id", "=", own.workspace_id)
            .where("data_table.name", "=", next)
            .where("data_table.status", "=", "active")
            .where("data_column.name", "=", step)
            .where("data_column.status", "=", "active")
            .executeTakeFirst();
    if (!found) return sql`false`;
    passed.push({ table: found.table_physical, column: found.column_physical });
    next = found.reference_table;
  }
  const target = passed[passed.length - 1];
  if (!target) return sql`false`;
  // What the person holds is read inside the function, from the signed claim, as the policies
  // read it: the function takes nothing from its caller, so whoever calls it, however, is
  // answered only the rows their own rule would match. One for each path, kind of rule and
  // attribute that rules read, shared by every rule that reads the same. A path of one step
  // past the reference keeps the name it was given before longer paths were taken.
  const kind =
    "is" in when
      ? "principal"
      : "in" in when
        ? "groups"
        : `attr:${attributeName(when.equals.attribute)}`;
  const first = passed[0] as { table: string; column: string };
  const name =
    passed.length === 1
      ? constraintName("rr", first.table, `${first.column}.${kind}`)
      : constraintName(
          "rr",
          first.table,
          `${passed.map((one) => `${one.table}.${one.column}`).join(">")}.${kind}`,
        );
  const fn = sql.id(schema, name);
  const claim = "(select vx.claim())";
  // The rows of the first table, joined through each further reference to the last one's
  // column: `t0` is the first table, `tN` the one whose column is compared.
  const alias = (index: number) => `t${index}`;
  const from = passed
    .map((one, index) =>
      index === 0
        ? `${quoted(schema)}.${quoted(one.table)} ${alias(0)}`
        : `join ${quoted(schema)}.${quoted(one.table)} ${alias(index)} on ${alias(index)}.id = ${alias(index - 1)}.${quoted((passed[index - 1] as { column: string }).column)}`,
    )
    .join(" ");
  const column = `${alias(passed.length - 1)}.${quoted(target.column)}::text`;
  const said = (path: string) =>
    `coalesce(${claim} ${path}, '') <> '' and ${column} = (${claim} ${path})`;
  const matches =
    "is" in when
      ? said("->> 'principal'")
      : "in" in when
        ? `${column} in (select jsonb_array_elements_text(coalesce(${claim} -> 'groups', '[]'::jsonb)))`
        : said(`-> 'attrs' ->> ${literalText(attributeName(when.equals.attribute))}`);
  // Only for a claim in the table's own workspace (decision 0032), as the policy that calls it.
  const here = inWorkspaceText(claim, { tenantId: own.tenant_id, workspaceId: own.workspace_id });
  await sql`
    create or replace function ${fn}() returns setof uuid
    language sql stable security definer set search_path = pg_catalog, pg_temp
    as ${functionBody(`select ${alias(0)}.id from ${from} where ${here} and ${matches}`)}
  `.execute(trx);
  await sql`revoke all on function ${fn}() from public`.execute(trx);
  await sql`grant execute on function ${fn}() to ${sql.id(role)}`.execute(trx);
  // Uncorrelated, so read once for the statement, not once for each row.
  return sql`${sql.id(own.physical_name)} = any (array(select ${fn}()))`;
}

/**
 * What is wrong with each rule of a policy that reads a column through references, against the
 * workspace's active tables as they are now: at any step, a reference that is gone or is no
 * reference, a table that is not there, a column it does not have or cannot be compared. Said by a
 * deploy (`checkRulePaths`) and by a check of a model's rules before they are deployed (#670).
 */
export function rulePathProblems(
  catalog: readonly CatalogTable[],
  table: Pick<CatalogTable, "name" | "columns">,
  policy: TablePolicy,
): { index: number; message: string }[] {
  if (policy.type !== "rules") return [];
  const problems: { index: number; message: string }[] = [];
  policy.rules.forEach((rule, index) => {
    const name = conditionColumn(rule.when);
    if (name === undefined) return;
    const { column, through } = rulePath(name);
    if (through === undefined) return;
    const refuse = (message: string) => problems.push({ index, message });
    const own = table.columns.find((one) => one.status === "active" && one.name === column);
    if (own?.type !== "reference" || !own.referenceTable) {
      refuse(
        own
          ? `"${name}" follows "${column}", which is a ${own.type} column, not a reference`
          : `"${name}" follows "${column}", and "${table.name}" has no such column`,
      );
      return;
    }
    if (name.split(".").length > RULE_PATH_MAX_STEPS) {
      refuse(`"${name}" takes more than ${RULE_PATH_MAX_STEPS} steps`);
      return;
    }
    // Every table the path passes, as it is now: a column any step reads that is retired or
    // renamed, or a reference on the way that no longer is one, is a problem with the path.
    const tableNamed = (wanted: string) => {
      const found = catalog.find((one) => one.status === "active" && one.name === wanted);
      return (
        found && {
          name: found.name,
          columns: Object.fromEntries(
            found.columns
              .filter((one) => one.status === "active")
              .map((one) => [one.name, { type: one.type, references: one.referenceTable }]),
          ),
        }
      );
    };
    const problem = rulePathProblem(rule.when, tableNamed(own.referenceTable), tableNamed);
    if (problem) refuse(problem);
  });
  return problems;
}

/**
 * Refuses a workspace whose row rules read a column through references that do not lead
 * there: at any step, a reference that is gone or is no reference, a table that is not there, a column it
 * does not have or cannot be compared. Then compiles those rules again, so each reads the
 * other table as it is now. Run once every table of a deploy, or a table saved alone, is in place.
 */
export async function checkRulePaths(trx: Trx, role: string, workspaceId: string) {
  const catalog = (await loadCatalog(trx, workspaceId)).filter(
    (table) => table.status === "active",
  );
  const issues: { path: string; message: string }[] = [];
  const refused = new Set<string>();
  const recompile: CatalogTable[] = [];
  for (const table of catalog) {
    const policy = table.policy as TablePolicy;
    if (policy.type !== "rules") continue;
    if (!policy.rules.some((rule) => rulePath(conditionColumn(rule.when) ?? "").through)) continue;
    // Rules stored before they were checked, compiled again here, are named, not compiled.
    const stored = storedRuleProblem(policy);
    if (stored !== undefined) {
      throw badRequest(
        `The stored row rules of "${table.name}" are not valid: ${stored}. Deploy the table with valid rules.`,
      );
    }
    recompile.push(table);
    for (const problem of rulePathProblems(catalog, table, policy)) {
      refused.add(table.name);
      issues.push({
        path: `/body/policy/rules/${problem.index}/when/column`,
        message: `"${table.name}": ${problem.message}`,
      });
    }
  }
  if (issues.length > 0) {
    // The tables here, and each issue the table and the path: `"pets": "client.code" reads …`.
    const tables = [...refused].map((name) => `"${name}"`).join(", ");
    throw badRequest(
      `A row rule of ${tables} reads a column through a reference that no longer leads to one it can compare. Change the rule, or keep the column it reads.`,
      issues,
    );
  }
  const schema = workspaceSchema(workspaceId);
  for (const table of recompile) {
    await setPolicy(
      trx,
      role,
      schema,
      { id: table.id, physical_name: table.physicalName },
      table.policy as TablePolicy,
    );
  }
}

type Clause = ReturnType<typeof sql>;

/**
 * The pieces a table's row policy is compiled from: a column's physical name, the clause of a
 * list of rules, and whether the claim may see every row. One compiler, for the policy a deploy
 * creates and for a check of rules not yet deployed (`derivedReadClause`).
 */
function policyClauses(trx: Trx, role: string, schema: string, tableId: string) {
  const physical = async (column: string) =>
    sql.id(
      (
        await trx
          .selectFrom("data_column")
          .select("physical_name")
          .where("table_id", "=", tableId)
          .where("name", "=", column)
          .where("status", "=", "active")
          .executeTakeFirstOrThrow()
      ).physical_name,
    );
  // Whoever may see every row is past every policy.
  const everything = sql`coalesce((${CLAIM} ->> 'all')::boolean, false)`;
  const clause = async (rule: RowRule) => {
    const when = rule.when;
    if ("everyone" in when) return sql`true`;
    if ("equals" in when) attributeName(when.equals.attribute);
    const path = rulePath(when.column);
    if (path.through !== undefined) {
      return throughReference(trx, role, schema, tableId, when.column, when);
    }
    const column = await physical(when.column);
    if ("is" in when) {
      // No one is nobody's: a request from no person matches no row.
      return sql`(${SOMEONE} and ${column}::text = ${PRINCIPAL})`;
    }
    if ("in" in when) return sql`${column}::text in ${GROUPS}`;
    // An attribute no one has is empty, and equals no row's empty text.
    const wanted = attribute(attributeName(when.equals.attribute));
    return sql`(coalesce(${wanted}, '') <> '' and ${column}::text = ${wanted})`;
  };
  const any = async (rules: RowRule[]) =>
    rules.length === 0 ? sql`false` : sql.join(await Promise.all(rules.map(clause)), sql` or `);
  return { physical, any, everything };
}

/**
 * The clause a derived table's `rows_read` policy keeps a row by, for a policy: compiled as
 * `setPolicy` compiles it, and read from the claim of the transaction it runs in. A check of a
 * model's rules before they are deployed (#670) filters the table by it, in a transaction it
 * rolls back, since a rule that follows a reference creates its function.
 */
export async function derivedReadClause(
  trx: Trx,
  role: string,
  schema: string,
  tableId: string,
  policy: TablePolicy,
): Promise<Clause> {
  const { physical, any, everything } = policyClauses(trx, role, schema, tableId);
  return policy.type === "owner"
    ? sql`${everything} or (${SOMEONE} and ${await physical(policy.column)}::text = ${PRINCIPAL})`
    : policy.type === "rules"
      ? sql`${everything} or ${await any(policy.rules)}`
      : sql`true`;
}

/**
 * Replaces a table's row policy with the one its definition asks for. A derived table's policy
 * says who may read it; only its model's run may write it, under a claim whose `build` is the
 * table's catalog ID (decision 0012 §4), which a rename of the model keeps.
 */
async function setPolicy(
  trx: Trx,
  role: string,
  schema: string,
  table: { id: string; physical_name: string },
  policy: TablePolicy,
) {
  const target = sql.id(schema, table.physical_name);
  for (const name of POLICY_NAMES) {
    await sql`drop policy if exists ${sql.id(name)} on ${target}`.execute(trx);
  }
  const { physical, any, everything } = policyClauses(trx, role, schema, table.id);
  const to = sql.id(role);
  const readAndWrite = async (read: Clause, write: Clause) => {
    await sql`create policy rows_read on ${target} for select to ${to} using (${read})`.execute(
      trx,
    );
    await sql`create policy rows_insert on ${target} for insert to ${to} with check (${write})`.execute(
      trx,
    );
    await sql`create policy rows_update on ${target} for update to ${to} using (${write}) with check (${write})`.execute(
      trx,
    );
    await sql`create policy rows_delete on ${target} for delete to ${to} using (${write})`.execute(
      trx,
    );
  };
  const built = await trx
    .selectFrom("data_table")
    .select(["built_by", "tenant_id", "workspace_id"])
    .where("id", "=", table.id)
    .executeTakeFirstOrThrow();
  // Whatever the table's rules say, only a claim for its own workspace reaches it (decision 0032).
  const here = inWorkspace({ tenantId: built.tenant_id, workspaceId: built.workspace_id });
  const only = (clause: Clause) => sql`${here} and (${clause})`;
  if (built.built_by) {
    // A derived table is read as its rules say, and written only under the claim the runner signs
    // for this very table: not `all`, which every script without `.as()` holds, and not a person.
    await readAndWrite(
      only(await derivedReadClause(trx, role, schema, table.id, policy)),
      only(sql`(${CLAIM} ->> 'build') = ${sql.lit(table.id)}`),
    );
  } else if (policy.type === "owner") {
    // A caller sees and writes a row when it is theirs, or when they may see every row.
    const allowed = only(sql`
      ${everything}
      or (${SOMEONE} and ${await physical(policy.column)}::text = ${PRINCIPAL})
    `);
    await sql`
      create policy rows on ${target} for all to ${to}
      using (${allowed}) with check (${allowed})
    `.execute(trx);
  } else if (policy.type === "rules") {
    // To change a row a person must be able to see it, so every rule lets them read.
    await readAndWrite(
      only(sql`${everything} or ${await any(policy.rules)}`),
      only(
        sql`${everything} or ${await any(policy.rules.filter((rule) => rule.allow !== "read"))}`,
      ),
    );
  } else {
    // Open: every row of the table, for a claim in its workspace.
    await sql`create policy rows on ${target} for all to ${to} using (${here}) with check (${here})`.execute(
      trx,
    );
  }
  await trx
    .updateTable("data_table")
    .set({ policy: JSON.stringify(policy) })
    .where("id", "=", table.id)
    .execute();
}

/** How long an upgrade waits for one table before it lets others go first and tries again. */
const UPGRADE_LOCK_WAIT_MS = 2_000;
/** How many times it tries one table before leaving it to the next try. */
const UPGRADE_TRIES = 5;
/** Held while one replica upgrades a database's policies, so two never make the same function at once. */
const UPGRADE_LOCK = 7_265_100_899;
/** What the body of a rule's function holds once it checks the workspace (`inWorkspaceText`). */
const IN_WORKSPACE_BODY = "->> 'workspace') = '";

/** A table whose policies are not as they should be, and what is wrong with them. */
interface OldPolicies {
  schema: string;
  table: string;
  legacy: boolean;
  missing: boolean;
  unplaced: boolean;
}

/**
 * The tables whose row policies are not as they should be for this role. Four things are wrong:
 * a policy that still reads who is asking from the plain settings an earlier version used; one
 * compiled before a request from no person was kept from owning a row; one that does not keep
 * the table's rows to its own workspace (decision 0032); and an active table that has no policy
 * for the role at all, as a table has after `pg_dump` is restored where the role did not exist.
 * With `schema`, only that workspace's tables.
 */
async function oldPolicies(db: Db | Trx, role: string, schema?: string) {
  const policiesIn = schema ? sql`schemaname = ${schema}` : sql`schemaname ~ '^ws_[0-9a-f]{32}$'`;
  const tablesIn = schema ? sql`t.schemaname = ${schema}` : sql`true`;
  return (
    await sql<OldPolicies>`
    select schema, "table", bool_or(legacy) as legacy, bool_and(missing) as missing,
      bool_or(unplaced) as unplaced
    from (
    select schemaname as schema, tablename as "table",
      bool_or(coalesce(qual, '') like '%current_setting(''app.%'
        or coalesce(with_check, '') like '%current_setting(''app.%') as legacy,
      false as missing,
      bool_or(not (coalesce(qual, '') like ${`%${IN_WORKSPACE_STORED}%`}
        or coalesce(with_check, '') like ${`%${IN_WORKSPACE_STORED}%`}
        or coalesce(qual, '') = 'false')) as unplaced
    from pg_policies
    where ${policiesIn} and policyname = any (${sql.val(POLICY_NAMES)})
    group by schemaname, tablename
    having bool_or(coalesce(qual, '') like '%current_setting(''app.%'
        or coalesce(with_check, '') like '%current_setting(''app.%')
      or (bool_or(coalesce(qual, '') like '%vx.claim%')
        and not bool_or(coalesce(qual, '') like ${`%${SOMEONE_STORED}%`}))
      or bool_or(not (coalesce(qual, '') like ${`%${IN_WORKSPACE_STORED}%`}
        or coalesce(with_check, '') like ${`%${IN_WORKSPACE_STORED}%`}
        or coalesce(qual, '') = 'false'))
    union all
    select t.schemaname, t.tablename, false, true, false from pg_tables t
    join data_table d on d.physical_name = t.tablename
      and t.schemaname = 'ws_' || replace(d.workspace_id::text, '-', '')
    where d.status = 'active' and ${tablesIn}
      and not exists (
        select 1 from pg_policies p
        where p.schemaname = t.schemaname and p.tablename = t.tablename and ${role} = any (p.roles)
      )
    ) found group by schema, "table"
  `.execute(db)
  ).rows;
}

/**
 * Brings every row policy of a database up to how it is made now (`oldPolicies` says what is
 * wrong), and takes away the functions of rules made before them (`oldRuleFunctions`). Run when
 * a database is opened, and again in the background until nothing is left: after it, a policy
 * trusts only the signed claim, names its workspace, and every table has one.
 *
 * Each table is done in a transaction of its own. Changing a policy locks its table for a
 * moment, and reads of it wait for that: so no table waits for another to be done, and an
 * upgrade waits at most `lockWaitMs` for a table another statement holds. A table still held
 * after `UPGRADE_TRIES`, or not reached within `budgetMs`, is given to `onLeft` for the next try.
 * One replica upgrades a database at a time: another that finds it under way is told `onHeld`,
 * and does nothing.
 */
export async function upgradePolicies(
  owner: Db,
  role: string,
  options: {
    onLeft?: (schema: string, table: string) => void;
    onHeld?: () => void;
    /** Told of each table whose stored rules are not valid, and so admit no rows. */
    refused?: (table: { workspaceId: string; name: string }, reason: string) => void;
    lockWaitMs?: number;
    budgetMs?: number;
  } = {},
): Promise<number> {
  return owner.connection().execute(async (db) => {
    const locked = await sql<{ ok: boolean }>`
      select pg_try_advisory_lock(${UPGRADE_LOCK}) as ok
    `.execute(db);
    if (!locked.rows[0]?.ok) {
      options.onHeld?.();
      return 0;
    }
    try {
      const deadline = Date.now() + (options.budgetMs ?? Number.POSITIVE_INFINITY);
      const wait = options.lockWaitMs ?? UPGRADE_LOCK_WAIT_MS;
      let done = 0;
      let left = false;
      for (const found of await oldPolicies(db, role)) {
        if (left || Date.now() > deadline) {
          left = true;
          options.onLeft?.(found.schema, found.table);
          continue;
        }
        for (let attempt = 1; ; attempt += 1) {
          try {
            const changed = await db.transaction().execute(async (trx) => {
              await sql`select set_config('lock_timeout', ${`${wait}ms`}, true)`.execute(trx);
              return upgradeTable(trx, role, found, options.refused);
            });
            if (changed) done += 1;
            break;
          } catch (error) {
            // Another statement holds the table: it is let go, and tried again a moment later.
            if ((error as { code?: string }).code !== "55P03") throw error;
            const pause = wait * attempt;
            if (attempt >= UPGRADE_TRIES || Date.now() + pause > deadline) {
              options.onLeft?.(found.schema, found.table);
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, pause));
          }
        }
      }
      if (!(await oldRuleFunctions(db, role, wait))) options.onLeft?.("", "functions of rules");
      return done;
    } finally {
      await sql`select pg_advisory_unlock(${UPGRADE_LOCK})`.execute(db);
    }
  });
}

/**
 * Brings the policies of one workspace's tables up to how they are made now, in a deploy's
 * transaction: a table the upgrade left because it was in use is taken at the workspace's next
 * deploy, which waits for it as it waits for any table it changes.
 */
export async function upgradeWorkspacePolicies(trx: Trx, role: string, workspaceId: string) {
  const schema = workspaceSchema(workspaceId);
  for (const found of await oldPolicies(trx, role, schema)) await upgradeTable(trx, role, found);
  await dropOldRuleFunctions(trx, role, schema);
}

/** Less than Postgres's `deadlock_timeout` (1 s), so that a wait here never ends a deploy. */
const BRIEF_LOCK_WAIT = "500ms";

/** Changes a table if its lock is had soon. False when it is in use: the transaction goes on. */
async function altered(trx: Trx, change: ReturnType<typeof sql>): Promise<boolean> {
  const before = await sql<{ wait: string }>`
    select current_setting('lock_timeout') as wait
  `.execute(trx);
  const wait = (value: string) =>
    sql`select set_config('lock_timeout', ${value}, true)`.execute(trx);
  await sql`savepoint vx_brief`.execute(trx);
  try {
    await wait(BRIEF_LOCK_WAIT);
    await change.execute(trx);
    await wait(before.rows[0]?.wait ?? "0");
    await sql`release savepoint vx_brief`.execute(trx);
    return true;
  } catch (error) {
    // Takes the setting back too.
    await sql`rollback to savepoint vx_brief`.execute(trx);
    if ((error as { code?: string }).code !== "55P03") throw error;
    return false;
  }
}

/**
 * Sets the default of each timestamp column to what its definition means, where the database keeps
 * another moment. A default may be written with no zone, and means UTC. Before 0.15 the zone of
 * the database server was taken, and Postgres keeps the moment and not the text: without this,
 * one definition gives another moment in a workspace made since. The rows a table has do not
 * change. Answers a line for the deploy review for each default it set or left.
 *
 * The table may be one that the deploy does not change. So a table in use is not waited for as
 * the deploy's own changes are: its default is left, and the next deploy sets it.
 */
export async function settleTimeDefaults(trx: Trx, workspaceId: string): Promise<string[]> {
  const schema = workspaceSchema(workspaceId);
  const { rows: columns } = await sql<{
    table: string;
    name: string;
    physical_table: string;
    physical: string;
    written: string;
    kept: string;
  }>`
    select t.name as "table", c.name, t.physical_name as physical_table,
      c.physical_name as physical, c.default_value #>> '{}' as written,
      pg_get_expr(d.adbin, d.adrelid) as kept
    from data_column c
    join data_table t on t.id = c.table_id
    join pg_namespace n on n.nspname = ${schema}
    join pg_class r on r.relnamespace = n.oid and r.relname = t.physical_name
    join pg_attribute a on a.attrelid = r.oid and a.attname = c.physical_name
    join pg_attrdef d on d.adrelid = r.oid and d.adnum = a.attnum
    where t.workspace_id = ${workspaceId} and t.status = 'active' and c.status = 'active'
      and c.type = 'timestamp' and jsonb_typeof(c.default_value) = 'string'
    order by t.name, c.name
  `.execute(trx);
  const lines: string[] = [];
  for (const column of columns) {
    // One with a zone means the same moment on every server.
    if (!isLooseDefaultTime(column.written)) continue;
    const value = literal("timestamp", column.written);
    const meant = await sql<{ at: string }>`select ${value}::text as at`.execute(trx);
    const at = meant.rows[0]?.at;
    const kept = /^'([^']+)'::timestamp with time zone$/.exec(column.kept)?.[1];
    if (at === undefined || kept === undefined || kept === at) continue;
    const told = `Table ${column.table}: the default of column ${column.name}`;
    const why = "because the time zone of the database server was used";
    if (
      await altered(
        trx,
        sql`alter table ${sql.id(schema, column.physical_table)} alter column ${sql.id(column.physical)} set default ${value}`,
      )
    ) {
      lines.push(
        `${told} is now ${at}. It was ${kept}, ${why}. The rows that are there do not change.`,
      );
    } else {
      lines.push(
        `${told} is still ${kept}, ${why}. The table is in use now. The next deploy sets the default to ${at}.`,
      );
    }
  }
  return lines;
}

/**
 * Takes away the functions that rules which follow a reference called before they checked the
 * workspace (decision 0032): one a rule still calls is made again with its table's policy, and
 * one no rule calls any more is dropped. One still called by a table the upgrade could not reach
 * yet is kept from the data role, which then reads nothing of that table until it is upgraded.
 */
async function oldRuleFunctions(db: Db, role: string, lockWaitMs: number): Promise<boolean> {
  try {
    await db.transaction().execute(async (trx) => {
      await sql`select set_config('lock_timeout', ${`${lockWaitMs}ms`}, true)`.execute(trx);
      await dropOldRuleFunctions(trx, role);
    });
    return true;
  } catch (error) {
    // Something holds one of them: they are taken at the next try.
    if ((error as { code?: string }).code === "55P03") return false;
    throw error;
  }
}

async function dropOldRuleFunctions(trx: Trx, role: string, schema?: string) {
  const old = await sql<{ schema: string; name: string }>`
    select n.nspname as schema, p.proname as name
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where ${schema ? sql`n.nspname = ${schema}` : sql`n.nspname ~ '^ws_[0-9a-f]{32}$'`}
      and p.proname like 'rr\_%' and p.pronargs = 0
      and p.prosrc not like ${`%${IN_WORKSPACE_BODY}%`}
  `.execute(trx);
  for (const { schema: in_, name } of old.rows) {
    const fn = sql.id(in_, name);
    await sql`savepoint vx_rule_function`.execute(trx);
    try {
      await sql`drop function ${fn}()`.execute(trx);
      await sql`release savepoint vx_rule_function`.execute(trx);
    } catch (error) {
      await sql`rollback to savepoint vx_rule_function`.execute(trx);
      // A policy of a table not yet upgraded still calls it.
      if ((error as { code?: string }).code !== "2BP01") throw error;
      await sql`revoke all on function ${fn}() from public, ${sql.id(role)}`.execute(trx);
    }
  }
}

/** Compiles one table's policy again, in the transaction given. False when it was left as it is. */
async function upgradeTable(
  trx: Trx,
  role: string,
  found: OldPolicies,
  refused: (table: { workspaceId: string; name: string }, reason: string) => void = () => {},
): Promise<boolean> {
  const { schema, table, legacy, missing, unplaced } = found;
  const hex = schema.slice(3);
  const workspaceId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const target = sql.id(schema, table);
  const dropAll = async () => {
    for (const name of POLICY_NAMES) {
      await sql`drop policy if exists ${sql.id(name)} on ${target}`.execute(trx);
    }
  };
  const row = await trx
    .selectFrom("data_table")
    .select(["id", "name", "physical_name", "policy", "status"])
    .where("workspace_id", "=", workspaceId)
    .where("physical_name", "=", table)
    .executeTakeFirst();
  if (!row) {
    // A table the catalog does not know has no policy that could be made: it is left with
    // none, which lets nothing through.
    await sql`alter table ${target} enable row level security`.execute(trx);
    await dropAll();
    return true;
  }
  // Rules stored before they were checked, and that a check now refuses, are not compiled:
  // the table admits no rows until a deploy gives it rules that are valid. The other
  // tables of the store go on as they are.
  const problem = storedRuleProblem(row.policy);
  if (problem !== undefined) {
    await dropAll();
    await sql`alter table ${target} enable row level security`.execute(trx);
    await sql`create policy rows on ${target} for all to ${sql.id(role)} using (false) with check (false)`.execute(
      trx,
    );
    refused(
      { workspaceId, name: row.name },
      `Its stored row rules are not valid (${problem}), so it admits no rows. Deploy the table with valid rules to replace them.`,
    );
    return true;
  }
  const kept = row.policy as TablePolicy;
  const asksWho =
    kept.type === "owner" ||
    (kept.type === "rules" &&
      kept.rules.some((rule) => "is" in rule.when || "equals" in rule.when));
  if (!legacy && !missing && !unplaced && !asksWho) return false;
  // A retired table is read by nobody, and its policy may name a column that is gone.
  // It is then left with none, which lets nothing through, and is given its policy
  // again when the table comes back.
  const policy = row.policy as TablePolicy;
  const named =
    policy.type === "owner"
      ? [policy.column]
      : policy.type === "rules"
        ? policy.rules.flatMap((rule) => conditionOwnColumn(rule.when) ?? [])
        : [];
  const there = await trx
    .selectFrom("data_column")
    .select("name")
    .where("table_id", "=", row.id)
    .where("status", "=", "active")
    .execute();
  const whole = named.every((name) => there.some((column) => column.name === name));
  if (whole) {
    if (missing) await sql`alter table ${target} enable row level security`.execute(trx);
    await setPolicy(trx, role, schema, row, policy);
  } else if (missing) {
    // Nothing to drop, and no policy that could be made: it is left as it is.
    return false;
  } else {
    await dropAll();
  }
  return true;
}

/** Makes a table's indexes the ones its definition lists. Only indexes the platform made are touched. */
async function reconcileIndexes(
  trx: Trx,
  workspaceId: string,
  tableName: string,
  indexes: string[][],
) {
  const schema = workspaceSchema(workspaceId);
  const table = await activeTable(trx, workspaceId, tableName);
  const columns = await trx
    .selectFrom("data_column")
    .select(["name", "physical_name"])
    .where("table_id", "=", table.id)
    .where("status", "=", "active")
    .execute();
  const physical = (name: string) =>
    columns.find((column) => column.name === name)?.physical_name ?? name;
  const wanted = new Map(
    indexes.map((names) => {
      const physicalNames = names.map(physical);
      return [
        constraintName("ix", table.physical_name, physicalNames.join(",")),
        physicalNames,
      ] as const;
    }),
  );
  const existing = await sql<{ indexname: string }>`
    select indexname from pg_indexes
    where schemaname = ${schema} and tablename = ${table.physical_name} and indexname like 'ix\\_%'
  `.execute(trx);
  for (const { indexname } of existing.rows) {
    if (!wanted.has(indexname)) await sql`drop index ${sql.id(schema, indexname)}`.execute(trx);
  }
  for (const [name, names] of wanted) {
    await sql`
      create index if not exists ${sql.id(name)} on ${sql.id(schema, table.physical_name)}
      (${sql.join(names.map((column) => sql.id(column)))})
    `.execute(trx);
  }
}

/**
 * The column a table's key is unique among the true rows of, as its `ux_` index says: a history
 * model's `is_current` (decision 0020 §2), by its name in the database. Undefined for a table with
 * no key, or whose key holds every row (a merge's).
 */
export async function currentColumnOf(
  db: Parameters<ReturnType<typeof sql>["execute"]>[0],
  schema: string,
  physicalTable: string,
): Promise<string | undefined> {
  const found = await sql<{ predicate: string | null }>`
    select pg_get_expr(i.indpred, i.indrelid) as predicate
    from pg_index i
    join pg_class c on c.oid = i.indexrelid
    where i.indrelid = ${`${quoteId(schema)}.${quoteId(physicalTable)}`}::regclass
      and c.relname like 'ux\\_%' and i.indpred is not null
    limit 1
  `.execute(db);
  const predicate = found.rows[0]?.predicate;
  // The platform writes it as one column: `c_is_current`, or quoted when it must be.
  return predicate ? predicate.replace(/^"(.*)"$/, "$1").replaceAll('""', '"') : undefined;
}

const quoteId = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Holds a model's key unique (decision 0013, section 5): one index `ux_<hash>` on its columns,
 * with nulls taken as equal, so a key that holds a null merges into one row. A history's index is
 * partial, `where <current>`, so a key holds one current version among many (decision 0020 §2).
 * Any other key index the platform made goes: a change between partial and full drops one and
 * makes the other. A key the rows already there repeat is refused, by name, and a full key over
 * a history's closed versions is refused for them.
 */
async function reconcileKey(
  trx: Trx,
  workspaceId: string,
  tableName: string,
  key: TableKey | null,
) {
  const schema = workspaceSchema(workspaceId);
  const table = await activeTable(trx, workspaceId, tableName);
  const columns = await trx
    .selectFrom("data_column")
    .select(["name", "physical_name"])
    .where("table_id", "=", table.id)
    .where("status", "=", "active")
    .execute();
  const physicalOf = (name: string) =>
    columns.find((column) => column.name === name)?.physical_name ?? name;
  const names = key?.columns ?? [];
  const physical = names.map(physicalOf);
  const current = key?.current === undefined ? undefined : physicalOf(key.current);
  const wanted = key
    ? constraintName(
        "ux",
        table.physical_name,
        `${physical.join(",")}${current === undefined ? "" : ` where ${current}`}`,
      )
    : null;
  const existing = await sql<{ indexname: string }>`
    select indexname from pg_indexes
    where schemaname = ${schema} and tablename = ${table.physical_name} and indexname like 'ux\\_%'
  `.execute(trx);
  const target = sql.id(schema, table.physical_name);
  if (key && current === undefined && !existing.rows.some((row) => row.indexname === wanted)) {
    // A history becoming a merge: one row per key cannot be held over its closed versions.
    const was = await currentColumnOf(trx, schema, table.physical_name);
    if (was !== undefined) {
      const closed = await sql<{ n: string }>`
        select count(*) as n from ${target} where ${sql.id(was)} is not true
      `.execute(trx);
      const n = Number(closed.rows[0]?.n ?? 0);
      if (n > 0) {
        const versions =
          n === 1 ? "1 closed version" : `${n.toLocaleString("en-US")} closed versions`;
        throw new HttpError(
          409,
          "conflict",
          `The model "${tableName}" keeps ${versions} of its rows, and a merge holds one row for each key. Give the model a new path to start a merge table, or keep it a history.`,
          [
            {
              path: tableName,
              message: `keeps ${versions}, which a merge cannot hold. Give the model a new path to start a merge table.`,
              model: tableName,
              field: "/body/writeMode",
            },
          ],
        );
      }
    }
  }
  for (const { indexname } of existing.rows) {
    if (indexname !== wanted) await sql`drop index ${sql.id(schema, indexname)}`.execute(trx);
  }
  if (!wanted || existing.rows.some((row) => row.indexname === wanted)) return;
  const ids = sql.join(physical.map((column) => sql.id(column)));
  const among = current === undefined ? sql`` : sql`where ${sql.id(current)}`;
  // Grouped, nulls are one value, as the index will take them. The first few are named, so
  // whoever deploys knows which rows (owner, 2026-12-04): the key's index makes this cheap.
  const repeated = await sql<{ value: string; keys: string }>`
    select row_to_json(r.*)::text as value, count(*) over () as keys from (
      select ${sql.join(physical.map((column, at) => sql`${sql.id(column)} as ${sql.id(names[at] ?? column)}`))}, count(*) as vx_n
      from ${target} ${among} group by ${ids} having count(*) > 1
    ) as r
    order by r.vx_n desc, 1 limit 3
  `.execute(trx);
  const count = Number(repeated.rows[0]?.keys ?? 0);
  if (count > 0) {
    const shown = repeated.rows.map((row) => {
      const { vx_n: n, ...values } = JSON.parse(row.value) as Record<string, unknown>;
      const text = Object.entries(values)
        .map(([name, value]) => `${name} ${value === null ? "empty" : JSON.stringify(value)}`)
        .join(", ");
      return `${text.length > 80 ? `${text.slice(0, 80)}...` : text} is in ${String(n)} rows`;
    });
    throw new HttpError(
      409,
      "conflict",
      `The model "${tableName}" ${current === undefined ? "merges on" : "keeps the history of"} (${names.join(", ")}), and the ${current === undefined ? "rows" : "current rows"} its table holds already repeat ${count === 1 ? "one key" : `${count} keys`}, so a run could not tell them apart: ${shown.join("; ")}${count > shown.length ? `, and ${count - shown.length} more` : ""}. Keep the key it had, or give the model another path, to build a new table.`,
      [
        {
          path: tableName,
          message: `repeats ${count === 1 ? "one value" : `${count} values`} of its new ${current === undefined ? "merge" : "history"} key: ${shown.join("; ")}${count > shown.length ? `, and ${count - shown.length} more` : ""}.`,
          model: tableName,
          field: "/body/mergeKey",
        },
      ],
    );
  }
  await sql`
    create unique index ${sql.id(wanted)} on ${target} (${ids}) nulls not distinct ${among}
  `.execute(trx);
}

/** What each rule is in a constraint, and the letter Postgres keeps for it. */
const ON_DELETE: Record<OnDelete, { sql: string; code: string }> = {
  // Plain, as every reference was made before the rule could be said.
  restrict: { sql: "", code: "a" },
  set_null: { sql: "on delete set null", code: "n" },
  cascade: { sql: "on delete cascade", code: "c" },
};

/**
 * Gives every reference column its foreign key. A table may refer to one that
 * comes later in the same deploy, so this runs again once all are in place,
 * and only then insists that every target exists.
 */
export async function reconcileReferences(trx: Trx, workspaceId: string, final: boolean) {
  const schema = workspaceSchema(workspaceId);
  const references = await trx
    .selectFrom("data_column")
    .innerJoin("data_table", "data_table.id", "data_column.table_id")
    .select([
      "data_column.physical_name",
      "data_column.name",
      "data_column.reference_table",
      "data_column.on_delete",
      "data_table.physical_name as table_physical",
      "data_table.name as table_name",
    ])
    .where("data_table.workspace_id", "=", workspaceId)
    .where("data_table.status", "=", "active")
    .where("data_column.status", "=", "active")
    .where("data_column.reference_table", "is not", null)
    .execute();
  for (const reference of references) {
    const target = await trx
      .selectFrom("data_table")
      .select("physical_name")
      .where("workspace_id", "=", workspaceId)
      .where("name", "=", reference.reference_table as string)
      .where("status", "=", "active")
      .executeTakeFirst();
    if (!target) {
      if (final) {
        throw badRequest(
          `The table "${reference.table_name}" (column "${reference.name}") refers to "${reference.reference_table}", which this deploy does not hold. Keep "${reference.reference_table}", or change "${reference.table_name}" in the same deploy.`,
          [
            {
              path: `/body/columns/${reference.name}/references`,
              message: `there is no table "${reference.reference_table}" in this workspace`,
            },
          ],
        );
      }
      continue;
    }
    const name = constraintName("fk", reference.table_physical, reference.physical_name);
    const rule = (reference.on_delete ?? "restrict") as OnDelete;
    // What the constraint there is points at, and what it does on a delete.
    const existing = await sql<{ target: string; action: string }>`
      select t.relname as target, c.confdeltype as action
      from pg_constraint c
      join pg_namespace n on n.oid = c.connamespace
      join pg_class t on t.oid = c.confrelid
      where n.nspname = ${schema} and c.conname = ${name}
    `.execute(trx);
    const there = existing.rows[0];
    const own = sql.id(schema, reference.table_physical);
    if (there) {
      if (there.target === target.physical_name && there.action === ON_DELETE[rule].code) continue;
      // It points at another table, or does something else on a delete: made again as asked.
      await sql`alter table ${own} drop constraint ${sql.id(name)}`.execute(trx);
    }
    // Rows that came back with a table may name a row that is gone. They are left as they are,
    // and every row written from now on is held to the key. A key pointed at another table is
    // still refused while a row would point nowhere.
    if (there && there.target !== target.physical_name) {
      // Pointed at another table while rows hold IDs: said by column and count, not as a refusal of the key.
      const stray = await sql<{ n: string }>`
        select count(*) as n from ${own} as r
        where r.${sql.id(reference.physical_name)} is not null and not exists (
          select 1 from ${sql.id(schema, target.physical_name)} as t where t.id = r.${sql.id(reference.physical_name)}
        )
      `.execute(trx);
      const count = Number(stray.rows[0]?.n ?? 0);
      if (count > 0) {
        throw conflict(
          `The column "${reference.name}" of "${reference.table_name}" cannot refer to "${reference.reference_table}": ` +
            `${count} ${count === 1 ? "row holds" : "rows hold"} an ID that is not a row of it. Empty those values, or change them, first.`,
        );
      }
    }
    const dangling = there
      ? { rows: [] }
      : await sql`
      select 1 from ${own} as r
      where r.${sql.id(reference.physical_name)} is not null and not exists (
        select 1 from ${sql.id(schema, target.physical_name)} as t where t.id = r.${sql.id(reference.physical_name)}
      ) limit 1
    `.execute(trx);
    await sql`
      alter table ${own}
      add constraint ${sql.id(name)} foreign key (${sql.id(reference.physical_name)})
      references ${sql.id(schema, target.physical_name)} (id) ${sql.raw(ON_DELETE[rule].sql)}
      ${sql.raw(dangling.rows.length > 0 ? "not valid" : "")}
    `.execute(trx);
    // Finding the rows that point at one, for a join or for the delete's own check, without reading them all.
    await sql`
      create index if not exists ${sql.id(constraintName("rx", reference.table_physical, reference.physical_name))}
      on ${own} (${sql.id(reference.physical_name)})
    `.execute(trx);
  }
}

/**
 * Builds a workspace's tables from catalog rows that are already in place, as
 * an import does. Every column the catalog knows is made, retired ones too,
 * under exactly the names it records. No rule is put on yet, so that rows can
 * be loaded in any order.
 */
export async function restoreStructure(trx: Trx, role: string, workspaceId: string) {
  const catalog = await loadCatalog(trx, workspaceId);
  if (catalog.length === 0) return catalog;
  const schema = workspaceSchema(workspaceId);
  await ensureWorkspaceSchema(trx, role, workspaceId);
  for (const table of catalog) {
    const target = sql.id(schema, table.physicalName);
    const columns = table.columns.map((column) =>
      columnDefinition({
        name: column.name,
        physicalName: column.physicalName,
        type: column.type as ColumnType,
        required: false,
        unique: false,
        // A retired column fills with nothing; the catalog keeps its default for its return.
        default: column.status === "retired" ? null : column.default,
        referenceTable: null,
        onDelete: null,
        values: null,
      }),
    );
    await sql`
      create table ${target} (
        id uuid primary key,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
        ${columns.length > 0 ? sql`, ${sql.join(columns)}` : sql``}
      )
    `.execute(trx);
    await sql`alter table ${target} enable row level security`.execute(trx);
    await sql`grant select, insert, update, delete on ${target} to ${sql.id(role)}`.execute(trx);
    // Before the rows are loaded, so that loading them marks it changed (#423).
    await changeTrigger(schema, table.physicalName, table.id).execute(trx);
  }
  return catalog;
}

/**
 * Puts the rules back on tables made by `restoreStructure`, once their rows
 * are in: required and unique columns, row policies, indexes and references.
 */
export async function restoreRules(
  trx: Trx,
  role: string,
  workspaceId: string,
  indexes: Map<string, string[][]>,
  /** The keys of the merge and history models, by the path of their table. */
  keys: Map<string, TableKey> = new Map(),
) {
  const schema = workspaceSchema(workspaceId);
  for (const table of await loadCatalog(trx, workspaceId)) {
    const target = sql.id(schema, table.physicalName);
    for (const column of table.columns.filter((candidate) => candidate.status === "active")) {
      const physical = sql.id(column.physicalName);
      if (column.unique) {
        await setUnique(trx, schema, table.physicalName, column.physicalName, true);
      }
      if (isEnumType(column.type)) {
        await setValuesCheck(
          trx,
          schema,
          table.physicalName,
          column,
          allowedValues(column.options),
        );
      }
      if (column.required) {
        const missing =
          await sql`select 1 from ${target} where ${physical} is null limit 1`.execute(trx);
        if (missing.rows.length === 0) {
          await sql`alter table ${target} alter column ${physical} set not null`.execute(trx);
        } else {
          // The same lenient rule the source had: required of every row written from now on.
          await sql`alter table ${target} add constraint ${sql.id(constraintName("nn", table.physicalName, column.physicalName))} check (${physical} is not null) not valid`.execute(
            trx,
          );
        }
      }
    }
    // A policy that names a column the table no longer has cannot be made: the table is left open.
    const named =
      table.policy.type === "owner"
        ? [table.policy.column]
        : table.policy.type === "rules"
          ? table.policy.rules.flatMap((rule) => conditionOwnColumn(rule.when) ?? [])
          : [];
    const allThere = named.every((name) =>
      table.columns.some((column) => column.status === "active" && column.name === name),
    );
    await setPolicy(
      trx,
      role,
      schema,
      { id: table.id, physical_name: table.physicalName },
      allThere ? table.policy : { type: "open" },
    );
    if (table.status === "active") {
      await reconcileIndexes(trx, workspaceId, table.name, indexes.get(table.name) ?? []);
      await reconcileKey(trx, workspaceId, table.name, keys.get(table.name) ?? null);
    }
  }
  await reconcileReferences(trx, workspaceId, true);
}

/**
 * Refuses to retire a table that active tables refer to, naming each column that does (D27):
 * no deploy to the workspace could succeed until they were changed. A table that refers to
 * itself does not hold itself.
 */
export async function refuseRetiringReferred(trx: Trx, workspaceId: string, name: string) {
  const referrers = await trx
    .selectFrom("data_column")
    .innerJoin("data_table", "data_table.id", "data_column.table_id")
    .select(["data_table.name as table", "data_column.name as column"])
    .where("data_table.workspace_id", "=", workspaceId)
    .where("data_table.status", "=", "active")
    .where("data_table.name", "!=", name)
    .where("data_column.status", "=", "active")
    .where("data_column.reference_table", "=", name)
    .orderBy("data_table.name")
    .orderBy("data_column.name")
    .execute();
  if (referrers.length === 0) return;
  const named = referrers.map((one) => `"${one.table}" (column "${one.column}")`);
  throw conflict(
    `The table "${name}" cannot be deleted: ${named.join(", ")} ${referrers.length === 1 ? "refers" : "refer"} to it. ` +
      "Delete or change those references first.",
  );
}

/** Refuses a table whose reference columns name a table the workspace does not have. */
export async function refuseMissingTargets(
  trx: Trx,
  workspaceId: string,
  name: string,
  columns: Record<string, { type?: string; references?: string }>,
) {
  const issues: { path: string; message: string }[] = [];
  for (const [column, definition] of Object.entries(columns)) {
    const target = definition.references;
    if (definition.type !== "reference" || !target || target === name) continue;
    const found = await trx
      .selectFrom("data_table")
      .select("id")
      .where("workspace_id", "=", workspaceId)
      .where("name", "=", target)
      .where("status", "=", "active")
      .executeTakeFirst();
    if (!found) {
      issues.push({
        path: `/body/columns/${column}/references`,
        message: `there is no table "${target}" in this workspace`,
      });
    }
  }
  if (issues.length > 0)
    throw badRequest(`The table "${name}" refers to a table that does not exist.`, issues);
}

/** Retires a table whose resource is being removed. Its data stays where it is. */
export async function retireTable(
  trx: Trx,
  resource: { id: string; workspaceId: string; path: string; ownership?: string },
) {
  // Its rows are kept, but they are no longer part of the tables that remain: a row they refer
  // to may be deleted without them, and is not held by them. The keys come back with the table.
  const leaving = await trx
    .selectFrom("data_table")
    .select(["id", "physical_name"])
    .where("workspace_id", "=", resource.workspaceId)
    .where("name", "=", resource.path)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (leaving) {
    const references = await trx
      .selectFrom("data_column")
      .select("physical_name")
      .where("table_id", "=", leaving.id)
      .where("reference_table", "is not", null)
      .execute();
    for (const column of references) {
      await sql`alter table ${sql.id(workspaceSchema(resource.workspaceId), leaving.physical_name)}
        drop constraint if exists ${sql.id(constraintName("fk", leaving.physical_name, column.physical_name))}`.execute(
        trx,
      );
    }
  }
  await trx
    .updateTable("data_table")
    .set({
      status: "retired",
      retired_at: new Date(),
      resource_id: null,
      managed_in: resource.ownership ?? "code",
    })
    .where("workspace_id", "=", resource.workspaceId)
    .where("name", "=", resource.path)
    .where("status", "=", "active")
    .execute();
}

const ambiguous = (what: string, name: string, table: string) =>
  conflict(
    `More than one retired ${what} has the name "${name}"${what === "column" ? ` in "${table}"` : ""}. Say which one, by its ID.`,
  );

/**
 * Drops retired data for good: one retired column, or a whole retired table.
 * This is the only place the platform destroys tenant data, and only on request.
 */
export async function purgeRetired(
  trx: Trx,
  workspaceId: string,
  request: {
    table: string;
    column?: string | undefined;
    /** Which retired column or table, when more than one has the name. */
    columnId?: string | undefined;
    tableId?: string | undefined;
  },
) {
  const schema = workspaceSchema(workspaceId);
  if (request.column !== undefined || request.columnId !== undefined) {
    let found = trx
      .selectFrom("data_column")
      .innerJoin("data_table", "data_table.id", "data_column.table_id")
      .select([
        "data_column.id",
        "data_column.physical_name",
        "data_table.physical_name as table_physical",
      ])
      .where("data_table.workspace_id", "=", workspaceId)
      .where("data_table.name", "=", request.table)
      .where("data_column.status", "=", "retired");
    if (request.column !== undefined) found = found.where("data_column.name", "=", request.column);
    if (request.columnId !== undefined)
      found = found.where("data_column.id", "=", request.columnId);
    // Two retired columns may have had one name: a name alone drops neither, and says which.
    const matches = await found.limit(2).execute();
    const column = matches[0];
    if (!column) throw notFound(`A retired column "${request.column}" in "${request.table}"`);
    if (matches.length > 1) throw ambiguous("column", request.column ?? "", request.table);
    await dropQueryViews(trx, workspaceId, schema, column.table_physical);
    await sql`alter table ${sql.id(schema, column.table_physical)} drop column ${sql.id(column.physical_name)}`.execute(
      trx,
    );
    await trx.deleteFrom("data_column").where("id", "=", column.id).execute();
    return { dropped: "column" as const };
  }
  let wanted = trx
    .selectFrom("data_table")
    .select(["id", "physical_name"])
    .where("workspace_id", "=", workspaceId)
    .where("name", "=", request.table)
    .where("status", "=", "retired");
  if (request.tableId !== undefined) wanted = wanted.where("id", "=", request.tableId);
  const tables = await wanted.limit(2).execute();
  const table = tables[0];
  if (!table) throw notFound(`A retired table "${request.table}"`);
  if (tables.length > 1) throw ambiguous("table", request.table, request.table);
  await dropQueryViews(trx, workspaceId, schema, table.physical_name);
  await sql`drop table ${sql.id(schema, table.physical_name)}`.execute(trx).catch((error) => {
    if ((error as { code?: string }).code === "2BP01") {
      throw conflict(
        `Another table still refers to "${request.table}". Remove that reference column first.`,
      );
    }
    throw error;
  });
  await trx.deleteFrom("data_table").where("id", "=", table.id).execute();
  return { dropped: "table" as const };
}
