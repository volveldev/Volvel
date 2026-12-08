/**
 * What a SQL Server source refused, in `sourceProblem`'s words (decision 0023 §3), never the
 * driver's own message (POLISH-009). `tedious` says what went wrong in its `code` (`ELOGIN`,
 * `ESOCKET`, `ETIMEOUT`, `EREQUEST`) and, for the server's refusals, the server's error `number`.
 * A refused sign-in carries the server's first number when the reader kept it (a database that
 * cannot be opened is `4060`, then `18456`); `tedious` itself keeps only the last.
 */
import type { SourceProblem } from "./source-words.js";

/** The server's numbers for a statement its user may not run. */
const DENIED = new Set([229, 230, 262, 297, 300, 916]);
/** A certificate Node would not trust, by its error's code. */
const CERTIFICATE =
  /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS_CERT_ALTNAME_INVALID/;

interface TediousError {
  code?: unknown;
  number?: unknown;
  message?: unknown;
  cause?: { code?: unknown; message?: unknown; errors?: { code?: unknown }[] } | undefined;
  /** The sign-in's kind, kept by whoever signed in (decision 0025): it says what a `18456` means. */
  signIn?: unknown;
  /** `EENTRA`: Entra's own number for a refusal (`AADSTS7000215` is 7000215), or why there was none. */
  entra?: unknown;
  /** `EENTRA`, `EAZUREIDENTITY`: why, when Entra's number does not say. */
  reason?: unknown;
  /** `EENTRA` for a certificate that ran out: when. */
  notAfter?: unknown;
}

/**
 * Why a token for a SQL Server could not be had from Microsoft Entra ID (decision 0025 §3): the
 * error the control plane throws, which `sqlserverProblem` reads into words. Never Entra's
 * description, which carries trace IDs and times; its number says what went wrong.
 */
export class EntraRefused extends Error {
  readonly code = "EENTRA";
  constructor(
    /** Entra's number (`AADSTS90002` is 90002), or null when it gave none. */
    readonly entra: number | null,
    /**
     * When Entra was not asked, or did not answer: `unreachable`; `expired`, a certificate that
     * ran out; `missing`, no secret or certificate is stored.
     */
    readonly reason?: "unreachable" | "expired" | "missing" | undefined,
    readonly notAfter?: string | undefined,
  ) {
    super(
      entra !== null
        ? `Microsoft Entra ID refused the sign-in: AADSTS${entra}.`
        : "Microsoft Entra ID could not be asked for a token.",
    );
    this.name = "EntraRefused";
  }
}

/**
 * Why the worker's own Azure identity gave no token (decision 0025 §6): on a managed worker,
 * which has none; on a host where none is available; or refused by Entra.
 */
export class AzureIdentityRefused extends Error {
  readonly code = "EAZUREIDENTITY";
  constructor(readonly reason: "managed" | "unavailable" | "refused") {
    super(`The worker's Azure identity gave no token (${reason}).`);
    this.name = "AzureIdentityRefused";
  }
}

/** The address of Entra's token service, as the operators' docs name it. */
const ENTRA_HOST = "login.microsoftonline.com";

