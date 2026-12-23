import {
  conditionProblem,
  groupName,
  isUuid,
  type LastValue,
  VISUAL_BUCKETS,
  VISUAL_FUNCTIONS,
  type VisualCondition,
  type VisualQuery,
} from "@volvel/manifest";
import { dayAfter, lastRange } from "./filters.js";
import { cutToPeriod, dayValue } from "./reader-days.js";
import { viewName } from "./view-name.js";
import { wholeNumbers } from "./whole-numbers.js";

/**
 * Writes the SQL of a query built from menus. What it writes is one SELECT
 * over the workspace's tables by their paths, with every value a parameter,
 * and is then read and run as SQL someone typed is: `checkQuery` and
 * `runQuery` hold it to the same rules. Nothing here is trusted for being
 * written here.
 *
 * Every name in a visual query is looked up before it is written: a table or a
 * column the workspace does not have is refused, saying where.
 */

export class VisualRefused extends Error {
  /** A JSON pointer into the query. */
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.name = "VisualRefused";
    this.path = path;
  }
}

/**
 * What a search adds: a row is kept when each word is found in at least one of the columns,
 * whatever case it is in. The words are the text typed, split at spaces.
 */
export interface SearchCondition {
  search: string;
  columns: string[];
}

/** A condition a page's filters add to a visual query. */
export type ExtraCondition = VisualCondition | SearchCondition;

const MAX_SEARCH_COLUMNS = 12;

export interface VisualTable {
  /** The table's columns by name, with what each holds and, for a reference, the table it points to. */
  columns: Map<string, { type: string; references: string | null }>;
  /** The column that names a row where a reference points to it: what a search through one reads. */
  display?: string;
  /** The column a filter on a reference names a row by, as `rowKeyColumn` chooses it. */
  key?: string;
}
/** The workspace's tables by path, as far as the caller may read them. */
export type VisualCatalog = Map<string, VisualTable>;

export interface CompiledVisual {
  sql: string;
  parameters: unknown[];
  /** The names of the result's columns, in order. */
  columns: string[];
}

const SYSTEM: [string, { type: string; references: string | null }][] = [
  ["id", { type: "uuid", references: null }],
  ["created_at", { type: "timestamp", references: null }],
  ["updated_at", { type: "timestamp", references: null }],
];

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;
/** What a joined table goes by in the query: the reference column it was reached through. */
const joined = (via: string) => quoted(`j_${via}`);
const NUMERIC = new Set(["integer", "number"]);
const ORDERED = new Set(["integer", "number", "timestamp", "date", "text", "enum"]);
const TEMPORAL = new Set(["timestamp", "date"]);

/** What rows may be gathered under: a day, a choice, text, a yes or no, or the row a reference points to. */
const GROUPABLE = new Set(["date", "timestamp", "enum", "text", "boolean", "reference"]);

/** Rows kept together by one column, ahead of whatever else they are in order of. */
export interface RowsGroup {
  column: string;
  /** For a date or a time: how long each group is. */
  by?: "day" | "week" | "month";
  descending?: boolean;
  /** The time zone a time's day is counted in: that of whoever reads it. */
  zone: string;
  /** For a choice: its values in the order its table lists them. */
  values?: readonly string[];
  /**
   * For a reference: the table it points to, when the reader may read it, and the column that
   * names its rows. The groups are headed and ordered by that name. A row whose reference is
   * empty, or points to a row the reader's rules there hide (or one with no name), is in one
   * group with no key. Without it, every row is in that one group.
   */
  pointed?: { table: string; display: string };
}

/**
 * A column of the row a reference points to, as the reader may read that row: through the other
 * table's view, so that its rules decide, and only of a row that has a name. `undefined` when the
 * reader may not read that table.
 */
function pointedColumn(group: RowsGroup, sql: string, column: string): string | undefined {
  const pointed = group.pointed;
  if (!pointed) return undefined;
  return `(select vx_g.${quoted(column)} from ${quoted(viewName(pointed.table))} as vx_g where vx_g.id = ${sql} and vx_g.${quoted(pointed.display)} is not null)`;
}

/**
 * What a row's group is, as SQL over its column: the day (the week's Monday, the month's first)
 * where the reader is, or the value itself. `sql` is the column as the query names it.
 */
