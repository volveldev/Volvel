/**
 * What a data source refused, or could not do, in words a person can act on (decision 0018 §3).
 * One list, so that the control plane (an app's rows, a widget, a script's `uses.sources`) and a
 * worker reading a source for an extract say the same thing about the same fault.
 */

/** A fault of the source's, as an answer: a status for the control plane, a code and the words. */
export interface SourceProblem {
  status: 502 | 504;
  code: "source_unreachable" | "source_refused" | "source_slow";
  message: string;
}

const NETWORK_CODES = ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EHOSTUNREACH", "ECONNRESET"];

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
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  const message = String((error as { message?: unknown } | null)?.message ?? "");
  const network = NETWORK_CODES.includes(code) || /timeout|terminated/i.test(message);
  // A statement the source cut off is the source's own limit, not an address that is wrong.
  if (code === "57014" || code === "25P03")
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
  if (code === "28P01" || code === "28000")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" refused the user name or password.`,
    };
  if (code === "3D000")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" has no database by that name.`,
    };
  if (code === "42501")
    return {
      status: 502,
      code: "source_refused",
      message: `The data source "${path}" does not let its user do that.`,
    };
  // A read-only session (#540): the user's default, or a standby.
  if (code === "25006")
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
