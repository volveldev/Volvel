#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { parseMachine } from "./machine.js";
import { allowanceFromEnv } from "./source.js";
import { readTokenFile, tokenFileAfterStart, userProblem } from "./token.js";
import { telemetryFromEnv } from "./trace.js";
import { Worker } from "./worker.js";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    token: { type: "string" },
    "token-stdin": { type: "boolean" },
    "token-file": { type: "string" },
    concurrency: { type: "string" },
    "idle-exit": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(`Usage: volvel-worker --url <control plane url> --token <worker credential>

Runs a tenant's scripts. It only makes outbound calls to the control plane.

Options:
  --token-stdin       Read the credential from the first line of standard input.
                      Kept out of the process's environment and command line, where
                      other processes of the same user could read it.
  --token-file <path> Read the credential from the first line of a file, such as a
                      Compose or Docker secret. Not in the environment either.
                      Started as root, the worker reads it, then runs as the user
                      node, which must not be able to read it.
  --concurrency <n>   Runs handled at once. Default 4. VOLVEL_WORKER_CONCURRENCY also sets it.
  --idle-exit <s>     Exit after this many seconds with nothing to do. VOLVEL_WORKER_IDLE_EXIT also sets it.

VOLVEL_URL and VOLVEL_WORKER_TOKEN can be used instead of the flags.`);
  process.exit(0);
}

/** The first line of standard input. */
async function firstLine(): Promise<string | undefined> {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    lines.close();
    return line.trim();
  }
  return undefined;
}

const url = values.url ?? process.env.VOLVEL_URL;
let fromFile: string | undefined;
if (values["token-file"]) {
  try {
    fromFile = readTokenFile(values["token-file"]);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
}
const token = values["token-stdin"]
  ? await firstLine()
  : (fromFile ?? values.token ?? process.env.VOLVEL_WORKER_TOKEN);
if (!url || !token) {
  console.error(
    "volvel-worker needs --url and a credential: --token-file, --token-stdin or --token, or VOLVEL_URL and VOLVEL_WORKER_TOKEN.",
  );
  process.exit(2);
}
// The credential is in memory now. Nothing a script spawns should inherit it.
delete process.env.VOLVEL_WORKER_TOKEN;

// The image starts as root, so that the worker host may be (#29: Fly runs every process as the
// image's user). A worker never runs scripts as root: started as root, it becomes the image's
// `node` user once its credential is read, which a file only root may read allows. A worker host
// names the user each of its workers becomes, in VOLVEL_WORKER_USER (`<uid>:<gid>`). Once it has
// become that user, it checks that it holds no root id and no capability, and that its own files
// in /proc belong to root. If not, it does not start.
const startedAsRoot = process.getuid?.() === 0;
if (startedAsRoot) {
  const named = process.env.VOLVEL_WORKER_USER?.trim();
  const ids = named ? /^(\d+):(\d+)$/.exec(named) : null;
  if (named && !ids) {
    console.error("VOLVEL_WORKER_USER must be <uid>:<gid>, two whole numbers.");
    process.exit(2);
  }
  const user = ids ? { uid: Number(ids[1]), gid: Number(ids[2]) } : { uid: "node", gid: "node" };
  if (user.uid === 0 || user.gid === 0) {
    console.error("VOLVEL_WORKER_USER must name a user and a group other than root.");
    process.exit(2);
  }
  try {
    process.setgroups?.([]);
    process.setgid?.(user.gid);
    process.setuid?.(user.uid);
  } catch (error) {
    console.error(
      `volvel-worker was started as root and could not become the user ${named ?? "node"} (${(error as Error).message}). Give the container CAP_SETUID and CAP_SETGID, or run it as an ordinary user with --token-stdin.`,
    );
    process.exit(2);
  }
  let problem: string | undefined;
  try {
    problem = userProblem(
      readFileSync("/proc/self/status", "utf8"),
      statSync("/proc/self/environ").uid,
    );
  } catch (error) {
    problem = `/proc/self could not be read (${(error as Error).message})`;
  }
  if (problem) {
    console.error(
      `volvel-worker was started as root and became the user ${named ?? "node"}, but ${problem}. It does not start.`,
    );
    process.exit(2);
  }
}

// The worker reads its credential before it gives up root. Its scripts run as the user it becomes,
// which must not be able to read the credential's file. Started as root, it does not start
// until that user cannot.
if (values["token-file"]) {
  const after = tokenFileAfterStart(values["token-file"], startedAsRoot);
  if (after?.refuse) {
    console.error(after.message);
    process.exit(2);
  }
  if (after) {
    console.log(
      JSON.stringify({ time: new Date().toISOString(), level: "warn", message: after.message }),
    );
  }
}

// Scripts run as this worker's own user. With the kernel's ptrace protection off, a
// script's process could read this one's memory, credential included. A worker that gave up root
// is not dumpable, and its scripts cannot attach to it whatever the setting: nothing to say.
try {
  if (!startedAsRoot && readFileSync("/proc/sys/kernel/yama/ptrace_scope", "utf8").trim() === "0") {
    console.log(
      JSON.stringify({
        time: new Date().toISOString(),
        level: "warn",
        message:
          "kernel.yama.ptrace_scope is 0: a script could read this worker's memory. Set it to 1 or more.",
      }),
    );
  }
} catch {
  // Not Linux, or no Yama: nothing to say.
}

/** A flag or its variable, checked before the worker asks for anything. Empty is not set. */
const whole = (flag: string, variable: string, raw: string | undefined) => {
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`--${flag} (or ${variable}) must be a positive whole number.`);
    process.exit(2);
  }
  return parsed;
};
const concurrency = whole(
  "concurrency",
  "VOLVEL_WORKER_CONCURRENCY",
  values.concurrency ?? process.env.VOLVEL_WORKER_CONCURRENCY,
);
const idleExit = whole(
  "idle-exit",
  "VOLVEL_WORKER_IDLE_EXIT",
  values["idle-exit"] ?? process.env.VOLVEL_WORKER_IDLE_EXIT,
);
// Set by the worker host or control plane that started this worker: the machine it shares.
const machine = parseMachine(process.env.VOLVEL_WORKER_MACHINE);
// And what private addresses a data source it reads may be at. A standalone worker has none.
const sourceAllowance = allowanceFromEnv(process.env);
const worker = new Worker({
  url,
  token,
  ...(machine ? { machine } : {}),
  ...(sourceAllowance ? { sourceAllowance } : {}),
  // Set by the worker host that started this worker through volvel-confine: each script's process
  // is started through it too.
  ...(process.env.VOLVEL_CONFINE ? { confine: process.env.VOLVEL_CONFINE } : {}),
  // Spans are sent only when this worker's own environment names somewhere to send them.
  telemetry: telemetryFromEnv(process.env),
  ...(concurrency ? { concurrency } : {}),
  ...(idleExit ? { idleExitSeconds: idleExit } : {}),
  log: (level, message, fields) =>
    console.log(JSON.stringify({ time: new Date().toISOString(), level, message, ...fields })),
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => worker.stop());
}

console.log(
  JSON.stringify({
    time: new Date().toISOString(),
    level: "info",
    message: "worker started",
    workerId: worker.id,
    url,
  }),
);
const reason = await worker.run();
console.log(
  JSON.stringify({
    time: new Date().toISOString(),
    level: "info",
    message: `worker exiting: ${reason}`,
  }),
);
process.exit(reason === "refused" ? 1 : 0);
