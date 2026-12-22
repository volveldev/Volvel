import { literal } from "@volvel/manifest";
import { deparse, parse } from "pgsql-parser";
import { ALLOWED_FUNCTIONS, ALLOWED_TYPES, WHOLE_ROW_FUNCTIONS } from "./allowed.js";

/**
 * Reads SQL that someone typed and says whether it may run (Decision 0003,
 * guards 1 and 2). The text is parsed by Postgres's own parser, the tree is
 * walked, and the SQL that runs is written again from the tree: only what was
 * found and allowed reaches the database, never the text as typed. That text is read again, and
 * runs only when it reads as the tree that was checked: a query runs as the text that was checked.
 *
 * What is allowed is listed, and anything else is refused: one `SELECT`, over
 * this workspace's tables and the names the query defines itself, calling
 * functions on the list. A kind of node this file does not know is refused.
 */

/** Why a query may not run, and where in its text. */
export class QueryRefused extends Error {
  /** Counted from 1. Absent when the reason is about the query as a whole. */
  readonly line?: number;
  readonly column?: number;
  /**
   * The words quote what the SQL says, or are Postgres's own: Markdown shows them as text,
   * escaped whole (`literal`), never as formatting.
   */
  readonly verbatim?: true;
  constructor(message: string, at?: { line: number; column: number }, verbatim?: boolean) {
    super(message);
    this.name = "QueryRefused";
    if (verbatim) this.verbatim = true;
    if (at) {
      this.line = at.line;
      this.column = at.column;
    }
  }
}

export interface CheckedQuery {
  /** The query written again from its tree, reading the workspace's views. */
  sql: string;
  /** The paths of the tables it reads, each of which the caller must be allowed to read. */
  tables: string[];
  /** Each place the query names a table, in the order they come: a name a WITH defines is not one. */
  reads: TableRead[];
  /** How many parameters it takes: the highest `$n` it uses. */
  parameters: number;
  /**
   * The columns it gives, in order, named as Postgres will name them, each with where it is
   * written. None when a `*` gives some: what it gives is the tables', known only to the database.
   */
  columns?: OutputColumn[];
}

/** A table a query names, and where: the line and column (from 1) of the name in its text. */
export interface TableRead {
  name: string;
  line: number;
  column: number;
}

/**
 * A column a query gives. `name` is what Postgres calls it: the `AS` name, else what the
 * expression is (a column's name, a function's), else `?column?`, which is no name at all.
 */
export interface OutputColumn {
  name: string;
  /** Whether the query says the name with `AS`. */
  named: boolean;
  line?: number;
  column?: number;
}

export interface QueryScope {
  /** The schema that holds the workspace's views, one for each table. */
  schema: string;
  /** The paths of the workspace's tables. */
  tables: ReadonlySet<string>;
  /**
   * Take any name for a table, as when a query is checked before the tables it
   * names are in place. What is written again is then for reading, not running.
   */
  anyTable?: boolean;
  /**
   * Leave each table named as the query names it, not as its view: for SQL the platform's own
   * SQL holds, which is then checked again whole, as `writtenAgain` writes it.
   */
  asNamed?: boolean;
  /**
   * For a model (decision 0012, section 2): the tables to read where their rows are, not through
   * their views. Each table named here is written again as a subselect over the table itself,
   * giving its live columns under the names they have now, as its view would. A model then holds
   * no view, and the views can be made again while it runs.
   */
  direct?: ReadonlyMap<string, DirectTable>;
  /**
   * Names the platform's own WITH defines around the query, as a model's preview defines `this`
   * as its SELECT's rows to try its tests on (#669). They are read as named, as a name the query's
   * own WITH defines is: not a table, so not one of `tables` or `reads`.
   */
  defined?: ReadonlySet<string>;
}

/** Where a table's rows are, and its live columns, for a query that reads it directly. */
export interface DirectTable {
  /** The schema the table is in. */
  schema: string;
  /** Its name in that schema. */
  table: string;
  /** Each column under the name a query calls it, and the name it has in the table. `id` and the times included. */
  columns: readonly { name: string; physical: string }[];
  /**
   * Only the rows this condition holds for, which calls the table `vx_t`: the platform's own
   * text, never a tenant's. A model's SQL test reads the rows its run is writing this way (#629).
   */
  where?: string;
}

type Node = Record<string, unknown>;
const isObject = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A node as the parser writes one: an object whose only key is the node's kind. */
function kindOf(value: Node): string | undefined {
  const keys = Object.keys(value);
  return keys.length === 1 && /^[A-Z]/.test(keys[0] as string) ? keys[0] : undefined;
}

/**
 * The kinds of node a query may be made of. Statements other than `SELECT`,
 * locking, sampling, XML, the SQL/JSON constructors and anything newer than
 * this list are not on it.
 *
 * A function in `FROM` (`RangeFunction`) is one on the list, as it is anywhere else in a query,
 * and its column definition list (`ColumnDef`) names types a cast may name (decision 0003 §1, as
 * amended for #518).
 */
