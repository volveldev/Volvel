/**
 * Which addresses are internal, and what an operator's list lets through despite that (decision
 * 0001, Rule 2). One judgement, used where the control plane reaches a destination a tenant chose
 * (its egress guard, `EGRESS_ALLOW`) and where a worker reads a data source (decision 0018,
 * `WORKER_SOURCE_ALLOW` on the worker host, or `EGRESS_ALLOW` for a worker beside the control
 * plane). Node only: it is not exported from the package's main entry.
 */
import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP, type LookupFunction, Socket, type TcpSocketConnectOpts } from "node:net";
import { isSourceHost } from "./source-connectors.js";

const internal = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  internal.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  // IPv4-compatible (`::127.0.0.1`, which holds `::` and `::1`) and IPv4-translated
  // (`::ffff:0:127.0.0.1`): retired forms that carry an IPv4 address, refused whatever it is.
  ["::", 96],
  ["::ffff:0:0:0", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
  // Ways an IPv4 address, private or not, is carried in IPv6: NAT64 (both ranges), 6to4,
  // Teredo. A network that translates them reaches what they name. Site-local is retired.
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["2001::", 32],
  ["fec0::", 10],
] as const) {
  internal.addSubnet(network, prefix, "ipv6");
}

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

/** What an operator allows despite the rules: networks (CIDRs) and host names. */
export interface AddressAllow {
  networks: string[];
  hosts: string[];
}

/**
 * Reads a comma-separated list of CIDRs and host names, as `EGRESS_ALLOW`, `WORKER_EGRESS_ALLOW`
 * and `WORKER_SOURCE_ALLOW` are written. Answers the words of the first entry that is neither,
 * naming `setting`.
 */
export function parseAddressAllow(
  value: string | undefined,
  setting: string,
): AddressAllow | string {
  const allow: AddressAllow = { networks: [], hosts: [] };
  for (const raw of (value ?? "").split(",")) {
    const entry = raw.trim();
    if (!entry) continue;
    const [address, bits] = entry.split("/") as [string, string | undefined];
    const family = isIP(address);
    if (family !== 0) {
      const max = family === 6 ? 128 : 32;
      const prefix = bits === undefined ? max : Number(bits);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) {
        return `${setting} has an entry that is not a network: ${entry}.`;
      }
      allow.networks.push(`${address}/${prefix}`);
    } else if (bits === undefined && /^[a-z0-9.-]+$/i.test(entry)) {
      allow.hosts.push(entry.toLowerCase());
    } else {
      return `${setting} has an entry that is neither a network nor a host name: ${entry}.`;
    }
  }
  return allow;
}

/** The 16 bytes of an IPv6 address, as `isIP` has accepted it (it may end in a dotted IPv4). */
function ipv6Bytes(address: string): number[] {
  let text = address.toLowerCase().split("%")[0] ?? "";
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [, head, a, b, c, d] = dotted as unknown as [string, string, ...string[]];
    const hex = (x: string, y: string) => (Number(x) * 256 + Number(y)).toString(16);
    text = `${head}${hex(a as string, b as string)}:${hex(c as string, d as string)}`;
  }
  const [left = "", right] = text.split("::") as [string, string | undefined];
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = groups(left);
  const tail = right === undefined ? [] : groups(right);
  const words = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  return words.flatMap((word) => {
    const value = Number.parseInt(word as string, 16);
    return [value >> 8, value & 255];
  });
}

/** An IPv4 address carried in an IPv6 one (mapped, or NAT64), judged by its bits, or none. */
function embeddedIpv4(address: string): string | undefined {
  const bytes = ipv6Bytes(address);
  const zeros = bytes.slice(0, 10).every((byte) => byte === 0);
  const mapped = zeros && bytes[10] === 255 && bytes[11] === 255;
  const nat64 =
    bytes[0] === 0 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0);
  return mapped || nat64 ? bytes.slice(12).join(".") : undefined;
}

/** Whether an address is loopback, private, link-local, shared or reserved. */
export function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  const inner = family === 6 ? embeddedIpv4(address) : undefined;
  if (inner && internal.check(inner, "ipv4")) return true;
  return internal.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** Whether an address is loopback, in either family or carried in IPv6. */
export function isLoopbackAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  const inner = family === 6 ? embeddedIpv4(address) : undefined;
  if (inner) return loopback.check(inner, "ipv4");
  return loopback.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** A judge of addresses: internal ones are refused unless an operator's list names them. */
export class AddressGuard {
  readonly #networks = new BlockList();
  readonly #hosts: Set<string>;

  constructor(allow: AddressAllow = { networks: [], hosts: [] }) {
    for (const network of allow.networks) {
      const [address, bits] = network.split("/") as [string, string | undefined];
      const family = isIP(address) === 6 ? "ipv6" : "ipv4";
      this.#networks.addSubnet(address, Number(bits ?? (family === "ipv6" ? 128 : 32)), family);
    }
    this.#hosts = new Set(allow.hosts.map((host) => host.toLowerCase()));
  }

