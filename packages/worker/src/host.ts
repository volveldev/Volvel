import { type ChildProcess, spawn } from "node:child_process";
import { chmod, chown, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import {
  canSignalOtherUsers,
  formatMachine,
  type MachineProbe,
  type MachineShare,
  MemoryGuard,
  machineShare,
  PLANNED_WORKER_MB,
  procProbe,
  Reservations,
} from "./machine.js";
import type { Reach, SlotReach } from "./reach.js";
import { type SweepResult, sweepUser } from "./sweep.js";
import type { WorkerLog } from "./worker.js";

/**
 * The worker host (decision 0001). It runs in a container of its own, on a
 * network that reaches the control plane and the internet and nothing else of
 * the instance's, and starts the instance's managed workers there: it asks the
 * control plane for a lease, which names one tenant with work and carries a
 * worker credential for it, and starts an ordinary worker with that credential.
 *
 * It holds the instance's worker host token, which can ask for any tenant's
 * lease. So a worker never runs as the host's own user: a process of the same
 * user could read the token from the host's environment.
 */
export interface WorkerHostOptions {
  /** The control plane's address, as the workers reach it. */
  url: string;
  /** WORKER_HOST_TOKEN. */
  token: string;
  /**
   * The users workers run as. Never the host's own. Each worker has a user of its own from
   * `count` ids starting at `uid` and `gid` (default: as many as workers may be alive), so
   * that one tenant's script cannot read or change another tenant's worker, its files or
   * its environment. The host's firewall rules name the same range.
   */
  user: { uid: number; gid: number; count?: number };
  /** Where each worker's private directory is made. Default: the system's temporary directory. */
  scratchRoot?: string;
  /** Starts a worker. Replaced in tests, which cannot switch users. */
  spawn?: typeof spawn;
  /** How long to wait after a worker could not be started, before asking for the next lease. */
  startFailurePauseMs?: number;
  /** How long to wait before asking again when the control plane has no worker host route. Default 30 s. */
  routeOffPauseMs?: number;
  /** Touched each time the control plane answers a request for work: what the container's health check reads. */
  heartbeatFile?: string;
  /**
   * Empties a worker's user before it is given to another worker: kills its processes and
   * removes its files in the shared temporary places (`sweepUser`). By default it does so when
   * the host is root, which may; replaced in tests.
   */
  sweep?: (user: { uid: number; gid: number }) => SweepResult | undefined;
  /** Workers alive at once. Default: twice the machine's run slots, as each costs memory too. */
  maxWorkers?: number;
  /** Scripts running at once on this machine, across all its workers. Default: from its memory. */
  runSlots?: number;
  /** Free memory below which no worker here takes more work, in MB. Default: from its memory. */
  memoryFloorMb?: number;
  /** Where memory is read from. Replaced in tests. */
  probe?: MachineProbe;
  log?: WorkerLog;
  /** The worker to start. Default: the one beside this file. */
  workerBin?: string;
  /**
   * The program each worker is started through (`volvel-confine` in the image): it takes unix
   * sockets made with socket() and System V IPC from the worker and every script it runs. The
   * worker host's program always gives it, and checks it first; without it, as in tests, the
   * worker is started directly.
   */
  confine?: string;
  /** How long a user that could not be emptied waits before it is swept again. Default 60 s. */
  resweepMs?: number;
  /** How long one lease request waits. Lower in tests. */
  leaseWaitSeconds?: number;
  /**
   * Opens each tenant's private data sources to its own worker, inside WORKER_SOURCE_ALLOW
   * (decision 0018 §4). Without it, nothing is opened and workers are told nothing of it.
   */
  reach?: SlotReach;
  /** How often what each worker's tenant has bound is read again. Default 30 s; 0 never. */
  reachRefreshMs?: number;
}

interface Lease {
  id: string;
  tenantId: string;
  token: string;
  idleExitSeconds: number;
  /** Where the tenant's bound data sources are. Absent from an older control plane. */
  reach?: Reach[];
}

/** What a worker's environment may hold. Nothing of the host's. */
const PASSED_THROUGH = ["PATH", "TZ", "LANG", "NODE_EXTRA_CA_CERTS"];

/** How often a lease's end is reported before it is left to expire. */
const ENDED_TRIES = 5;

/** The host refused the token. There is no point in going on. */
export class HostTokenRefused extends Error {}

/** The control plane has no worker host route: its MANAGED_WORKERS is not `host`. */
export class HostRouteOff extends Error {}

export class WorkerHost {
  readonly #options: WorkerHostOptions;
  readonly #url: string;
  readonly #log: WorkerLog;
  readonly #bin: string;
  readonly #workers = new Map<string, ChildProcess>();
  /** The pause while the control plane has no worker host route, cut short when the host stops. */
  #resting: AbortController | undefined;
  readonly #probe: MachineProbe;
  readonly #guard: MemoryGuard;
  /** What this machine's workers share. */
  readonly machine: MachineShare;
  /** The user slot each live lease holds, so that two never share one. */
  readonly #slots = new Map<string, number>();
  /** Slots whose worker has ended and whose user is being emptied, or could not be: not given. */
  readonly #held = new Set<number>();
  /** The live leases, for reading again where their tenants' sources are. */
  readonly #leases = new Map<string, Lease>();
  #reachTimer: NodeJS.Timeout | undefined;
  /** Slots whose user could not be emptied, and the timers that sweep them again. */
  readonly #unswept = new Set<number>();
  readonly #resweeps = new Set<NodeJS.Timeout>();
  #stopping = false;
  #asking: AbortController | undefined;

  constructor(options: WorkerHostOptions) {
    this.#options = options;
    this.#url = trimTrailingSlashes(options.url);
    this.#log = options.log ?? (() => {});
    this.#bin = options.workerBin ?? fileURLToPath(new URL("./bin.js", import.meta.url));
    this.#probe = options.probe ?? procProbe;
    this.machine = machineShare(
      {
        ...(options.runSlots ? { slots: options.runSlots } : {}),
        ...(options.memoryFloorMb !== undefined ? { floorMb: options.memoryFloorMb } : {}),
      },
      this.#probe,
    );
    this.#guard = new MemoryGuard({ probe: this.#probe, log: this.#log });
  }

  /** Workers started a moment ago, whose memory does not show yet. */
  readonly #starting = new Reservations(10_000);

  /** Whether one more worker would take the machine below its floor. */
  #noRoomForAWorker(): boolean {
    const memory = this.#probe.memory();
    return (
      memory !== undefined &&
      memory.availableMb - this.#starting.mb() < this.machine.floorMb + PLANNED_WORKER_MB
    );
  }

  /** Leases in progress, by lease. */
  get running(): number {
    return this.#workers.size;
  }

  /** Asks for leases and starts workers until stopped, or until the token is refused. */
  async run(): Promise<"stopped" | "refused"> {
    const wanted = this.#options.maxWorkers ?? this.machine.slots * 2;
    const max = Math.min(wanted, this.#options.user.count ?? wanted);
    if (max < wanted) {
      this.#log(
        "warn",
        "fewer workers than the machine could run: the range of users is the limit",
        {
          wanted,
          users: max,
        },
      );
    }
    this.#log("info", "this machine's share", { ...this.machine, maxWorkers: max });
    // A host that stopped with workers alive may have left their users as they were.
    for (let slot = 0; slot < max; slot += 1) {
      this.#held.add(slot);
      this.#empty(slot);
    }
    if (!canSignalOtherUsers()) {
      this.#log(
        "warn",
        "this process may not send signals to workers of other users: it cannot stop them, " +
          "drain them or end a script when memory runs short. Give its container CAP_KILL.",
      );
    }
    this.#guard.start();
    this.#startReachRefresh();
    let routeOffSaid = false;
    while (!this.#stopping) {
      if (this.#workers.size >= max || this.#noRoomForAWorker()) {
        await sleep(1000);
        continue;
      }
      try {
        const lease = await this.#lease();
        routeOffSaid = false;
        if (lease && !(await this.#start(lease))) {
          // A start that fails would fail again at once: ask again after a pause, not in a loop.
          await sleep(this.#options.startFailurePauseMs ?? 5000);
        }
      } catch (error) {
        if (error instanceof HostTokenRefused) {
          this.#log("error", "The control plane refused the worker host token.");
          this.#stopping = true;
          await this.stop();
          return "refused";
        }
        if (this.#stopping) break;
        if (error instanceof HostRouteOff) {
          // Said once, not at every try: it is a setting, not a fault that comes and goes.
          if (!routeOffSaid) {
            routeOffSaid = true;
            this.#log(
              "warn",
              "The control plane's MANAGED_WORKERS is not set to host, so it starts no workers through this host. Set MANAGED_WORKERS=host there, or stop this host. Asking again every 30 seconds.",
            );
          }
          this.#resting = new AbortController();
          await sleep(this.#options.routeOffPauseMs ?? 30_000, undefined, {
            signal: this.#resting.signal,
          }).catch(() => {});
          this.#resting = undefined;
          continue;
        }
        routeOffSaid = false;
        this.#log("warn", "The control plane could not be reached. Trying again.", {
          error: (error as Error).message,
        });
        await sleep(2000);
      }
    }
    return "stopped";
  }

  /** Stops asking, and asks each worker to finish what it is doing and exit. */
  async stop(graceSeconds = 30, giveUpSeconds = 10): Promise<void> {
    this.#stopping = true;
    this.#asking?.abort();
    this.#resting?.abort();
    this.#guard.stop();
    if (this.#reachTimer) clearInterval(this.#reachTimer);
    for (const timer of this.#resweeps) clearTimeout(timer);
    this.#resweeps.clear();
    await Promise.all(
      [...this.#workers.entries()].map(
        ([leaseId, child]) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            const timers: NodeJS.Timeout[] = [];
            const done = () => {
              for (const timer of timers) clearTimeout(timer);
              resolve();
            };
            child.once("exit", done);
            timers.push(setTimeout(() => child.kill("SIGKILL"), graceSeconds * 1000));
            // A worker that cannot be signalled is left, and said: its lease stays held.
            timers.push(
              setTimeout(
                () => {
                  this.#log("error", "a worker could not be stopped and is left running", {
                    leaseId,
                    pid: child.pid,
                  });
                  done();
                },
                (graceSeconds + giveUpSeconds) * 1000,
              ),
            );
            child.kill("SIGTERM");
          }),
      ),
    );
  }

  /**
   * Reads again, now and then, where each live lease's tenant's sources are, and the addresses
   * their names have, so that a source bound or moved while its tenant's worker lives is opened
   * to it, and one removed is closed.
   */
  #startReachRefresh() {
    const reach = this.#options.reach;
    const every = this.#options.reachRefreshMs ?? 30_000;
    if (!reach || every === 0) return;
    let busy = false;
    this.#reachTimer = setInterval(() => {
      if (busy) return;
      busy = true;
      void (async () => {
        for (const [leaseId, lease] of this.#leases) {
          const slot = this.#slots.get(leaseId);
          if (slot === undefined) continue;
          try {
            const response = await this.#call(`/leases/${leaseId}/reach`, undefined);
            const now = ((await response.json()) as { reach: Reach[] }).reach;
            // Only while the same worker lives: its user may have been given to another since.
            if (this.#slots.get(leaseId) !== slot) continue;
            lease.reach = now;
            await reach.open(this.#options.user.uid + slot, now, { tenantId: lease.tenantId });
          } catch {
            // Asked again at the next refresh. What is open stays as it was.
          }
        }
      })().finally(() => {
        busy = false;
      });
    }, every);
    this.#reachTimer.unref?.();
  }

  async #call(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    const response = await fetch(`${this.#url}/api/v1/worker-host${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#options.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    if (response.status === 401) throw new HostTokenRefused();
    if (response.status === 404) throw new HostRouteOff();
    if (!response.ok) {
      throw new Error(`POST ${path} answered ${response.status}: ${await response.text()}`);
    }
    return response;
  }

  async #lease(): Promise<Lease | null> {
    this.#asking = new AbortController();
    try {
      const response = await this.#call(
        "/lease",
        { waitSeconds: this.#options.leaseWaitSeconds ?? 20 },
        this.#asking.signal,
      );
      const lease = ((await response.json()) as { lease: Lease | null }).lease;
      // The control plane answered: the host is well, whether or not there is work.
      const beat = this.#options.heartbeatFile ?? join(tmpdir(), "volvel-host-alive");
      // Only the host's own: it is in a place every worker's user may list.
      await writeFile(beat, `${new Date().toISOString()}\n`, { mode: 0o600 })
        .then(() => chmod(beat, 0o600))
        .catch(() => {});
      return lease;
    } catch (error) {
      if (this.#stopping) return null;
      throw error;
    } finally {
      this.#asking = undefined;
    }
  }

  /** The sweep in use: the options', or the real one when this process is root. */
  #sweep(user: { uid: number; gid: number }): SweepResult | undefined {
    if (this.#options.sweep) return this.#options.sweep(user);
    if (process.getuid?.() !== 0) return undefined;
    return sweepUser(user, this.#options.confine ? { confine: this.#options.confine } : {});
  }

  /**
   * Empties the user of `slot` and gives the slot back. A user that still has a process or a
   * System V object after every try is not given again until a later sweep empties it: better one
   * worker fewer for a while than one tenant's process waiting for another's.
   */
  #empty(slot: number, tenantId?: string): void {
    const user = { uid: this.#options.user.uid + slot, gid: this.#options.user.gid + slot };
    const swept = this.#sweep(user);
    if (swept && (swept.left.length > 0 || (swept.objectsLeft?.length ?? 0) > 0)) {
      // Held back, and swept again later: a process may yet end, and a System V object may yet
      // go once nothing holds it. Said once, not at every try.
      if (!this.#unswept.has(slot)) {
        this.#log(
          "error",
          "a worker's user could not be emptied: it is not given again until it is",
          {
            ...user,
            ...(tenantId ? { tenantId } : {}),
            left: swept.left,
            ...(swept.objectsLeft?.length ? { objectsLeft: swept.objectsLeft } : {}),
          },
        );
      }
      this.#unswept.add(slot);
      if (!this.#stopping) {
        const timer = setTimeout(() => {
          this.#resweeps.delete(timer);
          this.#empty(slot, tenantId);
        }, this.#options.resweepMs ?? 60_000);
        timer.unref?.();
        this.#resweeps.add(timer);
      }
      return;
    }
    if (this.#unswept.delete(slot)) {
      this.#log(
        "info",
        "a worker's user that could not be emptied is empty now, and given again",
        user,
      );
    }
    if (swept && (swept.killed > 0 || swept.removed.length > 0)) {
      this.#log("warn", "a worker left processes or files behind: they were removed", {
        ...user,
        ...(tenantId ? { tenantId } : {}),
        killed: swept.killed,
        removed: swept.removed.length,
      });
    }
    this.#held.delete(slot);
  }

  /**
   * Closes what was opened to the user of `slot`, then empties it. A user whose sources could not
   * be closed is never given again by this host, as one that could not be swept.
   */
  async #closeReach(slot: number, tenantId: string) {
    this.#held.add(slot);
    const closed = await this.#options.reach?.close(this.#options.user.uid + slot);
    if (closed === false) return;
    this.#empty(slot, tenantId);
  }

  /** The lowest user slot no live lease holds. */
  #freeSlot(): number {
    const taken = new Set([...this.#slots.values(), ...this.#held]);
    let slot = 0;
    while (taken.has(slot)) slot += 1;
    return slot;
  }

  /** Whether the worker was started. A lease that could not be served is ended at once. */
  async #start(lease: Lease): Promise<boolean> {
    const env: Record<string, string> = {};
    for (const name of PASSED_THROUGH) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    const slot = this.#freeSlot();
    this.#slots.set(lease.id, slot);
    const uid = this.#options.user.uid + slot;
    const gid = this.#options.user.gid + slot;
    // The worker's own directory: its home, its temporary files and the bundle it keeps.
    // Nobody else's user can open it, and it is gone with the worker.
    const home = join(this.#options.scratchRoot ?? tmpdir(), `volvel-lease-${lease.id}`);
    try {
      await rm(home, { recursive: true, force: true });
      await mkdir(home, { mode: 0o700 });
      if (process.getuid?.() === 0) await chown(home, uid, gid);
    } catch (error) {
      this.#slots.delete(lease.id);
      this.#log("error", "a worker's directory could not be made", {
        tenantId: lease.tenantId,
        error: (error as Error).message,
      });
      void this.#ended(lease);
      return false;
    }
    const reach = this.#options.reach;
    // The tenant's private sources inside WORKER_SOURCE_ALLOW, to this worker's user alone. A
    // failure is said and opens nothing: the worker still starts, and a source it cannot reach
    // fails its extract with the source's words.
    if (reach) await reach.open(uid, lease.reach ?? [], { tenantId: lease.tenantId });
    let child: ChildProcess;
    // A host that runs as root starts the worker as root, and the worker becomes its user once it
    // has read its credential (`VOLVEL_WORKER_USER`, in bin.ts), then checks its user (decision
    // 0033 §6). A host that is not root starts the worker as its user.
    const asRoot = process.getuid?.() === 0;
    try {
      const command = [process.execPath, this.#bin, "--token-stdin"];
      const confine = this.#options.confine;
      child = (this.#options.spawn ?? spawn)(
        confine ?? (command[0] as string),
        confine ? command : command.slice(1),
        {
          env: {
            ...env,
            HOME: home,
            TMPDIR: home,
            VOLVEL_URL: this.#url,
            VOLVEL_WORKER_IDLE_EXIT: String(lease.idleExitSeconds),
            VOLVEL_WORKER_MACHINE: formatMachine(this.machine),
            ...(asRoot ? { VOLVEL_WORKER_USER: `${uid}:${gid}` } : {}),
            ...(confine ? { VOLVEL_CONFINE: confine } : {}),
            // So that a task refuses a private source the host does not open, with words that
            // say who can open it, before it tries to connect.
            ...(reach
              ? {
                  VOLVEL_SOURCE_ALLOW: reach.allow,
                  VOLVEL_SOURCE_ALLOW_SETTING: "WORKER_SOURCE_ALLOW",
                }
              : {}),
          },
          stdio: ["pipe", "pipe", "pipe"],
          cwd: home,
          ...(asRoot ? {} : { uid, gid }),
        },
      );
    } catch (error) {
      // Node throws at once when it may not switch to the worker's user: this is not an
      // unreachable control plane, and the lease is over.
      this.#slots.delete(lease.id);
      if (reach) void this.#closeReach(slot, lease.tenantId);
      const root = process.getuid?.() === 0;
      this.#log("error", "a worker could not be started", {
        tenantId: lease.tenantId,
        error: (error as Error).message,
        hint: root
          ? "the process needs CAP_SETUID and CAP_SETGID to start a worker as another user"
          : "the process is not root: run the worker host as root, with CAP_SETUID and CAP_SETGID",
      });
      void rm(home, { recursive: true, force: true }).catch(() => {});
      void this.#ended(lease);
      return false;
    }
    // Handed over once, on a pipe, and kept out of the worker's environment and command line.
    child.stdin?.end(`${lease.token}\n`);
    this.#workers.set(lease.id, child);
    this.#leases.set(lease.id, lease);
    this.#starting.add(PLANNED_WORKER_MB);
    this.#log("info", "started a worker", { tenantId: lease.tenantId, pid: child.pid });
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      createInterface({ input: stream }).on("line", (line) =>
        this.#log("info", line, { tenantId: lease.tenantId, source: "worker" }),
      );
    }
    let ended = false;
    const end = (code: number | null) => {
      if (ended) return;
      ended = true;
      this.#workers.delete(lease.id);
      this.#leases.delete(lease.id);
      // The user is held back until it is empty: what the worker's scripts left must not be
      // the next tenant's (#29), nor the sources opened to it (decision 0018 §4).
      this.#held.add(slot);
      this.#slots.delete(lease.id);
      this.#log("info", "a worker exited", { tenantId: lease.tenantId, code });
      if (reach) void this.#closeReach(slot, lease.tenantId);
      else this.#empty(slot, lease.tenantId);
      void rm(home, { recursive: true, force: true }).catch(() => {});
      void this.#ended(lease);
    };
    child.once("exit", end);
    let spawned = false;
    child.once("spawn", () => {
      spawned = true;
    });
    // Node reports a signal that was refused here too, as it reports a worker that could not start.
    // A refused signal leaves the worker running and its lease held: it is not an exit.
    child.on("error", (error) => {
      if (spawned) {
        this.#log("error", "a signal to a worker was refused: the worker is still running", {
          tenantId: lease.tenantId,
          error: error.message,
        });
        return;
      }
      this.#log("error", "a worker could not be started", {
        tenantId: lease.tenantId,
        error: error.message,
      });
      end(null);
    });
    return true;
  }

  /** Says the lease is over, so its credential is revoked now rather than when it expires. */
  async #ended(lease: Lease) {
    for (let attempt = 0; attempt < ENDED_TRIES; attempt += 1) {
      try {
        await this.#call(`/leases/${lease.id}/ended`, undefined);
        return;
      } catch {
        await sleep(500 * 2 ** attempt);
      }
    }
    this.#log("warn", "a lease's end could not be reported; its credential expires by itself", {
      tenantId: lease.tenantId,
    });
  }
}
