import { isIP } from "node:net";

/** An address with a port after it, where that is certain: a bare IPv6 address has no port. */
const WITH_PORT = /^(?:\[([^\]]+)\]|(\d+\.\d+\.\d+\.\d+))(?::\d{1,5})?$/;

/**
 * The address a record of who called holds: the whole address in what the server or a proxy says
 * of the caller, without a port and without the zone of a link. An IPv4 address that is written as
 * an IPv6 one is written as itself. Undefined when there is no address in it.
 */
export function callerAddress(said: string | null | undefined): string | undefined {
  const parts = WITH_PORT.exec(said ?? "");
  const [plain = ""] = (parts?.[1] ?? parts?.[2] ?? said ?? "").split("%");
  const address = plain.replace(/^::ffff:(?=\d+\.)/i, "");
  return isIP(address) ? address : undefined;
}
