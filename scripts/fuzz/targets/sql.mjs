import { createRequire } from "node:module";
import {
  ALLOWED_FUNCTIONS,
  checkQuery,
  holdQuery,
  QueryRefused,
  textToCheck,
  writtenAgain,
} from "../../../packages/sql/dist/index.js";
import seeds from "../../../packages/sql/test/queries.json" with { type: "json" };
import { hold, only, refused, text, textLike } from "../harness.mjs";

// The parser the checker itself uses, found from its package.
const { parse } = createRequire(new URL("../../../packages/sql/package.json", import.meta.url))(
  "pgsql-parser",
);

const SCHEMA = "q_w1";
// The workspace's tables: those the seeds name, but for the misspelt and the platform's own.
const TABLES = `loans devices lending/requests orders raw/orders customers regions sales/daily
  sales/weekly old/visits p/a p/b p/c shop/feed shop/orders a b t`.split(/\s+/);
const scope = { schema: SCHEMA, tables: new Set(TABLES) };

const words = [
  ...`select from where with recursive as join left right full cross lateral on using union all
  intersect except group by having order limit offset fetch first rows only for update share
  window over partition values table distinct case when then else end and or not in is null
  exists any some array row cast filter within ordinality returning into insert delete set
  loans devices orders "lending/requests" "raw/orders" q_w1 pg_catalog information_schema public pg_class
  pg_sleep set_config current_setting pg_read_file dblink lo_import query_to_xml
  ( ) , ; . * :: $1 $2 ' " \\ -- /* */ $$ $q$ E' U& [ ] = <> ||`.split(/\s+/),
  ...[...ALLOWED_FUNCTIONS].slice(0, 80),
];

/** Ways the platform's own SQL holds a query, each with the query in one place. */
const AROUND = [
  (query) => `select * from (${query}) as vx_q`,
  (query) => `with vx_q as (${query}) select count(*) as n from vx_q`,
  (query) => `select * from (${query}) as vx_q limit $1`,
];

/** Every node of a parsed tree with the given name, as `{ Name: {...} }` holds it. */
function* nodes(tree, name) {
  if (Array.isArray(tree)) {
    for (const item of tree) yield* nodes(item, name);
  } else if (typeof tree === "object" && tree !== null) {
    for (const [key, value] of Object.entries(tree)) {
      if (key === name) yield value;
      yield* nodes(value, name);
    }
  }
}

const sval = (node) => node?.String?.sval;

/** The places in the text the parser gives: two texts that say the same differ only in these. */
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

/** A tree as JSON, its keys in order and without its places in the text. */
const shape = (value) =>
  JSON.stringify(value, (_, held) =>
    typeof held === "object" && held !== null && !Array.isArray(held)
      ? Object.fromEntries(
          Object.keys(held)
            .filter((key) => !PLACES.has(key))
            .sort()
            .map((key) => [key, held[key]]),
        )
      : held,
  );

/** The statements a text holds, as parsed. */
const statements = async (sql) => (await parse(sql)).stmts ?? [];

/** How many times `part` is found in `whole`, not overlapping. */
const count = (whole, part) => whole.split(part).length - 1;

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "sql",
  what:
    "checkQuery, writtenAgain and holdQuery (packages/sql): they throw only QueryRefused; what " +
    "checkQuery lets through is one SELECT that reads only the workspace's views and listed " +
    "functions; the text that runs parses back to the tree that was checked; and the platform's " +
    "SQL around it holds that tree exactly once.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words }),
  ...text,
  runs: 400,
  instrument: ["packages/sql/dist/", "packages/manifest/dist/"],
  async check(source) {
    const refusal = (error) => error instanceof QueryRefused;
    const checked = await only(refusal, () => checkQuery(source, scope));
    if (refused(checked)) {
      const { line, column } = checked.refused;
      hold(
        (line === undefined || line >= 1) && (column === undefined || column >= 1),
        `a refusal points at line ${line}, column ${column}`,
      );
      return;
    }

    // What runs is one SELECT that reads only the workspace's views and the listed functions.
    const run = await statements(checked.sql);
    hold(run.length === 1, "what it writes again is not one statement");
    hold(
      Object.keys(run[0].stmt ?? {})[0] === "SelectStmt",
      "what it writes again is not a SELECT",
    );
    const defined = new Set([...nodes(run, "CommonTableExpr")].map((cte) => cte.ctename));
    for (const range of nodes(run, "RangeVar")) {
      hold(
        range.schemaname === SCHEMA ||
          (range.schemaname === undefined && defined.has(range.relname)),
        () => `what it writes again reads ${range.schemaname ?? ""}.${range.relname}`,
      );
    }
    for (const call of nodes(run, "FuncCall")) {
      const names = (call.funcname ?? []).map(sval);
      hold(
        (names.length === 1 || (names.length === 2 && names[0] === "pg_catalog")) &&
          ALLOWED_FUNCTIONS.has(names.at(-1)),
        () => `what it writes again calls ${names.join(".")}`,
      );
    }

    // The query as written again, its tables as it names them, parses back to the tree of the
    // text that was checked, and is accepted again as the same run text.
    const given = await statements(source);
    const again = await only(refusal, () => writtenAgain(source));
    hold(!refused(again), "a query it accepts is refused when written again");
    const named = await statements(textToCheck(again));
    hold(
      named.length === 1 && shape(named[0].stmt) === shape(given[0].stmt),
      "the text written again does not parse back to the tree that was checked",
    );
    const twice = await only(refusal, () => checkQuery(again, scope));
    hold(
      !refused(twice) && twice.sql === checked.sql,
      "the text written again is not checked to the same run text",
    );

    // The platform's SQL around it holds the checked tree exactly once.
    const query = shape(run[0].stmt);
    for (const around of AROUND) {
      const held = await only(refusal, () => holdQuery(checked.sql, around));
      hold(!refused(held), () => `a query it accepts is not held by ${around("…")}`);
      const whole = shape(await statements(held));
      hold(count(whole, query) === 1, () => `${around("…")} does not hold the query exactly once`);
    }
  },
};
