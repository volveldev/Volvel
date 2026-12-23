import { isPoolTimeout } from "./pool-stats.js";

/** Node's codes for a server that could not be reached, or that ended the connection. */
const NETWORK = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

/**
 * Whether an error says that the database was away, and nothing about what it was asked: the
 * connection was lost or could not be made (SQLSTATE classes 08 and 57P, the socket's own codes,
 * the driver's words, a pool's wait that ran out), or the server takes no writes, as in a failover
 * (25006). A write that ends this way may have been kept: only its own mark tells.
 */
export function isDatabaseAway(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return (
    (typeof code === "string" &&
      (NETWORK.has(code) || code === "25006" || /^(08|57P)/.test(code))) ||
    isPoolTimeout(error) ||
    (typeof message === "string" &&
      /^(Connection terminated|Client has encountered a connection error)/.test(message))
  );
}
