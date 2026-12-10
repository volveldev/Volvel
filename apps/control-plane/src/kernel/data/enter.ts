/**
 * How a caller reaches a workspace table's rows, and what a table is, in one place (POLISH-013):
 * the rows API (`routes/data.ts`) and the assistant's reading tools (#264) both come through here,
 * so a person's permissions and row rules hold the same in the console, over the API and in the
 * assistant.
 */
import { sql } from "@volvel/db";
import { MODEL_KIND } from "@volvel/manifest";
import { badRequest, forbiddenBecause } from "../errors.js";
import type { RequestContext } from "../http.js";
import { findWorkspace } from "../http.js";
import type { Kernel } from "../kernel.js";
import { type AliasUse, findAlias } from "../resolve.js";
import { loadCatalog, workspaceSchema } from "./apply.js";
import type { Through } from "./column-values.js";
import { derivedTableFacts } from "./derived-facts.js";
import { changeMarks } from "./marks.js";
import { workspaceCatalog } from "./query/widget.js";
import {
  type DataScope,
  describeTable,
  groupValues,
  namedReferences,
  type PointedTable,
  type PointedTables,
  type RowTarget,
  refuseDerived,
  scopeFor,
} from "./rows.js";

/**
 * Who reads a table: the request's context, or the assistant's caller. `moved` is set when the
 * table was asked for by a name it had before a rename.
 */
export type TableReader = Pick<RequestContext, "principal" | "allowed" | "authorize"> & {
  moved?: AliasUse | undefined;
};

/** The workspace a table is in. */
export interface TablePlace {
  t: string;
  w: string;
}

/**
 * A table asked for by a path it had before it was renamed still answers, and says so (through
 * `reader.moved`). One place for every route that finds a table by its name.
 */
export async function currentName(
  kernel: Kernel,
  reader: TableReader,
  params: TablePlace,
  table: string,
): Promise<string> {
  const data = (await kernel.data.forTenant(params.t)).owner;
  const active = await data
    .selectFrom("data_table")
    .select("id")
    .where("workspace_id", "=", params.w)
    .where("tenant_id", "=", params.t)
    .where("name", "=", table)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (active) return table;
  const alias = await findAlias(kernel.db, params.w, table, ["table"]);
  const now = alias
    ? await kernel.db
        .selectFrom("resource")
        .select("path")
        .where("id", "=", alias.resource_id)
        .executeTakeFirst()
    : undefined;
  if (!alias || !now) return table;
  reader.moved = {
    path: table,
    now: now.path,
    createdAt: alias.created_at,
    expiresAt: alias.expires_at,
  };
  return now.path;
}

/** Checks the caller may touch this table's rows, and says how much of it they may see. */
export async function enterTable(
  kernel: Kernel,
  reader: TableReader,
  params: TablePlace,
  table: string,
  verb: "read" | "write",
): Promise<{ target: RowTarget; scope: DataScope }> {
  await findWorkspace(kernel, params.t, params.w);
  const data = (await kernel.data.forTenant(params.t)).owner;
  // The permission may be held at the workspace or at this one table.
  const lookUp = (name: string) =>
    data
      .selectFrom("data_table")
      .select("resource_id")
      .where("workspace_id", "=", params.w)
      .where("tenant_id", "=", params.t)
      .where("name", "=", name)
      .where("status", "=", "active")
      .executeTakeFirst();
  table = await currentName(kernel, reader, params, table);
  const known = await lookUp(table);
  const at = {
    tenantId: params.t,
    workspaceId: params.w,
    resourceId: known?.resource_id ?? undefined,
  };
  await reader.authorize(`data:${verb}`, at);
  const target = await describeTable(data, params.w, table);
  // A derived table is its model's to write: refused before any file is kept for a row.
  if (verb === "write") refuseDerived(target);
  const scope: DataScope = await scopeFor(
    kernel,
    params.t,
    reader.principal,
    await reader.allowed(`data_all:${verb}`, at),
  );
  return { target, scope };
}

/**
 * The table a reference points to, for a list of its rows: the caller needs `data:read` there
 * too, and whether its own rules may be passed over (`data_all:read`). Each row is named by
 * the value a page filter names it by, and labelled by its display.
 */
