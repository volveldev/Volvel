import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AddressAllow,
  AddressGuard,
  isLoopbackAddress,
  parseAddressAllow,
} from "@volvel/manifest/addresses";
import type { WorkerLog } from "./worker.js";

/** Where a tenant's bound data source is, as a lease names it. */
export interface Reach {
  host: string;
  port: number;
}

/** The nftables table the worker host's start script loads (`deploy/image/volvel-worker-host`). */
const TABLE = "inet volvel_workers";

export interface SlotReachOptions {
  /** WORKER_SOURCE_ALLOW: the private networks and names a source may be opened in. */
  allow: string | undefined;
  /** Loads nft statements. Replaced in tests. */
  nft?: (statements: string) => Promise<void>;
  /** Whether the start script's table is there to add to. Replaced in tests. */
  tableLoaded?: () => Promise<boolean>;
  /** Every address a name has, in both families. Replaced in tests. */
  resolve?: (host: string) => Promise<string[]>;
  /** This machine's own addresses, never opened. Replaced in tests. */
  ownAddresses?: () => string[];
  log?: WorkerLog;
}

/** Runs `nft -f` on statements, through a file only this process may read, as the start script does. */
async function runNft(statements: string): Promise<void> {
  const file = join(tmpdir(), `volvel-worker-reach-${process.pid}-${Date.now()}.nft`);
  await writeFile(file, statements, { mode: 0o600 });
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("nft", ["-f", file], { stdio: ["ignore", "ignore", "pipe"] });
      let said = "";
      child.stderr?.on("data", (chunk) => {
        said += String(chunk);
      });
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(said.trim() || `nft exited with ${code}`)),
      );
    });
  } finally {
    await rm(file, { force: true });
  }
}

const tableLoaded = () =>
  new Promise<boolean>((resolve) => {
    const child = spawn("nft", ["list", "table", ...TABLE.split(" ")], { stdio: "ignore" });
    child.once("error", () => resolve(false));
    child.once("exit", (code) => resolve(code === 0));
  });

async function resolveAll(host: string): Promise<string[]> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) return [bare];
  const found = await lookup(bare, { all: true }).catch(() => []);
  return [...new Set(found.map((one) => one.address))];
}

function machineAddresses(): string[] {
  const own = Object.values(networkInterfaces())
    .flat()
    .map((one) => one?.address)
    .filter((address): address is string => typeof address === "string");
  if (process.env.FLY_PRIVATE_IP) own.push(process.env.FLY_PRIVATE_IP);
  return own;
}

/**
 * Opens a tenant's private data sources to its own worker on the worker host (decision 0018 §4).
 * Each worker runs as a user of its own (a slot), and each user has two sets of its own in the
 * start script's table, of address and port, which a rule ahead of the refusals accepts for that
 * user alone. A set holds the addresses of the sources bound in the worker's tenant that fall
 * inside WORKER_SOURCE_ALLOW, each with its port. It is emptied when the worker exits, before its
 * user is swept and given to another tenant's worker. Loopback and this machine's own addresses
 * are never opened.
 */
export class SlotReach {
  readonly #options: SlotReachOptions;
  readonly #guard: AddressGuard;
  readonly #log: WorkerLog;
  /** Users whose sets and rules are in the table. */
  readonly #made = new Set<number>();
  /** What each user's sets hold now, as nft elements, to load only what changed. */
  readonly #holding = new Map<number, string>();
  #enabled: Promise<boolean> | undefined;
  /** The list as written, which the worker is given to refuse what it lists not first. */
  readonly allow: string;

  constructor(options: SlotReachOptions) {
    this.#options = options;
    this.#log = options.log ?? (() => {});
    this.allow = (options.allow ?? "").trim();
    const parsed = parseAddressAllow(this.allow, "WORKER_SOURCE_ALLOW");
    if (typeof parsed === "string") throw new Error(parsed);
    this.#guard = new AddressGuard(parsed satisfies AddressAllow);
  }

