import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createTestMssql,
  sourceEngineMissing,
  type TestMssqlDatabase,
} from "@volvel/db/testing-sources";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openSourceReader, type ServedSqlServer } from "./source.js";
import { SQL_SCOPE, sqlserverSignIn, withHostIdentity } from "./sqlserver-sign-in.js";

/**
 * SQL Server signed in to with Microsoft Entra ID on a worker (decision 0025, #592). No Entra
 * tenant and no Azure host are reached here: a stand-in for the Azure host's identity endpoint
 * (IMDS's shape, at `AZURE_POD_IDENTITY_AUTHORITY_HOST`, `@azure/identity`'s own setting) gives
 * tokens, and #586's SQL Server, which takes no Entra token, shows that the token reaches the
 * sign-in and is refused in words. The owner's test on Azure is in the pull request.
 */
const missing = await sourceEngineMissing("mssql");

const CLIENT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";

let imds: Server;
let imdsAt: string;
const asked: { url: string; metadata: string | undefined }[] = [];

beforeAll(async () => {
  imds = createServer((request: IncomingMessage, response) => {
    asked.push({
      url: request.url ?? "",
      metadata: request.headers.metadata as string | undefined,
    });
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
  await new Promise<void>((done) => imds.listen(0, "127.0.0.1", done));
  imdsAt = `http://127.0.0.1:${(imds.address() as AddressInfo).port}`;
});

afterAll(async () => {
  delete process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST;
  await new Promise((done) => imds.close(done));
});

const served = (signIn: ServedSqlServer["signIn"]): ServedSqlServer => ({
  connector: "sqlserver",
  host: "contoso.database.windows.net",
  port: 1433,
  database: "sales",
  schema: "dbo",
  tls: "verify",
  signIn,
});

describe("how a worker signs in to a SQL Server", () => {
  test("a served Entra token is handed to tedious as an access token, and a SQL login as before", async () => {
    expect(
      await sqlserverSignIn({ kind: "entra-token", token: "t0k3n", expiresAt: "" }, undefined),
    ).toEqual({ type: "azure-active-directory-access-token", options: { token: "t0k3n" } });
    expect(
      await sqlserverSignIn({ kind: "sql-login", user: "r", password: "p" }, undefined),
    ).toEqual({
      type: "default",
      options: { userName: "r", password: "p" },
    });
    expect(SQL_SCOPE).toBe("https://database.windows.net/.default");
  });

  test("the host's Azure identity gives the worker a token, and the task's process the token alone", async () => {
    process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST = imdsAt;
    asked.length = 0;
    const given = await withHostIdentity(
      "ledger",
      served({ kind: "azure-identity", clientId: CLIENT }),
      undefined,
    );
    expect(given).toMatchObject({
      signIn: { kind: "entra-token", token: "host-identity-token", of: "azure-identity" },
    });
    // IMDS's shape: the database's resource, the user-assigned identity by its client ID.
    expect(asked).toHaveLength(1);
    const url = new URL(asked[0]?.url ?? "", imdsAt);
    expect(url.pathname).toMatch(/^\/metadata\/identity\/oauth2\/token\/?$/);
    expect(url.searchParams.get("resource")).toBe("https://database.windows.net");
    expect(url.searchParams.get("client_id")).toBe(CLIENT);
    expect(asked[0]?.metadata).toBe("true");
    // Anything else is given as it was served.
    const login = served({ kind: "sql-login", user: "r", password: "p" });
    expect(await withHostIdentity("ledger", login, undefined)).toBe(login);
  });

  test("a managed worker has no Azure identity, and says so before it asks", async () => {
    process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST = imdsAt;
    asked.length = 0;
    await expect(
      withHostIdentity("ledger", served({ kind: "azure-identity" }), {
        allow: "",
        setting: "WORKER_SOURCE_ALLOW",
      }),
    ).rejects.toThrow(
      `The data source "ledger" signs in with the worker's Azure identity, which needs a worker of your own running in Azure. Managed workers have none.`,
    );
    expect(asked).toHaveLength(0);
  });

  // A host with no identity endpoint: `sqlserver-sign-in-none.test.ts`, in a process of its own,
  // as `@azure/identity` keeps the endpoint it found for the process.
});

describe.skipIf(missing)("an Entra token at a SQL Server that takes none (#586's)", () => {
  let db: TestMssqlDatabase;
  beforeAll(async () => {
    db = await createTestMssql();
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });

  const at = (signIn: ServedSqlServer["signIn"]): ServedSqlServer => ({
    connector: "sqlserver",
    host: db.host,
    port: db.port,
    database: db.database,
    schema: "dbo",
    tls: "encrypt",
    signIn,
  });

  test("the token reaches the sign-in, and the refusal names the principal's missing user", async () => {
    const reader = openSourceReader(
      "ledger",
      at({ kind: "entra-token", token: "eyJ0eXAiOiJKV1QifQ.e30.c2ln", expiresAt: "" }),
    );
    const refused = await reader.describe().catch((error: Error) => error);
    await reader.close();
    expect((refused as Error).message).toMatch(
      /^The database of the data source "ledger" refused the sign-in: it has no user for its app \(the app registration's name\).*CREATE USER \[<name>\] FROM EXTERNAL PROVIDER/,
    );
    // Never the token.
    expect((refused as Error).message).not.toContain("eyJ0eXAi");
  }, 60_000);

  test("the host identity's token, refused, names the identity", async () => {
    const reader = openSourceReader(
      "ledger",
      at({
        kind: "entra-token",
        token: "host-identity-token",
        expiresAt: "",
        of: "azure-identity",
      }),
    );
    await expect(reader.describe()).rejects.toThrow(/has no user for the worker's Azure identity/);
    await reader.close();
  }, 60_000);
});
