import { anyText, fc } from "@volvel/manifest/testing";
import { ALLOWED_TYPES } from "../allowed.js";

/**
 * SELECTs made from the parts a query may use (#657), written in the ways people write them: any
 * case, any spacing, comments, and names and text with quotes in them. Most of them mean nothing
 * and would fail in the database: what is tried is that they are read and written again the same.
 */

/** The tables a query may name. Those with a `/` or a `-`, or a word of SQL, are named in quotes. */
export const TABLES = [
  "loans",
  "devices",
  "orders",
  "sales/daily",
  "old-visits",
  "user",
  "a/b-c/d",
];

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const written = (name: string) =>
  /^[a-z_][a-z0-9_]*$/.test(name) && name !== "user" ? name : quoted(name);

const gap = fc.oneof(
  { weight: 12, arbitrary: fc.constant(" ") },
  {
    weight: 1,
    arbitrary: fc.constantFrom(
      "\n",
      "\t",
      "  ",
      "\r\n",
      " -- it's\n",
      ' /* a ; " */ ',
      "/* /* in */ */",
      "--\n",
      "\n\n",
    ),
  },
);
type Part = string | fc.Arbitrary<string>;
/** Parts of SQL with something between each two. */
const sql = (...parts: Part[]) =>
  fc
    .tuple(
      fc.array(gap, { minLength: parts.length, maxLength: parts.length }),
      ...parts.map((one) => (typeof one === "string" ? fc.constant(one) : one)),
    )
    .map(([gaps, ...texts]) => texts.map((one, at) => (at ? gaps[at] : "") + one).join(""));
const maybe = (part: fc.Arbitrary<string>) =>
  fc.oneof({ weight: 2, arbitrary: fc.constant("") }, { weight: 1, arbitrary: part });
const list = (part: fc.Arbitrary<string>, least = 1, most = 3) =>
  fc.array(part, { minLength: least, maxLength: most }).map((parts) => parts.join(", "));
const oneOf = (...parts: string[]) => fc.constantFrom(...parts);

