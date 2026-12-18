import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SlotReach } from "./reach.js";

/**
 * The worker host's start script writes the firewall rules a worker's user is held to
 * (HOST-06, D20, #29). It is run here with stand-ins for `nft`, `getent` and `node` that write
 * down what they were given. The rules are one nftables table, loaded at once, matching the
 * worker's user with `meta skuid`: Fly's kernel refused every per-user iptables rule.
 */
const script = fileURLToPath(new URL("../../../deploy/image/volvel-worker-host", import.meta.url));
let dir: string;
const stub = async (name: string, body: string) => {
  await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
  await chmod(join(dir, name), 0o755);
};
/** An `nft` that loads a file by keeping it, and lists what it kept; `refuse` makes it fail a load. */
const nft = (refuse = false) =>
  stub(
    "nft",
    `case "$1 $2" in
  "list tables") exit 0 ;;
  "-f "*) ${refuse ? 'echo "Error: Could not process rule" >&2; exit 1' : `cat "$2" >> "${dir}/loaded"`} ;;
  "list table") cat "${dir}/loaded" 2>/dev/null ;;
esac`,
  );
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "firewall-"));
  await nft();
  await stub(
    "getent",
    `case "$1 $2" in
  "ahostsv6 app.internal") echo "fdaa:0:1::5 STREAM app.internal" ;;
  "ahostsv4 control-plane") echo "172.20.0.2 STREAM control-plane" ;;
  "ahostsv4 api.corp") echo "192.168.9.9 STREAM api.corp" ;;
esac`,
  );
  await stub("node", `echo "node $*" >> "${dir}/started"`);
  await stub("hostname", 'echo "10.9.9.9"');
  await writeFile(join(dir, "resolv.conf"), "nameserver 127.0.0.11\nnameserver fdaa::3\n");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function run(args: string[], env: Record<string, string>) {
  const result = spawnSync("sh", [script, ...args], {
    env: {
      PATH: `${dir}:/usr/bin:/bin`,
      VOLVEL_RESOLV_CONF: join(dir, "resolv.conf"),
      VOLVEL_FIREWALL_FILE: join(dir, "rules.nft"),
      VOLVEL_FIREWALL_REFRESH: "0",
      VOLVEL_FIB_TRIE: join(dir, "no-fib-trie"),
      ...env,
    },
    encoding: "utf8",
  });
  const read = (name: string) => readFile(join(dir, name), "utf8").catch(() => "");
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    rules: await read("loaded"),
    started: (await read("started")).trim(),
  };
}
/** The addresses each set of the table lets workers reach, as last filled: `set: address`. */
const filled = (rules: string) => {
  const last = rules.slice(rules.lastIndexOf("flush set inet volvel_workers plane4"));
  return [...last.matchAll(/add element inet volvel_workers (\w+) \{ ([^}]*) \}/g)].flatMap((one) =>
    (one[2] as string).split(", ").map((address) => `${one[1]}: ${address}`),
  );
};
/** The addresses workers are let reach: every set but this machine's own, which are refused. */
const accepted = (rules: string) =>
  filled(rules)
    .filter((one) => !one.startsWith("own"))
    .map((one) => one.split(": ")[1] as string);
/** The rules of the workers' chain, one a line, in order. */
const chain = (rules: string) => {
  const from = rules.indexOf("  chain workers {");
  return rules
    .slice(from, rules.indexOf("\n  }", from))
    .split("\n")
    .slice(1)
    .map((line) => line.trim());
};

