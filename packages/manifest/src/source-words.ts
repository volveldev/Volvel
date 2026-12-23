/**
 * What a data source refused, or could not do, in words a person can act on (decision 0018 §3).
 * One list, so that the control plane (an app's rows, a widget, a script's `uses.sources`) and a
 * worker reading a source for an extract say the same thing about the same fault. Each engine's
 * codes are read here: Postgres's SQLSTATEs, and the `code` MySQL's driver (`mysql2`) gives. SQL
 * Server's refusals have their own reading (`source-words-sqlserver.ts`), by the codes only its
 * driver gives.
 */
import { isSqlServerError, sqlserverProblem } from "./source-words-sqlserver.js";

export * from "./source-words-sqlserver.js";

/** A fault of the source's, as an answer: a status for the control plane, a code and the words. */
export interface SourceProblem {
  status: 502 | 504;
  code: "source_unreachable" | "source_refused" | "source_slow";
  message: string;
}

const NETWORK_CODES = [
  "ECONNREFUSED",
  "ENOTFOUND",
  // The name server did not answer: the name is not looked up, and may be right.
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNRESET",
  "EPIPE",
  "PROTOCOL_CONNECTION_LOST",
];

/** The server's certificate could not be checked: Node's codes for it. */
const CERTIFICATE_CODES = [
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
];

/** MySQL's refusals of what its user may do (`mysql2`'s codes). */
const MYSQL_DENIED = [
  "ER_TABLEACCESS_DENIED_ERROR",
  "ER_COLUMNACCESS_DENIED_ERROR",
  "ER_SPECIFIC_ACCESS_DENIED_ERROR",
  "ER_PROCACCESS_DENIED_ERROR",
];

/**
 * The words for what reaching or reading the source `path` failed with, or `undefined` for a
 * fault that is not the source's (a bug, a refusal the caller makes itself).
 */
export function sourceProblem(
  path: string,
  error: unknown,
  /**
   * Where the source was asked for, said when it could not be reached: a worker's extract names
   * it for the builder who reads its run. Left out where the words may reach an app's user.
   */
  at?: { host: string; port: number },
): SourceProblem | undefined {
  if (isSqlServerError(error)) return sqlserverProblem(path, error, at);
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  const message = String((error as { message?: unknown } | null)?.message ?? "");
  const network = NETWORK_CODES.includes(code) || /timeout|terminated/i.test(message);
  // A statement the source cut off is the source's own limit, not an address that is wrong.
  if (
    code === "57014" ||
    code === "25P03" ||
    code === "ER_QUERY_TIMEOUT" ||
    code === "ER_QUERY_INTERRUPTED"
  )
    return {
      status: 504,
      code: "source_slow",
      message: `The data source "${path}" took too long to answer.`,
    };
  if (network)
    return {
      status: 502,
      code: "source_unreachable",
      message: `The data source "${path}" could not be reached${at ? ` at ${at.host}, port ${at.port}` : ""}. Check its address.`,
    };
  // The server asked for a password and none is stored: the address changed, or none was given.
  if (/client password must be a string/i.test(message))
    return {
      status: 502,
      code: "source_refused",
      message: `No password is set for the data source "${path}". Change it and type the password.`,
    };
  // Encrypt is on and the server has no SSL: the driver stops before it connects.
  if (/server does not support SSL/i.test(message))
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" does not accept encrypted connections. Turn Encrypt off for it, or turn SSL on at the server.`,
    };
  // MySQL asked for a password and was given none.
  if (code === "ER_ACCESS_DENIED_ERROR" && /using password: NO/i.test(message))
    return {
      status: 502,
      code: "source_refused",
      message: `No password is set for the data source "${path}". Change it and type the password.`,
    };
  // MySQL is always reached encrypted (decision 0023 §2): its server must offer it.
  if (
    code === "HANDSHAKE_NO_SSL_SUPPORT" ||
    /server does not support secure connection/i.test(message)
  )
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" does not accept encrypted connections, and Volvel reaches MySQL only encrypted. Turn TLS on at the server.`,
    };
  // mysql2 gives Node's refusal of the certificate under a code of its own.
  if (
    CERTIFICATE_CODES.includes(code) ||
    (code === "HANDSHAKE_SSL_ERROR" && /certificate|unable to verify|altnames/i.test(message))
  )
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" sent a certificate that could not be checked: it is signed by itself or by an authority Volvel does not know, or it is for another host name. Change the source to encrypt without checking the certificate, or give the server one that can be checked.`,
    };
  if (code === "ER_HOST_NOT_PRIVILEGED")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" does not let its user connect from Volvel's address.`,
    };
  if (code === "28P01" || code === "28000" || code === "ER_ACCESS_DENIED_ERROR")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" refused the user name or password.`,
    };
  if (code === "3D000" || code === "ER_BAD_DB_ERROR")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" has no database by that name.`,
    };
  // MySQL says this of a database that is not there as well as of one its user may not read.
  if (code === "ER_DBACCESS_DENIED_ERROR")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" has no database by that name that its user may read.`,
    };
  if (code === "42501" || MYSQL_DENIED.includes(code))
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" does not let its user do that.`,
    };
  // A read-only session (#540): the user's default, or a standby.
  if (
    code === "25006" ||
    code === "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION" ||
    code === "ER_OPTION_PREVENTS_STATEMENT"
  )
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" only lets its user read.`,
    };
  return undefined;
}

/**
 * A table or a column an extract names is no longer in the source, or has another type: what
 * the last deploy read of it is out of date.
 */
export function sourceChanged(path: string, table: string): SourceProblem {
  return {
    status: 502,
    code: "source_refused",
    message: `The table ${table} of the data source "${path}", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns.`,
  };
}

/**
 * The source's host is not a host name or an IP address (a path, say): a source is only ever
 * reached over the network, never through a file on the machine that reads it.
 */
export function sourceHostNotTcp(path: string, host: string): SourceProblem {
  return {
    status: 502,
    code: "source_unreachable",
    message: `The data source "${path}" has the host ${host}, which is not a host name or an IP address. Set its host to the database server's name or address.`,
  };
}

/**
 * A managed worker may not reach the source's address: it is private, loopback or link-local,
 * and the setting that would allow it (`WORKER_SOURCE_ALLOW` on the worker host, or
 * `EGRESS_ALLOW` for a worker beside the control plane) does not list it. Names the host the
 * tenant gave, never the address it resolved to.
 */
export function sourceAddressRefused(path: string, host: string, setting: string): SourceProblem {
  return {
    status: 502,
    code: "source_unreachable",
    message: `The data source "${path}" is at ${host}, a private address the worker host does not let workers reach. An operator can allow it with ${setting}.`,
  };
}