const ALLOWED_NODES = new Set([
  "SelectStmt",
  "ResTarget",
  "ColumnRef",
  "A_Star",
  "A_Const",
  "A_Expr",
  "A_ArrayExpr",
  "A_Indirection",
  "A_Indices",
  "BoolExpr",
  "NullTest",
  "BooleanTest",
  "CaseExpr",
  "CaseWhen",
  "CoalesceExpr",
  "MinMaxExpr",
  "NullIfExpr",
  "RowExpr",
  "SubLink",
  "TypeCast",
  "TypeName",
  "FuncCall",
  "NamedArgExpr",
  "WindowDef",
  "SortBy",
  "GroupingSet",
  "RangeVar",
  "RangeSubselect",
  "RangeFunction",
  "ColumnDef",
  "JoinExpr",
  "Alias",
  "WithClause",
  "CommonTableExpr",
  "ParamRef",
  "SQLValueFunction",
  "CollateClause",
  "List",
  "String",
  "Integer",
  "Float",
  "Boolean",
  "BitString",
]);

/** Fields that hold a node written without its kind around it, and the kind it is. */
const BARE: Record<string, string> = {
  larg: "SelectStmt",
  rarg: "SelectStmt",
  withClause: "WithClause",
  typeName: "TypeName",
  over: "WindowDef",
  alias: "Alias",
  join_using_alias: "Alias",
  collClause: "CollateClause",
};

/** Fields whose presence alone refuses the query, with what to say. */
const REFUSED_FIELDS: Record<string, string> = {
  intoClause: "SELECT … INTO makes a table. A query only reads.",
  lockingClause: "FOR UPDATE and FOR SHARE lock rows. A query only reads.",
  search_clause: "SEARCH is not supported in a WITH query.",
  cycle_clause: "CYCLE is not supported in a WITH query.",
};

/** What a column of a function's column definition list holds: a name, a type and a collation. */
const COLUMN_DEFINITION_FIELDS = new Set([
  "colname",
  "typeName",
  "collClause",
  "is_local",
  "inhcount",
  "location",
]);

/**
 * The columns the allowed functions that give rows name themselves, when a query names none: in
 * `jsonb_each(x) as e`, `e.key` and `e.value`. A function that gives one value names its column
 * after the query's name for it, which is read alone: `unnest(x) as u`, then `u`.
 */
const FUNCTION_COLUMNS: Record<string, readonly string[]> = {
  jsonb_each: ["key", "value"],
  jsonb_each_text: ["key", "value"],
  json_each: ["key", "value"],
  json_each_text: ["key", "value"],
  jsonb_array_elements: ["value"],
  jsonb_array_elements_text: ["value"],
  json_array_elements: ["value"],
  json_array_elements_text: ["value"],
};

/** A name Postgres reads as itself without quotes: lower-case letters, digits and `_`. */
const PLAIN_NAME = /^[a-z_][a-z0-9_]*$/;

const SYSTEM_COLUMNS = new Set(["ctid", "xmin", "xmax", "cmin", "cmax", "tableoid"]);

/** The date and time keywords that are functions with no brackets. The rest name roles and schemas. */
const ALLOWED_VALUE_FUNCTIONS =
  // Stryker disable next-line Regex: equivalent, no other keyword holds one of these names
  /^SVFOP_(CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP|LOCALTIME|LOCALTIMESTAMP)(_N)?$/;

const text = (value: unknown): string | undefined =>
  isObject(value) && isObject(value.String) && typeof value.String.sval === "string"
    ? value.String.sval
    : undefined;