describe("the worker host's firewall rules", () => {
  test("a control plane given with --url, with an IPv6-only name, and an IPv6 name server are accepted (HOST-06)", async () => {
    const { status, rules, started } = await run(["--url", "http://app.internal:8080"], {});
    expect(status).toBe(0);
    // The control plane on its port alone, and each name server on 53 alone (on Fly its address
    // also serves the machines API).
    expect(filled(rules).sort()).toEqual([
      "dns6: fdaa::3",
      "local4: 127.0.0.11",
      "own4: 10.9.9.9",
      "plane6: fdaa:0:1::5",
    ]);
    expect(rules).toContain("ip6 daddr @plane6 tcp dport 8080 accept");
    expect(rules).toContain("ip6 daddr @dns6 meta l4proto { tcp, udp } th dport 53 accept");
    // Only what a worker's process sends is held to the rules. A packet with no socket, such as
    // IPv6 neighbour discovery, never reaches the refusals: on Fly that cut the machine off.
    expect(rules).toMatch(/chain out \{[^}]*meta skuid 10001-10256 jump workers\s*\}/);
    expect(rules).not.toContain("!=");
    const workers = rules.slice(rules.indexOf("chain workers"));
    // Accepted before the private ranges are refused, or the refusal wins.
    expect(workers.indexOf("@allow6 accept")).toBeLessThan(workers.indexOf("fc00::/7"));
    expect(rules).toMatch(/ip6 daddr \{[^}]*fc00::\/7[^}]*\} reject/);
    expect(rules).toMatch(/ip daddr \{[^}]*169\.254\.0\.0\/16[^}]*\} reject/);
    // A table a start before this one left is replaced, not added to.
    expect(rules.indexOf("delete table inet volvel_workers")).toBeLessThan(
      rules.indexOf("table inet volvel_workers {"),
    );
    expect(started).toMatch(/^node .*host-bin\.js --url http:\/\/app\.internal:8080$/);
  });

  test("VOLVEL_URL still names the control plane, and nothing else is opened by default (D20)", async () => {
    const { rules } = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(accepted(rules).sort()).toEqual(["127.0.0.11", "172.20.0.2", "fdaa::3"]);
  });

  test("WORKER_EGRESS_ALLOW opens what it lists for workers, and EGRESS_ALLOW does not (D20)", async () => {
    const { rules } = await run([], {
      VOLVEL_URL: "http://control-plane:8080",
      EGRESS_ALLOW: "10.99.0.0/16",
      WORKER_EGRESS_ALLOW: "10.1.0.0/16, api.corp,fd12::/48",
    });
    expect(accepted(rules)).toEqual(
      expect.arrayContaining(["10.1.0.0/16", "192.168.9.9", "fd12::/48"]),
    );
    expect(rules).not.toContain("10.99.0.0");
  });

  test("a worker reaches a name server on this machine only on port 53, by where it first sent the connection", async () => {
    const { rules } = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    const lines = chain(rules);
    // Docker's name server shares 127.0.0.11 with everything that listens on every address of
    // the worker host. It is open on port 53 alone, as the connection was first sent, and only
    // when Docker moved it: Docker moves the port before these rules see the packet.
    expect(lines).toContain(
      "meta nfproto ipv4 meta l4proto { tcp, udp } ct status dnat ct original ip daddr @local4 ct original proto-dst 53 accept",
    );
    // No set a worker reaches on every port holds a loopback address.
    expect(filled(rules).filter((one) => /^(allow|plane|dns)/.test(one))).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/: (127\.|::1)/)]),
    );
    // Every rule that accepts on every port comes after loopback, link-local and this machine's own
    // addresses are refused.
    const firstOpen = lines.findIndex((line) => /@allow[46] accept/.test(line));
    for (const refused of [
      "fib daddr type { local, broadcast, multicast, anycast } reject",
      "ip daddr { 0.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 224.0.0.0/4, 255.255.255.255 } reject",
      "ip6 daddr { ::/127, fe80::/10, ff00::/8, ::ffff:0:0/96 } reject",
      "ip daddr @own4 reject",
      "ip6 daddr @own6 reject",
    ]) {
      expect(lines.indexOf(refused)).toBeGreaterThan(-1);
      expect(lines.indexOf(refused)).toBeLessThan(firstOpen);
    }
    // And every accept before them names a port.
    for (const line of lines.slice(0, firstOpen)) {
      if (line.endsWith(" accept")) expect(line).toMatch(/(dport \d+|proto-dst 53) accept$/);
    }
  });

  test("a name server on this machine that Docker does not move is refused to workers, and said; with none, nothing needs connection tracking", async () => {
    await writeFile(join(dir, "resolv.conf"), "nameserver ::1\nnameserver 127.0.0.53\n");
    const loopback = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(loopback.status).toBe(0);
    expect(filled(loopback.rules).filter((one) => /: (::1|127\.0\.0\.53)$/.test(one))).toEqual([]);
    expect(loopback.output).toContain(
      "the name server ::1 is on this machine, and workers are refused it",
    );
    expect(loopback.output).toContain(
      "the name server 127.0.0.53 is on this machine, and workers are refused it",
    );
    expect(loopback.rules).not.toContain(" ct ");
    await rm(join(dir, "loaded"));
    await writeFile(join(dir, "resolv.conf"), "nameserver fdaa::3\n");
    const without = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(without.status).toBe(0);
    expect(without.rules).not.toContain(" ct ");
  });

  test("on a kernel without fib, this machine's own and broadcast addresses come from its routing table, and the host says so", async () => {
    // An nft that refuses a table with fib in it, as a kernel without nft_fib does.
    await stub(
      "nft",
      `case "$1 $2" in
  "list tables") exit 0 ;;
  "-f "*) if grep -q " fib " "$2"; then echo "Error: Could not process rule: No such file or directory" >&2; exit 1; fi; cat "$2" >> "${dir}/loaded" ;;
  "list table") cat "${dir}/loaded" 2>/dev/null ;;
esac`,
    );
    await writeFile(
      join(dir, "fib_trie"),
      `Main:
  +-- 0.0.0.0/0 3 0 5
     |-- 0.0.0.0
        /0 universe UNICAST
     +-- 172.22.0.0/16 2 0 2
        +-- 172.22.0.0/30 2 0 2
           |-- 172.22.0.0
              /16 link UNICAST
           |-- 172.22.0.2
              /32 host LOCAL
        |-- 172.22.255.255
           /32 link BROADCAST
`,
    );
    const { status, rules, output } = await run([], {
      VOLVEL_URL: "http://control-plane:8080",
      VOLVEL_FIB_TRIE: join(dir, "fib_trie"),
      WORKER_EGRESS_ALLOW: "172.22.0.0/16",
    });
    expect(status).toBe(0);
    expect(output).toContain("the kernel refused the firewall's fib match");
    expect(chain(rules)).not.toContain(
      "fib daddr type { local, broadcast, multicast, anycast } reject",
    );
    expect(filled(rules)).toEqual(
      expect.arrayContaining(["own4: 172.22.0.2", "own4: 172.22.255.255", "allow4: 172.22.0.0/16"]),
    );
    // The limited broadcast address and multicast stay refused, whatever the list opens.
    expect(chain(rules)).toContain(
      "ip daddr { 0.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 224.0.0.0/4, 255.255.255.255 } reject",
    );
  });

  test("WORKER_EGRESS_ALLOW never opens loopback, link-local or this machine's own addresses", async () => {
    const { rules } = await run([], {
      VOLVEL_URL: "http://control-plane:8080",
      // The machine's own address is 10.9.9.9 (hostname, above).
      WORKER_EGRESS_ALLOW: "0.0.0.0/0, 10.0.0.0/8, ::/0",
    });
    const lines = chain(rules);
    expect(filled(rules)).toContain("own4: 10.9.9.9");
    const open4 = lines.indexOf("ip daddr @allow4 accept");
    expect(lines.indexOf("ip daddr @own4 reject")).toBeLessThan(open4);
    // Broadcast and multicast too, of any network the list covers.
    expect(lines).toContain("fib daddr type { local, broadcast, multicast, anycast } reject");
    expect(
      lines.indexOf("fib daddr type { local, broadcast, multicast, anycast } reject"),
    ).toBeLessThan(open4);
    expect(
      lines.findIndex((line) => line.includes("127.0.0.0/8") && line.endsWith("reject")),
    ).toBeLessThan(open4);
    expect(
      lines.findIndex((line) => line.includes("169.254.0.0/16") && line.endsWith("reject")),
    ).toBeLessThan(open4);
    expect(
      lines.findIndex((line) => line.includes("fe80::/10") && line.endsWith("reject")),
    ).toBeLessThan(lines.indexOf("ip6 daddr @allow6 accept"));
  });

  test("rules that cannot be loaded stop the host: no worker starts without them (#29)", async () => {
    await nft(true);
    const { status, output, started } = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(status).toBe(1);
    expect(output).toContain("could not be loaded");
    expect(started).toBe("");
  });

  test("without NET_ADMIN the host says so and starts, kept by the container's network alone", async () => {
    await stub("nft", "exit 1");
    const { status, output, started } = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(status).toBe(0);
    expect(output).toContain("no NET_ADMIN");
    expect(started).toMatch(/host-bin\.js/);
  });

  test("an address of this machine's own is never allowed, whatever a name answers (#29)", async () => {
    // Fly's app-wide name answers with every machine of the app, the workers' own among them.
    await stub("hostname", 'echo "172.20.0.2"');
    const { rules, output } = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(accepted(rules)).not.toContain("172.20.0.2");
    expect(output).toContain("the control plane's name gives no address yet");
  });

  test("the names are looked up again, and a control plane that moved is followed (#29)", async () => {
    await writeFile(join(dir, "plane"), "172.20.0.2");
    await stub(
      "getent",
      `[ "$1 $2" = "ahostsv4 control-plane" ] && echo "$(cat ${JSON.stringify(join(dir, "plane"))}) STREAM control-plane"; exit 0`,
    );
    const child = spawn("sh", [script], {
      env: {
        PATH: `${dir}:/usr/bin:/bin`,
        VOLVEL_RESOLV_CONF: join(dir, "resolv.conf"),
        VOLVEL_FIREWALL_FILE: join(dir, "rules.nft"),
        VOLVEL_FIREWALL_REFRESH: "1",
        VOLVEL_URL: "http://control-plane:8080",
      },
      stdio: "ignore",
      detached: true,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(accepted(await readFile(join(dir, "loaded"), "utf8"))).toContain("172.20.0.2");
      await writeFile(join(dir, "plane"), "172.20.0.7");
      let now: string[] = [];
      for (let i = 0; i < 40 && !now.includes("172.20.0.7"); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        now = accepted(await readFile(join(dir, "loaded"), "utf8"));
      }
      expect(now).toContain("172.20.0.7");
      expect(now).not.toContain("172.20.0.2");
    } finally {
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {}
    }
  });
});