export async function pointedTo(
  kernel: Kernel,
  reader: TableReader,
  params: TablePlace,
  table: string,
): Promise<{ through: Through; all: boolean } | undefined> {
  const catalog = await workspaceCatalog(kernel, params.t, params.w);
  const other = catalog.visual.get(table);
  const found = catalog.tables.get(table);
  if (!other?.key || !other.display || !found) return undefined;
  const at = {
    tenantId: params.t,
    workspaceId: params.w,
    resourceId: found.resourceId ?? undefined,
  };
  if (!(await reader.allowed("data:read", at))) {
    throw forbiddenBecause(`This needs the data:read permission on the table "${table}".`);
  }
  const data = (await kernel.data.forTenant(params.t)).owner;
  const target = await describeTable(data, params.w, table);
  const key = target.columns.find((one) => one.name === other.key);
  const display = target.columns.find((one) => one.name === other.display);
  if (!key || !display) return undefined;
  return {
    through: { target, key, display },
    all: await reader.allowed("data_all:read", at),
  };
}

/**
 * For a filter that finds a reference by the row it points to (its name or key, not its ID):
 * the tables those columns point to, read in the same statement. The caller needs `data:read`
 * on each. Where they may pass over the first table's rules but not another's, both are read
 * under the rules, as `column-values` does.
 */
export async function pointedFor(
  kernel: Kernel,
  reader: TableReader,
  params: TablePlace,
  target: RowTarget,
  filter: unknown,
  scope: DataScope,
): Promise<{ pointed: PointedTables; scope: DataScope }> {
  const pointed: Record<string, PointedTable> = {};
  let all = scope.all;
  for (const name of namedReferences(target, filter)) {
    const table = target.columns.find((one) => one.name === name)?.references;
    const found = table ? await pointedTo(kernel, reader, params, table) : undefined;
    if (!found) continue;
    const { through } = found;
    pointed[name] = {
      schema: through.target.schema,
      table: through.target.table,
      key: through.key.physicalName,
      display: through.display.physicalName,
    };
    if (!found.all) all = false;
  }
  return { pointed, scope: all === scope.all ? scope : { ...scope, all } };
}

/** How many rows a workspace table holds, all of them, whatever its row rules. */
async function rowCount(kernel: Kernel, params: TablePlace, physicalName: string) {
  const data = (await kernel.data.forTenant(params.t)).owner;
  const count = await sql<{
    n: string;
  }>`select count(*) as n from ${sql.id(workspaceSchema(params.w), physicalName)}`.execute(data);
  return Number(count.rows[0]?.n ?? 0);
}

/** Below this many rows, as Postgres guesses them, a table's rows are counted exactly. */
const COUNTED_BELOW = 10_000;

/**
 * About how many rows each of these workspace tables holds, by physical name (#674): exactly,
 * as `GET …/tables` counts them, for a table Postgres guesses is small or has not measured yet;
 * Postgres's own estimate for a larger one, so a list of every table stays quick to read.
 */
export async function rowEstimates(
  kernel: Kernel,
  params: TablePlace,
  physicalNames: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (physicalNames.length === 0) return out;
  const data = (await kernel.data.forTenant(params.t)).owner;
  const guessed = await sql<{ name: string; guess: number }>`
    select c.relname as name, c.reltuples::float8 as guess
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${workspaceSchema(params.w)}
      and c.relname in (${sql.join([...physicalNames])})`.execute(data);
  const guesses = new Map(guessed.rows.map((row) => [row.name, Number(row.guess)]));
  for (const name of physicalNames) {
    const guess = guesses.get(name);
    if (guess === undefined) continue;
    out.set(
      name,
      guess < 0 || guess < COUNTED_BELOW ? await rowCount(kernel, params, name) : Math.round(guess),
    );
  }
  return out;
}

/**
 * The workspace's deployed tables, active and retired, each with its columns counted, how many
 * rows it holds, who manages it and its policy: the tables list, before drafts are laid over it.
 */
