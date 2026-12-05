import pg from "pg";
const c = new pg.Client(process.argv[2]);
await c.connect();
for (const s of process.argv.slice(3)) {
  const r = await c.query(s);
  console.log(JSON.stringify(r.rows ?? r));
}
await c.end();
