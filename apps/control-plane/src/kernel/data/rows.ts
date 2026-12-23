import type { IncomingMessage } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { endedEarly, sql } from "@volvel/db";
import {
  hasNul,
  isCalendarDate,
  isIsoTime,
  type SourceConversion,
  type TablePolicy,
} from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { endUserAttributes } from "../endusers.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { constraintName, workspaceSchema } from "./apply.js";
import {
  type AnyDb,
  dialectOf,
  type RowConnector,
  type RowDialect,
  type Sql,
  writerOf,
} from "./dialect.js";
import { postgresDialect } from "./dialects/postgres.js";
import { ExactJson, hasLongNumbers, keepBare, longNumbersDiffer } from "./exact-json.js";
import { keepNumbers, type OnNumbers } from "./keep-numbers.js";
import { PLATFORM_TYPES } from "./platform-types.js";
export type Row = Record<string, unknown>;

export interface ColumnMeta {
  name: string;
  physicalName: string;
  type: string;
  required: boolean;
  hasDefault: boolean;
  /** False for a column of an external table whose type the platform only reads. */
  writable: boolean;
  /** For an enum or an enum_list: the values a row may be given, in order. */
  values?: string[];
  /** Values it had and no longer offers. A row that holds one may keep it, and is found by it. */
  retired?: string[];
  /** For a reference: the table it points to. */
  references?: string;
  /**
   * For a column of a source's table: how its value is read, as the one type map says
   * (decision 0018 §6). A time without a time zone is read as UTC, as an extract reads it.
   */
  conversion?: SourceConversion;
  /**
   * For a column of a source's table in another engine than Postgres: its type as the source names
   * it (`datetime2`, `money`), for the dialect to read it as text the platform's type takes exactly.
   */
  sourceType?: string;
  /** For a text column of a SQL Server source: the rules it is compared and ordered by. */
  collation?: string;
}

/** A table that rows can be read from and written to: a workspace's own, or one in an external source. */
export interface RowTarget {
  name: string;
  schema: string;
  table: string;
  /** The column that identifies a row. Null for an external table with no single-column key. */
  key: string | null;
  columns: ColumnMeta[];
  /** Workspace tables get their ID and timestamps from the platform. */
  managed: boolean;
  policy: TablePolicy;
  resourceId: string | null;
  /** The column that stands for a row where another table refers to it. */
  display?: string | null;
  /** For a derived table, the path of the model that builds it: no person or app writes it. */
  builtBy?: string | null;
  /** For a source's table, what its user may do to the rows, as the source says. */
  writes?: { insert: boolean; update: boolean; delete: boolean };
  /** For a source's table its user may not write, why. */
  readOnly?: string;
  /**
   * For a source's table, the database it is in, whose dialect its rows are read and written in
   * (decision 0023 §8). Absent: Postgres, as a workspace's own table always is.
   */
  connector?: RowConnector;
}

/**
 * The one refusal of a write to a derived table (decision 0013, section 2), made by each of the
 * four row writes, which every way a person, a script, a page or an app writes rows reaches.
 * The model's run writes with its own statement, and never comes here.
 */
export function derivedTableRefusal(builtBy: string): HttpError {
  return new HttpError(
    409,
    "derived_table",
    `Built by ${builtBy}. Change the model, not the rows.`,
  );
}

/** Refuses a write to a table a model builds. */
export function refuseDerived(target: Pick<RowTarget, "builtBy">): void {
  if (target.builtBy) throw derivedTableRefusal(target.builtBy);
}

const SYSTEM: ColumnMeta[] = [
  {
    name: "id",
    physicalName: "id",
    type: "uuid",
    required: true,
    hasDefault: true,
    writable: false,
  },
  {
    name: "created_at",
    physicalName: "created_at",
    type: "timestamp",
    required: true,
    hasDefault: true,
    writable: false,
  },
  {
    name: "updated_at",
    physicalName: "updated_at",
    type: "timestamp",
    required: true,
    hasDefault: true,
    writable: false,
  },
];

/** A workspace's active table, as rows are read from and written to it. */
export async function describeTable(
  db: Db | Trx,
  workspaceId: string,
  name: string,
): Promise<RowTarget> {
  const table = await db
    .selectFrom("data_table")
    .selectAll()
    .where("workspace_id", "=", workspaceId)
    .where("name", "=", name)
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!table) throw notFound(`The table ${name}`);
  const columns = await db
    .selectFrom("data_column")
    .selectAll()
    .where("table_id", "=", table.id)
    .where("status", "=", "active")
    .orderBy(sql`coalesce(position, 0)`)
    .orderBy("created_at")
    .orderBy("name")
    .execute();
  return {
    name,
    schema: workspaceSchema(workspaceId),
    table: table.physical_name,
    key: "id",
    managed: true,
    policy: table.policy,
    resourceId: table.resource_id,
    display: table.display_column,
    builtBy: table.built_by,
    columns: [
      ...SYSTEM,
      ...columns.map((column) => ({
        name: column.name,
        physicalName: column.physical_name,
        type: column.type,
        required: column.required,
        hasDefault: column.default_value !== null && column.default_value !== undefined,
        writable: true,
        ...(column.options?.values
          ? { values: column.options.values.map((one) => one.value) }
          : {}),
        ...(column.options?.retired?.length ? { retired: column.options.retired } : {}),
        ...(column.reference_table ? { references: column.reference_table } : {}),
      })),
    ],
  };
}

export interface DataScope {
  /** Who is asking. Null for a script acting as the workspace. */
  principalId: string | null;
  /** Whether the caller may see and change every row, whatever the table's policy. */
  all: boolean;
  /** The IDs and the names of the groups the person is in, for rules that match a row to a group. */
  groups?: string[];
  /** The person's attributes, for rules that match a row to one of them. */
  attributes?: Record<string, string>;
}

/**
 * Who a person is to a table's rules: their ID, the groups they are in, and
 * their attributes. A member's groups are groups of members and an end user's
 * are groups of end users. Read on each request, so that being put in a group
 * or taken out takes effect at once.
 */
export async function scopeFor(
  kernel: Kernel,
  tenantId: string,
  principal: { type: string; id: string | null },
  all: boolean,
): Promise<DataScope> {
  if (principal.id === null) return { principalId: null, all };
  const id = principal.id;
  if (principal.type === "end_user") {
    const [groups, user] = await Promise.all([
      kernel.db
        .selectFrom("end_user_group_member")
        .innerJoin("end_user_group", "end_user_group.id", "end_user_group_member.group_id")
        .select(["end_user_group.id", "end_user_group.key", "end_user_group.name"])
        .where("end_user_group_member.end_user_id", "=", id)
        .where("end_user_group.tenant_id", "=", tenantId)
        .execute(),
      kernel.db
        .selectFrom("end_user")
        .select(["attributes", "email", "email_proved_at"])
        .where("id", "=", id)
        .where("tenant_id", "=", tenantId)
        .executeTakeFirst(),
    ]);
    return {
      principalId: id,
      all,
      groups: groupValues(groups),
      // With the built-in `email`, which holds the address only once it is proved (#31).
      attributes: user ? endUserAttributes(user) : {},
    };
  }
  if (principal.type === "member") {
    const groups = await kernel.db
      .selectFrom("group_member")
      .innerJoin("principal_group", "principal_group.id", "group_member.group_id")
      .select(["principal_group.id", "principal_group.key", "principal_group.name"])
      .where("group_member.member_id", "=", id)
      .where("principal_group.tenant_id", "=", tenantId)
      .execute();
    return { principalId: id, all, groups: groupValues(groups) };
  }
  return { principalId: id, all };
}

