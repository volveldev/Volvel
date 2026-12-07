// node measure.mjs <label> [n]  — direct reads vs reads through a worker (the preview task).
import { session, S, pg, stats } from "./api.mjs";
const label = process.argv[2] ?? "run";
const N = Number(process.argv[3] ?? 20);
const call = await session();
const db = new pg.Client("postgres://platform:platform@localhost:54329/research0120_583");
await db.connect();
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wait for a description of visits here.
for (let i = 0; i < 60; i++) {
  const r = await call("GET", `${S}/data-source-reads/old-records`);
  if (r.json.items?.some((t) => t.name === "visits")) break;
  await sleep(500);
}

const direct = [], directSorted = [];
if (!process.env.SKIP_DIRECT) {
  for (let i = 0; i < N; i++) {
    let t = now();
    let r = await call("GET", `${S}/source-rows/visits/old-records?limit=50`);
    if (r.status !== 200) throw new Error(JSON.stringify(r.json));
    direct.push(now() - t);
    t = now();
    r = await call("GET", `${S}/source-rows/visits/old-records?limit=50&sort=-visited_at&filter=${encodeURIComponent(JSON.stringify({ column: "clinic", op: "eq", value: "clinic-7" }))}`);
    if (r.status !== 200) throw new Error(JSON.stringify(r.json));
    directSorted.push(now() - t);
  }
}
const worker = [], queueWait = [], onWorker = [], afterDone = [];
for (let i = 0; i < N; i++) {
  const t = now();
  const q = await call("POST", `${S}/extract-previews`, { extract: { source: "old-records", table: "visits" }, rows: 50 });
  if (q.status !== 202) throw new Error(JSON.stringify(q.json));
  let r;
  for (;;) {
    r = await call("GET", `${S}/extract-previews/${q.json.taskId}`);
    if (r.json.status !== "queued" && r.json.status !== "running") break;
    await sleep(Number(process.env.POLL_MS ?? 25));
  }
  const total = now() - t;
  if (r.json.status !== "succeeded" || r.json.rows?.length !== 50) throw new Error(JSON.stringify(r.json).slice(0, 400));
  worker.push(total);
  const row = (await db.query("select extract(epoch from started_at - created_at)*1000 as wait, extract(epoch from finished_at - started_at)*1000 as run from task where id = $1", [q.json.taskId])).rows[0];
  queueWait.push(Number(row.wait));
  onWorker.push(Number(row.run));
  if (process.env.GAP_MS) await sleep(Number(process.env.GAP_MS));
}
const fmt = (o) => Object.entries(o).map(([k, v]) => `${k}=${typeof v === "number" ? Math.round(v) : v}`).join(" ");
console.log(`[${label}]`);
if (direct.length) console.log("  direct, 50 rows by key        ", fmt(stats(direct)));
if (directSorted.length) console.log("  direct, filtered, by time desc", fmt(stats(directSorted)));
console.log("  worker, first row (end to end)", fmt(stats(worker)));
console.log("    of which waiting for a claim", fmt(stats(queueWait)));
console.log("    of which on the worker       ", fmt(stats(onWorker)));
await db.end();
