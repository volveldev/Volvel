import { sql } from "kysely";

const SQL_TYPE = { text: "text", integer: "integer" } as const;
const PRESENCE = "60 seconds";

export function bad(column: string, name: string, order: string) {
  // ruleid: sql-raw-literal
  const where = sql`and ${sql.raw(column)} = 1`;
  // ruleid: sql-raw-literal
  const said = sql.lit(name);
  // ruleid: sql-raw-literal
  const by = sql.raw(`order by ${order}`);
  return [where, said, by];
}

export function good(type: keyof typeof SQL_TYPE, descending: boolean, column: string) {
  // ok: sql-raw-literal
  const all = sql.raw("select 1");
  // ok: sql-raw-literal
  const cast = sql.raw(SQL_TYPE[type]);
  // ok: sql-raw-literal
  const direction = sql.raw(descending ? "desc" : "asc");
  // ok: sql-raw-literal
  const interval = sql.lit(PRESENCE);
  // ok: sql-raw-literal
  const one = sql.lit(1);
  // ok: sql-raw-literal
  const name = sql.ref(column);
  return [all, cast, direction, interval, one, name];
}
