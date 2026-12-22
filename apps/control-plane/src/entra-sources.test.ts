// SQL Server signed in to with Microsoft Entra ID (decision 0025, #592): a service principal by a
// client secret or a certificate, and the worker's own Azure identity. No Entra tenant and no
// Azure SQL are reached here. A stand-in for Entra's token service, in its shape, answers the
// control plane, and checks a certificate's signed assertion as Entra would; a stand-in for the
// Azure host's identity endpoint (IMDS's shape) answers the worker. #586's SQL Server takes no
// Entra token, so each sign-in is shown to reach the database with the token, and the database's
// refusal to be said in words. The owner's test on Azure is written in the pull request.
import { spawnSync } from "node:child_process";
import { constants, createHash, createPublicKey, verify, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, sql } from "@volvel/db";
import {
  createTestMssql,
  sourceEngineMissing,
  type TestMssqlDatabase,
} from "@volvel/db/testing-sources";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  entraToken,
  fetchEntraToken,
  readCertificate,
  tokenAddress,
  useEntraAuthorityForTests,
} from "./kernel/data/entra.js";
import { configureEgress } from "./kernel/egress.js";
import { taskValues } from "./kernel/execution/served.js";
import { startTestApp, type TestApp } from "./testing.js";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

const missing = await sourceEngineMissing("mssql");
const noOpenssl = spawnSync("openssl", ["version"]).status !== 0;

const TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const NO_TENANT = "00000000-0000-0000-0000-000000000000";
const CLIENT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const SECRET = "a-client-secret-value~1";

// ----- Certificates, made by openssl as the docs tell an administrator to -----

const dir = mkdtempSync(join(tmpdir(), "volvel-entra-"));
const openssl = (...args: string[]) => {
  const ran = spawnSync("openssl", args, { cwd: dir, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(ran.stderr);
};
const file = (name: string) => readFileSync(join(dir, name), "utf8");
let PEM = "";
let OTHER_KEY = "";
let ENCRYPTED = "";
let EC = "";
if (!noOpenssl) {
  const subject = ["-subj", "/CN=volvel-test-sql"];
  openssl(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "key.pem",
    "-out",
    "cert.pem",
    "-days",
    "30",
    ...subject,
  );
  openssl("genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", "other.pem");
  openssl("pkey", "-in", "key.pem", "-aes256", "-passout", "pass:secret", "-out", "locked.pem");
  openssl(
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-keyout",
    "ec-key.pem",
    "-out",
    "ec-cert.pem",
    "-days",
    "30",
    ...subject,
  );
  PEM = file("cert.pem") + file("key.pem");
  OTHER_KEY = file("cert.pem") + file("other.pem");
  ENCRYPTED = file("cert.pem") + file("locked.pem");
  EC = file("ec-cert.pem") + file("ec-key.pem");
}

// ----- A stand-in for Entra's token service -----

interface Asked {
  tenant: string;
  form: URLSearchParams;
}
const asked: Asked[] = [];
let issued = 0;
let entra: Server;
let entraAt: string;

/** Checks a client assertion as Entra does: PS256, the certificate's SHA-256 thumbprint, for this address. */
function assertionHolds(assertion: string, clientId: string, address: string): boolean {
  const [header, claims, signature] = assertion.split(".");
  if (!header || !claims || !signature) return false;
  const head = JSON.parse(Buffer.from(header, "base64url").toString());
  const said = JSON.parse(Buffer.from(claims, "base64url").toString());
  const certificate = new X509Certificate(file("cert.pem"));
  const thumbprint = createHash("sha256").update(certificate.raw).digest("base64url");
  if (head.alg !== "PS256" || head["x5t#S256"] !== thumbprint) return false;
  if (said.aud !== address || said.iss !== clientId || said.sub !== clientId) return false;
  if (!(said.exp > Date.now() / 1000 && typeof said.jti === "string")) return false;
  return verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    {
      key: createPublicKey(certificate.publicKey.export({ type: "spki", format: "pem" })),
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    },
    Buffer.from(signature, "base64url"),
  );
}

function refuse(response: import("node:http").ServerResponse, status: number, code: number) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      error: status === 400 ? "invalid_request" : "invalid_client",
      error_description: `AADSTS${code}: refused. Trace ID: 1 Correlation ID: 2 Timestamp: 2026-12-07`,
      error_codes: [code],
    }),
  );
}

