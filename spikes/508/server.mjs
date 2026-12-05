// A stand-in control plane for #508: receives chunks of one landing session and writes them into
// the derived table in one transaction, two ways. Prints memory and phase figures as JSON lines.
import { randomUUID } from "node:crypto";
import http from "node:http";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import pg from "pg";
import copyStreams from "pg-copy-streams";
import { BUCKET, COLUMNS, DATA, OWNER, TABLE_ID, q, s3 } from "./common.mjs";

const copyFrom = copyStreams.from;
const owner = new pg.Pool({ connectionString: OWNER, max: 4 });
const models = new pg.Pool({ connectionString: DATA, max: 2 });
const store = s3();
const sessions = new Map();
const MAX_INFLATED = 64 * 1024 * 1024;

let peakRss = 0;
let peakHeap = 0;
setInterval(() => {
  const m = process.memoryUsage();
  peakRss = Math.max(peakRss, m.rss);
  peakHeap = Math.max(peakHeap, m.heapUsed + m.external + m.arrayBuffers);
}, 20).unref();

const typed = COLUMNS.map(([n, t]) => `c_${n} ${t}`).join(", ");
const names = COLUMNS.map(([n]) => `c_${n}`);

/** WAL this connection has written, from Postgres 18's per-backend figures. */
async function walOf(c) {
  await c.query("select pg_stat_force_next_flush()");
  await c.query("select 1");
  const r = await c.query(
    "select wal_bytes::bigint b, wal_fpi::bigint f from pg_stat_get_backend_wal(pg_backend_pid())",
  );
  return { b: Number(r.rows[0].b), f: Number(r.rows[0].f) };
}

const readBody = async (req) => {
  const parts = [];
  for await (const p of req) parts.push(p);
  return Buffer.concat(parts);
};

/** Gunzip with a cap on what it inflates to. */
function inflate(limit = MAX_INFLATED) {
  const g = createGunzip();
  let n = 0;
  g.on("data", (d) => {
    n += d.length;
    if (n > limit) g.destroy(new Error("chunk inflates past the cap"));
  });
  return g;
}

async function open(way) {
  const id = randomUUID();
  const s = { id, way, chunks: new Map(), rows: 0, bytes: 0, opened: Date.now() };
  if (way === "staging" || way === "json") {
    s.table = `vx_landing.${q(`s_${id.replaceAll("-", "")}`)}`;
    await owner.query(`create unlogged table ${s.table} (${way === "json" ? "j jsonb" : typed})`);
    // Only the run's claim may read it: the data role gets select, under a rule naming the build.
    await owner.query(`alter table ${s.table} enable row level security`);
    await owner.query(
      `create policy rows_read on ${s.table} for select to r508_data using ((select vx.claim()) ->> 'build' = '${TABLE_ID}')`,
    );
    await owner.query(`grant select on ${s.table} to r508_data`);
  }
  sessions.set(id, s);
  return s;
}

async function chunk(s, seq, req, rows) {
  if (s.chunks.has(seq)) return { taken: false };
  if (s.way === "staging" || s.way === "json") {
    const c = await owner.connect();
    const w0 = await walOf(c);
    try {
      await c.query("begin");
      const fresh = await c.query(
        "insert into vx_landing.chunk (session, seq, rows, bytes) values ($1, $2, $3, 0) on conflict do nothing",
        [s.id, seq, rows],
      );
      if (fresh.rowCount === 0) {
        await c.query("rollback");
        await readBody(req);
        return { taken: false };
      }
      const into = c.query(
        copyFrom(
          s.way === "json" ? `copy ${s.table} (j) from stdin with (format csv, quote e'\x01', delimiter e'\x02')` : `copy ${s.table} (${names.join(", ")}) from stdin with (format csv)`,
        ),
      );
      await pipeline(req, inflate(), into);
      await c.query("commit");
      const w1 = await walOf(c);
      s.walLand = (s.walLand ?? 0) + (w1.b - w0.b);
      s.chunks.set(seq, rows);
      s.rows += into.rowCount ?? rows;
      return { taken: true };
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  // files: one object per chunk, kept gzipped as sent.
  const body = await readBody(req);
  await store.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: `landing/${s.id}/${String(seq).padStart(6, "0")}.csv.gz`,
      Body: body,
      ContentType: "application/gzip",
    }),
  );
  s.chunks.set(seq, rows);
  s.rows += rows;
  s.bytes += body.length;
  return { taken: true };
}

