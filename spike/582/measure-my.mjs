import { openMysqlReader } from "./readers.mjs"; import { landInto } from "./land.mjs";
const r = openMysqlReader({ host: "127.0.0.1", port: 33069, user: "root", password: process.env.MYSQL_ROOT_PASSWORD, database: "research0120_582" });
const cols = [{name:"id"},{name:"flag"},{name:"bits",conversion:"bit"},{name:"amount"},{name:"big"},{name:"created",conversion:"date"},{name:"updated",conversion:"date"},{name:"day",conversion:"date"},{name:"yr"},{name:"status"},{name:"tags"},{name:"doc"},{name:"bin",conversion:"hex"},{name:"name"}];
const past = process.argv[2] ? { column: "updated", after: process.argv[2] } : undefined;
const t0 = Date.now();
const read = r.read("t", cols, past ? { past } : {});
const { c, rows, peakMb } = await landInto("my_landed", `create table my_landed (id numeric(20) primary key, flag boolean, bits bigint, amount numeric(38,10), big numeric(20), created timestamp(6), updated timestamptz, day text, yr int, status text, tags text, doc jsonb, bin bytea, name text)`,
  (async function*(){ for await (const ch of read.chunks) yield ch.map(row => { row[12] = row[12] === null ? null : "\\x" + row[12]; return row; }); })());
const ms = Date.now() - t0;
console.log({ rows, ms, rowsPerS: Math.round(rows / ms * 1000), peakMb, summary: read.summary() });
console.log((await c.query(`select count(*), sum(amount)::text s, sum(big)::text b, max(created)::text mc, sum(extract(microseconds from created) - 1000000*floor(extract(second from created)))::text us, sum(bits) bits, sum(flag::int) f, md5(string_agg(name, '|' order by id)) nm, md5(string_agg(doc::text, '|' order by id)) dc, md5(string_agg(encode(bin,'hex'), '|' order by id)) bn, min(day) mind from my_landed`)).rows[0]);
await c.end(); await r.close();
