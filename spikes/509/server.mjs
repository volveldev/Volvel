// A stand-in control plane for #509, from #508's: the landing routes of ADR 0016 under a model
// run's attempt, and decision 0012's write with the model's tests, queued after commit (202).
// Columns come from the code model's declared output. PROTOTYPE #509, never merged.
import { randomUUID } from "node:crypto";
import http from "node:http";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import pg from "pg";
import copyStreams from "pg-copy-streams";
import { built, columnsOf, DATA, DATA_ROLE, OWNER, q, SCHEMA, TABLE, TABLE_ID } from "./common.mjs";

const copyFrom = copyStreams.from;
const owner = new pg.Pool({ connectionString: OWNER, max: 2 }); // LANDING_POOL_SIZE
const models = new pg.Pool({ connectionString: DATA, max: 2 });
const { model } = built();
const columns = columnsOf(model.body.output);
const tests = model.body.tests ?? [];
const MOST = 1_000_000; // MODEL_ROWS_MOST
const target = `${SCHEMA}.${TABLE}`;

/** Model runs, by ID: their attempt, its session, and how the write ended. */
const runs = new Map();

function inflate(limit = 32 * 1024 * 1024) {
  const g = createGunzip();
  let n = 0;
  g.on("data", (d) => {
    n += d.length;
    if (n > limit) g.destroy(new Error("chunk inflates past 32 MB"));
  });
  return g;
}

async function open(run, attempt) {
  if (run.session && run.session.attempt === attempt) return run.session;
  if (run.session) await drop(run.session);
  const id = randomUUID();
  const s = { id, attempt, table: `vx_landing.${q(`s_${id.replaceAll("-", "")}`)}`, chunks: new Map(), rows: 0 };
  await owner.query(`create unlogged table ${s.table} (${columns.map((c) => `${c.name} ${c.sql}`).join(", ")})`);
  await owner.query(`alter table ${s.table} enable row level security`);
  await owner.query(
    `create policy rows_read on ${s.table} for select to ${DATA_ROLE} using ((select vx.claim()) ->> 'build' = '${TABLE_ID}')`,
  );
  await owner.query(`grant select on ${s.table} to ${DATA_ROLE}`);
  run.session = s;
  return s;
}

async function drop(s) {
  await owner.query(`drop table if exists ${s.table}`);
  await owner.query("delete from vx_landing.chunk where session = $1", [s.id]);
}

