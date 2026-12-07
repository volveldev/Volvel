import { session, S } from "./api.mjs";
const call = await session();
const bind = await call("PUT", `${S}/data-source-bindings/old-records`, {
  config: { host: "localhost", port: 54329, database: "research0120_583_src", user: "research0120_583_reader" },
  password: "r583-read",
});
console.log("bind", bind.status, JSON.stringify(bind.json).slice(0, 200));
const tables = await call("GET", `${S}/data-source-tables/old-records`);
console.log("tables", tables.status, JSON.stringify(tables.json).slice(0, 300));
const read = await call("POST", `${S}/data-source-reads/old-records`);
console.log("read", read.status, JSON.stringify(read.json));
for (let i = 0; i < 120; i++) {
  const r = await call("GET", `${S}/data-source-reads/old-records`);
  if (r.json.items?.length) { console.log("described", r.json.items.map((t) => t.name)); break; }
  if (r.json.reading?.status === "failed") { console.log("failed", r.json.reading); break; }
  await new Promise((res) => setTimeout(res, 500));
}