/**
 * What a row may hold to be a group's: its ID, in a uuid column; in a text
 * column its key, which never changes, or what it is called, as rows written
 * before keys hold it. A row that holds the name stops matching when the group
 * is renamed: write the key.
 */
export const groupValues = (groups: readonly { id: string; key: string; name: string }[]) => [
  ...new Set(groups.flatMap((group) => [group.id, group.key, group.name])),
];

/** How long a claim outlives the statement it was made for. */
const CLAIM_SECONDS = 300;

/**
 * The workspace a request for rows is for, and its tenant. The claim names both, and the
 * database lets the request reach only that workspace's tables (decision 0032).
 */
export interface DataPlace {
  tenantId: string;
  workspaceId: string;
}

/**
 * Who is asking, signed with a key the rows connection's role cannot read. A policy takes it
 * from `vx.claim()`, which checks the signature: nothing run there can say it is someone else.
 * Signed for `withData`, and for a check of a model's rules (#670).
 */
export function signedClaim(
  store: { sign(claim: string): string },
  at: DataPlace,
  who: DataScope,
  timeoutMs: number,
): string {
  return store.sign(
    JSON.stringify({
      // The workspace the request is for (decision 0032): every table's policy lets through only
      // a claim that names the table's own workspace and tenant.
      tenant: at.tenantId,
      workspace: at.workspaceId,
      principal: who.principalId ?? "",
      all: who.all,
      groups: who.groups ?? [],
      attrs: who.attributes ?? {},
      // Good for as long as a statement may run, and some more for clocks that differ.
      exp: Math.floor(Date.now() / 1000) + Math.ceil(timeoutMs / 1000) + CLAIM_SECONDS,
    }),
  );
}

/**
 * Runs a request for a tenant's rows. It runs on a connection signed in as a
 * role that owns nothing, so every table's row policy applies, and the policy
 * is told who is asking for as long as the transaction lasts. Nothing run on
 * that connection can become the role that owns the tables.
 *
 * Who is asking, and for which workspace, is a signed claim, which the
 * connection's role cannot make. Every table's policy reads only the rows of
 * its own workspace, for a claim that names that workspace (decision 0032).
 * SQL that a caller wrote runs here only through `runQuery`, which has
 * parsed it, found it to be one SELECT over the workspace's own tables
 * calling allowed functions, and written it again (Decision 0003).
 */
export async function withData<T>(
  kernel: Kernel,
  at: DataPlace,
  scope: DataScope,
  run: (trx: AnyDb, actAs: (scope: DataScope) => Promise<void>) => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  const { tenantId } = at;
  const store = await kernel.data.forTenant(tenantId);
  const timeoutMs = options.timeoutMs ?? kernel.config.limits.dataStatementTimeoutMs;
  // A page's action may act as another person, never in another workspace.
  const claimFor = (who: DataScope) => signedClaim(store, at, who, timeoutMs);
  const work = () =>
    store.rows.transaction().execute(async (trx) => {
      // No one statement holds a connection for long: past the limit it is stopped.
      // Days and months are UTC's, whatever zone the database was set up with.
      await sql`select
        set_config('app.claim', ${claimFor(scope)}, true),
        set_config('statement_timeout', ${String(timeoutMs)}, true),
        set_config('TimeZone', 'UTC', true)`.execute(trx);
      // For a page's action (phase 26): it reads as the caller, then writes as its own grant.
      const actAs = async (who: DataScope) => {
        await sql`select set_config('app.claim', ${claimFor(who)}, true)`.execute(trx);
      };
      try {
        return await run(trx as unknown as AnyDb, actAs);
      } catch (error) {
        throw translate(error, timeoutMs);
      }
    });
  // Each tenant has a share of the connections, on the platform database and on a dedicated one
  // (several tenants may name one location), so one tenant's slow requests leave the others room.
  const result = await kernel.data.gate.run(tenantId, work);
  const returned = rowsIn(result);
  if (returned > 0) kernel.figures.add(tenantId, null, "rows.returned", returned);
  return result;
}

/** How many rows a data call gave back, by the shapes its callers use: a list, a page, a result. */
function rowsIn(result: unknown): number {
  if (Array.isArray(result)) return result.length;
  if (!result || typeof result !== "object") return 0;
  for (const key of ["items", "rows"] as const) {
    const list = (result as Record<string, unknown>)[key];
    if (Array.isArray(list)) return list.length;
  }
  return 0;
}

/**
 * Database refusals that are the caller's doing, in words they can act on: the same words for each
 * engine, from its dialect's reading of its own codes.
 */
export function translate(
  error: unknown,
  timeoutMs?: number,
  dialect: RowDialect = postgresDialect,
): unknown {
  const failure = dialect.failure(error);
  switch (failure?.kind) {
    case "timeout":
      if (timeoutMs === undefined) return error;
      return new HttpError(
        422,
        "too_slow",
        `This took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. ` +
          "Narrow the filter, or add an index on the columns it filters and sorts by.",
      );
    case "denied":
      return new HttpError(
        403,
        "forbidden",
        "This table's policy only lets you write rows you own, or rows its rules give you.",
      );
    case "unique":
      return new HttpError(
        409,
        "conflict",
        failure.column
          ? `Another row already has that value for "${failure.column}".`
          : "Another row already has that value.",
      );
    case "referenced":
      return new HttpError(409, "conflict", "Another row still refers to this one.");
    case "dangling":
      return new HttpError(409, "conflict", "A reference points to a row that does not exist.");
    case "required":
      return badRequest(`A value is required for "${failure.column ?? "a column"}".`);
    case "fits":
      return badRequest("A value does not fit its column.");
    // A character the database cannot store, a value too long to index, and a statement with
    // more values than the protocol carries: the caller's values, not a fault here.
    case "character":
      return badRequest("A value holds a character that cannot be stored.");
    case "too_long":
      return badRequest(
        "A value is too long for a column that is unique or indexed. Shorten it, or take the rule off the column.",
      );
    case "too_many":
      return badRequest(
        "The request holds more values than one statement can carry. Send fewer rows.",
      );
    default:
      return error;
  }
}

/**
 * Names the column behind a unique violation. Postgres leaves the detail out
 * of the error when the caller may not see the whole table, so the column is
 * found from the constraint's name.
 */
async function naming<T>(target: RowTarget, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const failure = dialectOf(target).failure(error);
    // A column that came back from retirement is required of every row written from then on.
    const gap =
      failure?.kind === "check"
        ? target.columns.find(
            (candidate) =>
              constraintName("nn", target.table, candidate.physicalName) === failure.constraint,
          )
        : undefined;
    if (gap) throw badRequest(`A value is required for "${gap.name}".`);
    // A value that is not one of an enum's, which the check on the column caught.
    const strayed =
      failure?.kind === "check"
        ? target.columns.find(
            (candidate) =>
              constraintName("ev", target.table, candidate.physicalName) === failure.constraint,
          )
        : undefined;
    if (strayed) throw badRequest(`A value is not one "${strayed.name}" may hold.`);
    const violated = failure?.kind === "unique" ? failure.constraint : undefined;
    const column = target.columns.find(
      (candidate) => constraintName("uq", target.table, candidate.physicalName) === violated,
    );
    if (column)
      throw new HttpError(
        409,
        "conflict",
        `Another row already has that value for "${column.name}".`,
        // Names the field, so a form marks it.
        [{ path: `/${column.name}`, message: "Another row already has this value." }],
      );
    throw error;
  }
}