beforeAll(async () => {
  entra = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const tenant = decodeURIComponent((request.url ?? "").split("/")[1] ?? "");
      const form = new URLSearchParams(body);
      asked.push({ tenant, form });
      if (request.method !== "POST" || !request.url?.endsWith("/oauth2/v2.0/token"))
        return refuse(response, 400, 900561);
      if (tenant === NO_TENANT) return refuse(response, 400, 90002);
      if (form.get("client_id") !== CLIENT) return refuse(response, 400, 700016);
      const secret = form.get("client_secret");
      const assertion = form.get("client_assertion");
      if (secret === "expired") return refuse(response, 401, 7000222);
      if (secret !== null && secret !== SECRET) return refuse(response, 401, 7000215);
      if (
        assertion !== null &&
        !assertionHolds(assertion, CLIENT, `${entraAt}/${tenant}/oauth2/v2.0/token`)
      )
        return refuse(response, 401, 700027);
      issued += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          token_type: "Bearer",
          expires_in: Number(form.get("scope") === "short" ? 600 : 3599),
          ext_expires_in: 3599,
          access_token: `stand-in-token-${issued}-for-${form.get("scope")}`,
        }),
      );
    });
  });
  await new Promise<void>((done) => entra.listen(0, "127.0.0.1", done));
  entraAt = `http://127.0.0.1:${(entra.address() as AddressInfo).port}`;
  useEntraAuthorityForTests(entraAt);
  // The stand-in is on this machine: let the egress guard reach it, as the test app does.
  configureEgress({ networks: ["127.0.0.0/8"], hosts: [] });
});

