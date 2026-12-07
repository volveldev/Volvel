// One moment: a reader sums amounts while another session moves amounts, inserts and deletes.
import { openMssqlReader, openMysqlReader } from "./readers.mjs";
import mysql from "mysql2/promise"; import sql from "mssql"; import { cfg } from "./ms.mjs";
const [eng, iso = "auto", slow = "10"] = process.argv.slice(2);
const scaled = (t) => { const [i, f = ""] = t.split("."); const neg = i.startsWith("-"); const v = BigInt(i.replace("-", "")) * 10n**10n + BigInt((f + "0000000000").slice(0, 10)); return neg ? -v : v; };
let stop = false, moves = 0, peakCost = 0n;
let mover, sampler, start, nowSum;
if (eng === "my") {
  const o = {host:"127.0.0.1",port:33069,user:"root",password:process.env.MYSQL_ROOT_PASSWORD,ssl:{rejectUnauthorized:false},database:"research0120_582"};
  const m = await mysql.createConnection(o); const s = await mysql.createConnection(o);
  const one = async (q) => (await m.query(q))[0];
  nowSum = async () => (await s.query("select cast(sum(amount) as char) s, count(*) c from t"))[0][0];
  const [[{mx}]] = await m.query("select max(id) mx from t");
  mover = async () => { while (!stop) {
    let a = 1 + Math.floor(Math.random()*mx), b = 1 + Math.floor(Math.random()*mx); if (a > b) [a, b] = [b, a]; const d = 1 + Math.floor(Math.random()*mx);
    await m.query("start transaction");
    await m.query("update t set amount = amount - 1.5 where id = ?", [a]); await m.query("update t set amount = amount + 1.5 where id = ? and exists (select 1 from (select id from t where id = ?) x)", [b, a]);
    await m.query("insert into t (flag, amount, created, name) values (0, 0, now(6), 'moved')");
    const [[row]] = await m.query("select amount from t where id = ? for update", [d]);
    if (row) { await m.query("delete from t where id = ?", [d]); await m.query("update t set amount = amount + ? where id = (select id from (select min(id) id from t where id > ?) x)", [row.amount, d]); }
    await m.query("commit"); moves++; } };
  sampler = async () => { while (!stop) { const [[r]] = await s.query("select count as h from information_schema.innodb_metrics where name = 'trx_rseg_history_len'"); if (BigInt(r.h) > peakCost) peakCost = BigInt(r.h); await new Promise(r => setTimeout(r, 200)); } };
  start = async () => { const r = openMysqlReader({...o, port:33069}, { snapshot: iso !== "off" }); return r; };
  globalThis.closeAll = async () => { await m.end(); await s.end(); };
} else {
  const m = await sql.connect(cfg()); const s = await new sql.ConnectionPool(cfg()).connect();
  if (iso === "snapshot") await s.request().query("alter database research0120_582 set allow_snapshot_isolation on; alter database research0120_582 set read_committed_snapshot off with rollback immediate");
  if (iso === "rcsi") await s.request().query("alter database research0120_582 set allow_snapshot_isolation off; alter database research0120_582 set read_committed_snapshot on with rollback immediate");
  if (iso === "rc") await s.request().query("alter database research0120_582 set allow_snapshot_isolation off; alter database research0120_582 set read_committed_snapshot off with rollback immediate");
  nowSum = async () => (await s.request().query("select cast(sum(amount) as varchar(60)) s, count(*) c from t")).recordset[0];
  const mx = Number((await m.request().query("select max(id) mx from t")).recordset[0].mx);
  mover = async () => { while (!stop) {
    let a = 1 + Math.floor(Math.random()*mx), b = 1 + Math.floor(Math.random()*mx); if (a > b) [a, b] = [b, a]; const d = 1 + Math.floor(Math.random()*mx);
    try { await m.request().query(`set xact_abort on; begin tran;
      if exists (select 1 from t where id = ${a}) and exists (select 1 from t where id = ${b}) begin update t set amount = amount - 1.5 where id = ${a}; update t set amount = amount + 1.5 where id = ${b}; end
      insert into t (flag, amount, created, name) values (0, 0, sysdatetime(), N'moved');
      declare @x decimal(38,10) = (select amount from t with (updlock) where id = ${d});
      if @x is not null begin delete from t where id = ${d}; update t set amount = amount + @x where id = (select min(id) from t where id > ${d}); end
      commit;`); moves++; } catch (e) { if (!stop) console.log("mover:", e.message); } } };
  sampler = async () => { while (!stop) { const r = (await s.request().query("select isnull(sum(reserved_space_kb),0) kb from sys.dm_tran_version_store_space_usage where database_id = db_id()")).recordset[0]; if (BigInt(r.kb) > peakCost) peakCost = BigInt(r.kb); await new Promise(r => setTimeout(r, 200)); } };
  start = async () => openMssqlReader({ host: "127.0.0.1", port: 14339, user: "sa", password: process.env.MSSQL_SA_PASSWORD, database: "research0120_582", trustServerCertificate: true }, { isolation: "auto" });
  globalThis.closeAll = async () => { await m.close(); await s.close(); };
}
const before = await nowSum();
const reader = await start();
const cols = eng === "my" ? [{name:"id"},{name:"amount"},{name:"name"}] : [{name:"id",type:"bigint"},{name:"amount",type:"decimal"},{name:"name",type:"nvarchar"}];
const read = reader.read("t", cols);
const moving = mover(); const sampling = sampler();
let sum = 0n, n = 0; const ids = new Set(); let dup = 0;
for await (const ch of read.chunks) { for (const r of ch) { sum += scaled(r[1]); n++; if (ids.has(r[0])) dup++; else ids.add(r[0]); } await new Promise(r => setTimeout(r, Number(slow))); }
stop = true; await moving; await sampling;
const after = await nowSum();
const fmt = (v) => { const s = v.toString().padStart(11, "0"); return s.slice(0, -10) + "." + s.slice(-10); };
console.log(eng, iso, { isolation: read.summary()?.isolation ?? (iso === "off" ? "read committed (no snapshot)" : "repeatable read, consistent snapshot"), moves, rowsRead: n, duplicates: dup, countBefore: before.c, countAfter: after.c, landedSum: fmt(sum), sumBefore: before.s, equal: fmt(sum) === before.s, peakCost: peakCost.toString() + (eng === "my" ? " history list length" : " KB version store") });
await reader.close(); await globalThis.closeAll();
