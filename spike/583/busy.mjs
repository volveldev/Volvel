import { session, S, pg } from "./api.mjs";
const call = await session();
const r = await call("POST", `${S}/models/run`, { model: "vetbase/visits", full: true });
console.log("run", r.status, JSON.stringify(r.json).slice(0, 300));