afterAll(async () => {
  useEntraAuthorityForTests(undefined);
  await new Promise((done) => entra.close(done));
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(noOpenssl)("a certificate, given as PEM (decision 0025 §2)", () => {
  test("is read for its thumbprint and end date", () => {
    const read = readCertificate(PEM);
    expect(read.thumbprint).toMatch(/^[0-9A-F]{64}$/);
    expect(new Date(read.notAfter).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  test("refuses what Volvel cannot keep, saying how to mend it", () => {
    expect(() => readCertificate(ENCRYPTED)).toThrow(
      "The private key has a password, and Volvel takes it without one, sealed. Remove the password with: openssl pkey -in key.pem -out key-unencrypted.pem",
    );
    expect(() => readCertificate("MIIK...binary pfx")).toThrow(
      /A \.pfx file is turned into one with: openssl pkcs12 -in app\.pfx -out app\.pem -nodes/,
    );
    expect(() => readCertificate(file("cert.pem"))).toThrow(
      /Give the certificate and its private key together/,
    );
    expect(() => readCertificate(OTHER_KEY)).toThrow(
      "The private key is not the certificate's own. Give the two that belong together.",
    );
    expect(() => readCertificate(EC)).toThrow(/not an RSA key/);
    expect(() => readCertificate(PEM, Date.now() + 400 * 86_400_000)).toThrow(
      /The certificate ran out on/,
    );
    expect(() => readCertificate("x".repeat(17_000))).toThrow(/larger than 16 KB/);
  });
});

describe("a token from Entra (decision 0025 §3)", () => {
  const secretSignIn = { kind: "entra-secret" as const, tenantId: TENANT, clientId: CLIENT };

  test("is asked for with the client credentials grant, for the database", async () => {
    asked.length = 0;
    const token = await fetchEntraToken(secretSignIn, SECRET);
    expect(token.token).toMatch(
      /^stand-in-token-\d+-for-https:\/\/database\.windows\.net\/\.default$/,
    );
    expect(token.expiresAt).toBeGreaterThan(Date.now() + 3500_000);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.tenant).toBe(TENANT);
    expect(Object.fromEntries(asked[0]?.form ?? [])).toEqual({
      grant_type: "client_credentials",
      client_id: CLIENT,
      scope: "https://database.windows.net/.default",
      client_secret: SECRET,
    });
    expect(tokenAddress(TENANT)).toBe(`${entraAt}/${TENANT}/oauth2/v2.0/token`);
  });

  test.skipIf(noOpenssl)(
    "by a certificate, with an assertion it signs and never its key",
    async () => {
      asked.length = 0;
      const token = await fetchEntraToken({ ...secretSignIn, kind: "entra-certificate" }, PEM);
      expect(token.token).toMatch(/^stand-in-token-/);
      const form = asked[0]?.form;
      expect(form?.get("client_assertion_type")).toBe(
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      );
      expect(form?.has("client_secret")).toBe(false);
      expect(JSON.stringify([...(form ?? [])])).not.toContain("PRIVATE KEY");
    },
  );

  test("its refusals carry Entra's number, never its description", async () => {
    const refusal = (signIn: Any, secret: string | null) =>
      fetchEntraToken(signIn, secret).catch((error: Any) => ({
        code: error.code,
        entra: error.entra,
        reason: error.reason,
        message: error.message,
      }));
    expect(await refusal({ ...secretSignIn, tenantId: NO_TENANT }, SECRET)).toMatchObject({
      code: "EENTRA",
      entra: 90002,
    });
    expect(await refusal(secretSignIn, "wrong")).toMatchObject({ entra: 7000215 });
    expect(await refusal(secretSignIn, "expired")).toMatchObject({ entra: 7000222 });
    expect(
      await refusal({ ...secretSignIn, clientId: "11111111-2222-3333-4444-555555555555" }, SECRET),
    ).toMatchObject({ entra: 700016 });
    expect(await refusal(secretSignIn, null)).toMatchObject({ entra: null, reason: "missing" });
    expect(((await refusal(secretSignIn, "wrong")) as Any).message).not.toMatch(/Trace ID/);
    useEntraAuthorityForTests("http://127.0.0.1:9");
    try {
      expect(await refusal(secretSignIn, SECRET)).toMatchObject({ reason: "unreachable" });
    } finally {
      useEntraAuthorityForTests(entraAt);
    }
  });

  test("one is kept per binding as it stands, and asked for again when it would not last", async () => {
    asked.length = 0;
    const binding = { id: newId(), stamp: "2026-12-07T00:00:00.000Z" };
    const secret = async () => SECRET;
    const first = await entraToken(binding, secretSignIn, secret);
    expect(await entraToken(binding, secretSignIn, secret)).toEqual(first);
    expect(asked).toHaveLength(1);
    // A task that may last longer than what is left: a new one, still too short, said so.
    const long = await entraToken(binding, secretSignIn, secret, 2 * 3600_000);
    expect(long.token).not.toBe(first.token);
    expect(long.short).toBe(true);
    // The binding changed: asked for again.
    await entraToken({ ...binding, stamp: "2026-12-08T00:00:00.000Z" }, secretSignIn, secret);
    expect(asked).toHaveLength(3);
  });
});

// ----- Bound, tested and served, against #586's SQL Server -----

let t: TestApp;
let tenant: string;
let workspace: string;
let db: TestMssqlDatabase;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let imds: Server | undefined;
const ws = () => `/tenants/${tenant}/workspaces/${workspace}`;

const config = (signIn: Record<string, unknown>) => ({
  host: db.host,
  port: db.port,
  database: db.database,
  // The test server signs its own certificate.
  tls: "encrypt",
  signIn,
});
const bind = (body: Record<string, unknown>) =>
  t.admin.put(`${ws()}/data-source-bindings/ledger`, body);
const listed = async (): Promise<Any> =>
  ((await t.admin.get(`${ws()}/data-source-bindings`)).body.items as Any[]).find(
    (one) => one.path === "ledger",
  );
const check = async (): Promise<Any> =>
  (await t.admin.post(`${ws()}/data-source-checks/ledger`, {})).body;

/**
 * What the last check's worker was served, as audited. A source turned to workers also has its
 * tables read, in a `describe-source` task of its own that is served before the check or after it.
 */
const servedToCheck = () =>
  t.db
    .selectFrom("audit_entry")
    .select("details")
    .where("tenant_id", "=", tenant)
    .where("action", "=", "data_source.served")
    .where(sql<string>`details->>'kind'`, "=", "read-source")
    .orderBy("occurred_at", "desc")
    .executeTakeFirstOrThrow();

const NO_USER =
  /^The database of the data source "ledger" refused the sign-in: it has no user for its app \(the app registration's name\), or the database is not there\. An administrator runs CREATE USER \[<name>\] FROM EXTERNAL PROVIDER in it, then ALTER ROLE db_datareader ADD MEMBER \[<name>\]\.$/;

describe.skipIf(missing)("a SQL Server bound with Microsoft Entra ID", () => {
  beforeAll(async () => {
    t = await startTestApp();
    const url = await t.app.listen({ host: "127.0.0.1", port: 0 });
    tenant = (await t.admin.post("/tenants", { slug: "azure", name: "Azure" })).body.id;
    const role = await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow();
    await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
    workspace = (
      await t.admin.post(`/tenants/${tenant}/workspaces`, {
        slug: "main",
        name: "main",
        type: "dev",
      })
    ).body.id;
    await t.db
      .insertInto("resource")
      .values({
        id: newId(),
        tenant_id: tenant,
        workspace_id: workspace,
        kind: "data_source",
        schema_version: 1,
        key: "ledger",
        path: "ledger",
        title: null,
        ownership: "code",
        basis_hash: null,
        version: 1,
        body: JSON.stringify({ connector: "sqlserver" }),
        updated_at: new Date(),
      })
      .execute();
    db = await createTestMssql();

    // The Azure host's identity endpoint, for the worker of this process.
    imds = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          access_token: "host-identity-token",
          expires_in: "3599",
          expires_on: String(Math.floor(Date.now() / 1000) + 3599),
          resource: "https://database.windows.net/",
          token_type: "Bearer",
        }),
      );
    });
    await new Promise<void>((done) => imds?.listen(0, "127.0.0.1", done));
    process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST = `http://127.0.0.1:${(imds.address() as AddressInfo).port}`;
    const token = (
      await t.admin.post(`/tenants/${tenant}/worker-credentials`, { name: "azure-vm" })
    ).body.token;
    worker = new Worker({ url, token, claimWaitSeconds: 1 });
    working = worker.run();
  }, 180_000);

  afterAll(async () => {
    worker?.stop();
    await working;
    delete process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST;
    await new Promise((done) => (imds ? imds.close(done) : done(undefined)));
    await t?.stop();
    await db?.drop();
  }, 60_000);

  test("a service principal's secret: Test asks Entra, signs in with the token, and says what the database refused", async () => {
    asked.length = 0;
    const bound = await bind({
      connector: "sqlserver",
      config: config({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT }),
      password: SECRET,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    expect(await listed()).toMatchObject({
      hasPassword: true,
      config: { signIn: { kind: "entra-secret", tenantId: TENANT, clientId: CLIENT } },
    });
    // #586's server takes no Entra token: the token reached it, and its refusal is in words.
    const checked = await check();
    expect(checked.ok).toBe(false);
    expect(checked.problem).toMatch(NO_USER);
    expect(asked.map((one) => one.form.get("client_secret"))).toEqual([SECRET]);

    // Each of Entra's refusals, in words.
    expect(
      (
        await bind({
          connector: "sqlserver",
          config: config({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT }),
          password: "wrong",
        })
      ).status,
    ).toBe(204);
    expect((await check()).problem).toBe(
      `Microsoft Entra ID refused the client secret of the data source "ledger": it is not one of the app's secrets. Copy the secret's value, not its ID, and change the source.`,
    );
    expect(
      (
        await bind({
          connector: "sqlserver",
          config: config({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT }),
          password: "expired",
        })
      ).status,
    ).toBe(204);
    expect((await check()).problem).toMatch(
      /client secret of the data source "ledger" has expired/,
    );
    expect(
      (
        await bind({
          connector: "sqlserver",
          config: config({ kind: "entra-secret", tenantId: NO_TENANT, clientId: CLIENT }),
          password: SECRET,
        })
      ).status,
    ).toBe(204);
    expect((await check()).problem).toMatch(/has no tenant by the tenant ID/);

    // Another tenant keeps no secret given for this one (decision 0025 §2).
    expect(
      (
        await bind({
          connector: "sqlserver",
          config: config({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT }),
        })
      ).status,
    ).toBe(204);
    expect((await listed()).hasPassword).toBe(false);
    expect((await check()).problem).toMatch(/No client secret or certificate is set/);

    // Audited with how it signs in, never the secret.
    const audits = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("tenant_id", "=", tenant)
      .where("action", "in", ["data_source.bound", "data_source.rebound"])
      .execute();
    expect(audits[0]?.details).toMatchObject({ signIn: "entra-secret", user: CLIENT });
    expect(JSON.stringify(audits)).not.toContain(SECRET);
  }, 60_000);

  test.skipIf(noOpenssl)(
    "a certificate: kept sealed, its thumbprint and end date read from it",
    async () => {
      asked.length = 0;
      const bound = await bind({
        connector: "sqlserver",
        // What a request says of the certificate is not taken.
        config: config({
          kind: "entra-certificate",
          tenantId: TENANT,
          clientId: CLIENT,
          thumbprint: "AB",
          notAfter: "2099-01-01",
        }),
        password: PEM,
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(204);
      const read = readCertificate(PEM);
      const row = await listed();
      expect(row.config.signIn).toEqual({
        kind: "entra-certificate",
        tenantId: TENANT,
        clientId: CLIENT,
        thumbprint: read.thumbprint,
        notAfter: read.notAfter,
      });
      expect(JSON.stringify(row)).not.toContain("PRIVATE KEY");
      // The assertion it signed was taken by the stand-in, as Entra checks it; then the database refused.
      expect((await check()).problem).toMatch(NO_USER);
      expect(asked.at(-1)?.form.has("client_assertion")).toBe(true);
      // Changed elsewhere than its sign-in: kept, with what was read of it.
      expect(
        (
          await bind({
            connector: "sqlserver",
            config: {
              ...config({ kind: "entra-certificate", tenantId: TENANT, clientId: CLIENT }),
              schema: "sales",
            },
          })
        ).status,
      ).toBe(204);
      expect((await listed()).config.signIn.thumbprint).toBe(read.thumbprint);
      // One Volvel cannot keep is refused at once, in words.
      const locked = await bind({
        connector: "sqlserver",
        config: config({ kind: "entra-certificate", tenantId: TENANT, clientId: CLIENT }),
        password: ENCRYPTED,
      });
      expect(locked.status).toBe(400);
      expect(locked.body.detail).toMatch(/openssl pkey -in key\.pem -out key-unencrypted\.pem/);
    },
    60_000,
  );

  test("the worker's Azure identity is a workers-only binding's, and keeps nothing", async () => {
    const instance = await bind({
      connector: "sqlserver",
      config: config({ kind: "azure-identity" }),
      reach: "instance",
    });
    expect(instance.status).toBe(400);
    expect(instance.body.detail).toMatch(/signs in only on a worker of your own running in Azure/);
    const secret = await bind({
      connector: "sqlserver",
      config: config({ kind: "azure-identity" }),
      reach: "workers",
      password: "x",
    });
    expect(secret.status).toBe(400);
    expect(
      (
        await bind({
          connector: "sqlserver",
          config: config({ kind: "azure-identity", clientId: CLIENT }),
          reach: "workers",
        })
      ).status,
    ).toBe(204);
    expect(await listed()).toMatchObject({ hasPassword: false, reach: "workers" });
    // Test goes through the worker, which asks its host for the token: the database refused it.
    const checked = await check();
    expect(checked, JSON.stringify(checked)).toMatchObject({ ok: false });
    expect(checked.problem).toMatch(/has no user for the worker's Azure identity/);
    // Nothing of it was served but its kind and client ID.
    const served = await servedToCheck();
    expect(served.details).toMatchObject({ kind: "read-source", signIn: "azure-identity" });
  }, 60_000);

  test("a worker is served the token, never the secret; audited, and cleaned from what it says", async () => {
    asked.length = 0;
    const bound = await bind({
      connector: "sqlserver",
      config: config({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT }),
      password: SECRET,
      reach: "workers",
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    const checked = await check();
    expect(checked.problem).toMatch(NO_USER);
    // The control plane asked Entra; the worker did not.
    expect(asked).toHaveLength(1);
    const served = await servedToCheck();
    expect(served.details).toMatchObject({ kind: "read-source", signIn: "entra-token" });
    expect(JSON.stringify(served.details)).not.toMatch(/stand-in-token|a-client-secret/);
    // A failed task's message is cleaned of the secret and of the token it was served.
    const task = await t.db
      .selectFrom("task")
      .select(["tenant_id", "workspace_id", "request"])
      .where("tenant_id", "=", tenant)
      .where("kind", "=", "read-source")
      .orderBy("created_at", "desc")
      .executeTakeFirstOrThrow();
    const known = await taskValues(t.kernel, t.db, task as Any);
    expect(known).toContain(SECRET);
    expect(known.some((one) => one.startsWith("stand-in-token-"))).toBe(true);

    // Entra refusing the control plane is what the worker's check finds, as on the instance.
    const wrong = await bind({
      connector: "sqlserver",
      config: config({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT }),
      password: "wrong",
      reach: "workers",
    });
    expect(wrong.status).toBe(204);
    const refused = await t.admin.post(`${ws()}/data-source-checks/ledger`, {});
    expect(refused.status, JSON.stringify(refused.body)).toBe(200);
    expect(refused.body).toMatchObject({
      ok: false,
      problem: `Microsoft Entra ID refused the client secret of the data source "ledger": it is not one of the app's secrets. Copy the secret's value, not its ID, and change the source.`,
    });
    expect((await listed()).health).toMatchObject({ ok: false, state: "failing" });
  }, 60_000);
});
