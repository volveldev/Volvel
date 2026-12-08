import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type Io, run } from "./cli.js";

/**
 * `volvel sources bind | test | unbind` (#612): the console's binding routes from a terminal. The
 * secret is never an argument, never printed, and never in `--json`.
 */

const realFetch = globalThis.fetch;
const SECRET = "s3cret-Pa55";
const BASE = "/tenants/t1/workspaces/w1";

interface Row {
  path: string;
  bound: boolean;
  connector: string | null;
  declaredConnector: string | null;
  config: Record<string, unknown> | null;
  hasPassword: boolean;
  reach: string | null;
  pool: string | null;
  readBy: { pool: string | null; by: string };
  workers: { online: boolean; lastSeenAt: string | null } | null;
  setUpAgain: string | null;
}

let calls: { method: string; path: string; body: unknown }[];
let rows: Row[];
let check: { status: number; body: unknown };

const unbound = (path: string, declared: string): Row => ({
  path,
  bound: false,
  connector: null,
  declaredConnector: declared,
  config: null,
  hasPassword: false,
  reach: null,
  pool: null,
  readBy: { pool: null, by: "default" },
  workers: null,
  setUpAgain: null,
});

beforeEach(() => {
  calls = [];
  rows = [
    unbound("library", "postgres"),
    unbound("shop", "mysql"),
    {
      ...unbound("ledger", "sqlserver"),
      bound: true,
      connector: "sqlserver",
      config: {
        host: "sql.example.com",
        port: 1433,
        database: "ledger",
        signIn: { kind: "sql-login", user: "reader" },
        tls: "verify",
      },
      hasPassword: true,
      reach: "instance",
    },
    {
      ...unbound("old-records", "postgres"),
      bound: true,
      connector: "postgres",
      config: { host: "db.example.com", port: 5432, database: "vet", user: "reader", ssl: true },
      hasPassword: true,
      reach: "workers",
      pool: "clinic",
      readBy: { pool: "clinic", by: "binding" },
      workers: { online: false, lastSeenAt: "2026-12-07T10:00:00.000Z" },
    },
  ];
  check = { status: 200, body: { ok: true, problem: null, latencyMs: 12, checkedAt: "x" } };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("http://x.test/api/v1", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const answer = (status: number, json?: unknown) =>
      new Response(json === undefined ? null : JSON.stringify(json), { status });
    if (path.startsWith("/tenants?"))
      return answer(200, { items: [{ id: "t1", slug: "acme", name: "Acme" }] });
    if (path === "/tenants/t1/workspaces")
      return answer(200, { items: [{ id: "w1", slug: "dev", type: "dev" }] });
    if (path === `${BASE}/data-source-bindings`) return answer(200, { items: rows });
    const bindingPath = path.replace(`${BASE}/data-source-bindings/`, "");
    if (method === "PUT" && path.startsWith(`${BASE}/data-source-bindings/`)) {
      const row = rows.find((one) => one.path === bindingPath) as Row;
      const sent = body as {
        connector?: string;
        config: Record<string, unknown>;
        password?: string | null;
        reach?: string;
        pool?: string | null;
      };
      Object.assign(row, {
        bound: true,
        connector: sent.connector ?? "postgres",
        config: sent.config,
        hasPassword: sent.password === null ? false : sent.password ? true : row.hasPassword,
        reach: sent.reach ?? row.reach ?? "instance",
        pool: sent.pool === undefined ? row.pool : sent.pool,
      });
      row.readBy = row.pool ? { pool: row.pool, by: "binding" } : { pool: null, by: "default" };
      return answer(204);
    }
    if (method === "DELETE" && path.startsWith(`${BASE}/data-source-bindings/`)) {
      const row = rows.find((one) => one.path === bindingPath) as Row;
      Object.assign(row, { bound: false, connector: null, config: null });
      return answer(204);
    }
    if (
      path === `${BASE}/data-source-checks/old-records` ||
      path.startsWith(`${BASE}/data-source-checks/`)
    )
      return answer(check.status, check.body);
    if (path === `${BASE}/data-source-schemas/old-records`)
      return answer(200, {
        tables: [
          { copiedBy: ["vetbase/visits"] },
          { copiedBy: ["vetbase/owners", "vetbase/visits"] },
        ],
      });
    return answer(404, { code: "not_found", detail: "Not found." });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function cli(args: string[], extra: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run([...args, "--tenant", "acme", "--workspace", "dev"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { VOLVEL_URL: "http://x.test", VOLVEL_TOKEN: "vxk_a", XDG_CONFIG_HOME: "/nonexistent" },
    sleep: async () => {},
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const puts = () => calls.filter((call) => call.method === "PUT");
const sentPassword = () => (puts()[0]?.body as { password?: unknown } | undefined)?.password;
const piped = (text: string) => ({ stdin: async () => text });

describe("volvel sources bind", () => {
  test("connects a declared source, the password read from standard input and never shown", async () => {
    const said = await cli(
      [
        "sources",
        "bind",
        "library",
        "--host",
        "db.example.com",
        "--database",
        "library",
        "--user",
        "reader",
        "--password-stdin",
      ],
      piped(`${SECRET}\n`),
    );
    expect(said.code).toBe(0);
    expect(puts()).toEqual([
      {
        method: "PUT",
        path: `${BASE}/data-source-bindings/library`,
        body: {
          config: { host: "db.example.com", database: "library", user: "reader", ssl: true },
          password: SECRET,
        },
      },
    ]);
    expect(said.out.split("\n")).toEqual([
      "library was connected.",
      "PostgreSQL: library on db.example.com:5432, as reader; encrypted, certificate checked. Password set. Reached by Volvel itself.",
    ]);
    expect(`${said.out}${said.err}`).not.toContain(SECRET);
  });

  test("--json prints the binding as listed, with no secret", async () => {
    const said = await cli(
      [
        "sources",
        "bind",
        "shop",
        "--host",
        "my.example.com",
        "--database",
        "shop",
        "--user",
        "reader",
        "--password-env",
        "SHOP_PASSWORD",
        "--json",
      ],
      {
        env: {
          VOLVEL_URL: "http://x.test",
          VOLVEL_TOKEN: "vxk_a",
          XDG_CONFIG_HOME: "/nonexistent",
          SHOP_PASSWORD: SECRET,
        },
      },
    );
    expect(said.code).toBe(0);
    expect(puts()[0]?.body).toEqual({
      connector: "mysql",
      config: { host: "my.example.com", database: "shop", user: "reader" },
      password: SECRET,
    });
    const printed = JSON.parse(said.out);
    expect(printed).toMatchObject({ path: "shop", connector: "mysql", hasPassword: true });
    expect(said.out).not.toContain(SECRET);
  });

  test("reads a password from a file, without its line end", async () => {
    const folder = await mkdtemp(join(tmpdir(), "volvel-bind-"));
    await writeFile(join(folder, "secret"), `${SECRET}\r\n`);
    const said = await cli([
      "sources",
      "bind",
      "library",
      "--host",
      "h",
      "--database",
      "d",
      "--user",
      "u",
      "--password-file",
      join(folder, "secret"),
    ]);
    expect(said.code).toBe(0);
    expect(sentPassword()).toBe(SECRET);
  });

  test("refuses a secret given as an argument, without repeating it", async () => {
    for (const flag of ["--password", "--client-secret", "--certificate"]) {
      const said = await cli(["sources", "bind", "library", "--host", "h", flag, SECRET]);
      expect(said.code).toBe(2);
      expect(said.err).toContain(`${flag} is not taken`);
      expect(said.err).not.toContain(SECRET);
    }
    expect(calls).toEqual([]);
  });

  test("refuses a flag the kind of database does not take, naming those it does", async () => {
    const said = await cli(["sources", "bind", "shop", "--schema", "sales", "--host", "h"]);
    expect(said.code).toBe(2);
    expect(said.err).toBe(
      "MySQL does not take --schema. It takes --host, --port, --database, --user, --tls.",
    );
    const sql = await cli([
      "sources",
      "bind",
      "ledger",
      "--sign-in",
      "entra-secret",
      "--user",
      "u",
    ]);
    expect(sql.code).toBe(2);
    expect(sql.err).toBe(
      "SQL Server signed in by entra-secret does not take --user. It takes --host, --port, --database, --schema, --tls, --sign-in, --entra-tenant, --client-id.",
    );
    const tls = await cli(["sources", "bind", "library", "--tls", "encrypt"]);
    expect(tls.code).toBe(2);
    expect(tls.err).toBe('--tls for PostgreSQL is off or verify, not "encrypt".');
    expect(puts()).toEqual([]);
  });

  test("a new binding without what it needs is a usage error", async () => {
    const said = await cli(["sources", "bind", "library", "--host", "h"]);
    expect(said.code).toBe(2);
    expect(said.err).toBe("Connecting library needs --database, --user.");
  });

  test("a new binding with no secret and no terminal is refused, unless --no-password", async () => {
    const args = ["sources", "bind", "library", "--host", "h", "--database", "d", "--user", "u"];
    const refused = await cli(args);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("library needs its password.");
    expect(puts()).toEqual([]);
    const none = await cli([...args, "--no-password"]);
    expect(none.code).toBe(0);
    expect(sentPassword()).toBeNull();
  });

  test("changes only what is given, and keeps the stored password", async () => {
    const said = await cli(["sources", "bind", "ledger", "--schema", "sales"]);
    expect(said.code).toBe(0);
    expect(puts()[0]?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "sql.example.com",
        port: 1433,
        database: "ledger",
        schema: "sales",
        signIn: { kind: "sql-login", user: "reader" },
        tls: "verify",
      },
    });
    expect(said.out.split("\n")[0]).toBe("ledger was changed.");
  });

  test("a source set up unencrypted stays so when another setting changes", async () => {
    const plain = rows.find((row) => row.path === "old-records") as Row;
    plain.config = { host: "db.example.com", port: 5432, database: "vet", user: "reader" };
    const said = await cli(["sources", "bind", "old-records", "--schema", "visits"]);
    expect(said.code).toBe(0);
    expect(puts()[0]?.body).toEqual({
      config: {
        host: "db.example.com",
        port: 5432,
        database: "vet",
        user: "reader",
        schema: "visits",
      },
    });
  });

  test("a new address drops the stored password: it is asked for again", async () => {
    const refused = await cli(["sources", "bind", "old-records", "--host", "db2.example.com"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      "The host, port, user or encryption changed, so the stored password will not be sent there.",
    );
    expect(puts()).toEqual([]);
    const asked: string[] = [];
    const said = await cli(["sources", "bind", "old-records", "--host", "db2.example.com"], {
      secret: async (question) => {
        asked.push(question);
        return SECRET;
      },
    });
    expect(said.code).toBe(0);
    expect(asked).toEqual(["Password for reader (empty for none): "]);
    expect(sentPassword()).toBe(SECRET);
    expect(`${said.out}${said.err}`).not.toContain(SECRET);
  });

  test("another way of signing in to SQL Server needs its own secret", async () => {
    const tenant = "72f988bf-86f1-41af-91ab-2d7cd011db47";
    const client = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
    const args = [
      "sources",
      "bind",
      "ledger",
      "--sign-in",
      "entra-secret",
      "--entra-tenant",
      tenant,
      "--client-id",
      client,
    ];
    const refused = await cli(args);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      "The way of signing in changed, so the stored password will not be sent. ledger now needs its client secret.",
    );
    const said = await cli([...args, "--password-stdin"], piped(SECRET));
    expect(said.code).toBe(0);
    expect(puts()[0]?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "sql.example.com",
        port: 1433,
        database: "ledger",
        signIn: { kind: "entra-secret", tenantId: tenant, clientId: client },
        tls: "verify",
      },
      password: SECRET,
    });
    expect(said.out).toContain(`as the application ${client} of the Entra tenant ${tenant}`);
    const certificate = await cli([...args.slice(0, 4), "entra-certificate", "--password-stdin"]);
    expect(certificate.code).toBe(2);
    expect(certificate.err).toContain("takes its certificate with --certificate-file");
    const identity = await cli([...args.slice(0, 4), "azure-identity", "--password-stdin"]);
    expect(identity.code).toBe(2);
    expect(identity.err).toContain("The worker's Azure identity signs in with no secret");
  });

  test("a certificate is read whole from its file", async () => {
    const folder = await mkdtemp(join(tmpdir(), "volvel-bind-"));
    const pem =
      "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----";
    await writeFile(join(folder, "app.pem"), `${pem}\n`);
    const said = await cli([
      "sources",
      "bind",
      "ledger",
      "--sign-in",
      "entra-certificate",
      "--entra-tenant",
      "contoso.onmicrosoft.com",
      "--client-id",
      "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
      "--certificate-file",
      join(folder, "app.pem"),
    ]);
    expect(said.code).toBe(0);
    expect(sentPassword()).toBe(pem);
    expect(said.out).not.toContain("MIIE");
  });

  test("reach and pool are sent as given, and said as the console says them", async () => {
    const said = await cli(["sources", "bind", "ledger", "--reach", "workers", "--pool", "clinic"]);
    expect(said.code).toBe(0);
    expect(puts()[0]?.body).toMatchObject({ reach: "workers", pool: "clinic" });
    expect(said.out.split("\n")[0]).toBe(
      'ledger was changed. From now on Volvel does not connect to it: a worker of the "clinic" pool reads its tables, Test and health, once one is online. It is read-only.',
    );
    const back = await cli(["sources", "bind", "ledger", "--reach", "instance", "--no-pool"]);
    expect(puts()[1]?.body).toMatchObject({ reach: "instance", pool: null });
    expect(back.out.split("\n")[0]).toBe(
      "ledger was changed. Volvel connects to it itself again: test it to see that it can.",
    );
    const wrong = await cli(["sources", "bind", "ledger", "--pool", "default"]);
    expect(wrong.code).toBe(2);
  });

  test("a refusal of the route is said in its words, and exits 1", async () => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input).replace("http://x.test/api/v1", "");
      if (path.startsWith("/tenants?"))
        return new Response(JSON.stringify({ items: [{ id: "t1", slug: "acme" }] }));
      if (path === "/tenants/t1/workspaces")
        return new Response(JSON.stringify({ items: [{ id: "w1", slug: "dev", type: "dev" }] }));
      if (init?.method === "PUT")
        return new Response(
          JSON.stringify({
            code: "forbidden",
            detail: "This needs data_source:write in the workspace.",
          }),
          { status: 403 },
        );
      return new Response(JSON.stringify({ items: rows }));
    }) as typeof fetch;
    const said = await cli(["sources", "bind", "ledger", "--schema", "sales"]);
    expect(said.code).toBe(1);
    expect(said.err).toBe(
      "Could not set up ledger. This needs data_source:write in the workspace.",
    );
  });
});