// ----- Values -----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class Invalid extends Error {}

/** Checks a value against its column's type and gives what to send to the database. */
function toDatabase(column: ColumnMeta, value: unknown, kept?: unknown): unknown {
  if (value === null || value === undefined) return null;
  const fail = (expected: string) => new Invalid(`must be ${expected}`);
  switch (column.type) {
    case "text":
      if (typeof value !== "string") throw fail("text");
      if (hasNul(value)) throw fail("text without the character with code 0");
      return value;
    case "integer":
      if (!Number.isSafeInteger(value)) throw fail("a whole number");
      return value;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw fail("a number");
      return value;
    case "boolean":
      if (typeof value !== "boolean") throw fail("true or false");
      return value;
    case "timestamp":
      // ISO 8601 with its zone, and a moment that exists: never read in the server's own zone.
      if (!isIsoTime(value))
        throw fail("a date and time that exists, with its zone, such as 2026-01-31T09:30:00Z");
      return new Date(value).toISOString();
    case "date":
      if (!isCalendarDate(value)) throw fail("a day that exists, such as 2026-01-31");
      return value;
    case "json":
      // What was read from a row and is copied to another (`exactText`).
      if (value instanceof ExactJson) return value.text;
      if (hasNul(value)) throw fail("json without the character with code 0");
      return JSON.stringify(value);
    case "enum":
      if (
        typeof value !== "string" ||
        !(column.values?.includes(value) || (kept === value && column.retired?.includes(value)))
      ) {
        throw fail(`one of: ${(column.values ?? []).join(", ")}`);
      }
      return value;
    case "enum_list": {
      const offered = column.values ?? [];
      // A value the list no longer offers may stay in a row that holds it.
      const holds = Array.isArray(kept) ? (kept as unknown[]) : [];
      if (
        !Array.isArray(value) ||
        !value.every(
          (one) =>
            typeof one === "string" &&
            (offered.includes(one) || (column.retired?.includes(one) && holds.includes(one))),
        )
      ) {
        throw fail(`a list of these: ${offered.join(", ")}`);
      }
      // Each once, in the order given.
      return [...new Set(value as string[])];
    }
    case "uuid":
    case "reference":
    case "file":
      if (typeof value !== "string" || !UUID.test(value)) throw fail("an ID");
      return value;
    default:
      throw fail("something this column can hold");
  }
}

/**
 * A decimal number's digits and where its point is, so that two ways to write a number are one:
 * `1.5e17`, `1.5e+17` and `150000000000000000` are `15` and 18.
 */
function digitsOf(text: string): string {
  const [, whole = "", fraction = "", exponent = "0"] =
    /^-?(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text) ?? [];
  const all = whole + fraction;
  const digits = all.replace(/^0+/, "");
  const point = whole.length + Number(exponent) - (all.length - digits.length);
  return `${digits.replace(/0+$/, "")} ${point}`;
}

function fromDatabase(column: ColumnMeta, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (column.type === "integer" || column.type === "number") {
    // A number a double cannot hold exactly (a source's bigint or numeric) is given as the text
    // the database wrote, so that two keys are never one number and NaN is not an empty cell.
    const text = String(value);
    const number = Number(text);
    const exact =
      Number.isFinite(number) &&
      (column.type === "integer"
        ? Number.isSafeInteger(number)
        : text.replace(/\D/g, "").replace(/^0+/, "").length <= 15 ||
          // Only a float is written with an exponent, and it is a double already (#1283).
          /e/i.test(text) ||
          digitsOf(text) === digitsOf(String(number)));
    return exact ? number : text;
  }
  if (column.type === "timestamp") {
    // A source's `infinity` is no moment a date can hold: it is shown as the word it is.
    const moment = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(moment.getTime()) ? String(value) : moment.toISOString();
  }
  // SQL Server gives a uniqueidentifier in capitals; Postgres, and the API, in small letters.
  if (column.type === "uuid" && typeof value === "string") return value.toLowerCase();
  return value;
}

const selectList = (target: RowTarget, dialect: RowDialect) =>
  sql.join(target.columns.map((column) => dialect.selected(column)));
function shape(target: RowTarget, row: Row): Row {
  const shaped: Row = Object.fromEntries(
    target.columns.map((column) => [column.name, fromDatabase(column, row[column.name])]),
  );
  for (const column of target.columns) if (column.type === "json") keepBare(shaped, column.name);
  return shaped;
}

function column(target: RowTarget, name: unknown, path: string): ColumnMeta {
  const found =
    typeof name === "string"
      ? target.columns.find((candidate) => candidate.name === name)
      : undefined;
  if (!found)
    throw badRequest("The request names a column the table does not have.", [
      { path, message: `there is no column "${String(name)}" in ${target.name}` },
    ]);
  return found;
}

// ----- Filters -----

export type Filter =
  { and: Filter[] } | { or: Filter[] } | { column: string; op: string; value?: unknown };

const COMPARE: Record<string, string> = {
  eq: "=",
  ne: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};
const MAX_CONDITIONS = 50;

/**
 * The table a reference column points to, as a filter reads it to find a row by its key or its
 * display rather than its ID: its place, and the physical names of the two columns. It is read in
 * the same statement as the rows, under the same claim, so the caller's rules there decide which
 * of its rows can be matched.
 */
export interface PointedTable {
  schema: string;
  table: string;
  key: string;
  display: string;
}

/** By reference column, the table each points to, for a filter that names its rows. */
export type PointedTables = Readonly<Record<string, PointedTable>>;

/**
 * The reference columns a filter finds by something other than an ID: text it contains (in the
 * display or the key of the row pointed to), or a value that is not an ID (a key or a display).
 * Only these need the table they point to, and the right to read it.
 */
export function namedReferences(target: RowTarget, filter: unknown): string[] {
  const found = new Set<string>();
  const walk = (node: unknown) => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return;
    const one = node as Record<string, unknown>;
    for (const joiner of ["and", "or"]) {
      const parts = one[joiner];
      if (Array.isArray(parts)) for (const part of parts) walk(part);
    }
    const meta = target.columns.find((column) => column.name === one.column);
    if (!meta?.references) return;
    const op = String(one.op ?? "eq");
    const values = Array.isArray(one.value) ? one.value : [one.value];
    if (
      op === "contains" ||
      op === "not_contains" ||
      (["eq", "ne", "in"].includes(op) &&
        values.some((value) => typeof value === "string" && !UUID.test(value)))
    )
      found.add(meta.name);
  };
  walk(filter);
  return [...found];
}

/**
 * A reference found by the row it points to: by text its display or key contains, or by its key,
 * or its display in any case, beside any IDs. Nothing when the test names rows by ID alone, which
 * the rest of the filter compares as it always has.
 */
