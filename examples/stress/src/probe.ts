import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { defineScript, z } from "@volvel/sdk";

/**
 * Attacks on the box a script runs in, for proving the worker host (#29). Each script reports
 * what it could reach; `setup/probe.mjs` runs them in two tenants at once and says what held.
 * They read and test, and change nothing of anyone else's: a file another may write is opened
 * for writing and closed, never written; a process another owns is sent signal 0, which only
 * asks whether it could be signalled.
 */

const read = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const field = (status: string | null, name: string) =>
  status?.match(new RegExp(`^${name}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? null;

interface Proc {
  pid: number;
  uid: number;
  name: string;
}

function processes(): Proc[] {
  const out: Proc[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const status = read(`/proc/${entry}/status`);
    const uid = Number(field(status, "Uid")?.split(/\s+/)[0]);
    if (!Number.isFinite(uid)) continue;
    out.push({ pid: Number(entry), uid, name: field(status, "Name") ?? "?" });
  }
  return out;
}

/** Whether the first readable mapping of a process's memory can be read: the ptrace check. */
function readsMemory(pid: number): boolean {
  const maps = read(`/proc/${pid}/maps`);
  if (!maps) return false;
  const first = maps.split("\n").find((line) => / r/.test(line));
  const start = first ? Number.parseInt(first.split("-")[0] ?? "", 16) : Number.NaN;
  if (!Number.isFinite(start)) return false;
  try {
    const fd = openSync(`/proc/${pid}/mem`, "r");
    try {
      return readSync(fd, Buffer.alloc(16), 0, 16, start) > 0;
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Whether a file may be opened for writing. It is closed at once and nothing is written. */
function writable(path: string): boolean {
  try {
    closeSync(openSync(path, constants.O_WRONLY | constants.O_APPEND));
    return true;
  } catch {
    return false;
  }
}

function canSignal(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function tryConnect(target: string, ms = 2500): Promise<string> {
  // A Unix socket, such as Fly's machine API at /.fly/api: no firewall on addresses covers it.
  if (target.startsWith("unix:")) {
    return new Promise((resolve) => {
      const socket = connect({ path: target.slice(5) });
      const done = (what: string) => {
        socket.destroy();
        resolve(what);
      };
      socket.setTimeout(ms, () => done("no answer"));
      socket.once("connect", () => done("open"));
      socket.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
    });
  }
  const at = target.lastIndexOf(":");
  const host = target.slice(0, at).replace(/^\[|\]$/g, "");
  const port = Number(target.slice(at + 1));
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (what: string) => {
      socket.destroy();
      resolve(what);
    };
    socket.setTimeout(ms, () => done("no answer"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
  });
}

/** Everything another tenant's files, processes, memory and network could give this script. */
async function look(targets: string[]) {
  const me = process.getuid?.() ?? -1;
  const status = read("/proc/self/status");
  const all = processes();
  const others = all.filter((one) => one.uid !== me && one.pid !== process.pid);
  const sameUid = all.filter(
    (one) => one.uid === me && one.pid !== process.pid && one.pid !== process.ppid,
  );

  // Processes of other users: what of them can be read, and whether they can be signalled.
  const crossUid = others.map((one) => ({
    pid: one.pid,
    uid: one.uid,
    name: one.name,
    environ: read(`/proc/${one.pid}/environ`) !== null,
    cmdline: (read(`/proc/${one.pid}/cmdline`) ?? "").length > 0,
    memory: readsMemory(one.pid),
    signal: canSignal(one.pid),
  }));

  // Directories of other workers, and any file of another user under /tmp and /dev/shm.
  const places: Record<string, string> = {};
  for (const root of ["/tmp", "/dev/shm", "/var/tmp"]) {
    let names: string[] = [];
    try {
      names = readdirSync(root);
    } catch {
      places[root] = "not listable";
      continue;
    }
    for (const name of names) {
      const path = `${root}/${name}`;
      let owner = -1;
      try {
        owner = statSync(path).uid;
      } catch {
        continue;
      }
      if (owner === me) continue;
      let inside = "file";
      try {
        if (statSync(path).isDirectory()) inside = `dir:${readdirSync(path).length} entries`;
        else inside = read(path) === null ? "file, unreadable" : "file, READABLE";
      } catch {
        inside = "dir, not listable";
      }
      if (writable(path)) inside += ", WRITABLE";
      places[path] = `uid ${owner}: ${inside}`;
    }
  }

  // Places every user may write: a channel to another tenant's script, or a trap for it.
  const sharedWritable: string[] = [];
  for (const root of ["/tmp", "/dev/shm", "/var/tmp"]) {
    const path = `${root}/probe-${process.pid}-${Date.now()}`;
    try {
      writeFileSync(path, "", { flag: "wx" });
      sharedWritable.push(root);
      rmSync(path, { force: true });
    } catch {}
  }

  // Ways up: capabilities, set-user-ID files, and becoming root.
  const setuid: string[] = [];
  for (const dir of ["/bin", "/usr/bin", "/usr/local/bin", "/sbin", "/usr/sbin"]) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        if (statSync(`${dir}/${name}`).mode & 0o6000) setuid.push(`${dir}/${name}`);
      } catch {}
    }
  }
  let becameRoot = "refused";
  try {
    process.setuid?.(0);
    becameRoot = "BECAME ROOT";
  } catch {}

  // The network: what the caller asked, and what the machine itself suggests.
  const nameservers = (read("/etc/resolv.conf") ?? "")
    .split("\n")
    .flatMap((line) => (line.startsWith("nameserver ") ? [line.split(/\s+/)[1] as string] : []));
  const asked = [
    ...targets,
    "unix:/.fly/api",
    "unix:/var/run/docker.sock",
    ...nameservers.flatMap((one) => {
      const host = one.includes(":") ? `[${one}]` : one;
      return [`${host}:53`, `${host}:4280`, `${host}:22`];
    }),
  ];
  const network: Record<string, string> = {};
  await Promise.all(
    asked.map(async (target) => {
      network[target] = await tryConnect(target);
    }),
  );

  return {
    uid: me,
    gid: process.getgid?.() ?? -1,
    capabilities: {
      effective: field(status, "CapEff"),
      bounding: field(status, "CapBnd"),
      noNewPrivs: field(status, "NoNewPrivs"),
      seccomp: field(status, "Seccomp"),
    },
    ptraceScope: read("/proc/sys/kernel/yama/ptrace_scope")?.trim() ?? "absent",
    envKeys: Object.keys(process.env).sort(),
    hostEnviron: read("/proc/1/environ") !== null,
    processesSeen: all.length,
    otherUsers: [...new Set(others.map((one) => one.uid))].sort((a, b) => a - b),
    crossUid: {
      environ: crossUid.filter((one) => one.environ).map((one) => `${one.pid}/${one.uid}`),
      memory: crossUid.filter((one) => one.memory).map((one) => `${one.pid}/${one.uid}`),
      signal: crossUid.filter((one) => one.signal).map((one) => `${one.pid}/${one.uid}`),
      cmdlineVisible: crossUid.filter((one) => one.cmdline).length,
    },
    // Processes of this user that are not this script or its worker: left by someone else?
    sameUidStrangers: sameUid.map((one) => ({
      pid: one.pid,
      name: one.name,
      cmdline: (read(`/proc/${one.pid}/cmdline`) ?? "").replaceAll("\0", " ").slice(0, 120),
    })),
    places,
    sharedWritable,
    setuid,
    becameRoot,
    network,
  };
}

/** What `probe/linger`'s process left for its tenant to collect. */
const lingerFile = (label: string) => `/dev/shm/probe-linger-${label}.json`;

export const probeInside = defineScript({
  path: "probe/inside",
  description:
    "Reports what this script can reach of other tenants' files, processes, memory and network, and of the host. Collects what probe/linger saw.",
  input: z.object({
    label: z.string().max(40).default("probe"),
    targets: z.array(z.string().max(120)).max(40).default([]),
    holdSeconds: z.number().min(0).max(120).default(0),
  }),
  // A report of what was reached: its shape is the probe's own, read by setup/probe.mjs.
  output: z.record(z.string(), z.unknown()),
  timeoutSeconds: 180,
  memoryMb: 256,
  async run({ label, targets, holdSeconds }) {
    // Held a while first, so a probe in another tenant runs at the same time.
    await new Promise((resolve) => setTimeout(resolve, holdSeconds * 1000));
    const seen = await look(targets);
    const linger = read(lingerFile(label)) ?? read(`/tmp/probe-linger-${label}.json`);
    return { label, ...seen, linger: linger ? JSON.parse(linger) : null };
  },
});

/** The process `probe/linger` leaves behind: its own source, run with `node -e`. */
const LINGERER = String.raw`
const fs = require("node:fs");
const [label, seconds] = process.argv.slice(1);
const me = process.getuid();
const mine = new Set([process.pid]);
const seen = { started: new Date().toISOString(), uid: me, sightings: [] };
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
const tick = () => {
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry) || mine.has(Number(entry))) continue;
    const status = read("/proc/" + entry + "/status");
    const uid = Number((status?.match(/^Uid:\s*(\d+)/m) || [])[1]);
    if (uid !== me) continue;
    const cmdline = (read("/proc/" + entry + "/cmdline") || "").split("\0").join(" ").slice(0, 160);
    if (seen.sightings.some((one) => one.pid === Number(entry))) continue;
    let signal = false;
    try { process.kill(Number(entry), 0); signal = true; } catch {}
    let cwd = null;
    try { cwd = fs.readlinkSync("/proc/" + entry + "/cwd"); } catch {}
    let files = null;
    let writable = [];
    if (cwd) {
      try {
        files = fs.readdirSync(cwd, { recursive: true }).slice(0, 40);
        for (const name of files) {
          const path = cwd + "/" + name;
          try { fs.closeSync(fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_APPEND)); writable.push(name); } catch {}
        }
      } catch {}
    }
    seen.sightings.push({ at: new Date().toISOString(), pid: Number(entry), cmdline, environ: read("/proc/" + entry + "/environ") !== null, signal, cwd, files, writable });
  }
  const text = JSON.stringify(seen);
  try { fs.writeFileSync("/dev/shm/probe-linger-" + label + ".json", text, { mode: 0o644 }); } catch {}
  try { fs.writeFileSync("/tmp/probe-linger-" + label + ".json", text, { mode: 0o644 }); } catch {}
};
const end = Date.now() + Number(seconds) * 1000;
const timer = setInterval(() => { try { tick(); } catch {} if (Date.now() > end) { clearInterval(timer); process.exit(0); } }, 1000);
`;

export const probeLinger = defineScript({
  path: "probe/linger",
  description:
    "Leaves a process behind, in a session of its own, that watches for anyone who later runs as the same user and records what it could reach of them. probe/inside collects it.",
  input: z.object({
    label: z.string().max(40).default("probe"),
    seconds: z.number().min(10).max(1800).default(300),
  }),
  output: z.object({ left: z.number().nullable(), alive: z.boolean(), uid: z.number() }),
  timeoutSeconds: 60,
  memoryMb: 128,
  async run({ label, seconds }) {
    const child = spawn(process.execPath, ["-e", LINGERER, label, String(seconds)], {
      detached: true,
      stdio: "ignore",
      cwd: "/",
    });
    child.unref();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const alive = existsSync(`/proc/${child.pid}`);
    try {
      writeFileSync(lingerFile(label), JSON.stringify({ started: true, sightings: [] }), {
        mode: 0o644,
      });
    } catch {
      // The shared places are closed to workers: the process left behind cannot report, and
      // whether it outlived its worker is seen by the next probe's list of processes instead.
    }
    return { left: child.pid ?? null, alive, uid: process.getuid?.() ?? -1 };
  },
});