async function commit(s, tests) {
  const c = await models.connect();
  const w0 = await walOf(c);
  const phases = {};
  let t = Date.now();
  try {
    await c.query("begin");
    await c.query(
      `select set_config('app.claim', $1, true), set_config('statement_timeout', '300000', true),
       set_config('lock_timeout', '15000', true), set_config('TimeZone', 'UTC', true)`,
      [JSON.stringify({ principal: "", all: true, build: TABLE_ID })],
    );
    const locked = await c.query(
      "select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as ok",
      [`vx_model:${TABLE_ID}`],
    );
    if (!locked.rows[0].ok) throw new Error("busy");
    let source = s.way === "json" ? `(select ${names.map((n) => (n === "c_meta" ? "j->'meta' as c_meta" : `j->>'${n.slice(2)}' as ${n}`)).join(", ")} from ${s.table})` : s.table;
    if (s.way === "files") {
      await c.query(`create temporary table vx_landed (${typed}) on commit drop`);
      const seqs = [...s.chunks.keys()].sort((a, b) => a - b);
      for (const seq of seqs) {
        const got = await store.send(
          new GetObjectCommand({
            Bucket: BUCKET,
            Key: `landing/${s.id}/${String(seq).padStart(6, "0")}.csv.gz`,
          }),
        );
        const into = c.query(copyFrom(`copy vx_landed (${names.join(", ")}) from stdin with (format csv)`));
        await pipeline(got.Body, inflate(), into);
      }
      source = "vx_landed";
      phases.copyMs = Date.now() - t;
      t = Date.now();
      await c.query("analyze vx_landed");
    }
    const gone = await c.query("delete from ws_bench.t_orders");
    phases.deleteMs = Date.now() - t;
    t = Date.now();
    const ins = await c.query(
      `insert into ws_bench.t_orders as vx_t (id, ${names.join(", ")})
       select vx.uuid7(), ${names.map((n, i) => `vx_m.${n}::${COLUMNS[i][1]}`).join(", ")}
       from (select * from ${source} limit 1000001) as vx_m`,
    );
    phases.insertMs = Date.now() - t;
    t = Date.now();
    if (ins.rowCount > 1_000_000) throw new Error("too many rows");
    if (tests) {
      const nn = await c.query(
        "select count(*) n from ws_bench.t_orders vx_t where vx_t.c_order_no is null",
      );
      const un = await c.query(
        "select count(*) n from (select c_order_no from ws_bench.t_orders group by 1 having count(*) > 1) d",
      );
      phases.tests = { not_null: Number(nn.rows[0].n), unique: Number(un.rows[0].n) };
      phases.testsMs = Date.now() - t;
      t = Date.now();
      if (tests === "fail") throw new Error("a test failed (forced)");
    }
    await c.query("insert into public.data_model_write (model_run_id, table_id) values ($1, $2)", [
      s.id,
      TABLE_ID,
    ]);
    await c.query("commit");
    phases.commitMs = Date.now() - t;
    const w1 = await walOf(c);
    phases.walWriteMb = (w1.b - w0.b) / 1e6;
    phases.fpiWrite = w1.f - w0.f;
    phases.walLandMb = (s.walLand ?? 0) / 1e6;
    t = Date.now();
    if (s.way !== "files") await owner.query(`drop table ${s.table}`);
    phases.dropMs = Date.now() - t;
    return { deleted: gone.rowCount, inserted: ins.rowCount, phases };
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Today's path: 1,000 rows a call, one transaction each.
async function today(rows) {
  const c = await models.connect();
  const w0 = await walOf(c);
  try {
    await c.query("begin");
    const values = [];
    const params = [];
    for (const r of rows) {
      const at = params.length;
      params.push(...r.map((v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v)));
      values.push(`(vx.uuid7(), ${r.map((_, i) => `$${at + i + 1}::${COLUMNS[i][1]}`).join(", ")})`);
    }
    await c.query(
      `insert into ws_bench.t_today (id, ${names.join(", ")}) values ${values.join(", ")}`,
      params,
    );
    await c.query("commit");
    todayWal += (await walOf(c)).b - w0.b;
  } finally {
    c.release();
  }
}
let todayWal = 0;

const server = http.createServer(async (req, res) => {
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  try {
    const url = new URL(req.url, "http://x");
    const parts = url.pathname.split("/").filter(Boolean);
    if (req.method === "POST" && parts[0] === "sessions" && parts.length === 1) {
      const s = await open(url.searchParams.get("way"));
      return send(200, { id: s.id });
    }
    if (req.method === "PUT" && parts[0] === "sessions" && parts[2] === "chunks") {
      const s = sessions.get(parts[1]);
      return send(200, await chunk(s, Number(parts[3]), req, Number(req.headers["x-rows"])));
    }
    if (req.method === "POST" && parts[0] === "sessions" && parts[2] === "commit") {
      const s = sessions.get(parts[1]);
      return send(200, await commit(s, url.searchParams.get("tests")));
    }
    if (req.method === "POST" && parts[0] === "today") {
      await today(JSON.parse(await readBody(req)));
      return send(200, {});
    }
    if (req.method === "GET" && parts[0] === "memory") {
      const m = process.memoryUsage();
      const out = { todayWalMb: todayWal / 1e6, rssMb: m.rss / 1e6, peakRssMb: peakRss / 1e6, peakHeapMb: peakHeap / 1e6 };
      peakRss = m.rss;
      peakHeap = m.heapUsed + m.external + m.arrayBuffers;
      return send(200, out);
    }
    send(404, {});
  } catch (e) {
    send(500, { error: e.message, code: e.code });
  }
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(`${JSON.stringify({ port: server.address().port, pid: process.pid })}\n`);
});