/** The first place the parser gives inside a node, for a node it gives none for. */
function firstLocation(value: unknown): number | undefined {
  if (Array.isArray(value)) {
    for (const one of value) {
      const found = firstLocation(one);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isObject(value)) return undefined;
  if (typeof value.location === "number" && value.location >= 0) return value.location;
  for (const held of Object.values(value)) {
    const found = firstLocation(held);
    if (found !== undefined) return found;
  }
  return undefined;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The line and column (from 1, in characters) of a place the parser gives in bytes. Written
 * without Node's `Buffer`, so that the check runs in a browser as it does in the CLI.
 */
function lineAndColumn(source: string, offset: number): { line: number; column: number } {
  const before = decoder.decode(encoder.encode(source).subarray(0, offset));
  const lines = before.split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

/**
 * Where the parser stopped, in bytes, as it gives a node's place. For an error it counts
 * characters from 0, as Postgres does: one of four bytes (😀) is one, and is two in a JavaScript
 * string. It says 0 for the first character and also when it knows no place, so 0 is a place only
 * when the words quote what is there.
 */
function errorOffset(source: string, error: unknown): number | undefined {
  const { message, sqlDetails } = error as Error & { sqlDetails?: { cursorPosition?: number } };
  const position = sqlDetails?.cursorPosition;
  if (position === undefined || (position === 0 && !message.includes(" at or near "))) {
    return undefined;
  }
  return encoder.encode([...source].slice(0, position).join("")).length;
}

class Walk {
  readonly tables = new Set<string>();
  /** Each place a table is named, in the order they come. */
  readonly reads: TableRead[] = [];
  parameters = 0;
  /** The names in FROM to read directly (`QueryScope.direct`), by the node that names them. */
  readonly direct = new Map<Node, DirectTable>();
  /**
   * The names a query gives a function in FROM, each with the columns that name may be followed
   * by. A name given more than once keeps only the columns every one of them has.
   */
  readonly functionRows = new Map<string, Set<string>>();
  /** The names the SQL is written again with without quotes (`plainName`). */
  readonly bareNames: string[] = [];
  readonly #source: string;
  readonly #scope: QueryScope;

  constructor(source: string, scope: QueryScope) {
    this.#source = source;
    this.#scope = scope;
  }

  /** Where a node is in the text, when the parser said. */
  at(node: Node | undefined): { line: number; column: number } | undefined {
    const offset = typeof node?.location === "number" ? node.location : undefined;
    return offset === undefined || offset < 0 ? undefined : lineAndColumn(this.#source, offset);
  }

  refuse(message: string, node?: Node, verbatim?: boolean): never {
    throw new QueryRefused(message, this.at(node), verbatim);
  }

  /** A value somewhere in the tree: a node, a list of them, a bare node under a known field, or plain data. */
  value(value: unknown, defined: ReadonlySet<string>, field?: string): void {
    if (Array.isArray(value)) {
      for (const one of value) this.value(one, defined);
      return;
    }
    if (!isObject(value)) return;
    // The parser writes "nothing here" as an object with nothing in it.
    if (Object.keys(value).length === 0) return;
    const kind = kindOf(value);
    if (kind) {
      this.node(kind, value[kind] as Node, defined);
      return;
    }
    const bare = field ? BARE[field] : undefined;
    if (!bare) {
      this.refuse(`This is not supported in a query${field ? ` (${field})` : ""}.`, value);
    }
    this.node(bare, value, defined);
  }

  node(kind: string, body: Node, defined: ReadonlySet<string>): void {
    if (!ALLOWED_NODES.has(kind)) {
      if (kind.endsWith("Stmt")) {
        this.refuse("Only SELECT is allowed. A query reads, and changes nothing.", body);
      }
      if (kind === "RangeTableSample") this.refuse("TABLESAMPLE is not supported.", body);
      this.refuse(`${kind.replace(/([a-z])([A-Z])/g, "$1 $2")} is not supported in a query.`, body);
    }
    for (const [field, why] of Object.entries(REFUSED_FIELDS)) {
      const held = body[field];
      if (held !== undefined && !(Array.isArray(held) && held.length === 0)) {
        this.refuse(why, body);
      }
    }
    switch (kind) {
      case "SelectStmt":
        this.select(body, defined);
        return;
      // The names the SQL is written again with as they are, without quotes: each is a plain name.
      case "CommonTableExpr":
        this.plainName(body.ctename, "A WITH query's name", body);
        break;
      case "WindowDef":
        this.plainName(body.name, "A window's name", body);
        this.plainName(body.refname, "A window's name", body);
        break;
      case "JoinExpr":
        this.plainName(
          isObject(body.alias) ? body.alias.aliasname : undefined,
          "A join's name",
          body,
        );
        this.plainName(
          isObject(body.join_using_alias) ? body.join_using_alias.aliasname : undefined,
          "A join's name",
          body,
        );
        break;
      case "NamedArgExpr":
        this.plainName(body.name, "An argument's name", body);
        break;
      case "RangeVar":
        this.relation(body, defined);
        break;
      case "FuncCall":
        this.call(body);
        break;
      case "TypeName":
        this.type(body);
        break;
      case "ColumnDef":
        this.columnDefinition(body);
        break;
      case "ColumnRef": {
        const fields = Array.isArray(body.fields) ? body.fields : [];
        const last = text(fields.at(-1));
        // Stryker disable next-line all: equivalent, column() refuses a system column too
        if (last && SYSTEM_COLUMNS.has(last.toLowerCase())) {
          this.refuse(
            `"${literal(String(last))}" is a system column, which a query may not read.`,
            body,
          );
        }
        this.column(body);
        break;
      }
      case "A_Indirection":
        this.field(body);
        break;
      // Each place a query names an operator: an expression, `x OPERATOR(…) ANY (SELECT …)`, and
      // `ORDER BY x USING OPERATOR(…)`.
      case "A_Expr":
        this.operator(body.name, body);
        break;
      case "SubLink":
        this.operator(body.operName, body);
        break;
      case "SortBy":
        this.operator(body.useOp, body);
        break;
      case "SQLValueFunction":
        if (!ALLOWED_VALUE_FUNCTIONS.test(String(body.op))) {
          this.refuse(
            "Only the date and time keywords are allowed here, such as CURRENT_DATE. Who is asking is not something a query reads.",
            body,
          );
        }
        break;
      case "ParamRef": {
        const number = typeof body.number === "number" ? body.number : 0;
        if (number < 1) this.refuse("A parameter is written $1, $2 and so on.", body);
        this.parameters = Math.max(this.parameters, number);
        break;
      }
      case "A_Const":
        // A constant holds its value as plain data, which is nothing to walk.
        return;
      default:
        break;
    }
    for (const [field, held] of Object.entries(body)) this.value(held, defined, field);
  }

  /**
   * A name the SQL is written again with as it is, without quotes (a WITH query's, a window's, a
   * join's, an argument's): lower-case letters, digits and `_`, so that Postgres reads it as the
   * name it is. Absent is no name.
   */
  plainName(name: unknown, what: string, body: Node): void {
    if (name === undefined || name === null || name === "") return;
    if (typeof name === "string") this.bareNames.push(name);
    if (typeof name !== "string" || !PLAIN_NAME.test(name)) {
      this.refuse(
        `${what} is written with lower-case letters, digits and _, such as recent_loans, without quotes.`,
        body,
      );
    }
  }

  /** An operator named with a schema, as OPERATOR(pg_catalog.+), is Postgres's own or nothing. */
  operator(name: unknown, body: Node): void {
    const names = (Array.isArray(name) ? name : []).map(text);
    if (names.length > 1 && names[0] !== "pg_catalog") {
      this.refuse("An operator may not be named with a schema.", body);
    }
  }

  /**
   * A column: `name`, or `t.name` for the column of the table the query calls `t`. A name after a
   * function in FROM is one of the columns its rows have by name, and a name after a table is no
   * function the list leaves out.
   */
  column(body: Node): void {
    const fields = Array.isArray(body.fields) ? body.fields : [];
    if (fields.length > 2) {
      this.refuse(
        "A column is named alone or after its table, such as l.id. A schema may not be named.",
        body,
      );
    }
    const last = text(fields.at(-1));
    const first = fields.length === 2 ? text(fields[0]) : undefined;
    const columns = first === undefined ? undefined : this.functionRows.get(first);
    if (last && columns && !columns.has(last)) {
      this.refuse(
        `"${first}" is a function in FROM, whose rows have no column "${last}" that the query names. Write ${first} alone for the one value it gives, or name its columns, as in ${first}(a, b).`,
        body,
      );
    }
    // Stryker disable next-line all: equivalent, node() refuses a system column first
    if (last && SYSTEM_COLUMNS.has(last.toLowerCase())) {
      this.refuse(`"${last}" is a system column, which a query may not read.`, body);
    }
    if (
      fields.length === 2 &&
      last &&
      WHOLE_ROW_FUNCTIONS.has(last) &&
      !ALLOWED_FUNCTIONS.has(last)
    ) {
      this.refuse(
        `"${last}" names the function ${last}(), which is not one a query may call. A column of that name is read without its table.`,
        body,
      );
    }
  }

  /** A value with something after it in brackets: `(x)[1]` or `(x).*`, and no name. */
  field(body: Node): void {
    const indirection = Array.isArray(body.indirection) ? body.indirection : [];
    const name = indirection.map(text).find((one) => one !== undefined);
    if (name !== undefined) {
      this.refuse(
        `A name after a value in brackets, as in (x).${name}, is not supported. Name a column after its table, such as l.id, read a JSON field with ->>, and call a function that gives rows in FROM.`,
        { location: firstLocation(body.arg) },
      );
    }
  }

  /** A SELECT, with the names its WITH defines visible where SQL makes them visible. */
  select(body: Node, outer: ReadonlySet<string>): void {
    let defined = outer;
    const withClause = body.withClause;
    if (isObject(withClause)) {
      const recursive = withClause.recursive === true;
      const seen = new Set(outer);
      for (const one of Array.isArray(withClause.ctes) ? withClause.ctes : []) {
        const cte =
          isObject(one) && isObject(one.CommonTableExpr) ? one.CommonTableExpr : undefined;
        if (!cte) this.refuse("This WITH query is not supported.", withClause);
        const name = String(cte.ctename ?? "");
        // A query sees the ones before it, and itself only when the WITH is RECURSIVE. Anywhere
        // else its name would be a table's, so it must not be taken for one the query defined.
        const inside = new Set(seen);
        if (recursive) inside.add(name);
        this.node("CommonTableExpr", cte, inside);
        seen.add(name);
      }
      defined = seen;
    }
    for (const [field, held] of Object.entries(body)) {
      if (field === "withClause") continue;
      this.value(held, defined, field);
    }
  }

  /** A name in FROM: one the query defined, or a table of this workspace, which is then read through its view. */
  relation(body: Node, defined: ReadonlySet<string>): void {
    const name = String(body.relname ?? "");
    if (body.catalogname || body.schemaname) {
      this.refuse(
        `A table is named by its path alone, such as "${literal(String(name))}". A schema may not be named.`,
        body,
      );
    }
    if (defined.has(name)) return;
    if (!this.#scope.tables.has(name) && !this.#scope.anyTable) {
      this.refuse(
        `There is no table "${literal(String(name))}" in this workspace. A table is named by its path, in double quotes when it has a "/" or a "-".`,
        body,
      );
    }
    this.tables.add(name);
    const at = this.at(body) ?? { line: 1, column: 1 };
    this.reads.push({ name, ...at });
    const direct = this.#scope.direct?.get(name);
    // Read where its rows are: the node is written again as a subselect, once the walk is done.
    if (direct) this.direct.set(body, direct);
    // The view has the table's name, so the rest of the query calls it what it wrote.
    else if (!this.#scope.asNamed) body.schemaname = this.#scope.schema;
  }

  call(body: Node): void {
    const names = (Array.isArray(body.funcname) ? body.funcname : []).map(text);
    const name = names.at(-1)?.toLowerCase();
    if (!name || names.length > 2 || (names.length === 2 && names[0] !== "pg_catalog")) {
      this.refuse("A function may not be named with a schema.", body);
    }
    if (!ALLOWED_FUNCTIONS.has(name)) {
      this.refuse(
        `The function ${name}() is not one a query may call. Aggregates, window functions and the functions for numbers, text, dates, arrays and JSON are.`,
        body,
        true,
      );
    }
  }

  /** What is read from in FROM as a function is a call of one, as `unnest(x) as u`: no other expression. */
  functionInFrom(body: Node): void {
    for (const item of Array.isArray(body.functions) ? body.functions : []) {
      const pair = node(item);
      const items = pair?.[0] === "List" && Array.isArray(pair[1].items) ? pair[1].items : [];
      if (node(items[0])?.[0] !== "FuncCall") {
        this.refuse(
          "Only a function's rows may be read from in FROM, such as unnest(x) as u. Write a value in the SELECT list.",
          { location: firstLocation(items[0]) },
        );
      }
    }
  }

  /**
   * A column of a function's column definition list, as in `jsonb_to_recordset(x) as t(id text,
   * amount numeric)`: a name and a type a cast may name (`type`, through the walk), with a
   * collation at most. The grammar gives such a column nothing else; anything else is refused,
   * so one can never default, constrain or generate a value.
   */
  columnDefinition(body: Node): void {
    // The parser gives a column of a column list only these fields, so no query reaches the
    // refusal: it is kept for a parser that one day gives more.
    // Stryker disable next-line all: no query the parser reads reaches it
    if (
      typeof body.colname !== "string" ||
      !isObject(body.typeName) ||
      Object.keys(body).some((field) => !COLUMN_DEFINITION_FIELDS.has(field))
    ) {
      this.refuse(
        "A column of a function's column list has a name and a type, and nothing else.",
        body,
      );
    }
  }

  type(body: Node): void {
    const names = (Array.isArray(body.names) ? body.names : []).map(text);
    // As written: a type's name after pg_catalog is written again without quotes.
    const name = names.at(-1);
    if (!name || names.length > 2 || (names.length === 2 && names[0] !== "pg_catalog")) {
      this.refuse("A type may not be named with a schema.", body);
    }
    if (!ALLOWED_TYPES.has(name)) {
      this.refuse(`A value may not be cast to ${name}.`, body, true);
    }
  }
}

/**
 * SQL that is checked again, whole, before anything runs it: what `writtenAgain` writes, and the
 * platform's SQL `holdQuery` puts around it. Its text can name any table, since it was checked
 * with any table allowed, so it goes to `runQuery` or `checkQuery`, never straight to the
 * database. It is an object, not a string, so that nothing that runs a string takes it without a
 * deliberate step (`textToCheck`).
 */
export interface ToCheckAgain {
  readonly toCheckAgain: string;
}

/** The text of SQL to check: for `checkQuery` and the code that calls it, not for the database. */
export const textToCheck = (sql: string | ToCheckAgain): string =>
  typeof sql === "string" ? sql : sql.toCheckAgain;

/** Checks a query and writes it again to read the workspace's views. Throws `QueryRefused`. */
export async function checkQuery(
  text: string | ToCheckAgain,
  scope: QueryScope,
): Promise<CheckedQuery> {
  const source = textToCheck(text);
  if (source.trim() === "") throw new QueryRefused("There is no query.");
  let tree: { stmts?: { stmt?: Node }[] };
  try {
    tree = (await parse(source)) as { stmts?: { stmt?: Node }[] };
  } catch (error) {
    const offset = errorOffset(source, error);
    return new Walk(source, scope).refuse(
      (error as Error).message,
      offset === undefined ? undefined : { location: offset },
      // The parser's words are Postgres's, and quote the SQL.
      true,
    );
  }
  const statements = tree.stmts ?? [];
  if (statements.length !== 1) {
    throw new QueryRefused(
      statements.length === 0 ? "There is no query." : "One query at a time: this holds several.",
    );
  }
  const statement = statements[0]?.stmt;
  const walk = new Walk(source, scope);
  if (!isObject(statement) || kindOf(statement) !== "SelectStmt") {
    return walk.refuse("Only SELECT is allowed. A query reads, and changes nothing.");
  }
  // The columns are read before the walk, which rewrites the names of the tables in the tree.
  const columns = outputColumns(statement.SelectStmt as Node, walk);
  functionRows(statement, walk);
  walk.value(statement, new Set(scope.defined ?? []));
  if (walk.direct.size > 0) await readDirectly(statement, walk.direct);
  // Written without the semicolon the text may end with: the parser keeps a length for a statement
  // that ends in one, and the writer then gives the semicolon back (`select 1;` is written
  // `SELECT 1;`), which would end the platform's SQL around it.
  delete (statements[0] as { stmt_len?: number }).stmt_len;
  const sql = await deparse(tree as Parameters<typeof deparse>[0]);
  // What runs is this text, so it is read again: alone, and in brackets as the platform's own SQL
  // holds it. It must give the tree that was checked, or it does not run.
  const again = await readAgain(sql);
  if (again === undefined || shape(again) !== shape(statement)) {
    // A word of SQL given as a name where it is written without quotes is read as the word.
    for (const name of walk.bareNames) {
      if (!(await readsAsName(name))) throw new QueryRefused(keywordAsName(name));
    }
    throw new QueryRefused(NOT_THE_SAME);
  }
  await holdQuery(sql, (query) => `select * from (${query}) as vx_q`);
  return {
    sql,
    tables: [...walk.tables].sort(),
    reads: walk.reads,
    parameters: walk.parameters,
    ...(columns ? { columns } : {}),
  };
}

/**
 * The query as it is written again from its tree, naming its tables as it names them, with its
 * comments and spacing gone: for SQL the platform writes around a query before the whole is
 * checked, so that nothing at the query's end (a `-- note`) is read as part of what follows it.
 * Its tables are not checked here, so the result goes to `runQuery` or `checkQuery`, never
 * straight to the database (`ToCheckAgain`). Throws `QueryRefused`.
 */
export async function writtenAgain(
  source: string | ToCheckAgain,
  options: { defined?: ReadonlySet<string> } = {},
): Promise<ToCheckAgain> {
  const checked = await checkQuery(source, {
    schema: "",
    tables: new Set(),
    anyTable: true,
    asNamed: true,
    ...(options.defined ? { defined: options.defined } : {}),
  });
  return { toCheckAgain: checked.sql };
}

const NOT_THE_SAME =
  "Volvel writes a query again from what it read, and this query does not read the same once it is written again, so it does not run. Write it in another way.";

const NOT_HELD =
  "This query does not end where its text ends, so it cannot run inside the SQL Volvel puts around it. Close each comment and bracket, and write one statement.";

const keywordAsName = (name: string) =>
  `"${name}" is a word of SQL, so Postgres does not read it as a name in this place. Use another name, such as ${name}_1.`;

/** Whether Postgres reads a plain name as itself where a WITH query is named, or as a word of SQL. */
async function readsAsName(name: string): Promise<boolean> {
  const read = await readAgain(`with ${name} as (select 1) select 1`);
  const ctes = isObject(read) && isObject(read.SelectStmt) ? read.SelectStmt.withClause : undefined;
  const first = isObject(ctes) && Array.isArray(ctes.ctes) ? ctes.ctes[0] : undefined;
  return (
    isObject(first) && isObject(first.CommonTableExpr) && first.CommonTableExpr.ctename === name
  );
}

const PLACES = new Set([
  "location",
  "stmt_location",
  "stmt_len",
  "list_start",
  "list_end",
  "rexpr_list_start",
  "rexpr_list_end",
  "name_location",
]);

/**
 * A tree as JSON, its keys in order and without the places in the text the parser gives: two
 * texts that say the same give the same.
 */
function shape(value: unknown): string {
  return JSON.stringify(value, (_, held) =>
    isObject(held)
      ? Object.fromEntries(
          Object.keys(held)
            .filter((key) => !PLACES.has(key))
            .sort()
            .map((key) => [key, held[key]]),
        )
      : held,
  );
}

/** The one statement a text holds, or nothing when it holds none, several, or is not SQL. */
async function readAgain(sql: string): Promise<Node | undefined> {
  try {
    const tree = (await parse(sql)) as { stmts?: { stmt?: Node }[] };
    const statements = tree.stmts ?? [];
    return statements.length === 1 && isObject(statements[0]?.stmt)
      ? statements[0].stmt
      : undefined;
  } catch {
    return undefined;
  }
}

/** Holds the place of a query in the platform's own SQL, to read that SQL without it. */
const HELD = "select 'vx_held_query' as vx_held_query";

/**
 * The platform's own SQL around a query that was checked (`CheckedQuery.sql`), as `around` writes
 * it, read again before it runs: it must be the platform's SQL, read without the query, with the
 * query's own tree in the one place the query is. So the query is read whole where it is put, and
 * nothing of it is read as the platform's SQL. Throws `QueryRefused` when it is not.
 *
 * This holds the query, and only the query. Every other value `around` writes into the SQL must
 * be quoted (an identifier in double quotes with `"` doubled, a value as a `$n` parameter or a
 * literal with `'` doubled) or come from a fixed map of the platform's own words, such as a
 * direction or a type: `around` is called twice, and SQL it is given in any other way is read as
 * the platform's in both.
 */
export async function holdQuery(
  sql: ToCheckAgain,
  around: (query: string) => string,
): Promise<ToCheckAgain>;
export async function holdQuery(sql: string, around: (query: string) => string): Promise<string>;
export async function holdQuery(
  given: string | ToCheckAgain,
  around: (query: string) => string,
): Promise<string | ToCheckAgain> {
  const sql = textToCheck(given);
  const query = await readAgain(sql);
  const held = await readAgain(HELD);
  if (query === undefined || held === undefined) throw new QueryRefused(NOT_HELD);
  const written = around(sql);
  const [whole, without] = await Promise.all([parseWhole(written), parseWhole(around(HELD))]);
  const place = shape(held);
  const parts = without?.split(place);
  if (whole === undefined || parts === undefined || parts.length !== 2) {
    throw new QueryRefused(NOT_HELD);
  }
  if (whole !== parts.join(shape(query))) throw new QueryRefused(NOT_HELD);
  return typeof given === "string" ? written : { toCheckAgain: written };
}

/** A text's statements as JSON, as `shape` writes them, or nothing when it is not SQL. */
async function parseWhole(sql: string): Promise<string | undefined> {
  try {
    return shape(((await parse(sql)) as { stmts?: unknown[] }).stmts ?? []);
  } catch {
    return undefined;
  }
}

/**
 * Finds each function in FROM anywhere in the query, with the name the query gives it (its alias,
 * else the function's own name), and the columns of its rows that a query may name after it: those
 * its column lists name, else those the function names itself and `ordinality`.
 */
function functionRows(tree: unknown, walk: Walk): void {
  const found = walk.functionRows;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const one of value) visit(one);
      return;
    }
    if (!isObject(value)) return;
    const range = node(value);
    if (range?.[0] === "RangeFunction") {
      walk.functionInFrom(range[1]);
      add(range[1]);
    }
    for (const held of Object.values(value)) visit(held);
  };
  const add = (body: Node): void => {
    const calls: Node[] = [];
    const defined: string[] = [];
    const columnDefinitions = (list: unknown) => {
      for (const one of Array.isArray(list) ? list : []) {
        const column = node(one);
        if (column?.[0] === "ColumnDef" && typeof column[1].colname === "string") {
          defined.push(column[1].colname);
        }
      }
    };
    for (const item of Array.isArray(body.functions) ? body.functions : []) {
      const pair = node(item);
      const items = pair?.[0] === "List" && Array.isArray(pair[1].items) ? pair[1].items : [];
      const call = node(items[0]);
      if (call?.[0] === "FuncCall") calls.push(call[1]);
      const list = node(items[1]);
      if (list?.[0] === "List") columnDefinitions(list[1].items);
    }
    columnDefinitions(body.coldeflist);
    const alias = isObject(body.alias) ? body.alias : undefined;
    const named = (Array.isArray(alias?.colnames) ? alias.colnames : [])
      .map(text)
      .filter((one): one is string => one !== undefined);
    const callNames = calls.map((call) =>
      (Array.isArray(call.funcname) ? call.funcname : []).map(text).at(-1),
    );
    const allowed = new Set([...defined, ...named]);
    if (named.length === 0) {
      for (const name of callNames) {
        for (const column of FUNCTION_COLUMNS[name ?? ""] ?? []) allowed.add(column);
      }
      if (body.ordinality === true) allowed.add("ordinality");
    }
    const names =
      typeof alias?.aliasname === "string"
        ? [alias.aliasname]
        : callNames.filter((one): one is string => one !== undefined);
    for (const name of names) {
      const before = found.get(name);
      found.set(
        name,
        before ? new Set([...before].filter((column) => allowed.has(column))) : allowed,
      );
    }
  };
  visit(tree);
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Writes each table the walk found in `direct` again as a subselect over the table itself, under
 * the name the query gave it (its alias, else its path), so the rest of the query reads it as it
 * wrote it. The subselect is the platform's own text, made from the catalog: quoted names only.
 */
async function readDirectly(tree: unknown, direct: ReadonlyMap<Node, DirectTable>): Promise<void> {
  const subselects = new Map<DirectTable, Node>();
  for (const table of new Set(direct.values())) {
    const columns = table.columns.map(
      (column) =>
        `${quote(column.physical)}${column.physical === column.name ? "" : ` as ${quote(column.name)}`}`,
    );
    const from = `${quote(table.schema)}.${quote(table.table)}`;
    const parsed = (await parse(
      `select ${columns.join(", ")} from ${table.where === undefined ? from : `${from} as vx_t where ${table.where}`}`,
    )) as { stmts: { stmt: Node }[] };
    subselects.set(table, parsed.stmts[0]?.stmt as Node);
  }
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach((one, index) => {
        const replaced = replacement(one);
        if (replaced) value[index] = replaced;
        else visit(one);
      });
      return;
    }
    if (!isObject(value)) return;
    for (const [field, held] of Object.entries(value)) {
      const replaced = replacement(held);
      if (replaced) value[field] = replaced;
      else visit(held);
    }
  };
  const replacement = (value: unknown): Node | undefined => {
    const found = node(value);
    if (found?.[0] !== "RangeVar") return undefined;
    const table = direct.get(found[1]);
    if (!table) return undefined;
    const alias = isObject(found[1].alias) ? found[1].alias : { aliasname: found[1].relname };
    // A copy for each place, so that no two places in the tree share a node.
    const subquery = structuredClone(subselects.get(table)) as Node;
    return { RangeSubselect: { subquery, alias } };
  };
  visit(tree);
}

const node = (value: unknown): [string, Node] | undefined => {
  if (!isObject(value)) return undefined;
  const kind = kindOf(value);
  return kind && isObject(value[kind]) ? [kind, value[kind] as Node] : undefined;
};

/**
 * The columns a SELECT gives, named as Postgres names them (its `FigureColname`): the `AS`
 * name; else the column's own name, a function's name, a cast's type, or a keyword's (`case`,
 * `coalesce`, `array`…); else `?column?`. A set operation takes the names of its first SELECT.
 * None when a `*` is among them.
 */
function outputColumns(select: Node, walk: Walk): OutputColumn[] | undefined {
  let first = select;
  while (first.op !== undefined && first.op !== "SETOP_NONE" && isObject(first.larg)) {
    first = first.larg;
  }
  if (Array.isArray(first.valuesLists)) {
    const row = node(first.valuesLists[0]);
    const items = row && Array.isArray(row[1].items) ? row[1].items : [];
    return items.map((_, index) => ({ name: `column${index + 1}`, named: false }));
  }
  const targets = Array.isArray(first.targetList) ? first.targetList : [];
  const columns: OutputColumn[] = [];
  for (const target of targets) {
    const found = node(target);
    if (found?.[0] !== "ResTarget") return undefined;
    const body = found[1];
    const at = walk.at(body);
    if (typeof body.name === "string") {
      columns.push({ name: body.name, named: true, ...at });
      continue;
    }
    const name = figureName(body.val);
    if (name === "*") return undefined;
    columns.push({ name: name ?? "?column?", named: false, ...at });
  }
  return columns;
}

/** The name Postgres gives an expression with no `AS`, `*` for a star, or none. */
function figureName(value: unknown): string | undefined {
  const found = node(value);
  if (!found) return undefined;
  const [kind, body] = found;
  const lastText = (list: unknown) => (Array.isArray(list) ? text(list.at(-1)) : undefined);
  switch (kind) {
    case "ColumnRef": {
      const fields = Array.isArray(body.fields) ? body.fields : [];
      const last = fields.at(-1);
      if (isObject(last) && "A_Star" in last) return "*";
      return text(last);
    }
    case "A_Indirection": {
      const name = lastText(body.indirection);
      if (name !== undefined) return name;
      const star = Array.isArray(body.indirection) ? body.indirection.at(-1) : undefined;
      if (isObject(star) && "A_Star" in star) return "*";
      return figureName(body.arg);
    }
    case "FuncCall":
      return lastText(body.funcname);
    case "A_Expr":
      return body.kind === "AEXPR_NULLIF" ? "nullif" : undefined;
    case "TypeCast": {
      const inner = figureName(body.arg);
      if (inner !== undefined) return inner;
      return lastText((body.typeName as Node | undefined)?.names);
    }
    case "CollateClause":
      return figureName(body.arg);
    case "SubLink":
      if (body.subLinkType === "EXISTS_SUBLINK") return "exists";
      if (body.subLinkType === "ARRAY_SUBLINK") return "array";
      if (body.subLinkType === "EXPR_SUBLINK") {
        const inner = node(body.subselect);
        const target = inner
          ? node((inner[1].targetList as unknown[] | undefined)?.[0])
          : undefined;
        if (!target) return undefined;
        return typeof target[1].name === "string" ? target[1].name : figureName(target[1].val);
      }
      return undefined;
    case "CaseExpr":
      return figureName(body.defresult) ?? "case";
    case "A_ArrayExpr":
      return "array";
    case "RowExpr":
      return "row";
    case "CoalesceExpr":
      return "coalesce";
    case "MinMaxExpr":
      return body.op === "IS_LEAST" ? "least" : "greatest";
    case "SQLValueFunction":
      return String(body.op ?? "")
        .replace(/^SVFOP_/, "")
        .replace(/_N$/, "")
        .toLowerCase();
    default:
      return undefined;
  }
}
