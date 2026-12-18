import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Empties a worker's user before another tenant's worker is given it (#29). A script may leave a
 * process behind, in a session of its own, or a file in a place every user may write. Were the
 * user handed on with them, that process would be the next tenant's worker's own user: it could
 * read its files, change the code it keeps and signal its scripts. So every process of the user
 * is killed, and every file it owns in the shared temporary places is removed, before the user is
 * given again. The worker host runs as root, which may do both.
 */

/**
 * The places every user may write, where a worker's user may leave something: the image's
 * (`/tmp`, `/var/tmp`, `/run/lock` and its other name `/var/lock`) and those the container runtime
 * adds (`/dev/shm`, and `/dev/mqueue` for POSIX message queues). The worker host's start script
 * closes the same list (`places` in deploy/image/volvel-worker-host), and the image's build fails
 * when it has another.
 */
export const SHARED_PLACES = [
  "/tmp",
  "/var/tmp",
  "/run/lock",
  "/var/lock",
  "/dev/shm",
  "/dev/mqueue",
];

/** System V shared memory, message queues and semaphores: they outlive the process that made them. */
const SYSV_KINDS = [
  { file: "shm", flag: "-m" },
  { file: "msg", flag: "-q" },
  { file: "sem", flag: "-s" },
] as const;

/** The System V objects whose owner or creator is `uid`, as `kind id`. */
export function sysvObjectsOf(uid: number, root = "/proc/sysvipc"): string[] {
  const found: string[] = [];
  for (const { file } of SYSV_KINDS) {
    let text: string;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    const [head, ...rows] = text.trim().split("\n");
    const columns = (head ?? "").trim().split(/\s+/);
    const at = (name: string) => columns.indexOf(name);
    for (const row of rows) {
      const cells = row.trim().split(/\s+/);
      const id = cells[at(file === "msg" ? "msqid" : file === "sem" ? "semid" : "shmid")];
      if (id === undefined) continue;
      // A segment already removed (SHM_DEST, 01000 in its mode) goes when its last process lets go,
      // and cannot be removed again. Linux still lets a process that knows its id attach it
      // until then, but no worker can: workers are refused every System V call.
      if (file === "shm" && (Number.parseInt(cells[at("perms")] ?? "0", 8) & 0o1000) !== 0)
        continue;
      if (Number(cells[at("uid")]) === uid || Number(cells[at("cuid")]) === uid) {
        found.push(`${file} ${id}`);
      }
    }
  }
  return found;
}

/** The processes whose real or effective user is `uid`. */
export function processesOf(uid: number, proc = "/proc"): number[] {
  const found: number[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(proc);
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let status: string;
    try {
      status = readFileSync(join(proc, entry, "status"), "utf8");
    } catch {
      continue;
    }
    const ids = /^Uid:\s+(\d+)\s+(\d+)/m.exec(status);
    if (ids && (Number(ids[1]) === uid || Number(ids[2]) === uid)) found.push(Number(entry));
  }
  return found;
}

export interface SweepResult {
  /** Processes of the user that were found, and killed. */
  killed: number;
  /** Files and directories of the user removed from the shared places. */
  removed: string[];
  /** Processes still there after every try: the user is not safe to hand on. */
  left: number[];
  /** System V objects of the user still there after the sweep: the user is not safe to hand on. */
  objectsLeft?: string[];
}

/**
 * Kills every process of `uid` and removes what it owns in the shared places. A process of the
 * user that forks while it is being killed is caught by sending the signal as the user itself
 * (`kill(-1)`, every process the user may signal), again until none is left.
 */
export function sweepUser(
  user: { uid: number; gid: number },
  options: {
    places?: string[];
    proc?: string;
    sysvipc?: string;
    tries?: number;
    /**
     * The program workers are started through (`volvel-confine`). The process that sends the
     * signal as the user is started through it too: a process of the user left alive could
     * otherwise take it over, and with it a process of the user without the workers' limits.
     */
    confine?: string;
  } = {},
): SweepResult {
  let killed = 0;
  let left = processesOf(user.uid, options.proc);
  for (let attempt = 0; attempt < (options.tries ?? 20) && left.length > 0; attempt += 1) {
    killed = Math.max(killed, left.length);
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    const killer = [process.execPath, "-e", "try { process.kill(-1, 'SIGKILL') } catch {}"];
    const [command, ...args] = options.confine ? [options.confine, ...killer] : killer;
    spawnSync(command as string, args, {
      uid: user.uid,
      gid: user.gid,
      stdio: "ignore",
      timeout: 5000,
    });
    // Killed processes go once their parent, the host or init, has reaped them.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    left = processesOf(user.uid, options.proc);
  }
  const removed: string[] = [];
  // A place with two names (/var/lock is /run/lock) is emptied once.
  const seen = new Set<string>();
  for (const place of options.places ?? SHARED_PLACES) {
    try {
      const real = realpathSync(place);
      if (seen.has(real)) continue;
      seen.add(real);
    } catch {
      continue;
    }
    let names: string[] = [];
    try {
      names = readdirSync(place);
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(place, name);
      try {
        if (statSync(path).uid !== user.uid) continue;
        rmSync(path, { recursive: true, force: true });
        removed.push(path);
      } catch {}
    }
  }
  // System V objects are removed by their owner or creator, so as the user itself: the host has
  // no right to remove another user's. Only once no process of the user is left, as ipcrm runs
  // without the workers' limits (it needs the System V calls they refuse).
  let objectsLeft = sysvObjectsOf(user.uid, options.sysvipc);
  if (objectsLeft.length > 0 && left.length === 0) {
    for (const object of objectsLeft) {
      const [file, id] = object.split(" ");
      const flag = SYSV_KINDS.find((kind) => kind.file === file)?.flag as string;
      spawnSync("ipcrm", [flag, id as string], {
        uid: user.uid,
        gid: user.gid,
        stdio: "ignore",
        timeout: 5000,
      });
    }
    const before = objectsLeft;
    objectsLeft = sysvObjectsOf(user.uid, options.sysvipc);
    for (const object of before) if (!objectsLeft.includes(object)) removed.push(object);
  }
  return { killed, removed, left, objectsLeft };
}
