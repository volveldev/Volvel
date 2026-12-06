/**
 * Which addresses are internal, and what an operator's list lets through despite that (decision
 * 0001, Rule 2). One judgement, used where the control plane reaches a destination a tenant chose
 * (its egress guard, `EGRESS_ALLOW`) and where a worker reads a data source (decision 0018,
 * `WORKER_SOURCE_ALLOW` on the worker host, or `EGRESS_ALLOW` for a worker beside the control
 * plane). Node only: it is not exported from the package's main entry.
 */
import { BlockList, isIP } from "node:net";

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
  ["::", 128],
  ["::1", 128],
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
