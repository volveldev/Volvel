import { type spawn as Spawn, spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { WorkerHost } from "./host.js";
import { type Reach, SlotReach } from "./reach.js";

const TOKEN = "host-token-".padEnd(40, "x");
let scratch: string;
let server: Server;
let url: string;
let leases: {
  id: string;
  tenantId: string;
  token: string;
  idleExitSeconds: number;
  reach?: Reach[];
}[];
/** What `/leases/:id/reach` answers. */
let reachNow: Reach[] = [];
let ended: string[];
let routeOff = false;
let asked = 0;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "worker-host-"));
  leases = [{ id: "lease-1", tenantId: "tenant-1", token: "vxw_tenant-1", idleExitSeconds: 7 }];
  ended = [];
  routeOff = false;
  asked = 0;
  server = createServer((request, response) => {
    asked += 1;
    if (routeOff) {
      // As a control plane whose MANAGED_WORKERS is not host answers: the route is not there.
      response.statusCode = 404;
      return response.end();
    }
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.statusCode = 401;
      return response.end();
    }
    if (request.url === "/api/v1/worker-host/lease") {
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify({ lease: leases.shift() ?? null }));
    }
    if (/^\/api\/v1\/worker-host\/leases\/[^/]+\/reach$/.test(request.url ?? "")) {
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify({ reach: reachNow }));
    }
    const done = /^\/api\/v1\/worker-host\/leases\/([^/]+)\/ended$/.exec(request.url ?? "");
    if (done) {
      ended.push(done[1] as string);
      response.statusCode = 204;
      return response.end();
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

/** A stand-in for the worker: writes what it was given, and exits. */
async function fakeWorker(): Promise<string> {
  const bin = join(scratch, "worker.mjs");
  await writeFile(
    bin,
    `import { writeFileSync } from "node:fs";
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  writeFileSync(${JSON.stringify(join(scratch, "seen.json"))}, JSON.stringify({
    args: process.argv.slice(2), stdin: input, env: process.env, uid: process.getuid(),
  }));
});
`,
  );
  return bin;
}

const self = () => ({ uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 });

describe("the worker host", () => {
  test("starts a worker for each lease, with the tenant's credential on its input and nothing of its own", async () => {
    process.env.WORKER_HOST_TOKEN = TOKEN;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: self(),
      workerBin: await fakeWorker(),
      leaseWaitSeconds: 0,
    });
    const running = host.run();
    for (let i = 0; i < 100 && ended.length === 0; i++) await sleep(50);
    await host.stop(1);
    await running;
    delete process.env.WORKER_HOST_TOKEN;

    const seen = JSON.parse(await readFile(join(scratch, "seen.json"), "utf8"));
    expect(seen.args).toEqual(["--token-stdin"]);
    expect(seen.stdin).toBe("vxw_tenant-1\n");
    expect(seen.env.VOLVEL_URL).toBe(url);
    expect(seen.env.VOLVEL_WORKER_IDLE_EXIT).toBe("7");
    // The host's token never reaches a worker.
    expect(JSON.stringify(seen.env)).not.toContain(TOKEN);
    expect(seen.env.WORKER_HOST_TOKEN).toBeUndefined();
    // When the worker exits, its lease is said to be over.
    expect(ended).toEqual(["lease-1"]);
  });

  test("a refused token stops the host", async () => {
    const host = new WorkerHost({
      url,
      token: "wrong",
      user: self(),
      workerBin: await fakeWorker(),
      leaseWaitSeconds: 0,
    });
    expect(await host.run()).toBe("refused");
    expect(host.running).toBe(0);
  });

  test("each worker alive has a user and a private directory of its own (HOST-03)", async () => {
    leases = [
      { id: "a", tenantId: "t-a", token: "vxw_a", idleExitSeconds: 1 },
      { id: "b", tenantId: "t-b", token: "vxw_b", idleExitSeconds: 1 },
      { id: "c", tenantId: "t-c", token: "vxw_c", idleExitSeconds: 1 },
    ];
    // This test cannot switch users, so it records what it was asked to start, and
    // starts the worker as itself. A worker that stays until told to exit holds its user.
    const started: { uid: number; gid: number; home: string; tmp: string; cwd: string }[] = [];
    const modes: number[] = [];
    const bin = join(scratch, "stay.mjs");
    await writeFile(
      bin,
      "process.stdin.resume(); process.once('SIGTERM', () => process.exit(0)); setTimeout(() => process.exit(0), 700);",
    );
    const own = self();
    const recording = ((command: string, args: string[], options: Record<string, unknown>) => {
      const env = options.env as Record<string, string>;
      started.push({
        uid: options.uid as number,
        gid: options.gid as number,
        home: env.HOME as string,
        tmp: env.TMPDIR as string,
        cwd: options.cwd as string,
      });
      void stat(env.HOME as string).then((info) => modes.push(info.mode & 0o777));
      const { uid: _uid, gid: _gid, ...rest } = options;
      return spawn(command, args, { ...rest, uid: own.uid, gid: own.gid } as never);
    }) as unknown as typeof Spawn;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: { uid: 20000, gid: 30000, count: 3 },
      scratchRoot: scratch,
      spawn: recording,
      workerBin: bin,
      leaseWaitSeconds: 0,
      maxWorkers: 3,
    });
    const running = host.run();
    // A directory's mode is read after its worker starts, so wait for both.
    for (let i = 0; i < 100 && (started.length < 3 || modes.length < 3); i++) await sleep(50);
    expect(started.map((one) => one.uid)).toEqual([20000, 20001, 20002]);
    expect(started.map((one) => one.gid)).toEqual([30000, 30001, 30002]);
    expect(new Set(started.map((one) => one.home)).size).toBe(3);
    for (const one of started) {
      expect(one.tmp).toBe(one.home);
      expect(one.cwd).toBe(one.home);
      expect(one.home.startsWith(scratch)).toBe(true);
    }
    expect(modes).toEqual([0o700, 0o700, 0o700]);
    // When a worker is gone, so is its directory, and its user is the next one's.
    for (let i = 0; i < 100 && ended.length < 3; i++) await sleep(50);
    await host.stop(1);
    await running;
    for (const one of started) await expect(stat(one.home)).rejects.toThrow(/ENOENT/);
    expect(ended.sort()).toEqual(["a", "b", "c"]);
  });

  test.skipIf(process.platform !== "linux" || spawnSync("cc", ["--version"]).status !== 0)(
    "a worker started through volvel-confine, and the scripts it starts, cannot make an abstract unix socket or System V memory",
    async () => {
      const confine = join(scratch, "volvel-confine");
      const source = fileURLToPath(
        new URL("../../../deploy/image/volvel-confine.c", import.meta.url),
      );
      expect(spawnSync("cc", ["-O2", "-o", confine, source]).status).toBe(0);
      leases = [{ id: "a", tenantId: "t-a", token: "vxw_a", idleExitSeconds: 1 }];
      const bin = join(scratch, "tries.cjs");
      await writeFile(
        bin,
        `const net = require("node:net");
const { spawnSync } = require("node:child_process");
process.stdin.resume();
net.createServer().listen("\\0volvel-host-test").on("error", (error) => {
  console.log("worker abstract " + error.code);
  const script = spawnSync(process.execPath, ["-e", "require('node:net').connect('\\\\0volvel-host-test').on('error', (e) => console.log('script connect ' + e.code))"], { encoding: "utf8" });
  console.log(script.stdout.trim());
  const shm = spawnSync("ipcmk", ["-M", "4096"], { encoding: "utf8" });
  console.log("worker shmget " + (shm.error ? "no ipcmk" : shm.status === 0 ? "made" : "refused"));
  process.exit(0);
});`,
      );
      const logged: string[] = [];
      const host = new WorkerHost({
        url,
        token: TOKEN,
        user: self(),
        scratchRoot: scratch,
        workerBin: bin,
        confine,
        leaseWaitSeconds: 0,
        maxWorkers: 1,
        sweep: () => ({ killed: 0, removed: [], left: [] }),
        log: (_level, message) => logged.push(message),
      });
      const running = host.run();
      for (let i = 0; i < 100 && ended.length < 1; i++) await sleep(50);
      await host.stop(1);
      await running;
      expect(logged).toContain("worker abstract EACCES");
      expect(logged).toContain("script connect EACCES");
      expect(logged.find((line) => line.startsWith("worker shmget"))).not.toBe(
        "worker shmget made",
      );
    },
  );

  test("a user that could not be emptied is swept again later, and given again once it is empty; every worker starts through the confining program", async () => {
    leases = [
      { id: "a", tenantId: "t-a", token: "vxw_a", idleExitSeconds: 1 },
      { id: "b", tenantId: "t-b", token: "vxw_b", idleExitSeconds: 1 },
    ];
    const bin = join(scratch, "quick.mjs");
    await writeFile(bin, "process.stdin.resume(); setTimeout(() => process.exit(0), 100);");
    const own = self();
    const order: string[] = [];
    const commands: string[][] = [];
    const recording = ((command: string, args: string[], options: Record<string, unknown>) => {
      order.push(`start ${options.uid as number}`);
      commands.push([command, ...args]);
      const { uid: _uid, gid: _gid, ...rest } = options;
      // The confining program is not here: what it would start is started instead.
      return spawn(args[0] as string, args.slice(1), {
        ...rest,
        uid: own.uid,
        gid: own.gid,
      } as never);
    }) as unknown as typeof Spawn;
    const logged: { level: string; message: string }[] = [];
    let sweeps = 0;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: { uid: 20000, gid: 30000, count: 1 },
      scratchRoot: scratch,
      spawn: recording,
      workerBin: bin,
      confine: "/usr/local/bin/volvel-confine",
      leaseWaitSeconds: 0,
      maxWorkers: 1,
      resweepMs: 100,
      log: (level, message) => logged.push({ level, message }),
      sweep: () => {
        order.push("sweep");
        sweeps += 1;
        // The first worker leaves a System V segment that is still held; the next sweep finds it gone.
        if (sweeps === 2) return { killed: 0, removed: [], left: [], objectsLeft: ["shm 7"] };
        return { killed: 0, removed: [], left: [] };
      },
    });
    const running = host.run();
    for (let i = 0; i < 100 && ended.length < 2; i++) await sleep(50);
    await host.stop(1);
    await running;
    expect(order.slice(0, 5)).toEqual(["sweep", "start 20000", "sweep", "sweep", "start 20000"]);
    expect(ended.sort()).toEqual(["a", "b"]);
    expect(logged.filter((one) => /could not be emptied/.test(one.message))).toHaveLength(2);
    expect(commands[0]).toEqual([
      "/usr/local/bin/volvel-confine",
      process.execPath,
      bin,
      "--token-stdin",
    ]);
  });

  test("a worker's user is emptied before another worker is given it, and one that cannot be is not given again until it is (#29)", async () => {
    leases = [
      { id: "a", tenantId: "t-a", token: "vxw_a", idleExitSeconds: 1 },
      { id: "b", tenantId: "t-b", token: "vxw_b", idleExitSeconds: 1 },
      { id: "c", tenantId: "t-c", token: "vxw_c", idleExitSeconds: 1 },
    ];
    const bin = join(scratch, "quick.mjs");
    await writeFile(bin, "process.stdin.resume(); setTimeout(() => process.exit(0), 150);");
    const own = self();
    const order: string[] = [];
    const recording = ((command: string, args: string[], options: Record<string, unknown>) => {
      order.push(`start ${options.uid as number}`);
      const { uid: _uid, gid: _gid, ...rest } = options;
      return spawn(command, args, { ...rest, uid: own.uid, gid: own.gid } as never);
    }) as unknown as typeof Spawn;
    const logged: { level: string; message: string }[] = [];
    // The first user's leftovers are removed; the next time, one process will not die.
    let sweeps = 0;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: { uid: 20000, gid: 30000, count: 2 },
      scratchRoot: scratch,
      spawn: recording,
      workerBin: bin,
      leaseWaitSeconds: 0,
      maxWorkers: 1,
      log: (level, message) => logged.push({ level, message }),
      sweep: (user) => {
        order.push(`sweep ${user.uid}`);
        sweeps += 1;
        // At start the one slot this host may use is swept, empty; then the workers' users, as
        // they end: the first left a process and a file, the second a process that will not die.
        if (sweeps === 1) return { killed: 0, removed: [], left: [] };
        if (sweeps === 2) return { killed: 1, removed: ["/tmp/left"], left: [] };
        return { killed: 1, removed: [], left: [4242] };
      },
    });
    const running = host.run();
    for (let i = 0; i < 100 && ended.length < 3; i++) await sleep(50);
    await host.stop(1);
    await running;
    // Each user is emptied before it is given again; one that could not be is not given.
    expect(order.slice(0, 6)).toEqual([
      "sweep 20000",
      "start 20000",
      "sweep 20000",
      "start 20000",
      "sweep 20000",
      "start 20001",
    ]);
    expect(logged.some((one) => /left processes or files behind/.test(one.message))).toBe(true);
    expect(
      logged.some((one) => /could not be emptied/.test(one.message) && one.level === "error"),
    ).toBe(true);
  });

  test("a control plane whose managed workers are not set to host is said once, and asked again only after a long pause (HOST-19)", async () => {
    routeOff = true;
    const logged: { level: string; message: string }[] = [];
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: self(),
      workerBin: await fakeWorker(),
      leaseWaitSeconds: 0,
      routeOffPauseMs: 400,
      log: (level, message) => logged.push({ level, message }),
    });
    const running = host.run();
    await sleep(900);
    await host.stop(1);
    await running;
    const said = logged.filter((one) => /MANAGED_WORKERS/.test(one.message));
    expect(said).toHaveLength(1);
    expect(said[0]?.message).toMatch(/not set to host/);
    expect(logged.map((one) => one.message).join("\n")).not.toContain("could not be reached");
    expect(asked).toBeLessThanOrEqual(4);
  });

  test("a worker that cannot be started ends its lease and is not called unreachable (HOST-06)", async () => {
    const logged: {
      level: string;
      message: string;
      fields?: Record<string, unknown> | undefined;
    }[] = [];
    const refusing = (() => {
      throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
    }) as unknown as typeof Spawn;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: { uid: 20000, gid: 30000, count: 2 },
      scratchRoot: scratch,
      spawn: refusing,
      leaseWaitSeconds: 0,
      startFailurePauseMs: 20,
      log: (level, message, fields) => logged.push({ level, message, fields }),
    });
    const running = host.run();
    for (let i = 0; i < 100 && ended.length === 0; i++) await sleep(50);
    await host.stop(1);
    await running;
    expect(ended).toEqual(["lease-1"]);
    expect(host.running).toBe(0);
    expect(logged.map((one) => one.message).join("\n")).not.toContain("could not be reached");
    const failed = logged.find((one) => one.message === "a worker could not be started");
    expect(failed?.fields?.error).toContain("EPERM");
    // The host, not running as root here, says what that means.
    expect(JSON.stringify(failed?.fields)).toMatch(/root|CAP_SETUID/);
  });

  test("a worker that cannot be signalled keeps its lease, and stopping does not end the host (HOST-04)", async () => {
    const bin = join(scratch, "stay.mjs");
    await writeFile(
      bin,
      "setInterval(() => {}, 1000); process.once('SIGTERM', () => process.exit(0));",
    );
    const own = self();
    let refuse = true;
    const logged: string[] = [];
    const children: ReturnType<typeof spawn>[] = [];
    // A child whose `kill` fails as it does for another user's process without CAP_KILL.
    const stubborn = ((command: string, args: string[], options: Record<string, unknown>) => {
      const { uid: _uid, gid: _gid, ...rest } = options;
      const child = spawn(command, args, { ...rest, uid: own.uid, gid: own.gid } as never);
      const kill = child.kill.bind(child);
      child.kill = ((signal?: NodeJS.Signals) => {
        if (!refuse) return kill(signal);
        child.emit("error", Object.assign(new Error("kill EPERM"), { code: "EPERM" }));
        return false;
      }) as typeof child.kill;
      children.push(child);
      return child;
    }) as unknown as typeof Spawn;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: self(),
      scratchRoot: scratch,
      spawn: stubborn,
      workerBin: bin,
      leaseWaitSeconds: 0,
      log: (_level, message) => logged.push(message),
    });
    const running = host.run();
    for (let i = 0; i < 100 && children.length === 0; i++) await sleep(50);
    await sleep(200);
    // Both signals are refused. The stop gives up, says so, and the host is still here.
    await host.stop(0.1, 0.3);
    await running;
    expect(logged).toContain("a signal to a worker was refused: the worker is still running");
    expect(logged).toContain("a worker could not be stopped and is left running");
    expect(logged).not.toContain("a worker could not be started");
    expect(host.running).toBe(1);
    // Its lease is not said to be over while the worker runs.
    expect(ended).toEqual([]);
    refuse = false;
    children[0]?.kill("SIGTERM");
    for (let i = 0; i < 100 && ended.length === 0; i++) await sleep(50);
    expect(ended).toEqual(["lease-1"]);
  });

  test("a tenant's private sources are opened to its own worker's user, and closed before the user is given again (decision 0018)", async () => {
    leases = [
      {
        id: "lease-1",
        tenantId: "tenant-1",
        token: "vxw_tenant-1",
        idleExitSeconds: 7,
        reach: [
          { host: "records.corp", port: 5432 },
          { host: "10.9.0.4", port: 6432 },
        ],
      },
    ];
    reachNow = [{ host: "10.20.0.8", port: 5433 }];
    const loaded: string[] = [];
    const reach = new SlotReach({
      allow: "10.20.0.0/16, records.corp",
      tableLoaded: async () => true,
      nft: async (statements) => {
        loaded.push(statements);
      },
      resolve: async (host) => (host === "records.corp" ? ["10.20.0.5"] : [host]),
      ownAddresses: () => [],
    });
    // A worker that lives long enough for one refresh of what its tenant has bound.
    const bin = join(scratch, "worker.mjs");
    await writeFile(
      bin,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(scratch, "seen.json"))}, JSON.stringify({ env: process.env }));