function referenceNamed(
  dialect: RowDialect,
  meta: ColumnMeta,
  pointed: PointedTable | undefined,
  op: string,
  value: unknown,
  invalid: (message: string) => Error,
): Sql | undefined {
  const reference = sql.ref(meta.physicalName);
  const noName = () =>
    invalid(
      `"${meta.name}" points to ${meta.references}, which names its rows by no column: find it by ID`,
    );
  const rows = (test: (key: Sql, shown: Sql) => Sql) => {
    if (!pointed) throw noName();
    const key = dialect.text(sql.ref(`vx_o.${pointed.key}`));
    const shown = dialect.text(sql.ref(`vx_o.${pointed.display}`));
    return sql`(select vx_o.id from ${sql.id(pointed.schema, pointed.table)} as vx_o where ${test(key, shown)})`;
  };
  if (op === "contains" || op === "not_contains") {
    if (typeof value !== "string")
      throw invalid(`"${op}" on a reference needs text to look for in the rows it points to`);
    const found = rows(
      (key, shown) => sql`(${dialect.contains(shown, value)} or ${dialect.contains(key, value)})`,
    );
    // A row that points nowhere does not contain the text, so it is among those that do not.
    return op === "contains" ? sql`${reference} in ${found}` : dialect.notIn(reference, found);
  }
  if (!["eq", "ne", "in"].includes(op)) return undefined;
  const values = op === "in" && Array.isArray(value) ? value : [value];
  if (!values.every((one) => typeof one === "string")) return undefined;
  const named = (values as string[]).filter((one) => !UUID.test(one));
  if (named.length === 0) return undefined;
  if (values.length > 200) throw invalid(`"in" needs a list of 1 to 200 values`);
  const ids = (values as string[]).filter((one) => UUID.test(one));
  const lowered = named.map((one) => one.toLowerCase());
  const found = rows(
    (key, shown) =>
      sql`(${dialect.among(key, named, "text")} or ${dialect.among(sql`lower(${shown})`, lowered, "text")})`,
  );
  const is =
    ids.length > 0
      ? sql`(${dialect.among(reference, ids, "uuid")} or ${reference} in ${found})`
      : sql`${reference} in ${found}`;
  return op === "ne" ? sql`not (${is})` : is;
}

/**
 * A time the API gives is in milliseconds, and the column may hold more (a row made by the
 * database itself has microseconds). A time therefore stands for its whole millisecond.
 */
function compareTime(dialect: RowDialect, reference: Sql, op: string, value: string) {
  const { from, to } = dialect.time(value);
  switch (op) {
    case "eq":
      return sql`(${reference} >= ${from} and ${reference} < ${to})`;
    case "ne":
      return sql`(${reference} < ${from} or ${reference} >= ${to})`;
    case "gt":
      return sql`${reference} >= ${to}`;
    case "gte":
      return sql`${reference} >= ${from}`;
    case "lt":
      return sql`${reference} < ${from}`;
    default:
      return sql`${reference} < ${to}`;
  }
}

/** A value as a column of it is compared and ordered (`RowDialect.typed`). */
const typed = (dialect: RowDialect, meta: ColumnMeta, value: unknown): Sql =>
  dialect.typed?.(meta, value) ?? sql`${value}`;

function compileFilter(
  dialect: RowDialect,
  target: RowTarget,
  filter: unknown,
  pointed: PointedTables = {},
  path = "/filter",
  count = { n: 0 },
): Sql {
  const invalid = (message: string) => badRequest("The filter is not valid.", [{ path, message }]);
  if (typeof filter !== "object" || filter === null || Array.isArray(filter))
    throw invalid("must be an object");
  const node = filter as Record<string, unknown>;
  for (const joiner of ["and", "or"] as const) {
    if (joiner in node) {
      const parts = node[joiner];
      if (!Array.isArray(parts) || parts.length === 0)
        throw invalid(`"${joiner}" needs a list of conditions`);
      const compiled = parts.map((part, index) =>
        compileFilter(dialect, target, part, pointed, `${path}/${joiner}/${index}`, count),
      );
      return sql`(${sql.join(compiled, joiner === "and" ? sql` and ` : sql` or `)})`;
    }
  }
  if (++count.n > MAX_CONDITIONS)
    throw invalid(`a filter can have at most ${MAX_CONDITIONS} conditions`);
  const meta = column(target, node.column, `${path}/column`);
  const reference = sql.ref(meta.physicalName);
  const op = String(node.op ?? "eq");
  const value = (raw: unknown) => {
    try {
      return toDatabase(compared, raw);
    } catch (error) {
      if (error instanceof Invalid)
        throw badRequest("The filter is not valid.", [
          { path: `${path}/value`, message: `the value for "${meta.name}" ${error.message}` },
        ]);
      throw error;
    }
  };
  if (op === "is_null")
    return node.value === false ? sql`${reference} is not null` : sql`${reference} is null`;
  if (op === "has") {
    if (meta.type !== "enum_list" || typeof node.value !== "string")
      throw invalid(`"has" works on a list of values, with one value to look for`);
    // Any text: a row may still hold a value the list no longer offers, and is found by it.
    return dialect.holds(reference, node.value);
  }
  if (meta.type === "enum_list")
    throw invalid(`a list of values can only be tested with has or is_null`);
  // An enum is compared with any text, so a filter can still find rows that hold a retired value.
  const compared = meta.type === "enum" ? { ...meta, type: "text" } : meta;
  if (meta.references) {
    const named = referenceNamed(dialect, meta, pointed[meta.name], op, node.value, invalid);
    if (named) return named;
  }
  if (op === "contains" || op === "not_contains") {
    if (meta.type !== "text" || typeof node.value !== "string")
      throw invalid(`"${op}" works on text columns, with text to look for`);
    // A row with no text does not contain it, so it is among those that do not.
    return op === "contains"
      ? dialect.contains(reference, node.value)
      : dialect.lacks(reference, node.value);
  }
  if (op === "in") {
    if (!Array.isArray(node.value) || node.value.length === 0 || node.value.length > 200)
      throw invalid(`"in" needs a list of 1 to 200 values`);
    if (meta.type === "timestamp")
      return sql`(${sql.join(
        node.value.map((item) => compareTime(dialect, reference, "eq", value(item) as string)),
        sql` or `,
      )})`;
    return sql`${reference} in (${sql.join(node.value.map((item) => sql`${value(item)}`))})`;
  }
  const operator = COMPARE[op];
  if (!operator)
    throw invalid(
      `there is no operator "${op}". Use eq, ne, gt, gte, lt, lte, in, has, contains, not_contains or is_null`,
    );
  if (node.value === null || node.value === undefined) {
    if (op === "eq") return sql`${reference} is null`;
    if (op === "ne") return sql`${reference} is not null`;
    throw invalid(`"${op}" needs a value`);
  }
  if (meta.type === "json") throw invalid("a json column can only be tested with is_null");
  if (meta.type === "timestamp")
    return compareTime(dialect, reference, op, value(node.value) as string);
  // A script that pages by hand asks for the rows past the last value it was given.
  const given = value(node.value);
  const ranged = op !== "eq" && op !== "ne";
  return sql`${reference} ${sql.raw(operator)} ${ranged ? typed(dialect, meta, given) : given}`;
}

// ----- Operations -----

export interface FindQuery {
  filter?: unknown;
  /** The tables the filter's reference columns point to, where it names their rows. */
  pointed?: PointedTables;
  /** Column names. A leading minus sorts that column downwards. */
  sort?: string[];
  limit?: number;
  offset?: number;
  /**
   * Where the last page ended: its last row's value in the sort column, if
   * any, then its key. A page that starts there neither repeats nor skips a
   * row when rows are added before it, and costs the same however deep it is.
   */
  after?: unknown[];
}

