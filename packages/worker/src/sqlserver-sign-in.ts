/**
 * How the worker signs in to a SQL Server it is served (decision 0025 §5): a SQL login and its
 * password; a Microsoft Entra token the control plane asked for, signed in with as `tedious`'s
 * `azure-active-directory-access-token`; or the worker host's own Azure identity (§6), whose token
 * is asked for here, of the host, by `@azure/identity`.
 *
 * Never `DefaultAzureCredential`: it takes whatever the machine's environment and Azure CLI hold,
 * so a binding would not say who signs in. Imported only by SQL Server's reader, and
 * `@azure/identity` only when the worker's Azure identity is used (`tedious` loads it anyway).
 */
import { AzureIdentityRefused, sourceProblem } from "@volvel/manifest/source-words";
import type { ConnectionConfiguration } from "tedious";
import type { ServedSource, ServedSqlServerSignIn, SourceAllowance } from "./source.js";

/** What a token is asked for: Azure SQL, Managed Instance and Arc-joined servers alike (public cloud). */
export const SQL_SCOPE = "https://database.windows.net/.default";

/** How long the host's identity endpoint has to give a token, its own retries included. */
const IDENTITY_MS = 30_000;

export type SqlServerAuthentication = NonNullable<ConnectionConfiguration["authentication"]>;

/** A token the worker's own Azure identity gives: the place tests stand in for it. */
export type IdentityToken = (clientId: string | undefined) => Promise<string>;

/**
 * The worker host's Azure identity's token for the database: AKS's workload identity where its
 * token file is mounted (`AZURE_FEDERATED_TOKEN_FILE`), else the managed identity of the VM,
 * Container Apps or App Service it runs on. A user-assigned identity is named by its client ID.
 */
export const azureIdentityToken: IdentityToken = async (clientId) => {
  const identity = await import("@azure/identity");
  const credential = process.env.AZURE_FEDERATED_TOKEN_FILE
    ? new identity.WorkloadIdentityCredential(clientId ? { clientId } : {})
    : new identity.ManagedIdentityCredential(clientId ? { clientId } : {});
  let token: { token: string } | null;
  try {
    // A host with no identity endpoint is given up on, not waited for past the task's start.
    token = await credential.getToken(SQL_SCOPE, { abortSignal: AbortSignal.timeout(IDENTITY_MS) });
  } catch (error) {
    // None on this host, as `@azure/identity` says it, or no answer; else refused by Entra.
    const name = (error as Error).name;
    if (name === "CredentialUnavailableError" || name === "AbortError" || name === "TimeoutError")
      throw new AzureIdentityRefused("unavailable");
    throw new AzureIdentityRefused("refused");
  }
  if (!token?.token) throw new AzureIdentityRefused("unavailable");
  return token.token;
};

/**
 * The source a task's process is given, signed in as the worker host's Azure identity where it
 * says so: the worker asks for the token itself, with its own environment, and the task's process
 * is given the token alone, as for a service principal. The task's process sees none of the host's
 * identity settings (`IDENTITY_ENDPOINT`, `AZURE_FEDERATED_TOKEN_FILE`), so a script cannot use
 * them. A managed worker has no identity of its own (decision 0025 §6).
 */
export async function withHostIdentity(
  path: string,
  source: ServedSource,
  allowance: SourceAllowance | undefined,
  identityToken: IdentityToken = azureIdentityToken,
): Promise<ServedSource> {
  if (source.connector !== "sqlserver" || source.signIn.kind !== "azure-identity") return source;
  try {
    if (allowance) throw new AzureIdentityRefused("managed");
    const token = await identityToken(source.signIn.clientId);
    // Said as the identity it is when the database has no user for it.
    return {
      ...source,
      signIn: { kind: "entra-token", token, expiresAt: "", of: "azure-identity" },
    };
  } catch (error) {
    const problem = sourceProblem(path, error);
    throw problem ? new Error(problem.message) : error;
  }
}

/**
 * `tedious`'s sign-in for what the worker was served. A managed worker (one started with an
 * allowance) has no Azure identity of its own: its firewall refuses cloud metadata, by design.
 */
export async function sqlserverSignIn(
  signIn: ServedSqlServerSignIn,
  allowance: SourceAllowance | undefined,
  identityToken: IdentityToken = azureIdentityToken,
): Promise<SqlServerAuthentication> {
  if (signIn.kind === "entra-token")
    return { type: "azure-active-directory-access-token", options: { token: signIn.token } };
  if (signIn.kind === "azure-identity") {
    if (allowance) throw new AzureIdentityRefused("managed");
    return {
      type: "azure-active-directory-access-token",
      options: { token: await identityToken(signIn.clientId) },
    };
  }
  return {
    type: "default",
    options: {
      userName: signIn.user,
      ...(signIn.password !== undefined ? { password: signIn.password } : {}),
    },
  };
}
