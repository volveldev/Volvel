import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestApp, type TestApp } from "@volvel/control-plane/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Io, run } from "./cli.js";

/**
 * `volvel sources bind | test | unbind` (#612) against a real instance's routes: what the CLI sends
 * is what the route takes, and what it prints holds no secret.
 */

const PASSWORD = "a-good-long-password";
const SECRET = "the-sources-own-Pa55word";

let t: TestApp;
let home: string;
let token: string;

async function cli(args: string[], extra: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run([...args, "--tenant", "harbour", "--workspace", "main"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { XDG_CONFIG_HOME: home, SOURCE_PASSWORD: SECRET },
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => {
  t = await startTestApp();
  const url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  home = await mkdtemp(join(tmpdir(), "cli-sources-"));
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const id = (await t.admin.post("/tenants", { slug: "harbour", name: "Harbour" })).body.id;
  const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${id}/members`, {
    email: "ana@harbour.example",
    name: "Ana",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${id}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  const ana = await t.signIn("ana@harbour.example", PASSWORD);
  await ana.post(`/tenants/${id}/workspaces`, {
    slug: "main",
    name: "Main",
    type: "dev",
  });
  token = (await ana.post("/api-keys", { name: "cli" })).body.token;
  expect((await run(["login", "--url", url, "--token", token], quiet())).toString()).toBe("0");
});
afterAll(async () => {
  await t.stop();
  await rm(home, { recursive: true });
});

function quiet(): Io {
  return { out: () => {}, err: () => {}, env: { XDG_CONFIG_HOME: home } };
}

/** The binding as the instance keeps it. */
async function stored() {
  return t.db
    .selectFrom("data_source_binding")
    .select(["config", "connector", "reach", "pool", "credential"])
    .where("path", "=", "ledger")
    .executeTakeFirst();
}

test("binds, changes, tests and unbinds a source through the console's routes", async () => {
  // A port nothing listens on: the Test is made and fails, as a source not reached does.
  const bound = await cli([
    "sources",
    "bind",
    "ledger",
    "--connector",
    "mysql",
    "--host",
    "127.0.0.1",
    "--port",
    "9",
    "--database",
    "ledger",
    "--user",
    "reader",
    "--password-env",
    "SOURCE_PASSWORD",
    "--json",
  ]);
  expect(bound.err).toBe("");
  expect(bound.code).toBe(0);
  expect(bound.out).not.toContain(SECRET);
  expect(JSON.parse(bound.out)).toMatchObject({
    path: "ledger",
    bound: true,
    connector: "mysql",
    hasPassword: true,
    reach: "instance",
    config: { host: "127.0.0.1", port: 9, database: "ledger", user: "reader" },
  });
  const kept = await stored();
  expect(kept?.connector).toBe("mysql");
  expect(kept?.credential).not.toBeNull();
  expect(JSON.stringify(kept)).not.toContain(SECRET);

  // Only what is given changes; the stored password stays.
  const changed = await cli(["sources", "bind", "ledger", "--database", "books"]);
  expect(changed.code).toBe(0);
  expect(changed.out.split("\n")[0]).toBe("ledger was changed.");
  expect((await stored())?.config).toMatchObject({ host: "127.0.0.1", port: 9, database: "books" });
  expect((await stored())?.credential).not.toBeNull();
  // Weaker encryption would send it where the certificate is not checked: it is asked for again.
  const weaker = await cli(["sources", "bind", "ledger", "--tls", "encrypt"]);
  expect(weaker.code).toBe(1);
  expect(weaker.err).toContain("so the stored password will not be sent there");
  const again = await cli([
    "sources",
    "bind",
    "ledger",
    "--tls",
    "encrypt",
    "--password-env",
    "SOURCE_PASSWORD",
  ]);
  expect(again.code).toBe(0);
  expect((await stored())?.config).toMatchObject({ tls: "encrypt" });

  const tested = await cli(["sources", "test", "ledger", "--json"]);
  expect(tested.code).toBe(1);
  expect(JSON.parse(tested.out)).toMatchObject({ ok: false });

  // Reached only by workers of a pool none of which is online: answered at once, exit 5.
  const workers = await cli(["sources", "bind", "ledger", "--reach", "workers", "--pool", "docks"]);
  expect(workers.code).toBe(0);
  expect((await stored())?.reach).toBe("workers");
  const noWorker = await cli(["sources", "test", "ledger"]);
  expect(noWorker.code).toBe(5);
  expect(noWorker.err).toContain('"docks" pool');

  const refused = await cli(["sources", "unbind", "ledger"]);
  expect(refused.code).toBe(2);
  expect(await stored()).toBeDefined();
  const removed = await cli(["sources", "unbind", "ledger", "--yes"]);
  expect(removed.code).toBe(0);
  expect(removed.out).toBe("ledger was removed from here. Nothing in that database changed.");
  expect(await stored()).toBeUndefined();
  const audit = await t.db
    .selectFrom("audit_entry")
    .select("action")
    .where("target_id", "=", "ledger")
    .execute();
  expect(audit.map((entry) => entry.action)).toContain("data_source.unbound");
});