/** A number, a day and a time as a database writes one the API gives as text (`fromDatabase`). */
const NUMBER_TEXT = /^(?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|NaN|-?Infinity)$/i;
const DAY_TEXT = /^(?:-?infinity|\d{4,7}-\d{2}-\d{2}(?: BC)?)$/;
const TIME_TEXT =
  /^(?:-?infinity|\d{4,7}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[+-][\d:]+)?(?: BC)?)$/;

/**
 * What the last row of a page held in the sorted column, as the next page compares it. A cursor
 * carries what the row was given as, and that is not all a write may hold: a list's value it no
 * longer offers, a number a double cannot hold, a time to the microsecond, `infinity`.
 */
function sortedAfter(dialect: RowDialect, meta: ColumnMeta, raw: unknown): unknown {
  if (typeof raw === "string") {
    if (meta.type === "timestamp") {
      if (Number.isNaN(Date.parse(raw)) && !TIME_TEXT.test(raw)) throw new Invalid("a time");
      return dialect.time(raw).from;
    }
    if (meta.type === "date" && DAY_TEXT.test(raw)) return raw;
    if (meta.type === "integer" || meta.type === "number") {
      if (!NUMBER_TEXT.test(raw)) throw new Invalid("a number");
      return dialect.number(raw);
    }
  }
  if (meta.type === "enum") return toDatabase({ ...meta, type: "text" }, raw);
  if (meta.type === "enum_list") {
    if (!Array.isArray(raw) || !raw.every((one) => typeof one === "string"))
      throw new Invalid("a list");
    return raw;
  }
  return toDatabase(meta, raw);
}

/**
 * Whether a page can start after a row rather than after a count of rows:
 * the table has a key, and is sorted by one column at most.
 */
const keyset = (target: RowTarget, sort: string[]) => target.key !== null && sort.length <= 1;

/**
 * What a cursor carries of the sorted column where the row's own value does not say it, beside
 * each row of a page: a time to the microsecond, or a value's place in its list.
 */
const SORT_TEXT = "__sort_text";

export async function findRows(db: AnyDb, target: RowTarget, query: FindQuery = {}) {
  const dialect = dialectOf(target);
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 1000);
  const offset = Math.max(query.offset ?? 0, 0);
  const sort = query.sort ?? [];
  const where =
    query.filter === undefined
      ? dialect.always()
      : compileFilter(dialect, target, query.filter, query.pointed);
  const sorted = sort.map((entry, index) => {
    const descending = entry.startsWith("-");
    return {
      meta: column(target, descending ? entry.slice(1) : entry, `/sort/${index}`),
      descending,
    };
  });
  // The column itself, by its table: a bare name in `order by` is the select list's, where a day or
  // an enum is text, and the next page compares the column.
  const own = (physical: string) => sql`${sql.id(target.table, physical)}`;
  const order = sorted.map(({ meta, descending }) =>
    dialect.order(own(meta.physicalName), descending),
  );
  // The key breaks ties, so paging never repeats or skips a row.
  // SQL Server orders by a term of its own, and once: it refuses a column named twice.
  if (target.key) {
    if (!dialect.ordersByExpression) order.push(sql`${own(target.key)} asc`);
    else if (!sorted.some(({ meta }) => meta.physicalName === target.key))
      order.push(dialect.order(own(target.key), false));
  } else {
    // With no key, every column breaks the tie, so the same rows come in the same order each time
    // (a page by count would otherwise repeat or skip rows). A type with no order of its own is ordered as text.
    const named = new Set(sorted.map(({ meta }) => meta.physicalName));
    for (const meta of target.columns) {
      if (named.has(meta.physicalName)) continue;
      const ref = own(meta.physicalName);
      const orderable = [
        "text",
        "integer",
        "number",
        "boolean",
        "date",
        "timestamp",
        "enum",
      ].includes(meta.type);
      order.push(dialect.order(orderable ? ref : dialect.text(ref), false));
    }
  }
  const keyMeta = target.columns.find((one) => one.physicalName === target.key);
  // A key of type number is not exact in a double: such a table is paged by count, not after a row.
  const byKeyset =
    keyset(target, sort) &&
    keyMeta !== undefined &&
    keyMeta.type !== "number" &&
    ![keyMeta, ...sorted.map((one) => one.meta)].some((meta) => dialect.unsure?.(meta));
  // After the last row: past it in the sort, or level with it and past its key. Rows with no
  // value in the sort column come last, in key order.
  let after = dialect.always();
  const place = sorted[0] && dialect.place?.(sorted[0].meta, own(sorted[0].meta.physicalName));
  if (query.after && byKeyset && keyMeta) {
    const invalid = () => badRequest("The cursor is not valid.");
    const key = sql.ref(keyMeta.physicalName);
    const keyValue = (() => {
      try {
        return typed(dialect, keyMeta, keyParam(keyMeta, query.after?.at(-1)));
      } catch {
        throw invalid();
      }
    })();
    const by = sorted[0];
    if (!by) {
      after = sql`${key} > ${keyValue}`;
    } else {
      const ref = place ?? sql.ref(by.meta.physicalName);
      const raw = query.after[0];
      const value = (() => {
        try {
          if (place && raw !== null) {
            if (!/^\d{1,20}$/.test(String(raw))) throw new Invalid("a place in a list");
            return dialect.number(String(raw));
          }
          const own = sortedAfter(dialect, by.meta, raw);
          return own === null ? null : typed(dialect, by.meta, own);
        } catch {
          throw invalid();
        }
      })();
      after =
        value === null
          ? sql`(${ref} is null and ${key} > ${keyValue})`
          : sql`(${ref} ${sql.raw(by.descending ? "<" : ">")} ${value}
              or (${ref} = ${value} and ${key} > ${keyValue}) or ${ref} is null)`;
    }
  }
  const carried =
    byKeyset && sorted[0]
      ? sorted[0].meta.type === "timestamp"
        ? dialect.text(sql.ref(sorted[0].meta.physicalName))
        : place
      : undefined;
  const result = await sql<Row>`
    select ${selectList(target, dialect)}${carried ? sql`, ${carried} as ${sql.id(SORT_TEXT)}` : sql``}
    from ${sql.id(target.schema, target.table)}
    where ${where} and ${after}
    ${order.length > 0 ? sql`order by ${sql.join(order)}` : (dialect.unordered?.() ?? sql``)}
    ${dialect.page(limit + 1, query.after && byKeyset ? undefined : offset)}
  `.execute(db);
  // A worker's answer stops at its own limit of rows or bytes (decision 0024 §3): the page ends
  // there, and the next carries on after it.
  const early = endedEarly(result.rows);
  const taken = early ? Math.min(result.rows.length, limit) : limit;
  const rows = result.rows.slice(0, taken).map((row) => shape(target, row));
  const lastText = result.rows[rows.length - 1]?.[SORT_TEXT] ?? null;
  const more = result.rows.length > taken || (early && rows.length > 0);
  const lastRow = rows.at(-1);
  return {
    items: rows,
    nextOffset: more && !(query.after && byKeyset) ? offset + rows.length : null,
    // The next page starts after this one's last row, when the table and its sort allow it.
    nextAfter:
      more && byKeyset && keyMeta && lastRow
        ? [
            ...(sorted[0]
              ? [carried ? (lastText ?? null) : (lastRow[sorted[0].meta.name] ?? null)]
              : []),
            lastRow[keyMeta.name],
          ]
        : null,
  };
}

