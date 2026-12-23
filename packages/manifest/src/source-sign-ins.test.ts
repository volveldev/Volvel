import { describe, expect, test } from "vitest";
import { validateJson } from "./index.js";
import {
  SOURCE_CONNECTORS,
  sourceIdentity,
  sourcePointsElsewhere,
  sourceUser,
} from "./source-connectors.js";
import { AzureIdentityRefused, EntraRefused, sourceProblem } from "./source-words.js";

/**
 * SQL Server's sign-ins (decision 0025, #592): a SQL login, a Microsoft Entra service principal by
 * a secret or a certificate, and the worker's own Azure identity. What the binding takes, where a
 * stored secret may go, and what each refusal says.
 */

const TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const CLIENT = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const at = { host: "contoso.database.windows.net", database: "sales", tls: "verify" as const };

const check = (signIn: unknown) =>
  validateJson(SOURCE_CONNECTORS.sqlserver.configSchema, { ...at, signIn }, "", true);

describe("a SQL Server binding's sign-in", () => {
  test("each kind takes its own settings, none of them secret", () => {
    expect(check({ kind: "sql-login", user: "reader" })).toEqual([]);
    expect(check({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT })).toEqual([]);
    expect(
      check({ kind: "entra-secret", tenantId: "contoso.onmicrosoft.com", clientId: CLIENT }),
    ).toEqual([]);
    expect(check({ kind: "entra-certificate", tenantId: TENANT, clientId: CLIENT })).toEqual([]);
    expect(check({ kind: "azure-identity" })).toEqual([]);
    expect(check({ kind: "azure-identity", clientId: CLIENT })).toEqual([]);
  });

  test("refuses what is not its kind's, naming only the kind it is", () => {
    // A secret is never part of the config: it is the binding's sealed credential.
    expect(
      check({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT, clientSecret: "s" }),
    ).toEqual([{ path: "/signIn", message: "must NOT have additional properties (clientSecret)" }]);
    expect(check({ kind: "entra-secret", tenantId: TENANT })).toEqual([
      { path: "/signIn", message: "must have required property 'clientId'" },
    ]);
    // A tenant is part of the token's address: nothing else gets into it.
    expect(check({ kind: "entra-secret", tenantId: "../evil", clientId: CLIENT })).not.toEqual([]);
    expect(check({ kind: "entra-secret", tenantId: TENANT, clientId: "my-app" })).not.toEqual([]);
    // No Windows sign-in of any kind.
    expect(check({ kind: "ntlm", user: "u" })).not.toEqual([]);
    expect(check({ kind: "kerberos" })).not.toEqual([]);
  });

  test("who it signs in as", () => {
    expect(
      sourceUser({ ...at, signIn: { kind: "entra-secret", tenantId: TENANT, clientId: CLIENT } }),
    ).toBe(CLIENT);
    expect(sourceUser({ ...at, signIn: { kind: "azure-identity" } })).toBe(
      "the worker's Azure identity",
    );
  });
});

describe("a stored secret goes only where it was given (decision 0025 §2)", () => {
  const sql = (signIn: Record<string, unknown>) => ({
    connector: "sqlserver" as const,
    config: { ...at, signIn } as never,
  });
  const secret = sql({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT });

  test("another kind, tenant or client drops it", () => {
    expect(sourcePointsElsewhere(secret, secret)).toBe(false);
    // The same IDs, written in other case, are the same.
    expect(
      sourcePointsElsewhere(
        secret,
        sql({
          kind: "entra-secret",
          tenantId: TENANT.toUpperCase(),
          clientId: CLIENT.toUpperCase(),
        }),
      ),
    ).toBe(false);
    expect(
      sourcePointsElsewhere(
        secret,
        sql({ kind: "entra-secret", tenantId: "contoso.onmicrosoft.com", clientId: CLIENT }),
      ),
    ).toBe(true);
    expect(
      sourcePointsElsewhere(
        secret,
        sql({ kind: "entra-secret", tenantId: TENANT, clientId: CLIENT.replace("0f", "1f") }),
      ),
    ).toBe(true);
    expect(
      sourcePointsElsewhere(
        secret,
        sql({ kind: "entra-certificate", tenantId: TENANT, clientId: CLIENT }),
      ),
    ).toBe(true);
    expect(sourcePointsElsewhere(secret, sql({ kind: "sql-login", user: CLIENT }))).toBe(true);
    expect(sourcePointsElsewhere(secret, sql({ kind: "azure-identity", clientId: CLIENT }))).toBe(
      true,
    );
  });

  test("so does another host, as for a password", () => {
    expect(
      sourcePointsElsewhere(secret, {
        connector: "sqlserver",
        config: {
          ...at,
          host: "elsewhere.database.windows.net",
          signIn: { kind: "entra-secret", tenantId: TENANT, clientId: CLIENT },
        },
      }),
    ).toBe(true);
    expect(sourceIdentity("sqlserver", secret.config).signIn).toBe(`entra-secret:${TENANT}`);
  });
});