/**
 * A tenant's private data source is opened to its own worker's user alone (decision 0018 §4):
 * the host adds a set of address and port for each user to the start script's table, and a rule
 * for that user ahead of the refusals. Tried on the real rules with NET_ADMIN in Docker (#519).
 */
describe("a tenant's data sources, opened to its own worker (decision 0018)", () => {
  const reachFor = (allow: string) =>
    new SlotReach({
      allow,
      tableLoaded: async () => true,
      nft: async () => {},
      resolve: async (host) =>
        ({ "records.corp": ["10.20.0.5", "fd20::5"], "self.internal": ["10.9.9.9"] })[host] ?? [
          host,
        ],
      ownAddresses: () => ["10.9.9.9"],
    });

  test("the host's statements name the start script's own table and chain, ahead of its refusals", async () => {
    const { rules } = await run([], { VOLVEL_URL: "http://control-plane:8080" });
    expect(rules).toContain("table inet volvel_workers {");
    expect(rules).toContain("  chain workers {");
    const statements = reachFor("10.20.0.0/16").statements(10001, {
      v4: ["10.20.0.5 . 5432"],
      v6: [],
    });
    // `insert` puts the user's rule first in the chain: an `add` would come after the refusals.
    expect(statements).toContain(
      "insert rule inet volvel_workers workers meta skuid 10001 ip daddr . tcp dport @slot10001_4 accept",
    );
    expect(statements).not.toMatch(/^add rule/m);
    expect(statements).toContain(
      "add element inet volvel_workers slot10001_4 { 10.20.0.5 . 5432 }",
    );
  });

  test("only what WORKER_SOURCE_ALLOW lists is opened, on the source's port; never loopback or the machine's own", async () => {
    const reach = reachFor("10.20.0.0/16, fd20::/16, self.internal, 127.0.0.0/8");
    const found = await reach.elements([
      { host: "records.corp", port: 5432 },
      // Private and not listed: stays refused.
      { host: "10.99.0.1", port: 5432 },
      // Public: reached already, nothing to open.
      { host: "203.0.114.7", port: 5432 },
      // Listed, but loopback, or this machine's own address, is never opened.
      { host: "127.0.0.1", port: 5432 },
      { host: "self.internal", port: 5432 },
    ]);
    expect(found).toEqual({ v4: ["10.20.0.5 . 5432"], v6: ["fd20::5 . 5432"] });
  });

  test("a worker of one pool is refused another pool's source: its lease carries only its own pool's (decision 0024 §8)", async () => {
    const reach = reachFor("10.20.0.0/16");
    // `sourceReach(db, tenant, pool)` on the control plane: the clinic's source is read by the
    // pool `clinic`, the lab's by `lab`. A lease is for one worker, of one pool.
    const clinic = { host: "10.20.0.5", port: 1433 };
    const lab = { host: "10.20.0.6", port: 5432 };
    const forClinic = await reach.elements([clinic]);
    const forLab = await reach.elements([lab]);
    expect(forClinic.v4).toEqual(["10.20.0.5 . 1433"]);
    expect(forLab.v4).toEqual(["10.20.0.6 . 5432"]);
    // Each worker's user is accepted only for its own set: the lab's worker never reaches the clinic.
    const statements = reach.statements(10002, forLab);
    expect(statements).toContain(
      "add element inet volvel_workers slot10002_4 { 10.20.0.6 . 5432 }",
    );
    expect(statements).not.toContain("10.20.0.5");
  });

  test("two tenants' workers on one host never share a set, and an exit empties its user's", () => {
    const reach = reachFor("10.20.0.0/16");
    const one = reach.statements(10001, { v4: ["10.20.0.5 . 5432"], v6: [] });
    const other = reach.statements(10002, { v4: [], v6: [] });
    expect(one).toContain("@slot10001_4");
    expect(one).not.toContain("slot10002");
    expect(other).toContain("meta skuid 10002 ip daddr . tcp dport @slot10002_4 accept");
    expect(other).not.toContain("add element");
    expect(other).toContain("flush set inet volvel_workers slot10002_4");
  });

  test("a list the host cannot read stops it, rather than opening more or less than meant", () => {
    expect(() => new SlotReach({ allow: "10.20.0.0/33" })).toThrow(
      "WORKER_SOURCE_ALLOW has an entry that is not a network: 10.20.0.0/33.",
    );
  });
});