  /** Whether `address` is inside one of the operator's networks, or `host` is one of its names. */
  listed(host: string, address: string): boolean {
    if (this.#hosts.has(host.toLowerCase())) return true;
    const family = isIP(address);
    if (family === 0) return false;
    const inner = family === 6 ? embeddedIpv4(address) : undefined;
    // The operator's networks are checked against the IPv4 address a mapped form carries.
    return inner
      ? this.#networks.check(inner, "ipv4")
      : this.#networks.check(address, family === 6 ? "ipv6" : "ipv4");
  }

  /** Whether `address`, which `host` resolved to, may be reached. */
  allows(host: string, address: string): boolean {
    if (this.listed(host, address)) return true;
    if (isIP(address) === 0) return false;
    return !isInternalAddress(address);
  }
}

/**
 * Judges one address a connection is about to use: nothing when it may be reached, or the error
 * that refuses it. `host` is the name the address was resolved from, or the address itself.
 */
export type AddressCheck = (host: string, address: string) => Error | undefined;

/**
 * A DNS lookup that answers only addresses `check` lets through. Given to a connection, it makes
 * the connection itself refuse the others: the address checked is the address connected to.
 */
export function checkedLookup(check: AddressCheck): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      const list = addresses as { address: string; family: number }[];
      const refusal =
        list.length === 0
          ? check(hostname, hostname)
          : list.map((one) => check(hostname, one.address)).find(Boolean);
      if (list.length === 0 || refusal) {
        return callback(
          (refusal ?? new Error(`${hostname} has no address.`)) as NodeJS.ErrnoException,
          "",
          0,
        );
      }
      if ((options as { all?: boolean }).all) {
        return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
      }
      const first = list[0] as { address: string; family: number };
      callback(null, first.address, first.family);
    });
  };
}

/** Why a connection that is not to a host name or an address over TCP is not made. */
export class NotTcpHost extends Error {
  constructor(readonly host: string) {
    super(`${host} is not a host name or an IP address.`);
    this.name = "NotTcpHost";
  }
}

/** Fails `socket` with `error` once its caller has had the chance to listen for it. */
function refuseLater(socket: Socket, error: Error): Socket {
  process.nextTick(() => socket.destroy(error));
  return socket;
}

/**
 * Connects `socket` over TCP to `host` and `port`, through `check` when there is one: a name is
 * resolved by `checkedLookup`, and an address is checked as it is, since Node never looks one up.
 * A host that is not a name or an address (a path, which drivers read as a Unix socket) is
 * refused. A refusal comes as the socket's `error`, as a refused connection would.
 */
function connectThrough(
  socket: Socket,
  connect: (options: TcpSocketConnectOpts) => Socket,
  host: string,
  port: number,
  check: AddressCheck | undefined,
): Socket {
  const refuse = (error: Error) => refuseLater(socket, error);
  if (!isSourceHost(host)) return refuse(new NotTcpHost(String(host)));
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    const refusal = check?.(bare, bare);
    return refusal ? refuse(refusal) : connect({ host: bare, port });
  }
  return connect({ host, port, ...(check ? { lookup: checkedLookup(check) } : {}) });
}

/**
 * The one way a data source's connection is opened, on the control plane and on a worker: a TCP
 * socket to `to`, every address it uses judged by `check` (redirects included, when a driver
 * connects again through here).
 */
export function checkedConnect(
  to: { host: string; port: number },
  check: AddressCheck | undefined,
): Socket {
  const socket = new Socket();
  return connectThrough(socket, (options) => socket.connect(options), to.host, to.port, check);
}

/**
 * A connector for a driver that asks for a connected socket, as `tedious` does: to `at`, or to
 * where the driver says (a SQL Server's redirect names another server), through `checkedConnect`.
 */
export function checkedConnector(
  at: { host: string; port: number },
  check: AddressCheck | undefined,
): (to?: { host: string; port: number }) => Promise<Socket> {
  return (to) =>
    new Promise<Socket>((resolve, reject) => {
      const socket = checkedConnect(to ? { host: to.host, port: to.port } : at, check);
      socket.once("connect", () => {
        socket.removeAllListeners("error");
        resolve(socket);
      });
      socket.once("error", reject);
    });
}

/**
 * A socket for a driver that makes the socket first and connects it later with `(port, host)`, as
 * `pg` does. It connects through `checkedConnect`'s rules, and refuses any other kind of connect:
 * `pg` connects to a host that starts with `/` with one path, a Unix socket.
 */
export function checkedSocket(check: AddressCheck | undefined): () => Socket {
  return () => {
    const socket = new Socket();
    const connect = socket.connect.bind(socket) as (options: TcpSocketConnectOpts) => Socket;
    (socket as unknown as { connect: (...args: unknown[]) => Socket }).connect = (
      ...args: unknown[]
    ) =>
      typeof args[0] === "number" && typeof args[1] === "string"
        ? connectThrough(socket, connect, args[1], args[0], check)
        : refuseLater(socket, new NotTcpHost(String(args[0])));
    return socket;
  };
}