describe("a source that could not be reached", () => {
  test.each(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"])(
    "%s is the source's fault, in words",
    (code) => {
      expect(sourceProblem("ledger", Object.assign(new Error("x"), { code }))).toEqual({
        status: 502,
        code: "source_unreachable",
        message: 'The data source "ledger" could not be reached. Check its address.',
      });
    },
  );
});

describe("what Entra and the database refused, in words", () => {
  const said = (error: unknown) => sourceProblem("ledger", error)?.message;

  test("each of Entra's refusals", () => {
    expect(said(new EntraRefused(90002))).toMatch(/has no tenant by the tenant ID/);
    expect(said(new EntraRefused(700016))).toMatch(/has no app with its client ID/);
    expect(said(new EntraRefused(7000215))).toMatch(
      /refused the client secret.*not one of the app's secrets/,
    );
    expect(said(new EntraRefused(7000222))).toMatch(
      /client secret of the data source "ledger" has expired/,
    );
    expect(said(new EntraRefused(700027))).toMatch(/does not take the certificate/);
    expect(said(new EntraRefused(null, "unreachable"))).toMatch(
      /login\.microsoftonline\.com\) could not be reached.*port 443/,
    );
    expect(said(new EntraRefused(null, "expired", "2026-01-31T00:00:00.000Z"))).toMatch(
      /certificate of the data source "ledger" ran out on 2026-01-31/,
    );
    expect(said(new EntraRefused(null, "missing"))).toMatch(
      /No client secret or certificate is set/,
    );
    expect(said(new EntraRefused(50000))).toMatch(/\(AADSTS50000\)/);
  });

  test("the worker's Azure identity", () => {
    expect(said(new AzureIdentityRefused("managed"))).toBe(
      `The data source "ledger" signs in with the worker's Azure identity, which needs a worker of your own running in Azure. Managed workers have none.`,
    );
    expect(said(new AzureIdentityRefused("unavailable"))).toMatch(
      /none is available on this worker's host/,
    );
    expect(said(new AzureIdentityRefused("refused"))).toMatch(
      /refused a token to the worker's Azure identity/,
    );
  });

  test("a database with no user for the principal, by the sign-in that was refused", () => {
    const refused = (signIn: string, number = 18456) =>
      said(
        Object.assign(new Error("Login failed for user ''."), { code: "ELOGIN", number, signIn }),
      );
    expect(refused("entra-token")).toMatch(
      /has no user for its app.*CREATE USER \[<name>\] FROM EXTERNAL PROVIDER/,
    );
    expect(refused("azure-identity")).toMatch(/has no user for the worker's Azure identity/);
    // A SQL login's refusal is as it was.
    expect(refused("sql-login")).toBe(
      'The data source "ledger" refused the SQL login or its password.',
    );
  });

  test("a server that takes only Windows accounts is told what Volvel signs in with", () => {
    expect(
      said(Object.assign(new Error("untrusted domain"), { code: "ELOGIN", number: 18452 })),
    ).toMatch(/SQL logins \(mixed mode\).*Microsoft Entra ID sign-in/);
  });
});