// ----- Totals -----

export const AGGREGATE_FUNCTIONS = ["count", "sum", "avg", "min", "max"] as const;
export type AggregateFunction = (typeof AGGREGATE_FUNCTIONS)[number];
export const BUCKETS = ["day", "week", "month", "year"] as const;
export type Bucket = (typeof BUCKETS)[number];

export interface AggregateQuery {
  /** What to group by. A date or a time can be gathered into days, weeks, months or years. */
  group?: { column: string; bucket?: Bucket }[];
  /** What to work out for each group. With none, the rows are counted. */
  measures?: { fn: AggregateFunction; column?: string }[];
  filter?: unknown;
  /** The tables the filter's reference columns point to, where it names their rows. */
  pointed?: PointedTables;
  /** Names as they come back: a group's or a measure's. A leading minus sorts downwards. */
  sort?: string[];
  limit?: number;
}

export const MAX_GROUPS = 3;
export const MAX_MEASURES = 5;
/** How long totals over a table may take. A table too big for that needs an index or a narrower filter. */
const AGGREGATE_TIMEOUT_MS = 5000;

/** The name a group comes back under: its column, and its bucket when it has one. */
export const groupName = (group: { column: string; bucket?: string | undefined }) =>
  group.bucket ? `${group.column}:${group.bucket}` : group.column;
/** The name a measure comes back under: `count`, or the function and its column. */
export const measureName = (measure: { fn: string; column?: string | undefined }) =>
  measure.column ? `${measure.fn}:${measure.column}` : measure.fn;

/** Reads groups written as `status` or `created_at:month`, and totals written as `count` or `sum:total`. */
export function aggregateQueryFrom(asked: {
  group?: string[] | undefined;
  measure?: string[] | undefined;
  filter?: unknown;
  sort?: string[] | undefined;
  limit?: number | undefined;
}): AggregateQuery {
  return {
    group: (asked.group ?? []).map((part) => {
      const [name = "", bucket] = String(part).split(":");
      return { column: name, ...(bucket !== undefined ? { bucket: bucket as Bucket } : {}) };
    }),
    measures: (asked.measure ?? []).map((part) => {
      const [fn = "", name] = String(part).split(":");
      return { fn: fn as AggregateFunction, ...(name !== undefined ? { column: name } : {}) };
    }),
    ...(asked.filter !== undefined ? { filter: asked.filter } : {}),
    sort: (asked.sort ?? []).map(String),
    ...(asked.limit !== undefined ? { limit: asked.limit } : {}),
  };
}

const NUMERIC = new Set(["integer", "number"]);
const ORDERED = new Set(["integer", "number", "timestamp", "date", "text"]);

/**
 * Totals over the rows a person may see: counts, sums, averages, the least and
 * the most, for the whole table or for each group of rows.
 *
 * It runs where rows are read, so a table's policy applies to it: two people
 * asking for the same total get the total of their own rows. Every name that
 * reaches the statement is a column of the table or comes from a fixed list.
 * What the caller called things never does: results come back by position.
 */
export async function aggregateRows(db: AnyDb, target: RowTarget, query: AggregateQuery = {}) {
  const dialect = dialectOf(target);
  const groups = query.group ?? [];
  const measures = query.measures?.length ? query.measures : [{ fn: "count" as const }];
  const invalid = (path: string, message: string) =>
    badRequest("The request for totals is not valid.", [{ path, message }]);
  if (groups.length > MAX_GROUPS) {
    throw invalid("/group", `rows can be grouped by at most ${MAX_GROUPS} columns`);
  }
  if (measures.length > MAX_MEASURES) {
    throw invalid("/measure", `at most ${MAX_MEASURES} totals can be asked for at once`);
  }

  const names = new Map<string, ReturnType<typeof sql>>();
  const grouped = groups.map((group, index) => {
    const path = `/group/${index}`;
    const meta = column(target, group.column, path);
    if (
      meta.type === "json" ||
      meta.type === "file" ||
      meta.type === "enum_list" ||
      !PLATFORM_TYPES.has(meta.type)
    ) {
      throw invalid(path, `rows cannot be grouped by "${meta.name}", which holds ${meta.type}`);
    }
    const reference = sql.ref(meta.physicalName);
    let expression: Sql = reference;
    if (group.bucket !== undefined) {
      // Checked against the list before it is written into the statement as a word.
      if (!BUCKETS.includes(group.bucket)) {
        throw invalid(
          path,
          `there is no bucket "${String(group.bucket)}". Use ${BUCKETS.join(", ")}`,
        );
      }
      if (meta.type === "timestamp" || meta.type === "date") {
        // Buckets begin at midnight UTC, so the answer does not depend on who is asking.
        expression = dialect.bucket(group.bucket, reference, meta.type);
      } else {
        throw invalid(
          path,
          `"${meta.name}" is not a date or a time, so it has no ${group.bucket}s`,
        );
      }
    }
    const alias = `g${index}`;
    names.set(groupName(group), sql.ref(alias));
    return { name: groupName(group), meta, alias, expression, isDate: meta.type === "date" };
  });
  if (new Set(grouped.map((group) => group.name)).size !== grouped.length) {
    throw invalid("/group", "a column is grouped by twice");
  }

  const measured = measures.map((measure, index) => {
    const path = `/measure/${index}`;
    if (!AGGREGATE_FUNCTIONS.includes(measure.fn)) {
      throw invalid(
        path,
        `there is no total "${String(measure.fn)}". Use ${AGGREGATE_FUNCTIONS.join(", ")}`,
      );
    }
    const alias = `a${index}`;
    const name = measureName(measure);
    names.set(name, sql.ref(alias));
    if (measure.column === undefined) {
      if (measure.fn !== "count") throw invalid(path, `"${measure.fn}" needs a column`);
      return { name, alias, expression: dialect.count(), meta: undefined, fn: measure.fn };
    }
    const meta = column(target, measure.column, path);
    const reference = sql.ref(meta.physicalName);
    if (measure.fn === "count") {
      // Counting a column counts the rows that have a value in it.
      return { name, alias, expression: sql`count(${reference})`, meta, fn: measure.fn };
    }
    const allowed = measure.fn === "sum" || measure.fn === "avg" ? NUMERIC : ORDERED;
    if (!allowed.has(meta.type)) {
      throw invalid(
        path,
        `"${measure.fn}" does not work on "${meta.name}", which holds ${meta.type}`,
      );
    }
    // The function's name is one of five written here, never the caller's text.
    const call = { sum: sql`sum`, avg: sql`avg`, min: sql`min`, max: sql`max` }[measure.fn];
    const total =
      (measure.fn === "sum" || measure.fn === "avg"
        ? dialect.total?.(measure.fn, reference, meta.type)
        : undefined) ?? sql`${call}(${reference})`;
    // A date's least and most are given as the text of the day, as a date is read.
    const expression = meta.type === "date" ? dialect.text(total) : total;
    return { name, alias, expression, meta, fn: measure.fn };
  });
  if (new Set(measured.map((measure) => measure.name)).size !== measured.length) {
    throw invalid("/measure", "a total is asked for twice");
  }

  const limit = Math.min(Math.max(query.limit ?? 200, 1), 1000);
  const where =
    query.filter === undefined
      ? dialect.always()
      : compileFilter(dialect, target, query.filter, query.pointed);
  // A group or a total as an order's term: its name in the select list, or where the engine takes
  // that name only bare, the expression itself.
  const terms = new Map<string, Sql>([
    ...grouped.map((group) => [group.name, group.expression] as const),
    ...measured.map((measure) => [measure.name, measure.expression] as const),
  ]);
  const term = (name: string, alias: Sql) =>
    dialect.ordersByExpression ? (terms.get(name) ?? alias) : alias;
  const order = (query.sort ?? []).map((entry, index) => {
    const descending = entry.startsWith("-");
    const name = descending ? entry.slice(1) : entry;
    const by = names.get(name);
    if (!by) {
      throw invalid(
        `/sort/${index}`,
        `totals can be sorted by ${[...names.keys()].join(", ")}, not "${entry}"`,
      );
    }
    return dialect.order(term(name, by), descending);
  });
  // Groups in their own order after whatever was asked for, so the answer is the same every time.
  for (const group of grouped)
    order.push(dialect.order(term(group.name, sql.ref(group.alias)), false));

  const columns = [
    ...grouped.map(
      (group) =>
        sql`${group.isDate ? dialect.text(group.expression) : group.expression} as ${sql.id(group.alias)}`,
    ),
    ...measured.map((measure) => sql`${measure.expression} as ${sql.id(measure.alias)}`),
  ];
  const groupBy = dialect.groupBy(
    grouped.map((group, index) => ({ position: index + 1, expression: group.expression })),
  );
  const result = await dialect.limited(db, AGGREGATE_TIMEOUT_MS, () =>
    sql<Row>`
    select ${sql.join(columns)} from ${sql.id(target.schema, target.table)}
    where ${where}
    ${grouped.length > 0 ? sql`group by ${groupBy}` : sql``}
    ${order.length > 0 ? sql`order by ${sql.join(order)}` : (dialect.unordered?.() ?? sql``)}
    ${dialect.page(limit + 1)}
  `
      .execute(db)
      .catch((error: unknown) => {
        if (dialect.failure(error)?.kind === "timeout") {
          throw new HttpError(
            422,
            "too_slow",
            `Working out these totals took longer than ${AGGREGATE_TIMEOUT_MS / 1000} seconds. Narrow the filter, or index the columns it uses.`,
          );
        }
        throw error;
      }),
  );

  const items = result.rows.slice(0, limit).map((row) => ({
    by: Object.fromEntries(
      grouped.map((group) => [group.name, fromDatabase(group.meta, row[group.alias])]),
    ),
    values: Object.fromEntries(
      measured.map((measure) => {
        const raw = row[measure.alias];
        if (raw === null || raw === undefined) return [measure.name, null];
        if (measure.fn === "count" || measure.fn === "sum" || measure.fn === "avg") {
          return [measure.name, Number(raw)];
        }
        return [measure.name, fromDatabase(measure.meta as ColumnMeta, raw)];
      }),
    ),
  }));
  return { items, truncated: result.rows.length > limit || endedEarly(result.rows) };
}