/** Text Postgres can hold: all but the character with the number 0. */
const text = anyText.map((one) => one.replaceAll("\u0000", ""));
const literal = fc.oneof(
  { weight: 4, arbitrary: text.map((one) => `'${one.replaceAll("'", "''")}'`) },
  {
    weight: 1,
    arbitrary: text.map((one) => `E'${one.replace(/\\/g, "\\\\").replaceAll("'", "\\'")}'`),
  },
  { weight: 1, arbitrary: text.filter((one) => !/\$/.test(one)).map((one) => `$q$${one}$q$`) },
  {
    weight: 1,
    arbitrary: oneOf(
      "E'\\n\\t\\\\'",
      "U&'d\\0061t'",
      "B'101'",
      "X'1F'",
      "''",
      "'a' \n 'b'",
      "N'x'",
    ),
  },
);
const number = fc.oneof(
  fc.integer().map(String),
  fc.double({ noNaN: true, noDefaultInfinity: true }).map(String),
  oneOf(
    "0",
    "1",
    ".5",
    "5.",
    "1e10",
    "1.50",
    "0x1F",
    "0o17",
    "0b11",
    "1_000",
    "2147483647",
    "2147483648",
    "-2147483648",
    "99999999999999999999",
    "- 1",
    "-(-1)",
    "+1",
    "- -1",
    "007",
  ),
);
const name = fc.oneof(
  { weight: 6, arbitrary: oneOf("id", "name", "due", "Status", "total", "note") },
  {
    weight: 1,
    arbitrary: oneOf(
      '"Total"',
      '"a b"',
      '"select"',
      '"a""b"',
      '"é"',
      "é",
      '"1a"',
      '"a.b"',
      '"user"',
      '"order"',
      "value",
      "key",
      "type",
      "year",
      "date",
      "text",
      "timestamp",
      "interval",
      '"time"',
      "position",
      "left_",
      "row_",
      '"left"',
      '"row"',
      '"values"',
      '"char"',
      "names",
      "zone",
      "over",
      "filter",
      "first",
      "last",
      "day",
      "ordinality",
      '"current_date"',
      '"end"',
      '"offset"',
      '"grouping"',
      '"setof"',
      '"between"',
      '"coalesce"',
      '"interval"',
    ),
  },
  {
    weight: 1,
    arbitrary: text
      .filter((one) => one !== "")
      .map((one) => quoted([...one].slice(0, 20).join(""))),
  },
);
const alias = oneOf("a", "l", "t1", "x_y", '"T"', '"my table"', '"order"');
const column = fc.oneof(
  { weight: 3, arbitrary: name },
  { weight: 1, arbitrary: fc.tuple(alias, name).map(([a, b]) => `${a}.${b}`) },
);
const type = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...ALLOWED_TYPES).filter((one) => one !== "char") },
  {
    weight: 2,
    arbitrary: oneOf(
      "numeric(10,2)",
      "varchar(5)",
      "char(3)",
      "char",
      "text[]",
      "int[][]",
      "int array",
      "double precision",
      "timestamp with time zone",
      "timestamp(3)",
      "time without time zone",
      "timestamptz(0)",
      "interval day to second",
      "interval year",
      "interval(3)",
      "interval second(2)",
      "character varying",
      "character varying(3)",
      "bpchar",
      "numeric(5)",
      "pg_catalog.int4",
      "bit(3)",
      '"char"',
      "float(3)",
      "float",
      "dec",
      "national character(4)",
    ),
  },
);
const operator = fc.oneof(
  {
    weight: 4,
    arbitrary: oneOf("+", "-", "*", "/", "%", "^", "||", "=", "<>", "!=", "<", ">", "<=", ">="),
  },
  {
    weight: 2,
    arbitrary: oneOf(
      "->",
      "->>",
      "#>",
      "#>>",
      "@>",
      "<@",
      "?",
      "?|",
      "?&",
      "@?",
      "@@",
      "~",
      "~*",
      "!~",
      "!~*",
      "&&",
      "&",
      "|",
      "#",
      "<<",
      ">>",
      "~~",
      "!~~*",
      "operator(pg_catalog.+)",
      "^@",
      "-|-",
    ),
  },
  {
    weight: 1,
    arbitrary: oneOf("and", "or", "AND"),
  },
);
const wordOperator = oneOf(
  "is distinct from",
  "is not distinct from",
  "like",
  "not like",
  "ilike",
  "not ilike",
  "similar to",
  "not similar to",
);
const unit = oneOf("year", "month", "day", "epoch", "dow", "'week'", "timezone_hour");
const plainCall = oneOf(
  "lower",
  "count",
  "sum",
  "max",
  "jsonb_build_object",
  "coalesce",
  "greatest",
  "least",
  "nullif",
  "round",
  "concat",
  "date_trunc",
  "to_char",
  "array_agg",
  "row_number",
  "pg_catalog.upper",
  "LEFT",
  "right",
  "replace",
  "substring",
  "overlay",
  "timezone",
  "date_part",
  "normalize",
  "mod",
  "format",
);

export const { query: anyQuery } = fc.letrec<
  Record<"query" | "value" | "inner" | "from" | "window" | "order", string>
