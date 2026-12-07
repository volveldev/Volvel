import { session, S, pg, stats } from "./api.mjs";
const call = await session();
const db = new pg.Client("postgres://platform:platform@localhost:54329/research0120_583");
await db.connect();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = [];
for (let i = 0; i < Number(process.argv[2] ?? 3); i++) {
  for (;;) {
    const alive = await db.query("select count(*)::int n from worker_credential where managed and revoked_at is null");
    if (alive.rows[0].n === 0) break;
    await sleep(2000);
  }
  const t = performance.now();
  const q = await call("POST", `${S}/extract-previews`, { extract: { source: "old-records", table: "visits" }, rows: 50 });
  let r;
  for (;;) {
    r = await call("GET", `${S}/extract-previews/${q.json.taskId}`);
    if (r.json.status !== "queued" && r.json.status !== "running") break;
    await sleep(25);
  }
  const row = (await db.query("select extract(epoch from started_at - created_at)*1000 as wait, extract(epoch from finished_at - started_at)*1000 as run from task where id = $1", [q.json.taskId])).rows[0];
  out.push(performance.now() - t);
  console.log("cold", r.json.status, Math.round(performance.now() - t), "wait", Math.round(row.wait), "run", Math.round(row.run));
}
console.log(stats(out));
await db.end();