/** What Microsoft Entra ID refused, by its number, in words (decision 0025 §3). */
function entraWords(path: string, found: TediousError): string {
  const entra = typeof found.entra === "number" ? found.entra : null;
  if (found.reason === "unreachable")
    return `Microsoft Entra ID's token service (${ENTRA_HOST}) could not be reached from the instance, so the data source "${path}" could not be signed in to. If the instance's outbound traffic is filtered, an operator allows ${ENTRA_HOST} on port 443.`;
  if (found.reason === "missing")
    return `No client secret or certificate is set for the data source "${path}". Change it and give one.`;
  if (found.reason === "expired")
    return `The certificate of the data source "${path}" ran out${typeof found.notAfter === "string" ? ` on ${found.notAfter.slice(0, 10)}` : ""}. Make a new one, upload it to the app registration, and change the source to give it.`;
  if (entra === 90002 || entra === 900023)
    return `Microsoft Entra ID has no tenant by the tenant ID of the data source "${path}". Check the tenant (directory) ID on the app registration's overview.`;
  if (entra === 700016)
    return `The tenant of the data source "${path}" has no app with its client ID. Check the application (client) ID, and that the app is registered in that tenant.`;
  if (entra === 7000215)
    return `Microsoft Entra ID refused the client secret of the data source "${path}": it is not one of the app's secrets. Copy the secret's value, not its ID, and change the source.`;
  if (entra === 7000222)
    return `The client secret of the data source "${path}" has expired. Make a new one under the app registration's Certificates & secrets, and change the source to give it.`;
  if (entra === 700027 || entra === 700024)
    return `Microsoft Entra ID does not take the certificate of the data source "${path}": it is not uploaded to the app registration, or it has been removed. Upload it under Certificates & secrets, or change the source to give another.`;
  if (entra === 7000112)
    return `The app of the data source "${path}" is turned off in its tenant. Ask the tenant's administrator to turn it on.`;
  return `Microsoft Entra ID refused to sign in the data source "${path}"${entra !== null ? ` (AADSTS${entra})` : ""}. Check its tenant ID, client ID and secret or certificate.`;
}

/** What the worker's own Azure identity could not do, in words (decision 0025 §6). */
function azureIdentityWords(path: string, reason: unknown): string {
  if (reason === "managed")
    return `The data source "${path}" signs in with the worker's Azure identity, which needs a worker of your own running in Azure. Managed workers have none.`;
  if (reason === "unavailable")
    return `The data source "${path}" signs in with the worker's Azure identity, and none is available on this worker's host. Run the worker on an Azure VM, in AKS or in Container Apps with a managed identity assigned, and give its client ID if it is a user-assigned one.`;
  return `Microsoft Entra ID refused a token to the worker's Azure identity for the data source "${path}". Check that the identity is assigned to the worker's host, and the client ID if it is a user-assigned one.`;
}

/** What a `18456` means for a sign-in that is not a SQL login: Entra signed it in, the database did not. */
function noUserWords(path: string, signIn: unknown): string {
  const who =
    signIn === "azure-identity"
      ? "the worker's Azure identity (the VM's, or the user-assigned identity's, name)"
      : "its app (the app registration's name)";
  return `The database of the data source "${path}" refused the sign-in: it has no user for ${who}, or the database is not there. An administrator runs CREATE USER [<name>] FROM EXTERNAL PROVIDER in it, then ALTER ROLE db_datareader ADD MEMBER [<name>].`;
}

/**
 * How a SQL Server read is one moment (decision 0023 §5), as the run record keeps it: snapshot
 * isolation; read committed snapshot, where each statement is one moment; or read committed,
 * where a copy may mix rows changed during it.
 */
export type SqlServerIsolation = "snapshot" | "read committed snapshot" | "read committed";

/**
 * What the source page and an extract's run say of a SQL Server database that allows neither
 * snapshot read: the copy runs, and may mix rows changed during it (owner, 2026-12-07). The one
 * sentence, with what to ask of the database's administrator; the platform never sets it.
 */
export function noSnapshotWords(database?: string): string {
  const name = database ? `[${database.replaceAll("]", "]]")}]` : "<database>";
  return `This database does not allow snapshot reads, so a copy may mix rows changed during it. Ask its administrator to allow them: ALTER DATABASE ${name} SET ALLOW_SNAPSHOT_ISOLATION ON.`;
}

/** Whether an error is `tedious`'s, by the codes only it gives. */
export function isSqlServerError(error: unknown): boolean {
  const code = String((error as TediousError | null)?.code ?? "");
  return [
    "ELOGIN",
    "ESOCKET",
    "ETIMEOUT",
    "EREQUEST",
    "ECLOSE",
    "ECANCEL",
    "EINSTLOOKUP",
    // Before the sign-in: a token Entra or the worker's Azure identity would not give (decision 0025).
    "EENTRA",
    "EAZUREIDENTITY",
  ].includes(code);
}