>((tie) => {
  const deep = { depthSize: "small", maxDepth: 4 } as const;
  // Most parts stand in brackets: without them, many of the mixtures are not SQL at all.
  const v = fc.oneof(
    { weight: 1, arbitrary: tie("value") },
    { weight: 4, arbitrary: tie("value").map((one) => (/^[\w."]+$/.test(one) ? one : `(${one})`)) },
  );
  // Beside a comparison in words, a zone and the like, a value of one part: there are forms with
  // longer ones that the writer does not keep yet.
  const part = fc.oneof(
    { weight: 4, arbitrary: column },
    { weight: 2, arbitrary: literal },
    { weight: 1, arbitrary: number.filter((one) => /^[\d.]/.test(one)) },
    { weight: 2, arbitrary: fc.tuple(plainCall, list(v)).map(([a, b]) => `${a}(${b})`) },
  );
  const inner = fc.tuple(gap, tie("inner"), gap).map((parts) => `(${parts.join("")})`);
  const over = fc.oneof(
    sql(
      maybe(sql("partition by", list(v, 1, 2))),
      maybe(sql("order by", tie("order"))),
      maybe(
        oneOf(
          "rows between unbounded preceding and current row",
          "range unbounded preceding",
          "groups between 1 preceding and 2 following exclude ties",
          "rows 2 preceding",
          "range between '1 day'::interval preceding and '1 day'::interval following exclude current row",
          "rows between current row and unbounded following exclude group",
        ),
      ),
    ).map((one) => `over (${one})`),
    fc.constant("over w"),
    fc.constant("over (w)"),
  );
  return {
    window: over,
    order: list(
      sql(
        v,
        maybe(oneOf("asc", "desc", "using <", "using operator(pg_catalog.>)")),
        maybe(oneOf("nulls first", "nulls last")),
      ),
      1,
      2,
    ),
    value: fc.oneof(
      deep,
      { weight: 4, arbitrary: column },
      { weight: 3, arbitrary: literal },
      { weight: 3, arbitrary: number },
      {
        weight: 1,
        arbitrary: oneOf(
          "$1",
          "$2",
          "$3",
          "null",
          "true",
          "false",
          "NULL",
          "current_date",
          "current_timestamp",
          "current_timestamp(3)",
          "localtime",
          "current_time(0)",
          "date '2026-01-01'",
          "interval '1 day'",
          "interval '1' day",
          "interval '1-2' year to month",
          "interval(3) '1 second'",
          "interval '1.5' second(1)",
          "timestamp '2026-01-01 00:00'",
          "timestamptz '2026-01-01'",
          "time '10:00'",
          "l.*",
          "int '1'",
          "bool 't'",
          "numeric(4,1) '1.5'",
          "double precision '1'",
          "array[]::int[]",
          "'{}'::jsonb",
        ),
      },
      { weight: 5, arbitrary: sql(v, operator, v) },
      { weight: 1, arbitrary: sql(part, wordOperator, part) },
      { weight: 2, arbitrary: v.map((one) => `(${one})`) },
      { weight: 1, arbitrary: sql("not", v) },
      { weight: 1, arbitrary: sql(oneOf("-", "+", "~", "@", "|/", "!!"), part) },
      { weight: 2, arbitrary: fc.tuple(v, type).map(([a, b]) => `(${a})::${b}`) },
      { weight: 1, arbitrary: fc.tuple(v, type).map(([a, b]) => `${a}::${b}`) },
      { weight: 1, arbitrary: sql("cast(", v, "as", type, ")") },
      {
        weight: 1,
        arbitrary: sql(
          part,
          oneOf(
            "is null",
            "is not null",
            "isnull",
            "notnull",
            "is true",
            "is not false",
            "is unknown",
            "is not unknown",
          ),
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          part,
          oneOf("between", "not between", "between symmetric", "not between symmetric"),
          part,
          "and",
          part,
        ),
      },
      { weight: 1, arbitrary: sql(part, oneOf("in", "not in"), "(", list(part), ")") },
      {
        weight: 1,
        arbitrary: sql(
          part,
          oneOf(
            "in",
            "not in",
            "= any",
            "<> all",
            "> some",
            "like any",
            "not ilike all",
            "operator(pg_catalog.=) any",
          ),
          inner,
        ),
      },
      {
        weight: 1,
        arbitrary: sql(part, oneOf("= any", "<> all", "like any", "~ some"), "(", part, ")"),
      },
      {
        weight: 1,
        arbitrary: sql(
          part,
          oneOf("like", "ilike", "similar to", "not like", "not similar to"),
          part,
          "escape",
          literal,
        ),
      },
      { weight: 1, arbitrary: inner },
      { weight: 1, arbitrary: sql(oneOf("exists", "not exists", "array"), inner) },
      {
        weight: 2,
        arbitrary: sql(
          "case",
          maybe(v),
          "when",
          v,
          "then",
          v,
          maybe(sql("when", v, "then", v)),
          maybe(sql("else", v)),
          "end",
        ),
      },
      { weight: 1, arbitrary: list(v, 0).map((one) => `array[${one}]`) },
      { weight: 1, arbitrary: sql("array[array[", v, "], array[", v, "]]") },
      { weight: 1, arbitrary: list(v, 0).map((one) => `row(${one})`) },
      {
        weight: 1,
        arbitrary: sql(
          "(",
          v,
          ",",
          v,
          ")",
          oneOf("=", "<", "<>", "in", "overlaps"),
          "((",
          v,
          ",",
          v,
          "))",
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          "(",
          v,
          ",",
          v,
          ")",
          oneOf("=", "<", "<>", ">=", "is distinct from", "overlaps"),
          "(",
          v,
          ",",
          v,
          ")",
        ),
      },
      {
        weight: 1,
        arbitrary: fc
          .tuple(v, oneOf("[1]", "[1:2]", "[:2]", "[2:]", "[:]", "[1][2]", ".*", "[-1]"))
          .map(([a, b]) => `(${a})${b}`),
      },
      { weight: 1, arbitrary: sql(part, "at time zone", part) },
      {
        weight: 1,
        arbitrary: sql(
          part,
          "collate",
          oneOf('"C"', '"en_US"', '"en-x-icu"', '"default"', 'pg_catalog."C"'),
        ),
      },
      { weight: 3, arbitrary: fc.tuple(plainCall, list(v, 0)).map(([a, b]) => `${a}(${b})`) },
      {
        weight: 1,
        arbitrary: sql("count(*)", maybe(sql("filter (where", v, ")")), maybe(tie("window"))),
      },
      {
        weight: 1,
        arbitrary: sql(
          oneOf("sum", "array_agg", "string_agg"),
          "(",
          maybe(oneOf("distinct", "all")),
          list(v, 1, 2),
          maybe(sql("order by", tie("order"))),
          ")",
          maybe(sql("filter (where", v, ")")),
          maybe(tie("window")),
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          "percentile_cont(",
          v,
          ") within group (order by",
          v,
          maybe(oneOf("desc")),
          ")",
          maybe(sql("filter (where", v, ")")),
        ),
      },
      { weight: 1, arbitrary: sql("concat(variadic", v, ")") },
      { weight: 1, arbitrary: sql("make_interval(days =>", v, maybe(sql(", hours :=", v)), ")") },
      { weight: 1, arbitrary: sql("extract(", unit, "from", v, ")") },
      { weight: 1, arbitrary: sql("substring(", v, "from", v, maybe(sql("for", v)), ")") },
      {
        weight: 1,
        arbitrary: sql(
          "substring(",
          v,
          oneOf("for", "similar"),
          v,
          maybe(sql("escape", v)),
          ")",
        ).filter((one) => /similar[\s\S]*escape|for(?![\s\S]*escape)/.test(one)),
      },
      { weight: 1, arbitrary: sql("position((", part, ") in (", part, "))") },
      {
        weight: 1,
        arbitrary: sql("overlay(", v, "placing", v, "from", v, maybe(sql("for", v)), ")"),
      },
      {
        weight: 1,
        arbitrary: sql("trim(", oneOf("both", "leading", "trailing", ""), maybe(v), "from", v, ")"),
      },
      { weight: 1, arbitrary: sql("normalize(", v, ", ", oneOf("NFC", "nfkd"), ")") },
      {
        weight: 1,
        arbitrary: sql(oneOf("greatest", "least", "coalesce", "nullif"), "(", v, ",", v, ")"),
      },
    ),
    from: fc.oneof(
      deep,
      {
        weight: 5,
        arbitrary: sql(
          maybe(oneOf("only")),
          fc.constantFrom(...TABLES).map(written),
          maybe(sql(oneOf("as", ""), alias, maybe(list(name, 1, 2).map((one) => `(${one})`)))),
        ),
      },
      {
        weight: 2,
        arbitrary: sql(
          maybe(oneOf("lateral")),
          inner,
          oneOf("as", ""),
          alias,
          maybe(list(name, 1, 2).map((one) => `(${one})`)),
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          maybe(oneOf("lateral")),
          oneOf(
            "generate_series(1, 3)",
            "unnest(array[1,2])",
            "jsonb_array_elements('[]')",
            "unnest(array[1], array[2])",
            "jsonb_each(payload)",
          ),
          maybe(oneOf("with ordinality")),
          oneOf("as", ""),
          oneOf("g", "g(n)", '"G"(n, "O")'),
        ),
      },
      {
        weight: 1,
        arbitrary: oneOf(
          "jsonb_to_recordset('[]') as r(a int, \"B c\" text)",
          "json_to_record('{}') r(a numeric(3,1) , b text collate \"C\")",
          "rows from (generate_series(1,2), unnest(array[3])) with ordinality as z(a, b, c)",
          "generate_series(1, 2)",
          "rows from (jsonb_to_recordset('[]') as (a int, b text[])) as q",
        ),
      },
      {
        weight: 2,
        arbitrary: sql(
          tie("from"),
          oneOf("join", "left join", "right outer join", "full join", "inner join"),
          tie("from"),
          fc.oneof(sql("on", v), oneOf("using (id)", 'using (id, "Name")', "using (id) as j")),
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          tie("from"),
          oneOf("cross join", "natural join", "natural left join"),
          tie("from"),
        ),
      },
      {
        weight: 1,
        arbitrary: sql("(", tie("from"), "join", tie("from"), "on", v, ")", maybe(oneOf("as jj"))),
      },
    ),
    inner: fc.oneof(
      deep,
      {
        weight: 8,
        arbitrary: sql(
          maybe(
            sql(
              oneOf("with", "with recursive"),
              oneOf("c", "late", "recent_loans"),
              maybe(oneOf("(id)", '(id, "N")')),
              "as",
              maybe(oneOf("materialized", "not materialized")),
              inner,
            ),
          ),
          oneOf("select", "SELECT", "Select"),
          maybe(fc.oneof(oneOf("distinct", "all"), sql("distinct on (", list(v, 1, 2), ")"))),
          list(
            fc.oneof(
              { weight: 1, arbitrary: oneOf("*", "l.*") },
              { weight: 5, arbitrary: sql(v, maybe(sql("as", name))) },
            ),
          ),
          maybe(sql("from", list(tie("from"), 1, 2))),
          maybe(sql("where", v)),
          maybe(
            sql(
              "group by",
              maybe(fc.constant("all")),
              list(
                fc.oneof(
                  v,
                  oneOf(
                    "()",
                    "rollup (id, due)",
                    "cube (id, (due, name))",
                    "grouping sets ((id), (due), ())",
                  ),
                ),
                1,
                2,
              ),
            ),
          ),
          maybe(sql("having", v)),
          maybe(
            oneOf(
              "window w as (partition by id)",
              "window w as (order by due), w2 as (w rows 1 preceding)",
            ),
          ),
          maybe(sql("order by", tie("order"))),
          maybe(sql("limit", oneOf("10", "all", "$1", "(1 + 1)", "null", "10::bigint"))),
          maybe(sql("offset", oneOf("5", "$2", "1 rows"))),
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          inner,
          oneOf("union", "union all", "intersect", "except", "except all"),
          inner,
        ),
      },
      {
        weight: 1,
        arbitrary: sql(
          "(",
          tie("inner"),
          ")",
          oneOf("union", "union all", "intersect", "except all"),
          "(",
          tie("inner"),
          ")",
          maybe(sql("order by", oneOf("1", "2 desc"))),
          maybe(oneOf("limit 3", "fetch first 3 rows only", "fetch first row with ties")),
        ),
      },
      { weight: 1, arbitrary: sql("values", list(v.map((one) => `(${one})`))) },
      {
        weight: 1,
        arbitrary: sql(
          "select",
          v,
          "order by",
          v,
          oneOf(
            "fetch first 3 rows only",
            "fetch next row only",
            "fetch first 2 rows with ties",
            "offset 2 rows fetch next 1 row only",
            "limit 1 offset 1",
          ),
        ),
      },
    ),
    query: fc
      .tuple(gap, tie("inner"), maybe(oneOf(";", " ;", "-- end", "\n", "/* end */")))
      .map((parts) => parts.join("")),
  };
}) as { query: fc.Arbitrary<string> };
