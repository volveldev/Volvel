import { openMssqlReader } from "./readers.mjs"; import { landInto } from "./land.mjs";
const r = openMssqlReader({ host: "127.0.0.1", port: 14339, user: "sa", password: process.env.MSSQL_SA_PASSWORD, database: "research0120_582", trustServerCertificate: true });
const types = {id:"bigint",flag:"bit",amount:"decimal",cash:"money",created:"datetime2",legacy:"datetime",offs:"datetimeoffset",day:"date",tm:"time",guid:"uniqueidentifier",name:"nvarchar",doc:"xml",bin:"varbinary",rv:"rowversion",variant:"sql_variant"};
const cols = Object.entries(types).map(([name,type]) => ({name,type}));
const past = process.argv[2] ? { column: "created", after: process.argv[2] } : undefined;
const t0 = Date.now();
const read = r.read("t", cols, past ? { past } : {});
const { c, rows, peakMb } = await landInto("ms_landed", `create table ms_landed (id bigint primary key, flag boolean, amount numeric(38,10), cash numeric(19,4), created timestamp(6), legacy timestamp(3), offs timestamptz, day date, tm text, guid uuid, name text, doc text, bin bytea, rv bigint, variant text)`,
  (async function*(){ for await (const ch of read.chunks) yield ch.map(row => { row[12] = row[12] === null ? null : "\\x" + row[12]; return row; }); })());
const ms = Date.now() - t0;
console.log({ rows, ms, rowsPerS: Math.round(rows / ms * 1000), peakMb, summary: read.summary() });
console.log((await c.query(`select count(*), sum(amount)::text s, sum(cash)::text m, max(created)::text mc, sum(extract(microseconds from created)::bigint % 1000000)::text us, sum(flag::int) f, md5(string_agg(name, '|' order by id)) nm, md5(string_agg(to_char(offs at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'), '|' order by id)) o, md5(string_agg(tm, '|' order by id)) tm, md5(string_agg(upper(encode(bin,'hex')), '|' order by id)) bn, md5(string_agg(upper(guid::text), '|' order by id)) g from ms_landed`)).rows[0]);
await c.end(); await r.close();
