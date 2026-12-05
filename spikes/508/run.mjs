// Runs one landing of 1,000,000 rows through server.mjs and prints what it measured.
// node run.mjs <staging|files|today> [chunkRows=10000] [concurrency=1] [tests=pass|fail|none] [kill=none|landing|commit]
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { gzipSync } from "node:zlib";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import pg from "pg";
import { BUCKET, COLUMNS, DATA, OWNER, csvLine, row, s3 } from "./common.mjs";

const [way, chunkArg = "10000", concArg = "1", tests = "pass", kill = "none"] = process.argv.slice(2);
const ROWS = Number(process.env.ROWS ?? 1_000_000);
const chunkRows = Number(chunkArg);
const concurrency = Number(concArg);

const ownerC = new pg.Client(OWNER);
await ownerC.connect();
await ownerC.query("vacuum ws_bench.t_orders");
await ownerC.query("checkpoint");

// The worker's side: rows to CSV, gzipped, in chunks. Not timed.
const g0 = Date.now();
const chunks = [];
let rawBytes = 0;
for (let at = 0, seq = 1; at < ROWS; at += chunkRows, seq++) {
  const n = Math.min(chunkRows, ROWS - at);
  if (way === "today") {
    const rs = [];
    for (let i = at; i < at + n; i++) rs.push(row(i));
    const body = Buffer.from(JSON.stringify(rs));
    rawBytes += body.length;
    chunks.push({ seq, n, body });
  } else {
    let s = "";
    for (let i = at; i < at + n; i++) {
      if (way === "json") {
        const r = row(i);
        s += `${JSON.stringify(Object.fromEntries(COLUMNS.map(([c], k) => [c, r[k]])))}\n`;
      } else s += csvLine(row(i));
    }
    rawBytes += Buffer.byteLength(s);
    chunks.push({ seq, n, body: gzipSync(s, { level: 6 }) });
  }
}
const sentBytes = chunks.reduce((a, c) => a + c.body.length, 0);
const genMs = Date.now() - g0;

const child = spawn(process.execPath, [new URL("./server.mjs", import.meta.url).pathname], {
  stdio: ["ignore", "pipe", "inherit"],
});
const first = await new Promise((resolve) =>
  createInterface({ input: child.stdout }).once("line", (l) => resolve(JSON.parse(l))),
);
const base = `http://127.0.0.1:${first.port}`;
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, body, headers });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
  return j;
};
const lsn = async () => (await ownerC.query("select pg_current_wal_lsn() l")).rows[0].l;
const walSince = async (from) =>
  Number((await ownerC.query("select pg_wal_lsn_diff(pg_current_wal_lsn(), $1) d", [from])).rows[0].d);
const temp = async () =>
  Number(
    (await ownerC.query("select temp_bytes from pg_stat_database where datname = current_database()"))
      .rows[0].temp_bytes,
  );

// A person reading the derived table all along.
const reader = new pg.Client(DATA);
await reader.connect();
const seen = new Map();
let readerWorst = 0;
let reading = true;
const readLoop = (async () => {
  while (reading) {
    const t = performance.now();
    const r = await reader.query("select count(*)::int n, count(*) filter (where c_customer like 'Old %')::int old from ws_bench.t_orders");
    readerWorst = Math.max(readerWorst, performance.now() - t);
    const k = `${r.rows[0].n}/${r.rows[0].old} old`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
    await new Promise((res) => setTimeout(res, 250));
  }
})();

const out = { way, rows: ROWS, chunkRows, chunks: chunks.length, concurrency, rawMb: rawBytes / 1e6, sentMb: sentBytes / 1e6, genMs };
const w0 = await lsn();
const tmp0 = await temp();
const t0 = performance.now();
let killed = false;
try {
  if (way === "today") {
    let i = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (i < chunks.length) {
          const c = chunks[i++];
          await call("POST", "/today", c.body, { "content-type": "application/json" });
        }
      }),
    );
    out.landMs = Math.round(performance.now() - t0);
    out.walLandMb = (await walSince(w0)) / 1e6;
    out.memory = await call("GET", "/memory");
  } else {
    const { id } = await call("POST", `/sessions?way=${way}`);
    out.session = id;
    let i = 0;
    const half = Math.floor(chunks.length / 2);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (i < chunks.length) {
          const c = chunks[i++];
          if (kill === "landing" && c.seq === half) {
            child.kill("SIGKILL");
            killed = true;
            throw new Error("killed during landing");
          }
          await call("PUT", `/sessions/${id}/chunks/${c.seq}`, c.body, {
            "content-type": "application/gzip",
            "x-rows": String(c.n),
          });
        }
      }),
    );
    // A chunk sent twice is taken once.
    out.resentTaken = (await call("PUT", `/sessions/${id}/chunks/1`, chunks[0].body, { "x-rows": String(chunks[0].n) })).taken;
    out.landMs = Math.round(performance.now() - t0);
    out.walLandMb = (await walSince(w0)) / 1e6;
    out.memoryLanding = await call("GET", "/memory");
    if (way !== "files") {
      const r = await ownerC.query(
        "select relname, pg_total_relation_size(c.oid) b from pg_class c join pg_namespace n on n.oid = relnamespace where nspname = 'vx_landing' and relname like 's\\_%'",
      );
      out.stagingMb = r.rows.reduce((a, x) => a + Number(x.b), 0) / 1e6;
    } else {
      const l = await s3().send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `landing/${id}/` }));
      out.objects = l.KeyCount;
      out.objectMb = (l.Contents ?? []).reduce((a, o) => a + o.Size, 0) / 1e6;
    }
    const w1 = await lsn();
    const t1 = performance.now();
    if (kill === "commit") {
      setTimeout(() => {
        child.kill("SIGKILL");
        killed = true;
      }, 1500);
    }
    out.commit = await call("POST", `/sessions/${id}/commit?tests=${tests}`);
    out.commitMs = Math.round(performance.now() - t1);
    out.totalMs = Math.round(performance.now() - t0);
    out.walCommitMb = (await walSince(w1)) / 1e6;
    out.memoryCommit = await call("GET", "/memory");
  }
} catch (e) {
  out.error = e.message;
}
out.tempFileMb = ((await temp()) - tmp0) / 1e6;
reading = false;
await readLoop;
out.readerSaw = Object.fromEntries(seen);
out.readerWorstMs = Math.round(readerWorst);
if (killed || kill !== "none") {
  await new Promise((r) => setTimeout(r, 1000));
  const left = await ownerC.query(`select
    (select count(*) from pg_class c join pg_namespace n on n.oid = relnamespace where nspname = 'vx_landing' and relname like 's\\_%')::int staging_tables,
    (select count(*) from vx_landing.chunk)::int ledger_rows,
    (select count(*) from ws_bench.t_orders)::int target_rows,
    (select count(*) from ws_bench.t_orders where c_customer like 'Old %')::int target_old,
    (select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid())::int backends`);
  out.leftBehind = left.rows[0];
  if (out.session && way === "files") {
    const l = await s3().send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `landing/${out.session}/` }));
    out.leftBehind.objects = l.KeyCount;
  }
}
const size = await ownerC.query("select pg_total_relation_size('ws_bench.t_orders') b, n_dead_tup d from pg_stat_user_tables where relid = 'ws_bench.t_orders'::regclass");
out.targetMb = Number(size.rows[0].b) / 1e6;
out.targetDead = Number(size.rows[0].d);
console.log(JSON.stringify(out, null, 1));
child.kill("SIGTERM");
await reader.end();
await ownerC.end();
