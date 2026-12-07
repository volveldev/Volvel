import { connect, dialects, findRows, aggregateRows } from "./dialect.mjs";
const env = process.env;
const pairs = [["mysql", "t", "my_landed", "updated"], ["mssql", "t", "ms_landed", "created"]];
for (const [kind, table, landed, timeCol] of pairs) {
  const src = connect(kind, env), pgdb = connect("postgres", env);
  const fq = { select: ["id", "name", "amount"], gt: { column: "amount", value: "1000000" }, contains: { column: "name", value: "ñ 12" }, sort: { column: "created", desc: true }, limit: 5, offset: 10 };
  const a = await findRows(src, dialects[kind], table, fq);
  const b = await findRows(pgdb, dialects.postgres, landed, fq);
  const norm = (rows) => JSON.stringify(rows.map((r) => [String(r.id), r.name, String(r.amount).replace(/0+$/, "").replace(/\.$/, "")]));
  console.log(kind, "findRows equal:", norm(a) === norm(b), norm(a).slice(0, 160)); if (norm(a) !== norm(b)) console.log("  pg:", norm(b).slice(0,160));
  const aq = { bucket: "day", column: timeCol, sum: "amount", limit: 5 };
  const x = await aggregateRows(src, dialects[kind], table, aq);
  const y = await aggregateRows(pgdb, dialects.postgres, landed, aq);
  const n2 = (rows) => JSON.stringify(rows.map((r) => [r.g0, String(r.a0), String(r.a1).replace(/0+$/, "").replace(/\.$/, "")]));
  console.log(kind, "aggregateRows by day equal:", n2(x) === n2(y), n2(x).slice(0, 200));
  if (n2(x) !== n2(y)) console.log("  pg:", n2(y).slice(0, 200));
  // A search with no accent: utf8mb4_0900_ai_ci would find ñ by n.
  if (kind === "mysql") {
    const { sql } = await import("kysely");
    const ai = await sql`select count(*) c from t where name like ${"%nam_ n 1%"}`.execute(src);
    const as = await sql`select count(*) c from t where name like ${"%nam_ n 1%"} collate utf8mb4_0900_as_ci`.execute(src);
    const pgc = await sql`select count(*) c from my_landed where name ilike ${"%nam_ n 1%"}`.execute(pgdb);
    console.log("  'nam_ n 1' (no ñ) found: column collation ai_ci", ai.rows[0].c, "as_ci", as.rows[0].c, "postgres ilike", pgc.rows[0].c);
  }
  await src.destroy(); await pgdb.destroy();
}
