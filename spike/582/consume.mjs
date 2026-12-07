import { openMssqlReader, openMysqlReader } from "./readers.mjs";
const eng = process.argv[2];
const r = eng === "ms" ? openMssqlReader({ host: "127.0.0.1", port: 14339, user: "sa", password: process.env.MSSQL_SA_PASSWORD, database: "research0120_582", trustServerCertificate: true })
 : openMysqlReader({ host: "127.0.0.1", port: 33069, user: "root", password: process.env.MYSQL_ROOT_PASSWORD, database: "research0120_582" });
const cols = eng === "ms" ? Object.entries({id:"bigint",flag:"bit",amount:"decimal",cash:"money",created:"datetime2",legacy:"datetime",offs:"datetimeoffset",day:"date",tm:"time",guid:"uniqueidentifier",name:"nvarchar",doc:"xml",bin:"varbinary",rv:"rowversion",variant:"sql_variant"}).map(([name,type])=>({name,type}))
 : ["id","flag","amount","big","created","updated","day","yr","status","tags","doc","name"].map(name=>({name}));
let peak = 0, peakHeap = 0, n = 0; const t0 = Date.now();
for await (const ch of r.read("t", cols).chunks) { n += ch.length; await new Promise(r => setTimeout(r, Number(process.argv[3] ?? 0))); const m = process.memoryUsage(); peak = Math.max(peak, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); }
console.log(eng, { n, ms: Date.now()-t0, rssMb: peak>>20, heapMb: peakHeap>>20 });
await r.close();