process.stdin.resume();
setTimeout(() => process.exit(0), 600);
`,
    );
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: { ...self(), count: 4 },
      workerBin: bin,
      leaseWaitSeconds: 0,
      reach,
      reachRefreshMs: 100,
    });
    const running = host.run();
    for (let i = 0; i < 100 && ended.length === 0; i++) await sleep(50);
    await host.stop(1);
    await running;

    const uid = self().uid;
    // Before the worker starts: its user's own sets, a rule for its user alone, and the source
    // inside WORKER_SOURCE_ALLOW on its port. 10.9.0.4 is not in the list, so it is not opened.
    expect(loaded[0]).toContain(
      `add set inet volvel_workers slot${uid}_4 { type ipv4_addr . inet_service; }`,
    );
    expect(loaded[0]).toContain(
      `insert rule inet volvel_workers workers meta skuid ${uid} ip daddr . tcp dport @slot${uid}_4 accept`,
    );
    expect(loaded[0]).toContain(
      `add element inet volvel_workers slot${uid}_4 { 10.20.0.5 . 5432 }`,
    );
    expect(loaded[0]).not.toContain("10.9.0.4");
    // A source bound while the worker lives is opened at the next refresh, and the old one closed.
    expect(loaded).toContainEqual(
      expect.stringContaining(`add element inet volvel_workers slot${uid}_4 { 10.20.0.8 . 5433 }`),
    );
    // The sets and rules are made once for a user, then only refilled.
    expect(loaded.filter((one) => one.includes("insert rule"))).toHaveLength(1);
    // When it exits, its user's sets are emptied, before the lease is said to be over.
    const last = loaded.at(-1) as string;
    expect(last).toContain(`flush set inet volvel_workers slot${uid}_4`);
    expect(last).not.toContain("add element");
    expect(ended).toEqual(["lease-1"]);
    // The worker is told what the host opens, to refuse anything else first in its own words.
    const seen = JSON.parse(await readFile(join(scratch, "seen.json"), "utf8"));
    expect(seen.env.VOLVEL_SOURCE_ALLOW).toBe("10.20.0.0/16, records.corp");
    expect(seen.env.VOLVEL_SOURCE_ALLOW_SETTING).toBe("WORKER_SOURCE_ALLOW");
  });

  test("a user whose sources cannot be closed is not given to another worker (decision 0018)", async () => {
    leases = [
      {
        id: "a",
        tenantId: "t-a",
        token: "vxw_a",
        idleExitSeconds: 1,
        reach: [{ host: "10.20.0.5", port: 5432 }],
      },
      { id: "b", tenantId: "t-b", token: "vxw_b", idleExitSeconds: 1 },
    ];
    let calls = 0;
    const logged: string[] = [];
    const reach = new SlotReach({
      allow: "10.20.0.0/16",
      tableLoaded: async () => true,
      // The first load opens; the one that should close fails.
      nft: async () => {
        calls += 1;
        if (calls === 2) throw new Error("Error: Could not process rule");
      },
      resolve: async (host) => [host],
      ownAddresses: () => [],
      log: (_level, message) => logged.push(message),
    });
    const users: number[] = [];
    const bin = await fakeWorker();
    const spawning = ((command: string, args: string[], options: { uid: number }) => {
      users.push(options.uid);
      return spawn(command, args, { ...options, uid: undefined, gid: undefined } as never);
    }) as unknown as typeof Spawn;
    const host = new WorkerHost({
      url,
      token: TOKEN,
      user: { uid: 50000, gid: 50000, count: 4 },
      scratchRoot: scratch,
      spawn: spawning,
      sweep: () => ({ killed: 0, removed: [], left: [] }),
      workerBin: bin,
      leaseWaitSeconds: 0,
      reach,
      reachRefreshMs: 0,
      maxWorkers: 1,
    });
    const running = host.run();
    for (let i = 0; i < 100 && ended.length < 2; i++) await sleep(50);
    await host.stop(1);
    await running;
    expect(logged).toContain(
      "a worker's data sources could not be closed: its user is not given again",
    );
    // The second tenant's worker had another user than the first's.
    expect(users).toEqual([50000, 50001]);
  });
});