export async function tableList(kernel: Kernel, params: TablePlace) {
  const data = (await kernel.data.forTenant(params.t)).owner;
  const catalog = await loadCatalog(data, params.w);
  const resources = await kernel.db
    .selectFrom("resource")
    .select(["path", "body", "ownership"])
    .where("workspace_id", "=", params.w)
    // A derived table is declared by its model, at the same path (decision 0013).
    .where("kind", "in", ["table", MODEL_KIND])
    .execute();
  const items = [];
  for (const table of catalog) {
    const resource =
      table.status === "active"
        ? resources.find((candidate) => candidate.path === table.name)
        : undefined;
    items.push({
      id: table.id,
      name: table.name,
      description: (resource?.body as { description?: string } | undefined)?.description ?? "",
      status: table.status,
      managedIn: resource?.ownership ?? table.managedIn ?? "code",
      columnCount: table.columns.filter((column) => column.status === "active").length,
      rowCount: await rowCount(kernel, params, table.physicalName),
      policy: table.policy as Record<string, unknown>,
      builtBy: table.builtBy ?? null,
    });
  }
  return items;
}

/**
 * One table: its columns, the retired ones included, where its rows are kept, how many there are
 * and what its definition says of it. Asked for by a name it had before a rename, it answers
 * and says so (through `reader.moved`).
 */
export async function tableDetail(
  kernel: Kernel,
  reader: TableReader,
  params: TablePlace,
  asked: string,
  id?: string,
) {
  const name = await currentName(kernel, reader, params, asked);
  const data = (await kernel.data.forTenant(params.t)).owner;
  const catalog = await loadCatalog(data, params.w);
  const table = id
    ? catalog.find((candidate) => candidate.name === name && candidate.id === id)
    : (catalog.find((candidate) => candidate.name === name && candidate.status === "active") ??
      catalog.find((candidate) => candidate.name === name));
  // A table that is not there is refused as the rows are.
  if (!table) return describeTable(data, params.w, name) as never;
  const resource = await kernel.db
    .selectFrom("resource")
    .select(["ownership", "body", "meta"])
    .where("workspace_id", "=", params.w)
    .where("kind", "in", ["table", MODEL_KIND])
    .where("path", "=", name)
    .executeTakeFirst();
  // What the table and its columns are for is in its definition, not in the catalog.
  const defined = (resource?.body ?? {}) as {
    description?: string;
    columns?: Record<string, { description?: string }>;
    indexes?: string[][];
  };
  const schema = workspaceSchema(params.w);
  // A retired table has no definition, but the indexes the platform made on it are still
  // there. They are read from where they are, so that bringing the table back keeps them.
  if (!resource && table.status === "retired") {
    const kept = await sql<{ columns: string[] }>`
      select array_agg(a.attname::text order by k.ord) as columns
      from pg_index i
      join pg_class c on c.oid = i.indrelid
      join pg_class ic on ic.oid = i.indexrelid
      join pg_namespace n on n.oid = c.relnamespace
      cross join lateral unnest(i.indkey) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
      where n.nspname = ${schema} and c.relname = ${table.physicalName}
        and ic.relname like 'ix\\_%'
      group by ic.relname
      order by ic.relname
    `.execute(data);
    const names = new Map(table.columns.map((column) => [column.physicalName, column]));
    const found = kept.rows
      .map((row) => row.columns.map((physical) => names.get(physical)))
      .filter((list) => list.every((column) => column?.status === "active"))
      .map((list) => list.map((column) => (column as { name: string }).name));
    if (found.length > 0) defined.indexes = found;
  }
  const held = new Map<string, number>();
  const retiredColumns = table.columns.filter((candidate) => candidate.status === "retired");
  // When each retired column left its definition, for the table's page (#408).
  const retiredAt = new Map<string, Date | null>();
  if (retiredColumns.length > 0) {
    const rows = await data
      .selectFrom("data_column")
      .select(["id", "retired_at"])
      .where(
        "id",
        "in",
        retiredColumns.map((column) => column.id),
      )
      .execute();
    for (const row of rows) retiredAt.set(row.id, row.retired_at);
  }
  // When a statement last wrote it (#423): a table's page says when its rows last changed.
  const mark = (await changeMarks(data, [table.id])).get(table.id);
  for (const column of retiredColumns) {
    const kept = await sql<{
      n: string;
    }>`select count(${sql.ref(column.physicalName)}) as n from ${sql.id(schema, table.physicalName)}`.execute(
      data,
    );
    held.set(column.id, Number(kept.rows[0]?.n ?? 0));
  }
  return {
    id: table.id,
    name,
    ...(defined.description ? { description: defined.description } : {}),
    status: table.status,
    managedIn: (table.status === "active" ? resource?.ownership : table.managedIn) ?? "code",
    policy: table.policy as Record<string, unknown>,
    builtBy: table.builtBy ?? null,
    changedAt: mark?.changedAt ? new Date(mark.changedAt).toISOString() : null,
    ...(table.builtBy
      ? {
          model: await derivedTableFacts(
            kernel,
            params.w,
            table.builtBy,
            resource,
            // A history's versions, current and closed (decision 0020 §9).
            async () => {
              const current = table.columns.find(
                (column) => column.name === "is_current" && column.status === "active",
              );
              if (!current) return { current: 0, closed: 0 };
              const counted = await sql<{ current: string; closed: string }>`
                select count(*) filter (where ${sql.ref(current.physicalName)}) as current,
                  count(*) filter (where not ${sql.ref(current.physicalName)}) as closed
                from ${sql.id(schema, table.physicalName)}
              `.execute(data);
              return {
                current: Number(counted.rows[0]?.current ?? 0),
                closed: Number(counted.rows[0]?.closed ?? 0),
              };
            },
          ),
        }
      : {}),
    display: table.display ?? null,
    ...(defined.indexes && defined.indexes.length > 0 ? { indexes: defined.indexes } : {}),
    rowCount: await rowCount(kernel, params, table.physicalName),
    stored: { schema, table: table.physicalName },
    columns: table.columns.map((column) => ({
      id: column.id,
      name: column.name,
      ...(defined.columns?.[column.name]?.description
        ? { description: defined.columns[column.name]?.description as string }
        : {}),
      type: column.type,
      required: column.required,
      unique: column.unique,
      default: column.default ?? null,
      references: column.referenceTable,
      ...(column.referenceTable ? { onDelete: column.onDelete ?? "restrict" } : {}),
      ...(column.options?.values
        ? { values: column.options.values, retiredValues: column.options.retired ?? [] }
        : {}),
      status: column.status,
      ...(column.status === "retired"
        ? {
            retiredAt: retiredAt.get(column.id)
              ? new Date(retiredAt.get(column.id) as Date).toISOString()
              : null,
          }
        : {}),
      held: held.get(column.id) ?? null,
    })),
  };
}