function keyColumn(target: RowTarget): ColumnMeta {
  const key = target.columns.find((candidate) => candidate.name === target.key);
  if (!key)
    throw badRequest(
      `The table ${target.name} has no single key column, so its rows can only be listed.`,
    );
  return key;
}

/** A key as the database is given it: a whole number past 2^53 stays text, so it names its own row. */
function keyParam(key: ColumnMeta, raw: unknown): unknown {
  if (key.type === "integer" && typeof raw === "string" && /^-?\d+$/.test(raw)) return raw;
  if (key.type === "number" && typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw)) return raw;
  return toDatabase(key, raw);
}

function keyValue(target: RowTarget, id: string): unknown {
  const key = keyColumn(target);
  try {
    return keyParam(key, id);
  } catch {
    throw notFound("The row");
  }
}

/** Whether `id` could be the key of a row of the table: a malformed one names no row. */
export function isKey(target: RowTarget, id: string): boolean {
  try {
    keyParam(keyColumn(target), id);
    return true;
  } catch {
    return false;
  }
}

/**
 * A row's key as every read gives it: an ID in small letters, a whole number with no zeros before
 * it. The database takes either, so a key that is compared with one it gave back is this one.
 */
export function givenKey(target: RowTarget, id: string): string {
  if (!isKey(target, id)) return id;
  const { type } = keyColumn(target);
  return type === "uuid" ? id.toLowerCase() : type === "integer" ? String(BigInt(id)) : id;
}

export async function getRow(db: AnyDb, target: RowTarget, id: string): Promise<Row> {
  const dialect = dialectOf(target);
  const key = sql.ref(keyColumn(target).physicalName);
  const value = keyValue(target, id);
  // The key equal by the column's own rules, by which two keys differ (`ß` and `ss`), and equal as
  // it was given: a character that the column cannot hold is `?` in the column's type.
  const own = dialect.typed?.(keyColumn(target), value);
  const result = await sql<Row>`
    select ${selectList(target, dialect)} from ${sql.id(target.schema, target.table)}
    where ${key} = ${value}${own ? sql` and ${key} = ${own}` : sql``}
  `.execute(db);
  if (!result.rows[0]) throw notFound("The row");
  return shape(target, result.rows[0]);
}

/** Checks the values of one row and gives them by physical column name. */
function validate(
  target: RowTarget,
  input: unknown,
  index: number | null,
  inserting: boolean,
  held?: Row,
): Map<ColumnMeta, unknown> {
  const prefix = index === null ? "" : `/${index}`;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw badRequest("A row must be an object of column names and values.", [
      { path: prefix || "/", message: "must be an object" },
    ]);
  }
  const issues: { path: string; message: string }[] = [];
  const values = new Map<ColumnMeta, unknown>();
  for (const [name, raw] of Object.entries(input)) {
    const meta = target.columns.find((candidate) => candidate.name === name);
    if (!meta) {
      issues.push({
        path: `${prefix}/${name}`,
        message: `there is no column "${name}" in ${target.name}`,
      });
    } else if (!meta.writable) {
      issues.push({
        path: `${prefix}/${name}`,
        message: target.managed
          ? `"${name}" is set by Volvel`
          : `"${name}" has a type Volvel only reads`,
      });
    } else {
      try {
        const value = toDatabase(meta, raw, held?.[meta.name]);
        if (value === null && meta.required && !(inserting && meta.hasDefault)) {
          issues.push({ path: `${prefix}/${name}`, message: "is required" });
        }
        values.set(meta, value);
      } catch (error) {
        if (!(error instanceof Invalid)) throw error;
        issues.push({ path: `${prefix}/${name}`, message: error.message });
      }
    }
  }
  if (inserting && target.managed) {
    for (const meta of target.columns) {
      if (meta.writable && meta.required && !meta.hasDefault && !values.has(meta)) {
        issues.push({ path: `${prefix}/${meta.name}`, message: "is required" });
      }
    }
  }
  if (issues.length > 0) throw badRequest("The row does not fit the table.", issues);
  return values;
}