  /** Whether there is a firewall to open anything in: the start script's table, with NET_ADMIN. */
  enabled(): Promise<boolean> {
    this.#enabled ??= (this.#options.tableLoaded ?? tableLoaded)();
    return this.#enabled;
  }

  /** The `address . port` elements of each family that `reach` opens. */
  async elements(reach: readonly Reach[]): Promise<{ v4: string[]; v6: string[] }> {
    const own = new Set((this.#options.ownAddresses ?? machineAddresses)());
    const v4 = new Set<string>();
    const v6 = new Set<string>();
    for (const { host, port } of reach) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      for (const address of await (this.#options.resolve ?? resolveAll)(host)) {
        if (own.has(address) || isLoopbackAddress(address)) continue;
        // Only what the operator listed: a public address is reached already, and anything
        // else private stays refused.
        if (!this.#guard.listed(host, address)) continue;
        (isIP(address) === 6 ? v6 : v4).add(`${address} . ${port}`);
      }
    }
    return { v4: [...v4].sort(), v6: [...v6].sort() };
  }

  /** The statements that make `uid`'s sets hold `found`, making them and their rules the first time. */
  statements(uid: number, found: { v4: string[]; v6: string[] }): string {
    const lines: string[] = [];
    const set4 = `slot${uid}_4`;
    const set6 = `slot${uid}_6`;
    if (!this.#made.has(uid)) {
      lines.push(
        `add set ${TABLE} ${set4} { type ipv4_addr . inet_service; }`,
        `add set ${TABLE} ${set6} { type ipv6_addr . inet_service; }`,
        // Inserted: ahead of the refusals of private addresses, for this user alone.
        `insert rule ${TABLE} workers meta skuid ${uid} ip daddr . tcp dport @${set4} accept`,
        `insert rule ${TABLE} workers meta skuid ${uid} ip6 daddr . tcp dport @${set6} accept`,
      );
    }
    lines.push(`flush set ${TABLE} ${set4}`, `flush set ${TABLE} ${set6}`);
    if (found.v4.length > 0) lines.push(`add element ${TABLE} ${set4} { ${found.v4.join(", ")} }`);
    if (found.v6.length > 0) lines.push(`add element ${TABLE} ${set6} { ${found.v6.join(", ")} }`);
    return `${lines.join("\n")}\n`;
  }

  /**
   * Fills `uid`'s sets with what `reach` opens. Resolves to whether they hold it. A failure is
   * said and leaves less open, never more.
   */
  async open(uid: number, reach: readonly Reach[], fields: Record<string, unknown> = {}) {
    if (!(await this.enabled())) return false;
    const found = await this.elements(reach);
    const key = JSON.stringify(found);
    if (this.#made.has(uid) && this.#holding.get(uid) === key) return true;
    try {
      await (this.#options.nft ?? runNft)(this.statements(uid, found));
      this.#made.add(uid);
      this.#holding.set(uid, key);
      if (found.v4.length + found.v6.length > 0) {
        this.#log("info", "opened a tenant's data sources to its worker", {
          ...fields,
          uid,
          addresses: found.v4.length + found.v6.length,
        });
      }
      return true;
    } catch (error) {
      this.#log("error", "a tenant's data sources could not be opened to its worker", {
        ...fields,
        uid,
        error: (error as Error).message,
      });
      return false;
    }
  }

  /**
   * Empties `uid`'s sets, before its user is given to another tenant. Resolves to whether they
   * are empty: a user whose sets could not be emptied must not be given again.
   */
  async close(uid: number): Promise<boolean> {
    if (!this.#made.has(uid)) return true;
    if (this.#holding.get(uid) === JSON.stringify({ v4: [], v6: [] })) return true;
    try {
      await (this.#options.nft ?? runNft)(this.statements(uid, { v4: [], v6: [] }));
      this.#holding.set(uid, JSON.stringify({ v4: [], v6: [] }));
      return true;
    } catch (error) {
      this.#log(
        "error",
        "a worker's data sources could not be closed: its user is not given again",
        {
          uid,
          error: (error as Error).message,
        },
      );
      return false;
    }
  }
}
