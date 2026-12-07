import { session, S } from "./api.mjs";
const call = await session();
const [host, port] = process.argv[2].split(":");
const r = await call("PUT", `${S}/data-source-bindings/old-records`, {
  config: { host, port: Number(port), database: "research0120_583_src", user: "research0120_583_reader" },
  password: "r583-read",
});
console.log("rebind", r.status, JSON.stringify(r.json).slice(0, 200));
