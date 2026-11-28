import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Empties a worker's user before another tenant's worker is given it (#29). A script may leave a
 * process behind, in a session of its own, or a file in a place every user may write. Were the
 * user handed on with them, that process would be the next tenant's worker's own user: it could
 * read its files, change the code it keeps and signal its scripts. So every process of the user
 * is killed, and every file it owns in the shared temporary places is removed, before the user is
 * given again. The worker host runs as root, which may do both.
 */

/** The places every user may write, where a worker's user may leave something. */
export const SHARED_PLACES = ["/tmp", "/var/tmp", "/dev/shm"];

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
}

/**
 * Kills every process of `uid` and removes what it owns in the shared places. A process of the
 * user that forks while it is being killed is caught by sending the signal as the user itself
 * (`kill(-1)`, every process the user may signal), again until none is left.
 */
export function sweepUser(
  user: { uid: number; gid: number },
  options: { places?: string[]; proc?: string; tries?: number } = {},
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
    spawnSync(process.execPath, ["-e", "try { process.kill(-1, 'SIGKILL') } catch {}"], {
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
  for (const place of options.places ?? SHARED_PLACES) {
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
  return { killed, removed, left };
}