/** The words for what a SQL Server source refused, or `undefined` for a fault that is not the source's. */
export function sqlserverProblem(
  path: string,
  error: unknown,
  at?: { host: string; port: number },
): SourceProblem | undefined {
  const found = (error ?? {}) as TediousError;
  const code = String(found.code ?? "");
  const number = typeof found.number === "number" ? found.number : undefined;
  const message = String(found.message ?? "");
  const cause = found.cause;
  const causeCodes = [
    String(cause?.code ?? ""),
    ...(cause?.errors ?? []).map((one) => String(one.code ?? "")),
  ].join(" ");
  const refused = (words: string): SourceProblem => ({
    status: 502,
    code: "source_refused",
    message: words,
  });
  const unreachable: SourceProblem = {
    status: 502,
    code: "source_unreachable",
    message: `The data source "${path}" could not be reached${at ? ` at ${at.host}, port ${at.port}` : ""}. Check its address and port: a named instance of SQL Server is reached by its own port.`,
  };
  const slow: SourceProblem = {
    status: 504,
    code: "source_slow",
    message: `The data source "${path}" took too long to answer.`,
  };

  if (code === "EENTRA") return refused(entraWords(path, found));
  if (code === "EAZUREIDENTITY") return refused(azureIdentityWords(path, found.reason));
  if (code === "ELOGIN") {
    const entra = found.signIn !== undefined && found.signIn !== "sql-login";
    // Signed in to Entra, and the database has no user for it (or is not there for it).
    if (entra && (number === 18456 || number === 4060 || number === undefined))
      return refused(noUserWords(path, found.signIn));
    if (number === 4060)
      return refused(
        `The data source "${path}" has no database by that name, or its SQL login may not open it.`,
      );
    if (number === 18486)
      return refused(`The SQL login of the data source "${path}" is locked out at the server.`);
    if (number === 18487 || number === 18488)
      return refused(
        `The password of the SQL login of the data source "${path}" has expired or must be changed at the server.`,
      );
    if (number === 18452)
      return refused(
        `The data source "${path}" takes only Windows sign-ins, which Volvel does not use. Ask its administrator to allow SQL logins (mixed mode) and make one for Volvel or, for a server in Azure or joined to Azure Arc, to give Volvel a Microsoft Entra ID sign-in.`,
      );
    return refused(`The data source "${path}" refused the SQL login or its password.`);
  }
  if (code === "ESOCKET" || code === "ETIMEOUT" || code === "ECLOSE") {
    if (CERTIFICATE.test(causeCodes) || /certificate/i.test(message))
      return refused(
        `The data source "${path}" has a certificate that could not be checked: it signs its own, or an authority Volvel does not know signed it. Choose not to check the certificate under Change, or give the server a certificate a public authority signed.`,
      );
    if (/encrypt/i.test(message))
      return refused(
        `The data source "${path}" does not offer encrypted connections, which Volvel always uses for SQL Server. Ask its administrator to give the server a certificate.`,
      );
    // A statement the server or the request's limit cut off, not an address that is wrong.
    if (code === "ETIMEOUT" && /request/i.test(message)) return slow;
    // Refused, not found, timed out, reset: the address, the port, or the network between.
    return unreachable;
  }
  if (code === "ECANCEL") return slow;
  if (number !== undefined) {
    if (DENIED.has(number))
      return refused(`The data source "${path}" does not let its user do that.`);
    // A lock it waited for was held past the reader's limit.
    if (number === 1222) return slow;
    if (number === 3952)
      return refused(
        `The data source "${path}" stopped allowing snapshot reads during the read. Run it again.`,
      );
    if (number === 3960 || number === 3961)
      return refused(
        `A table of the data source "${path}" was changed while it was read. Run it again.`,
      );
    if (number === 3906)
      return refused(`The data source "${path}" is a database that may only be read.`);
  }
  return undefined;
}
