// Small checks for #508: what Postgres says to a bad value, a wrong header, and COPY under RLS.
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import pg from "pg";
import copyStreams from "pg-copy-streams";
import { DATA, OWNER } from "./common.mjs";

const copy = async (c, statement, text) => {
  try {
    const s = c.query(copyStreams.from(statement));
    await pipeline(Readable.from([text]), s);
    return `ok, ${s.rowCount} rows`;
  } catch (e) {
    return `${e.code}: ${e.message}${e.where ? ` | ${e.where}` : ""}`;
  }
};
const o = new pg.Client(OWNER);
await o.connect();
await o.query("drop table if exists vx_landing.t_check");
await o.query(
  "create unlogged table vx_landing.t_check (c_order_no bigint, c_amount numeric(12,2), c_ordered_at timestamptz, c_meta jsonb)",
);
await o.query("alter table vx_landing.t_check enable row level security");
await o.query("grant select, insert on vx_landing.t_check to r508_data");
await o.query("create policy p on vx_landing.t_check to r508_data using (true) with check (true)");
const csv = "copy vx_landing.t_check (c_order_no, c_amount, c_ordered_at, c_meta) from stdin with (format csv, header match)";
console.log("good:", await copy(o, csv, 'c_order_no,c_amount,c_ordered_at,c_meta\n1,2.50,2024-01-01T00:00:00Z,"{""a"":1}"\n'));
console.log("bad bigint:", await copy(o, csv, "c_order_no,c_amount,c_ordered_at,c_meta\n1,2.5,2024-01-01T00:00:00Z,{}\nabc,2.5,2024-01-01T00:00:00Z,{}\n"));
console.log("too big numeric:", await copy(o, csv, "c_order_no,c_amount,c_ordered_at,c_meta\n1,99999999999.5,2024-01-01T00:00:00Z,{}\n"));
console.log("bad json:", await copy(o, csv, "c_order_no,c_amount,c_ordered_at,c_meta\n1,1,2024-01-01T00:00:00Z,{nope\n"));
console.log("wrong header:", await copy(o, csv, "c_amount,c_order_no,c_ordered_at,c_meta\n1,1,2024-01-01T00:00:00Z,{}\n"));
console.log("extra column:", await copy(o, csv, "c_order_no,c_amount,c_ordered_at,c_meta\n1,1,2024-01-01T00:00:00Z,{},x\n"));
const d = new pg.Client(DATA);
await d.connect();
console.log(
  "data role COPY into a table with RLS:",
  await copy(d, csv, "c_order_no,c_amount,c_ordered_at,c_meta\n1,1,2024-01-01T00:00:00Z,{}\n"),
);
await d.end();
await o.query("drop table vx_landing.t_check");
await o.end();
