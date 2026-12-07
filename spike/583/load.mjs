// node load.mjs <people> <seconds> <paceMs>: people browsing, each a read every paceMs (jittered).
import { readFileSync } from "node:fs";
import { session, S, pg, stats } from "./api.mjs";
const [people, seconds, pace] = process.argv.slice(2).map(Number);
const pid = Number(readFileSync("/home/gplascencia/.local/share/volvel-walk/r583/instance.pid", "utf8"));
const rss = () => Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024;
const db = new pg.Client("postgres://platform:platform@localhost:54329/research0120_583");
await db.connect();
const size = async () => (await db.query("select count(*)::int n, pg_total_relation_size('task')::bigint b from task")).rows[0];
const before = await size();
const rssBefore = rss();
let rssPeak = rssBefore;
const sampler = setInterval(() => { rssPeak = Math.max(rssPeak, rss()); }, 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shared = await session();
const lat = [];
let failed = 0;
const end = Date.now() + seconds * 1000;
await Promise.all(Array.from({ length: people }, async (_, i) => {
  const call = shared;
  await sleep(Math.random() * pace);
  while (Date.now() < end) {
    const t = performance.now();
    const q = await call("POST", `${S}/extract-previews`, { extract: { source: "old-records", table: "visits" }, rows: 50 });
    let r;
    for (;;) {
      r = await call("GET", `${S}/extract-previews/${q.json.taskId}`);
      if (r.json.status !== "queued" && r.json.status !== "running") break;
      await sleep(50);
    }
    if (r.json.status === "succeeded") lat.push(performance.now() - t); else { failed++; if (failed < 4) console.log("fail", q.status, JSON.stringify(q.json).slice(0,200), JSON.stringify(r.json).slice(0, 200)); }
    await sleep(pace * (0.5 + Math.random()));
  }
}));
clearInterval(sampler);
const after = await size();
const per = (after.b - before.b) / Math.max(1, after.n - before.n);
console.log(`[${people} people, ${seconds}s, a read every ~${pace} ms each]`);
console.log("  reads", lat.length, "failed", failed, "latency", JSON.stringify(stats(lat), (k, v) => typeof v === "number" ? Math.round(v) : v));
console.log("  tasks", after.n - before.n, "task table grew", Math.round((after.b - before.b) / 1024), "KB,", Math.round(per), "bytes a task");
console.log("  control plane RSS MB before", Math.round(rssBefore), "peak", Math.round(rssPeak), "after", Math.round(rss()));
await db.end();