async function chunk(s, seq, req, rows) {
  const c = await owner.connect();
  try {
    await c.query("begin");
    const fresh = await c.query(
      "insert into vx_landing.chunk (session, seq, rows, bytes) values ($1, $2, $3, 0) on conflict do nothing",
      [s.id, seq, rows],
    );
    if (fresh.rowCount === 0) {
      await c.query("rollback");
      for await (const _ of req);
      return { taken: false };
    }
    const into = c.query(
      copyFrom(
        `copy ${s.table} (${columns.map((col) => col.name).join(", ")}) from stdin with (format csv, header match)`,
      ),
    );
    await pipeline(req, inflate(), into);
    if (s.rows + into.rowCount > MOST) throw new Error("past MODEL_ROWS_MOST");
    await c.query("commit");
    s.chunks.set(seq, into.rowCount);
    s.rows += into.rowCount;
    return { taken: true, rows: into.rowCount };
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Decision 0012's write, as `write()` does it, with `vx_m` reading the staging table. */
async function write(run, s) {
  const c = await models.connect();
  const started = Date.now();
  try {
    await c.query("begin");
    await c.query(
      `select set_config('app.claim', $1, true), set_config('statement_timeout', '300000', true),
       set_config('lock_timeout', '15000', true), set_config('TimeZone', 'UTC', true)`,
      [JSON.stringify({ principal: "", all: true, build: TABLE_ID })],
    );
    const locked = await c.query("select pg_try_advisory_xact_lock(hashtextextended($1, 0)) ok", [
      `vx_model:${TABLE_ID}`,
    ]);
    if (!locked.rows[0].ok) throw Object.assign(new Error("busy"), { status: "failed" });
    const gone = await c.query(`delete from ${target}`);
    const ins = await c.query(
      `insert into ${target} as vx_t (id, ${columns.map((col) => col.physical).join(", ")})
       select vx.uuid7(), ${columns.map((col) => `vx_m.${col.name}::${col.sql}`).join(", ")}
       from (select * from ${s.table} limit ${MOST + 1}) as vx_m`,
    );
    const results = [];
    for (const test of tests) {
      let failing;
      if (test.type === "not_null") {
        failing = (await c.query(`select count(*)::int n from ${target} where c_${test.column} is null`)).rows[0].n;
      } else if (test.type === "unique") {
        const cols = test.columns.map((one) => `c_${one}`).join(", ");
        failing = (
          await c.query(`select count(*)::int n from (select ${cols} from ${target} group by ${cols} having count(*) > 1) d`)
        ).rows[0].n;
      }
      results.push({ ...test, failing });
    }
    if (results.some((one) => one.failing > 0)) {
      await c.query("rollback");
      return { status: "tests_failed", tests: results, ms: Date.now() - started };
    }
    await c.query("insert into public.data_model_write (model_run_id, table_id) values ($1, $2)", [run.id, TABLE_ID]);
    await c.query("commit");
    return { status: "succeeded", deleted: gone.rowCount, inserted: ins.rowCount, tests: results, ms: Date.now() - started };
  } catch (e) {
    await c.query("rollback").catch(() => {});
    return { status: "failed", error: e.message, ms: Date.now() - started };
  } finally {
    c.release();
    await drop(s).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  try {
    const url = new URL(req.url, "http://x");
    const p = url.pathname.split("/").filter(Boolean); // worker runs <id> landing [<session> chunks <seq> | commit | abort]
    if (p[0] !== "worker" || p[1] !== "runs") return send(404, {});
    const id = p[2];
    if (!runs.has(id)) runs.set(id, { id, status: "running" });
    const run = runs.get(id);
    const attempt = Number(url.searchParams.get("attempt") ?? 1);
    if (req.method === "GET" && p.length === 3) return send(200, { ...run, session: undefined });
    if (req.method === "POST" && p[3] === "landing" && p.length === 4) {
      const s = await open(run, attempt);
      return send(200, { session: s.id, columns: columns.map(({ name, type }) => ({ name, type })), chunkRows: 10_000, chunkBytes: 4 * 1024 * 1024 });
    }
    const s = run.session;
    if (!s || s.id !== p[4] || s.attempt !== attempt) return send(409, { error: "This attempt is no longer in progress." });
    if (req.method === "PUT" && p[5] === "chunks") {
      try {
        return send(200, await chunk(s, Number(p[6]), req, Number(req.headers["x-rows"])));
      } catch (e) {
        run.status = "failed";
        run.error = { message: e.message, where: e.where, code: e.code };
        await drop(s).catch(() => {});
        return send(400, run.error);
      }
    }
    if (req.method === "POST" && p[5] === "commit") {
      const body = JSON.parse((await new Promise((r) => { let d = ""; req.on("data", (x) => (d += x)); req.on("end", () => r(d)); })) || "{}");
      const missing = [];
      for (let i = 1; i <= body.chunks; i++) if (!s.chunks.has(i)) missing.push(i);
      if (missing.length || body.rows !== s.rows) return send(409, { error: "chunks missing or rows differ", missing, staged: s.rows });
      run.status = "writing";
      run.landed = { chunks: s.chunks.size, rows: s.rows };
      // The write is queued: the worker's attempt is done now.
      setImmediate(async () => Object.assign(run, await write(run, s)));
      return send(202, { queued: true });
    }
    if (req.method === "POST" && p[5] === "abort") {
      await drop(s);
      run.status = "failed";
      return send(200, {});
    }
    send(404, {});
  } catch (e) {
    send(500, { error: e.message, code: e.code });
  }
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(`${JSON.stringify({ port: server.address().port, pid: process.pid })}\n`);
});
