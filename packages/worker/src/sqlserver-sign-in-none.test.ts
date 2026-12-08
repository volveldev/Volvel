import { afterAll, expect, test } from "vitest";
import { withHostIdentity } from "./sqlserver-sign-in.js";

/**
 * A worker on a host with no Azure identity (decision 0025 §6), told so in words. In a file of its
 * own: `@azure/identity` keeps the identity endpoint it found for the process, so the stand-in of
 * `sqlserver-sign-in.test.ts` would answer here.
 */
afterAll(() => {
  delete process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST;
});

test("a host with no identity endpoint is said in words", async () => {
  // Nothing listens on port 9.
  process.env.AZURE_POD_IDENTITY_AUTHORITY_HOST = "http://127.0.0.1:9";
  await expect(
    withHostIdentity(
      "ledger",
      {
        connector: "sqlserver",
        host: "contoso.database.windows.net",
        port: 1433,
        database: "sales",
        schema: "dbo",
        tls: "verify",
        signIn: { kind: "azure-identity" },
      },
      undefined,
    ),
  ).rejects.toThrow(
    `The data source "ledger" signs in with the worker's Azure identity, and none is available on this worker's host. Run the worker on an Azure VM, in AKS or in Container Apps with a managed identity assigned, and give its client ID if it is a user-assigned one.`,
  );
}, 60_000);