export async function insertRows(
  db: AnyDb,
  target: RowTarget,
  inputs: unknown[],
  scope: DataScope,
  onNumbers?: OnNumbers,
): Promise<Row[]> {
  refuseDerived(target);
  const writer = writerOf(target);
  if (inputs.length === 0) return [];
  const rows = inputs.map((input, index) =>
    validate(target, input, inputs.length === 1 ? null : index, true),
  );
  // The column that says whose a row is: the owner column, or one a rule compares with the person.
  const policy = target.policy;
  const ownerName =
    policy.type === "owner"
      ? policy.column
      : policy.type === "rules"
        ? policy.rules.flatMap((rule) =>
            "is" in rule.when && rule.allow !== "read" ? [rule.when.column] : [],
          )[0]
        : undefined;
  const owner = target.columns.find((c) => c.name === ownerName);
  // A row written by a person with no owner given becomes theirs.
  if (owner && scope.principalId)
    for (const values of rows) if (!values.has(owner)) values.set(owner, scope.principalId);
  const written = await naming(target, () => writer.insert(db, target, rows));
  if (onNumbers) {
    for (const values of rows) {
      for (const [meta, value] of values) {
        if (meta.type !== "json" || typeof value !== "string") continue;
        // A new row has nothing stored to put back.
        const numbers = keepNumbers(value, undefined);
        if (numbers.rounded.length > 0) onNumbers(meta.name, numbers);
      }
    }
  }
  return written.map((row) => shape(target, row));
}

export async function updateRow(
  db: AnyDb,
  target: RowTarget,
  id: string,
  patch: unknown,
  onNumbers?: OnNumbers,
): Promise<Row> {
  refuseDerived(target);
  const writer = writerOf(target);
  // A value a list no longer offers may stay in a row that holds it: the row is read for that.
  const mayKeep =
    typeof patch === "object" &&
    patch !== null &&
    target.columns.some((meta) => meta.retired && meta.name in patch);
  const values = validate(
    target,
    patch,
    null,
    false,
    mayKeep ? await getRow(db, target, id) : undefined,
  );
  // A workspace's table has its time of change set, so it always has something to write.
  if (values.size === 0 && !target.managed) return getRow(db, target, id);
  const key = keyValue(target, id);
  const json = [...values].filter(([meta, value]) => meta.type === "json" && value !== null);
  const write = async (held: AnyDb) => {
    if (json.length > 0) {
      const columns = json.map(([meta]) => meta);
      const stored = await writer.hold(held, target, key, columns);
      for (const [meta, text] of json) {
        const kept = keepNumbers(text as string, stored?.[meta.name]);
        values.set(meta, kept.text);
        if (kept.kept.length > 0 || kept.rounded.length > 0) onNumbers?.(meta.name, kept);
      }
    }
    return writer.update(held, target, key, values);
  };
  const row = await naming(target, () =>
    // The lock lasts as long as the transaction: a data source's connection has none of its own.
    json.length === 0 || db.isTransaction ? write(db) : db.transaction().execute(write),
  );
  // A row the policy hides cannot be told apart from one that is not there.
  if (!row) throw notFound("The row");
  return shape(target, row);
}

/** A value as JSON carries it: `-0` is 0 there, and a number too large for it is null. */
const asSent = (value: unknown): unknown =>
  value === undefined ? null : JSON.parse(JSON.stringify(value) ?? "null");

/** Whether two values of a column, as the API gives them, are the same one. */
function sameValue(meta: ColumnMeta, a: unknown, b: unknown): boolean {
  if (meta.type === "timestamp" && typeof a === "string" && typeof b === "string") {
    return a === b || Date.parse(a) === Date.parse(b);
  }
  return isDeepStrictEqual(asSent(a), asSent(b));
}

/**
 * Refuses a change of values that someone else changed too (#1189). `from` holds the value each
 * column of `values` had when the caller began. A column that holds a third value now refuses the
 * whole change; one that holds what is sent already does not, and neither does a change of
 * another column. The row is held until the transaction ends, so `db` is one, and the write
 * that follows changes the values that were compared. `request` is the one that `from` came in:
 * its text has the numbers of a `json` value that reading it rounds.
 */
export async function refuseChangedSince(
  db: AnyDb,
  target: RowTarget,
  id: string,
  values: Record<string, unknown>,
  from: Record<string, unknown>,
  request: IncomingMessage,
): Promise<void> {
  refuseDerived(target);
  // Asked before the row is held, which a database that Volvel only reads would refuse in its own words.
  writerOf(target);
  const missing = Object.keys(values).filter((name) => !Object.hasOwn(from, name));
  if (missing.length > 0) {
    throw badRequest(
      "Send the value that each changed column had, in `from`.",
      missing.map((name) => ({ path: `/from/${name}`, message: "is required" })),
    );
  }
  const held = await sql`
    select 1 from ${sql.id(target.schema, target.table)}
    where ${sql.ref(keyColumn(target).physicalName)} = ${keyValue(target, id)}
    for update
  `.execute(db);
  // As for a write: a row the policy hides, or lets nobody change, is not there.
  if (held.rows.length === 0) throw notFound("The row");
  const now = await getRow(db, target, id);
  const changed = target.columns.filter((meta) => {
    if (!Object.hasOwn(values, meta.name)) return false;
    const held = now[meta.name];
    const long = meta.type === "json" && hasLongNumbers(now, meta.name);
    const asBegun =
      sameValue(meta, held, from[meta.name]) &&
      !(meta.type === "json" && longNumbersDiffer(request, now, meta.name));
    // What is sent never has such a number (`refuseRounded`), so a value with one is another.
    return !asBegun && (long || !sameValue(meta, held, values[meta.name]));
  });
  if (changed.length === 0) return;
  throw new HttpError(
    409,
    "row_changed",
    `Someone else changed ${changed.map((meta) => `"${meta.name}"`).join(", ")} after you read the row. Nothing was saved.`,
    changed.map((meta) => ({ path: `/${meta.name}`, message: "someone else changed this value" })),
  );
}

export async function deleteRow(db: AnyDb, target: RowTarget, id: string): Promise<void> {
  refuseDerived(target);
  const writer = writerOf(target);
  if (!(await writer.remove(db, target, keyValue(target, id)))) throw notFound("The row");
}

/**
 * Deletes several rows by key, in one statement. A key that names no row the
 * caller may see is reported missing, not an error, so a list that changed
 * underneath does not stop the rest. The answer names each row by the key a read gives it.
 */
export async function deleteRows(
  db: AnyDb,
  target: RowTarget,
  asked: string[],
): Promise<{ deleted: string[]; missing: string[] }> {
  refuseDerived(target);
  const writer = writerOf(target);
  // A table with no single key names no row to delete.
  keyColumn(target);
  const ids = asked.map((id) => givenKey(target, id));
  // A key that cannot be one names no row: it is missing, and does not stop the others.
  const keys = ids.filter((id) => isKey(target, id));
  const removed =
    keys.length === 0
      ? []
      : await writer.delete(
          db,
          target,
          keys.map((id) => keyValue(target, id)),
        );
  const deleted = new Set(removed.map((key) => String(key)));
  return {
    deleted: ids.filter((id) => deleted.has(id)),
    missing: ids.filter((id) => !deleted.has(id)),
  };
}

export async function countRows(db: AnyDb, target: RowTarget): Promise<number> {
  const dialect = dialectOf(target);
  const result = await sql<{
    n: string;
  }>`select ${dialect.count()} as n from ${sql.id(target.schema, target.table)}`.execute(db);
  return Number(result.rows[0]?.n ?? 0);
}
