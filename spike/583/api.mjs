// Signed-in API calls to the research instance, as Maya.
import { createRequire } from "node:module";
const require = createRequire("/home/gplascencia/repos/wt-583/e2e/");
export const demo = require("/home/gplascencia/repos/wt-583/examples/fernhill/.platform/demo.json");
export const U = demo.url;
export const S = `/tenants/${demo.tenant.id}/workspaces/${demo.workspaces.sandbox}`;
export const T = `/tenants/${demo.tenant.id}`;
export async function session(email = "maya.brooks@fernhill.example") {
  const r = await fetch(`${U}/api/v1/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: U },
    body: JSON.stringify({ email, password: demo.password }),
  });
  const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return async (method, path, body) => {
    const res = await fetch(`${U}/api/v1${path}`, {
      method,
      headers: { cookie, origin: U, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
}
export const pg = require("/home/gplascencia/repos/wt-583/node_modules/.pnpm/node_modules/pg");
export const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, min: s[0], p50: q(0.5), p95: q(0.95), max: s.at(-1) };
};