/**
 * The scope to read with when the caller asks to look through an end user's
 * eyes, or through a group's: someone in that group and nothing else, who owns
 * no row, the way the builder previews an app for an audience. The rows route, the totals
 * route and a check of a model's rules (#670) all read a person through here.
 */
export async function seenAs(
  kernel: Kernel,
  tenantId: string,
  scope: DataScope,
  as: string | undefined,
  asGroup?: string | undefined,
) {
  if (asGroup !== undefined) {
    if (!scope.all)
      throw forbiddenBecause("This needs the permission to read every row of this table.");
    const group =
      (await kernel.db
        .selectFrom("end_user_group")
        .select(["id", "key", "name"])
        .where("id", "=", asGroup)
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst()) ??
      (await kernel.db
        .selectFrom("principal_group")
        .select(["id", "key", "name"])
        .where("id", "=", asGroup)
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst());
    if (!group) throw badRequest("`asGroup` is not a group of this tenant.");
    return {
      principalId: "00000000-0000-0000-0000-000000000000",
      all: false,
      groups: groupValues([group]),
      attributes: {},
    } satisfies DataScope;
  }
  if (as === undefined) return scope;
  // Only someone who may see every row may look through another person's eyes.
  if (!scope.all)
    throw forbiddenBecause("This needs the permission to read every row of this table.");
  const person = await kernel.db
    .selectFrom("end_user")
    .select("id")
    .where("id", "=", as)
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
  if (!person) throw badRequest("`as` is not an end user of this tenant.");
  return scopeFor(kernel, tenantId, { type: "end_user", id: person.id }, false);
}