export function rowsGroupKey(
  group: RowsGroup,
  type: string,
  sql: string,
  bind: (value: unknown) => string,
): string {
  if (type === "timestamp") {
    return cutToPeriod({ type, sql }, group.by ?? "day", group.zone, bind);
  }
  if (type === "date" && group.by && group.by !== "day") {
    return `date_trunc('${group.by}', ${sql}::timestamp)::date`;
  }
  // The ID of the row it points to, as far as the reader may read it and it has a name.
  if (type === "reference") return pointedColumn(group, sql, "id") ?? "null::uuid";
  return sql;
}

/**
 * The order of the groups, as SQL. Choices come as their table lists them, and one it no longer
 * lists after them. The rows a reference points to come by their names, two of the same name each
 * kept together by its ID. The rest come by what the group is, and the group of none is last.
 * `sql` is the column, or the group itself, as the query names it, and `key` writes the group.
 */
export function rowsGroupOrder(
  group: RowsGroup,
  type: string,
  sql: string,
  key: () => string,
  bind: (value: unknown) => string,
): string[] {
  const direction = `${group.descending ? "desc" : "asc"} nulls last`;
  return [
    ...(type === "enum" && group.values
      ? [`array_position(${bind([...group.values])}::text[], ${sql}::text) ${direction}`]
      : []),
    ...(type === "reference" && group.pointed
      ? [`${pointedColumn(group, sql, group.pointed.display)} ${direction}`]
      : []),
    `${key()} ${direction}`,
  ];
}

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function compileVisual(
  query: VisualQuery,
  catalog: VisualCatalog,
  /** Conditions added by the dashboard's filters. */
  extra: ExtraCondition[] = [],
  /** What "today" is for a `last` condition; days are counted in UTC, as a page's relative ranges are. */
  today: Date = new Date(),
  /** Rows kept together by a column. */
  lead?: RowsGroup,
  /** The reader's time zone: which moment a day begins at, for a column of times. */
  zone = "UTC",
): CompiledVisual {
  const base = catalog.get(query.table);
  if (!base) {
    throw new VisualRefused("/table", `there is no table "${query.table}" you may read here`);
  }
  const columnsOf = (table: VisualTable) => new Map([...SYSTEM, ...table.columns]);
  const own = columnsOf(base);

  const joins = new Map<string, { table: string; columns: ReturnType<typeof columnsOf> }>();
  (query.joins ?? []).forEach((via, index) => {
    const column = own.get(via);
    if (!column?.references) {
      throw new VisualRefused(
        `/joins/${index}`,
        `"${via}" is not a column of ${query.table} that points to another table`,
      );
    }
    const target = catalog.get(column.references);
    if (!target) {
      throw new VisualRefused(
        `/joins/${index}`,
        `"${via}" points to ${column.references}, which you may not read here`,
      );
    }
    joins.set(via, { table: column.references, columns: columnsOf(target) });
  });

  /** A column as SQL, with what it holds: of the table itself, or of one it joins. */
  const column = (name: string, path: string) => {
    const [first, second] = name.split(".") as [string, string | undefined];
    if (second === undefined) {
      const found = own.get(first);
      if (!found) throw new VisualRefused(path, `${query.table} has no column "${first}"`);
      return { sql: `t.${quoted(first)}`, type: found.type, references: found.references };
    }
    const through = joins.get(first);
    if (!through) {
      throw new VisualRefused(
        path,
        `"${name}" needs the query to follow "${first}", which is not among its joins`,
      );
    }
    const found = through.columns.get(second);
    if (!found) throw new VisualRefused(path, `${through.table} has no column "${second}"`);
    return {
      sql: `${joined(first)}.${quoted(second)}`,
      type: found.type,
      references: found.references,
    };
  };

  const parameters: unknown[] = [];
  const bind = (value: unknown) => {
    parameters.push(value);
    return `$${parameters.length}`;
  };

  /**
   * The rows of the table a reference points to whose column passes a test, as a subquery of
   * their IDs. It reads that table's view, so the reader's own rules there decide which rows it
   * can match, and Postgres runs it once for the query, not once for each row.
   */
  const pointedRows = (
    references: string | null,
    pick: (table: VisualTable) => string | undefined,
    test: (column: string) => string,
  ): string | undefined => {
    const target = references ? catalog.get(references) : undefined;
    const by = target ? pick(target) : undefined;
    if (!references || !by) return undefined;
    return `(select vx_r.id from ${quoted(viewName(references))} as vx_r where ${test(`vx_r.${quoted(by)}`)})`;
  };

  /**
   * A column whose text holds a pattern (`bound`, for `ilike`). A reference is found by the name
   * of the row it points to, not by its ID.
   */
  const containing = (
    at: { sql: string; type: string; references: string | null },
    bound: string,
  ) => {
    const named =
      at.type === "reference"
        ? pointedRows(
            at.references,
            (table) => table.display,
            (shown) => `${shown}::text ilike ${bound}`,
          )
        : undefined;
    return named ? `${at.sql} in ${named}` : `${at.sql}::text ilike ${bound}`;
  };

  /**
   * A reference compared with values: each is a row's ID, or the value of the column the table it
   * points to names its rows by in a link (`rowKeyColumn`), which stays the same when the rows are
   * made again.
   */
  const referenceIs = (at: { sql: string; references: string | null }, values: unknown[]) => {
    const texts = values.map(String);
    const ids = texts.filter((one) => isUuid(one));
    const keys = texts.filter((one) => !isUuid(one));
    const parts: string[] = [];
    if (ids.length > 0) {
      parts.push(
        ids.length === 1
          ? `${at.sql} = ${bind(ids[0])}::uuid`
          : `${at.sql} = any (${bind(ids)}::uuid[])`,
      );
    }
    if (keys.length > 0) {
      const rows = pointedRows(
        at.references,
        (table) => table.key,
        (column) =>
          keys.length === 1
            ? `${column}::text = ${bind(keys[0])}`
            : `${column}::text = any (${bind(keys)}::text[])`,
      );
      // A table that names its rows by no column has only IDs to match, and this is not one.
      parts.push(rows ? `${at.sql} in ${rows}` : "false");
    }
    return parts.length === 1 ? (parts[0] as string) : `(${parts.join(" or ")})`;
  };

  /**
   * The start of a day, for a column to be compared to: a date column takes the day itself; a column of
   * times takes the moment the day begins in the reader's zone (D21), not at midnight UTC.
   * A moment and not SQL that works it out, so that an index on the column serves it.
   */
  const dayStart = (at: { type: string }, day: string | number): string =>
    at.type === "timestamp"
      ? `${bind(dayValue(at.type, day, zone))}::timestamptz`
      : `${bind(day)}::date`;

  const condition = (one: VisualCondition, path: string): string => {
    const at = column(one.column, `${path}/column`);
    if (one.op === "is_null") return `${at.sql} is null`;
    if (one.op === "not_null") return `${at.sql} is not null`;
    if (one.value === undefined || one.value === null) {
      throw new VisualRefused(`${path}/value`, `"${one.op}" needs a value to compare with`);
    }
    if (one.op === "in") {
      if (!Array.isArray(one.value) || one.value.length === 0 || one.value.length > 200) {
        throw new VisualRefused(`${path}/value`, `"in" needs a list of 1 to 200 values`);
      }
      if (at.type === "reference") return referenceIs(at, one.value);
      // Compared as text, so one list serves a column of any kind.
      return `${at.sql}::text = any (${bind(one.value.map(String))}::text[])`;
    }
    // Not an operator a manifest can write (the schema does not list it): the server's own, for the
    // row that is the user's own, whose email is the same whatever its capitals.
    if ((one.op as string) === "ieq") {
      if (typeof one.value !== "string") {
        throw new VisualRefused(`${path}/value`, `"ieq" needs text to compare with`);
      }
      return `lower(${at.sql}::text) = lower(${bind(one.value)})`;
    }
    if (one.op === "contains") {
      if (typeof one.value !== "string") {
        throw new VisualRefused(`${path}/value`, `"contains" needs text to look for`);
      }
      return containing(at, bind(`%${one.value.replace(/[\\%_]/g, "\\$&")}%`));
    }
    if (one.op === "last" || one.op === "between") {
      const problem = conditionProblem(one, at.type);
      if (problem) throw new VisualRefused(`${path}/value`, problem);
      if (one.op === "last") {
        const { count, unit } = one.value as LastValue;
        const range = lastRange(count, unit, today);
        return `(${at.sql} >= ${dayStart(at, range.from)} and ${at.sql} < ${dayStart(at, dayAfter(range.to))})`;
      }
      const [from, to] = one.value as [string | number, string | number];
      if (typeof from === "number")
        return `(${condition({ ...one, op: "gte", value: from }, path)} and ${condition({ ...one, op: "lte", value: to }, path)})`;
      return `(${at.sql} >= ${dayStart(at, from)} and ${at.sql} < ${dayStart(at, dayAfter(to as string))})`;
    }
    const [whole, ...more] = wholeNumbers(one, at.type);
    if (whole && whole !== one)
      return [whole, ...more].map((each) => condition(each, path)).join(" and ");
    if (at.type === "json" || at.type === "file" || at.type === "enum_list") {
      throw new VisualRefused(
        `${path}/op`,
        `a ${at.type} column can only be tested for being empty or not`,
      );
    }
    const operator = { eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[one.op];
    if (!operator) throw new VisualRefused(`${path}/op`, `there is no operator "${one.op}"`);
    if (operator !== "=" && operator !== "<>" && !ORDERED.has(at.type)) {
      throw new VisualRefused(`${path}/op`, `a ${at.type} column has no order to compare by`);
    }
    if (typeof one.value === "object") {
      throw new VisualRefused(`${path}/value`, "needs one value: text, a number, or true or false");
    }
    if (at.type === "reference" && (operator === "=" || operator === "<>")) {
      const is = referenceIs(at, [one.value]);
      // A row that points nowhere is not found by "is not", whether or not a row has that name.
      return operator === "=" ? is : `(${at.sql} is not null and not (${is}))`;
    }
    if (at.type === "timestamp" && typeof one.value === "string" && DAY_ONLY.test(one.value)) {
      return `${at.sql} ${operator} ${dayStart(at, one.value)}`;
    }
    return `${at.sql} ${operator} ${bind(one.value)}`;
  };

  /** A search: every word is found in one of the columns, compared as text. */
  const search = (one: SearchCondition, path: string): string[] => {
    const words = one.search.split(/\s+/).filter((word) => word !== "");
    if (words.length === 0) return [];
    if (one.columns.length === 0 || one.columns.length > MAX_SEARCH_COLUMNS) {
      throw new VisualRefused(
        `${path}/columns`,
        `a search looks in 1 to ${MAX_SEARCH_COLUMNS} columns`,
      );
    }
    const looked = one.columns.map((name, index) => column(name, `${path}/columns/${index}`));
    return words.map((word) => {
      const bound = bind(`%${word.replace(/[\\%_]/g, "\\$&")}%`);
      return `(${looked.map((at) => containing(at, bound)).join(" or ")})`;
    });
  };

  const where = [
    ...(query.filters ?? []).map((one, index) => condition(one, `/filters/${index}`)),
    ...extra.flatMap((one, index) =>
      "search" in one
        ? search(one, `/dashboardFilters/${index}`)
        : [condition(one, `/dashboardFilters/${index}`)],
    ),
  ];

  const selected: { sql: string; name: string }[] = [];
  const groups: string[] = [];
  /**
   * Where a group is a reference, what orders it when nothing else is asked: the name of the row
   * it points to, read through the other table's view as the reader reads it, so a row its rules
   * hide has no name and comes last. By group index.
   */
  const byName = new Map<number, string>();
  (query.groupBy ?? []).forEach((group, index) => {
    const at = column(group.column, `/groupBy/${index}/column`);
    if (at.type === "json" || at.type === "file" || at.type === "enum_list") {
      throw new VisualRefused(
        `/groupBy/${index}/column`,
        `rows cannot be gathered by a ${at.type}`,
      );
    }
    let expression = at.sql;
    if (group.bucket !== undefined) {
      if (!(VISUAL_BUCKETS as readonly string[]).includes(group.bucket)) {
        throw new VisualRefused(`/groupBy/${index}/bucket`, `there is no period "${group.bucket}"`);
      }
      if (!TEMPORAL.has(at.type)) {
        throw new VisualRefused(
          `/groupBy/${index}/bucket`,
          `only a date or a time is gathered into periods, and "${group.column}" is a ${at.type}`,
        );
      }
      // A day at the least, as a date: a period has no time of day. A time is on its reader's day.
      expression = cutToPeriod(at, group.bucket, zone, bind);
    }
    groups.push(expression);
    selected.push({ sql: expression, name: groupName(group) });
    const display = at.references ? catalog.get(at.references)?.display : undefined;
    if (at.type === "reference" && at.references && display) {
      byName.set(
        index,
        `(select vx_n.${quoted(display)} from ${quoted(viewName(at.references))} as vx_n where vx_n.id = ${at.sql})`,
      );
    }
  });

  const measures = query.measures ?? [];
  measures.forEach((measure, index) => {
    const path = `/measures/${index}`;
    if (!(VISUAL_FUNCTIONS as readonly string[]).includes(measure.fn)) {
      throw new VisualRefused(`${path}/fn`, `there is no "${measure.fn}"`);
    }
    if (measure.column === undefined) {
      if (measure.fn !== "count") throw new VisualRefused(path, `${measure.fn} is of a column`);
      selected.push({ sql: "count(*)", name: measure.as });
      return;
    }
    const at = column(measure.column, `${path}/column`);
    if ((measure.fn === "sum" || measure.fn === "avg") && !NUMERIC.has(at.type)) {
      throw new VisualRefused(
        `${path}/column`,
        `${measure.fn} is of a number, and "${measure.column}" is a ${at.type}`,
      );
    }
    if ((measure.fn === "min" || measure.fn === "max") && !ORDERED.has(at.type)) {
      throw new VisualRefused(`${path}/column`, `a ${at.type} column has no least or most`);
    }
    const call =
      measure.fn === "count_distinct"
        ? `count(distinct ${at.sql})`
        : // An average of whole numbers is a number with a fraction, and no more digits than can be read.
          measure.fn === "avg"
          ? `round(avg(${at.sql})::numeric, 4)`
          : `${measure.fn}(${at.sql})`;
    selected.push({ sql: call, name: measure.as });
  });

  if (selected.length === 0) {
    const shown =
      query.columns && query.columns.length > 0
        ? query.columns
        : ["id", ...[...base.columns.keys()]];
    shown.forEach((name, index) => {
      const at = column(name, `/columns/${index}`);
      selected.push({ sql: at.sql, name: name.replace(".", "_") });
    });
  }

  const names = selected.map((one) => one.name);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice)
    throw new VisualRefused("/measures", `two columns of the result are called "${twice}"`);

  const order = (query.sort ?? []).map((one, index) => {
    // By a name of the result, or by a column written as the query writes its groups.
    const name = names.includes(one.by) ? one.by : one.by.replace(".", "_");
    const direction = `${one.descending ? "desc" : "asc"} nulls last`;
    if (names.includes(name)) return `${quoted(name)} ${direction}`;
    // Rows, not totals, may be put in the order of any column of their table, shown or not:
    // the newest first is by when each was made.
    const rows = (query.groupBy?.length ?? 0) === 0 && (query.measures?.length ?? 0) === 0;
    if (rows) return `${column(one.by, `/sort/${index}/by`).sql} ${direction}`;
    throw new VisualRefused(`/sort/${index}/by`, `the result has no column "${one.by}"`);
  });
  // What leads the order, written over the column as the query that holds it names it.
  const led = (): ((name: string) => string[]) | undefined => {
    if (!lead) return undefined;
    const at = column(lead.column, "/groupRows/column");
    if (!GROUPABLE.has(at.type)) {
      throw new VisualRefused(
        "/groupRows/column",
        `rows cannot be grouped by "${lead.column}", which is a ${at.type}`,
      );
    }
    return (name) =>
      rowsGroupOrder(lead, at.type, name, () => rowsGroupKey(lead, at.type, name, bind), bind);
  };
  const leading = led();
  // With a limit, the rows are chosen in their own order, and those are what is grouped.
  const grouped = leading !== undefined && query.limit !== undefined;
  if (leading && lead && !grouped) {
    order.unshift(...leading(column(lead.column, "/groupRows/column").sql));
  }
  // Groups with no order asked for come in their own order, so a chart reads left to right.
  // A group that is a reference comes by the name of the row it points to, then by its ID.
  if (order.length === 0 && groups.length > 0) {
    order.push(
      ...groups.flatMap((_, index) => [
        ...(byName.has(index) ? [`${byName.get(index)} asc nulls last`] : []),
        `${index + 1} asc nulls last`,
      ]),
    );
  }

  const from = [
    `${quoted(viewName(query.table))} as t`,
    ...[...joins.entries()].map(
      ([via, target]) =>
        `left join ${quoted(viewName(target.table))} as ${joined(via)} on ${joined(via)}.id = t.${quoted(via)}`,
    ),
  ].join(" ");
  const sql = [
    `select ${selected.map((one) => `${one.sql} as ${quoted(one.name)}`).join(", ")}`,
    `from ${from}`,
    where.length > 0 ? `where ${where.join(" and ")}` : "",
    groups.length > 0 ? `group by ${groups.join(", ")}` : "",
    order.length > 0 ? `order by ${order.join(", ")}` : "",
    query.limit ? `limit ${Math.min(Math.max(Math.trunc(query.limit), 1), 10_000)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (leading && lead && grouped) {
    const ordered = [...leading(`vx_l.${quoted(lead.column)}`), "vx_l.vx_n"].join(", ");
    return {
      sql: `select ${names.map((name) => `vx_l.${quoted(name)}`).join(", ")} from (select vx_q.*, row_number() over () as vx_n from (${sql}) as vx_q) as vx_l order by ${ordered}`,
      parameters,
      columns: names,
    };
  }
  return { sql, parameters, columns: names };
}
