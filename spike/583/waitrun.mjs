import { pg } from "./api.mjs";
const c = new pg.Client("postgres://platform:platform@localhost:54329/research0120_583"); await c.connect();
for (;;) {
  const r = await c.query("select status from task where kind='extract' order by created_at desc limit 1");
  if (r.rows[0]?.status === "running") break;
  await new Promise((res) => setTimeout(res, 100));
}
console.log("extract running"); await c.end();