describe("volvel sources test", () => {
  test("a source reached exits 0", async () => {
    const said = await cli(["sources", "test", "ledger"]);
    expect(said.code).toBe(0);
    expect(said.out).toBe("ledger: reached in 12 ms.");
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      path: `${BASE}/data-source-checks/ledger`,
    });
  });

  test("a source not reached exits 1, with the reason", async () => {
    check = {
      status: 200,
      body: {
        ok: false,
        problem: 'The data source "ledger" could not be reached.',
        latencyMs: null,
        checkedAt: "x",
      },
    };
    const said = await cli(["sources", "test", "ledger"]);
    expect(said.code).toBe(1);
    expect(said.err).toBe('ledger: The data source "ledger" could not be reached.');
    const json = await cli(["sources", "test", "ledger", "--json"]);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out)).toMatchObject({ ok: false });
  });

  test("no worker of the pool online exits 5, in the route's words", async () => {
    const words =
      'No worker of the "clinic" pool is online to read the data source "old-records": one was last seen 2026-12-07 10:00 UTC.';
    check = { status: 503, body: { code: "no_worker", detail: words } };
    const said = await cli(["sources", "test", "old-records"]);
    expect(said.code).toBe(5);
    expect(said.out).toBe('Asking a worker of the "clinic" pool…');
    expect(said.err).toBe(`old-records: ${words}`);
    const json = await cli(["sources", "test", "old-records", "--json"]);
    expect(json.code).toBe(5);
    expect(JSON.parse(json.out)).toEqual({ ok: false, code: "no_worker", problem: words });
  });

  test("a source not set up here has nothing to test", async () => {
    const said = await cli(["sources", "test", "library"]);
    expect(said.code).toBe(1);
    expect(said.err).toContain("library is not set up in this workspace");
  });
});

