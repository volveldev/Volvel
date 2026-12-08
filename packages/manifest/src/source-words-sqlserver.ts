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
  return ["ELOGIN", "ESOCKET", "ETIMEOUT", "EREQUEST", "ECLOSE", "ECANCEL", "EINSTLOOKUP"].includes(
    code,
  );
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

  if (code === "ELOGIN") {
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
        `The data source "${path}" takes only Windows sign-ins. Ask its administrator to allow SQL logins (mixed mode).`,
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
