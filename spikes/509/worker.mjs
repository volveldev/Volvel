// A stand-in worker for #509: holds one attempt of one code model run, starts the runner process,
// answers its calls, sends its chunks to the stand-in control plane (at most four at a time, sent
// again on a 429 or 5xx), commits, then waits for the queued write to end and prints the record.
// node worker.mjs [feed/mode=good|duplicate] [check=on|off] [crash=none|halfway]
// PROTOTYPE #509, never merged.
import { fork, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import { built, columnsOf, OWNER, SCHEMA, TABLE } from "./common.mjs";

const [feedMode = "good", check = "on", crash = "none"] = process.argv.slice(2);
const { bundle, model } = built();
const columns = columnsOf(model.body.output).map(({ name, type }) => ({ name, type }));

const server = spawn(process.execPath, [new URL("./server.mjs", import.meta.url).pathname], {
  stdio: ["ignore", "pipe", "inherit"],
});
const { port } = await new Promise((resolve) =>
  createInterface({ input: server.stdout }).once("line", (l) => resolve(JSON.parse(l))),
);
const base = `http://127.0.0.1:${port}/worker/runs/${crypto.randomUUID()}`;

// The worker keeps the bundle in a file of its own, as it does for scripts.
const dir = mkdtempSync(join(tmpdir(), "vx509-"));
const bundleFile = join(dir, "bundle.mjs");
writeFileSync(bundleFile, bundle.code);

const reader = new pg.Client(OWNER);
await reader.connect();
const before = (await reader.query(`select count(*)::int n, min(c_customer) c from ${SCHEMA}.${TABLE}`)).rows[0];

function runner(start) {
  const child = fork(new URL("./runner.mjs", import.meta.url).pathname, [], { serialization: "advanced", execArgv: ["--max-old-space-size=512"] });
  child.send({ t: "start", bundleFile, entry: model.body.entry, columns, ...start });
  return child;
}

// 1. Describe: the output's schema read from the code by a runner, compared with the build's.
{
  const child = runner({ describe: true });
  const done = await new Promise((resolve) => child.on("message", (m) => m.t === "done" || m.t === "failed" ? resolve(m) : undefined));
  child.kill();
  // The build's has `x-order` (the SDK's orderedJsonSchema); plain zod's has not.
  const strip = (s) => JSON.stringify(s, (k, v) => (k === "x-order" || k === "$schema" ? undefined : v));
  console.log(JSON.stringify({ describe: { ms: Math.round(done.ms), sameAsBuild: strip(done.described) === strip(model.body.output) } }));
}

async function attempt(n, crashAt) {
  const session = await (await fetch(`${base}/landing?attempt=${n}`, { method: "POST" })).json();
  const put = async (seq, rows, body) => {
    for (let tries = 1; ; tries++) {
      const r = await fetch(`${base}/landing/${session.session}/chunks/${seq}?attempt=${n}`, {
        method: "PUT",
        body,
        headers: { "content-type": "text/csv", "content-encoding": "gzip", "x-rows": String(rows) },
      });
      if (r.ok) return r.json();
      if ((r.status === 429 || r.status >= 500) && tries < 5) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      const said = await r.json();
      throw new Error(`Chunk ${seq}: ${said.message ?? said.error}${said.where ? ` (${said.where})` : ""}`);
    }
  };
  const child = runner({ check: check === "on", chunkRows: 10_000, chunkBytes: 4 * 1024 * 1024 });
  const t0 = Date.now();
  let peakRss = 0;
  const outcome = await new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ t: "lost", code, signal }));
    child.on("message", async (m) => {
      if (m.t === "call") {
        // Only the run's own calls: here, the variable it declared.
        const result = m.path === "variables/feed/mode" ? feedMode : undefined;
        child.send({ t: "reply", id: m.id, ...(result === undefined ? { error: "not declared" } : { result }) });
      } else if (m.t === "chunk") {
        const body = Buffer.from(m.body);
        if (crashAt && m.seq === crashAt) {
          child.kill("SIGKILL");
          return;
        }
        try {
          await put(m.seq, m.rows, body);
          if (child.connected) child.send({ t: "taken" });
        } catch (e) {
          if (child.connected) child.send({ t: "taken", error: e.message });
        }
      } else if (m.t === "done" || m.t === "failed") {
        if (m.figures) peakRss = m.figures.rssMb;
        resolve(m);
      }
    });
  });
  child.kill();
  const landedMs = Date.now() - t0;
  if (outcome.t !== "done") {
    if (outcome.t === "failed") await fetch(`${base}/landing/${session.session}/abort?attempt=${n}`, { method: "POST", body: "{}" });
    return { attempt: n, session: session.session, ended: outcome.t, error: outcome.error?.message, landedMs };
  }
  const commit = await fetch(`${base}/landing/${session.session}/commit?attempt=${n}`, {
    method: "POST",
    body: JSON.stringify({ chunks: outcome.chunks, rows: outcome.rows }),
  });
  return { attempt: n, session: session.session, ended: "committed", commit: commit.status, rows: outcome.rows, chunks: outcome.chunks, landedMs, figures: outcome.figures, peakRss };
}

// 2. The run: one attempt, or a first that dies halfway and a retry with a new session.
const attempts = [];
if (crash === "halfway") attempts.push(await attempt(1, 6));
attempts.push(await attempt(attempts.length + 1));
for (const a of attempts) console.log(JSON.stringify(a));

// 3. The queued write: wait for the model run's record.
let record;
for (;;) {
  record = await (await fetch(base)).json();
  if (!["running", "writing"].includes(record.status)) break;
  await new Promise((resolve) => setTimeout(resolve, 200));
}
const after = (await reader.query(`select count(*)::int n, min(c_customer) c from ${SCHEMA}.${TABLE}`)).rows[0];
const staged = (await reader.query("select count(*)::int n from pg_tables where schemaname = 'vx_landing' and tablename like 's\\_%'")).rows[0].n;
console.log(JSON.stringify({ record, before, after, stagingTablesLeft: staged }));
await reader.end();
server.kill();