describe("volvel sources unbind", () => {
  test("with no terminal it needs --yes, and says what copies the source", async () => {
    const said = await cli(["sources", "unbind", "old-records"]);
    expect(said.code).toBe(2);
    expect(said.err).toContain("Give --yes to remove it.");
    expect(said.err).toContain(
      "It is copied by the extracts vetbase/owners, vetbase/visits: they fail until it is set up again.",
    );
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  test("asks first, and a no removes nothing", async () => {
    const asked: string[] = [];
    const said = await cli(["sources", "unbind", "old-records"], {
      confirm: async (question) => {
        asked.push(question);
        return false;
      },
    });
    expect(said.code).toBe(1);
    expect(asked).toEqual([
      'Remove "old-records" from here? Scripts that use it will fail until it is set up again. Nothing in that database changes.',
    ]);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  test("--yes removes it", async () => {
    const said = await cli(["sources", "unbind", "old-records", "--yes", "--json"]);
    expect(said.code).toBe(0);
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: `${BASE}/data-source-bindings/old-records`,
    });
    expect(JSON.parse(said.out)).toEqual({
      path: "old-records",
      removed: true,
      copiedBy: ["vetbase/owners", "vetbase/visits"],
    });
  });

  test("a source not set up here has nothing to remove", async () => {
    const said = await cli(["sources", "unbind", "library", "--yes"]);
    expect(said.code).toBe(1);
  });
});
