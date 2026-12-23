import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Bundle, BundleManifest } from "@volvel/manifest";
import { bundleDigest } from "@volvel/manifest/digest";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import { ownFolder, touchAlive } from "./alive.js";
import {
  BULK_BYTES,
  type Channel,
  type ChannelLimits,
  openChannel,
  SENT_MESSAGE_CHARS,
  SENT_STACK_CHARS,
} from "./channel.js";
import {
  type Bound,
  type Claimed,
  isTask,
  type Job,
  ownCall,
  READ_CONNECTORS,
  SHORT_TASK_KINDS,
  TASK_KINDS,
  type TaskJob,
} from "./context.js";
import { type Heard, readFromRunner } from "./from-runner.js";
import { answerLanding, httpLanding, type LandingTransport } from "./landing.js";
import { type MachineProbe, type MachineShare, NODE_OVERHEAD_MB, procProbe } from "./machine.js";
import type { ToRunner } from "./runner.js";
import type { ServedSource, SourceAllowance } from "./source.js";
import { withHostIdentity } from "./sqlserver-sign-in.js";
import { attemptSpan, sendAttemptSpan, type WorkerTelemetry } from "./trace.js";

export type WorkerLog = (
  level: "info" | "warn" | "error",
  message: string,
  fields?: Record<string, unknown>,
) => void;

export interface WorkerOptions {
  /** The control plane's address. */
  url: string;
  /** A worker credential. */
  token: string;
  /** How many runs this worker handles at once. Default 4. */
  concurrency?: number;
  /** How long an attempt's end is said again to a control plane that cannot take it. */
  reportRetrySeconds?: number;
  /** Stop after this long with nothing to do. Default: never. */
  idleExitSeconds?: number;
  /**
   * A worker that exits when idle also exits after this long below the machine's memory floor
   * with nothing in progress: its own memory is part of what is short, and whoever started it
   * starts another when there is room. Default: 8 to 16 seconds, differing by worker so that
   * the workers of a machine do not all leave together.
   */
  lowMemoryLeaveSeconds?: number;
  /**
   * A file touched each time the control plane answers a request for work, whether or not
   * there was any: what a health check reads. Default: `volvel-worker-alive` in the
   * system's temp directory.
   */
  heartbeatFile?: string;
  /** Where downloaded bundles are kept. Default: a new directory under the system's temp directory. */
  cacheDir?: string;
  log?: WorkerLog;
  /** How long one claim waits for work. Lower in tests. */
  claimWaitSeconds?: number;
  /** The runner each attempt is started with. Default: the one beside this file. */
  runner?: string;
  /**
   * A program each script's process is started through, as the worker host starts this worker:
   * `volvel-confine`. The script's process then has limits of its own inside the worker's, where
   * the kernel has them: it cannot signal its worker (decision 0033 §5).
   */
  confine?: string | undefined;
  /**
   * The machine this worker shares with others, when the host or control plane that
   * started it says: the control plane holds all of them to its slots, and none
   * claims while the machine is short of memory.
   */
  machine?: MachineShare;
  /** Where memory is read from. Replaced in tests. */
  probe?: MachineProbe;
  /** Where this worker sends a span for each attempt. Without it, it sends none. */
  telemetry?: WorkerTelemetry | undefined;
  /**
   * What private addresses a task may reach to read a data source, as the worker host or control
   * plane that started this worker says (decision 0018 §4). A standalone worker has none, and
   * reaches what its own network reaches.
   */
  sourceAllowance?: SourceAllowance | undefined;
}

/** A bundle's code on disk, and what it says it contains. */
interface CachedBundle {
  file: string;
  manifests: BundleManifest[];
}

/** The control plane refused the credential. There is no point in going on. */
class CredentialRefused extends Error {}

/** The control plane said this attempt is over: canceled, timed out or taken back. */
class AttemptOver extends Error {}

/** The control plane is busy, and said when to try again. Nothing was done. */
class Busy extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message);
  }
}

/** How often a script's call is tried again when the control plane is busy. */
const BUSY_RETRIES = 2;
/** The longest a script's call waits before trying again, in seconds. */
const BUSY_WAIT_LIMIT = 5;

/**
 * A request's body that is JSON text already: a call's body as the script's process sent it,
 * passed on whole and never read into objects by the worker, or log lines checked as they came. The control plane reads it, under
 * its own limits. Nothing of the worker's is written into it: what the worker says goes in the
 * query, or beside it as a string (decision 0033 §3).
 */
class JsonText {
  constructor(readonly text: string) {}
}

/** A failure after the script's work was done: running it again would only repeat that work. */
class NoRetry extends Error {}

/** What this package says it is: the version of the instance it was built with. */
export const WORKER_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

/** Log lines kept while the control plane cannot be reached. Past this, the oldest go. */
const MAX_PENDING_LOGS = 5000;
/** And the most bytes of them kept. Past this too, the oldest go. */
const MAX_PENDING_LOG_BYTES = 16 * 1024 * 1024;
/** The most lines the control plane takes in one request. */
const LOG_BATCH = 500;
/**
 * A request of log lines stops near this many bytes, and lines are sent once this many bytes, or
 * `LOG_BATCH` lines, wait. The
 * control plane's body limit is 4 MiB: a request is at most this and one line more, and a line is
 * at most its message of 64 KB, escaped as JSON, and 32 KB of fields.
 */
const LOG_BATCH_BYTES = 512 * 1024;
/**
 * What is sent of a log line refused for its size, in characters. The control plane masks the
 * line, then keeps 8,000 characters of it: twice that is sent, so a value written across the
 * 8,000th character is still whole when it is masked.
 */
const LOG_SENT_CHARS = 16_000;
/** The largest output a run may report. A larger one fails the attempt before it is sent. */
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
/** How often the last send of an attempt is tried, and the first pause between tries. */
const LOG_FINAL_TRIES = 3;
const LOG_RETRY_MS = 250;

/**
 * A log line, as JSON text, cut to twice what the control plane keeps of its message, with a note in
 * place of its fields when they are large. It is what is sent of a line refused for its size.
 */
function cutLine(line: string): string {
  const entry = JSON.parse(line) as { message: string; fields?: unknown };
  entry.message = entry.message.slice(0, LOG_SENT_CHARS);
  if (entry.fields !== undefined && Buffer.byteLength(JSON.stringify(entry.fields)) > 1024) {
    entry.fields = { truncated: "These fields were too large to send, and were not kept." };
  }
  return JSON.stringify(entry);
}

/** Memory for a script that does not say, in MB. */
const DEFAULT_MEMORY_MB = 512;
/** How long a script told to stop has before its process is ended. */
const ABORT_GRACE_MS = 3000;
/** Bundles kept on disk at once. */
const MAX_BUNDLE_FILES = 50;
/** How much of a script process's stderr is kept to explain its end. */
const STDERR_KEPT = 2048;

/** What a script's process may see of the worker's environment. Never the credential. */
const RUNNER_ENVIRONMENT = ["PATH", "TZ", "LANG", "TMPDIR", "NODE_EXTRA_CA_CERTS"];

function runnerEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of RUNNER_ENVIRONMENT) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * The runner beside this file. Run from its TypeScript source, as in this
 * package's own tests, the built one is used.
 */
function defaultRunner(): string {
  const beside = fileURLToPath(new URL("./runner.js", import.meta.url));
  if (existsSync(beside)) return beside;
  return fileURLToPath(new URL("../dist/runner.js", import.meta.url));
}

/** How often a script's memory is looked at. */
const MEMORY_CHECK_MS = 500;
/** When a script's memory is first looked at. */
const FIRST_LOOK_MS = 150;
/** When a run's first heartbeat is sent, with what its script holds by then. */
const FIRST_BEAT_MS = 1500;
/** Long enough for a control plane or its database to restart; a run is waited for no longer. */
const REPORT_RETRY_SECONDS = 90;
/** How long a worker waits before claiming again when its machine is short of memory. */
const LOW_MEMORY_WAIT_MS = 2000;

/** Why a script's process ended without saying how its script did. */
function processEnded(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
  memoryMb: number,
  /** Who ended it, when it was ended: over its memory, by this worker, or by neither. */
  killed: "memory" | "worker" | undefined,
): Error {
  const error =
    killed === "memory" || /heap out of memory|Allocation failed/i.test(stderr) || code === 134
      ? new Error(`The script ran out of memory (${memoryMb} MB).`)
      : signal === "SIGKILL" && killed === undefined
        ? new Error("The script was stopped: the machine ran low on memory.")
        : new Error(
            `The script's process ended unexpectedly (${signal ? `signal ${signal}` : `code ${code}`}).`,
          );
  if (stderr.trim()) error.stack = `${error.message}\n${stderr.trim()}`;
  return error;
}

/** A script's process, watched: it may hold its `memoryMb` and Node's own beside it, no more. */
interface ScriptProcess {
  child: ChildProcess;
  /** What the worker says to the script's process. */
  channel: Channel<ToRunner>;
  /**
   * Hears the script's process: `heard` each message it sends, checked, and `refused` once, with
   * why, when it sends one that is not what the runner sends, or one the worker could not use.
   * Nothing it sends is heard after that.
   */
  listen(heard: (message: Heard) => void, refused: (error: Error) => void): void;
  /** Ends the process now, as this worker's own decision. */
  kill(): void;
  /** Why it ended, once it has. */
  ended(code: number | null, signal: NodeJS.Signals | null): Error;
  /** The most the process was seen to hold, in MB, if it was seen at all. */
  peakMb(): number | undefined;
  /** What it held when last looked at, in MB. */
  heldMb(): number | undefined;
  /** Looks now at what it holds: called when it says it is done, which is when it holds most. */
  look(): void;
  dispose(): void;
}

/**
 * The most the worker reads of one message from a script's process. A head holds a few names and
 * numbers, and a failure's words. What a value holds follows it as bytes (see `FromRunner`): a
 * stored file of 25 MB, as base64, is the largest.
 */
const RUNNER_LIMITS: ChannelLimits = { headBytes: 256 * 1024, bulkBytes: BULK_BYTES };

/**
 * Ends a script's process, and every process of its group: what the script started and left in
 * it. A process that left the group is the worker host's to end, which ends every process of the
 * worker's user when the worker ends.
 */
function killGroup(child: ChildProcess) {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  }
  child.kill("SIGKILL");
}

/** Why an output is not reported: past the limit, at `bytes`. The script's work was done. */
function outputTooLarge(bytes: number): NoRetry {
  return new NoRetry(
    `The output is larger than ${MAX_OUTPUT_BYTES / 1024 / 1024} MB (it is ${(bytes / 1024 / 1024).toFixed(1)} MB). The script's work was done and is not repeated. Return less, or store it as a file and return its name.`,
  );
}

function startScript(
  runner: string,
  confine: string | undefined,
  memoryMb: number,
  probe: MachineProbe,
  /** When the process is ended whatever it is doing: past its attempt's limit and the grace after it. */
  deadlineMs: number,
): ScriptProcess {
  // The worker and the script's process talk on a pipe of their own (see `openChannel`), not
  // Node's IPC: what the process writes there is read by the worker's own code, which a message
  // it cannot read does not end. The process leads a group of its own, which is ended with it.
  const command = [process.execPath, `--max-old-space-size=${memoryMb}`, runner];
  const child = spawn(confine ?? (command[0] as string), confine ? command : command.slice(1), {
    env: runnerEnvironment(),
    stdio: ["ignore", "inherit", "pipe", "pipe"],
    detached: true,
  });
  let heard: (message: Heard) => void = () => {};
  let refused: (error: Error) => void = () => {};
  const channel = openChannel<unknown, ToRunner>(
    child.stdio[3] as Duplex,
    RUNNER_LIMITS,
    (raw, bulk) => {
      const message = readFromRunner(raw, bulk);
      if ("problem" in message) return message.problem;
      heard(message);
      return undefined;
    },
    (problem) =>
      refused(
        new Error(`The worker stopped the script, because the script's process sent ${problem}.`),
      ),
  );
  // Scripts give way to the control plane and to the worker that reports on them.
  if (child.pid !== undefined) {
    try {
      setPriority(child.pid, 10);
    } catch {
      // Not allowed here: they run at the worker's own priority.
    }
  }
  // What the script's process says on stderr goes on to the worker's, and its end is kept
  // to say why the process died, if it does.
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEPT);
  });
  let killed: "memory" | "worker" | undefined;
  // The heap limit covers only what JavaScript holds. Buffers, and what native code holds,
  // are counted here instead, from what the process holds in all.
  const limitMb = memoryMb + NODE_OVERHEAD_MB;
  let peak: number | undefined;
  let last: number | undefined;
  const look = () => {
    const held = child.pid === undefined ? undefined : probe.rssMb(child.pid);
    if (held === undefined) return;
    last = held;
    if (held > (peak ?? 0)) peak = held;
    if (held > limitMb && killed === undefined) {
      killed = "memory";
      killGroup(child);
    }
  };
  const watched = child.pid !== undefined && probe.rssMb(child.pid) !== undefined;
  const watching = watched ? setInterval(look, MEMORY_CHECK_MS) : undefined;
  // Once early as well: most scripts end before the first regular look, and one never looked
  // at stays planned at the flat figure for ever.
  const firstLook = watched ? setTimeout(look, FIRST_LOOK_MS) : undefined;
  // The attempt's own limit ends the process through its abort. This ends it even if that is
  // never heard: it depends on nothing the process sends.
  const deadline = setTimeout(() => {
    killed ??= "worker";
    killGroup(child);
  }, deadlineMs);
  return {
    child,
    channel,
    listen(onMessage, onRefused) {
      heard = onMessage;
      refused = onRefused;
    },
    kill() {
      killed ??= "worker";
      killGroup(child);
    },
    ended(code, signal) {
      return processEnded(code, signal, stderr, memoryMb, killed);
    },
    peakMb() {
      return peak === undefined ? undefined : Math.ceil(peak);
    },
    heldMb() {
      return last;
    },
    look() {
      if (watched && child.exitCode === null && child.signalCode === null) look();
    },
    dispose() {
      clearInterval(watching);
      clearTimeout(firstLook);
      clearTimeout(deadline);
    },
  };
}

/** What a script's process held at most, as the control plane is told it: it plans the next start by it. */
function peakOf(script: ScriptProcess | undefined): { peakMb?: number } {
  const peakMb = script?.peakMb();
  return peakMb === undefined ? {} : { peakMb };
}

/** Ends a script's process with its attempt: now, or when the grace already given runs out. */
function endScript(script: ScriptProcess | undefined, killing: NodeJS.Timeout | undefined) {
  if (!script) return;
  const { child } = script;
  if (child.exitCode === null && child.signalCode === null) {
    if (!killing) script.kill();
    child.once("exit", () => {
      clearTimeout(killing);
      script.dispose();
    });
  } else {
    script.dispose();
  }
}

/**
 * How a script's process ends its attempt: with the output it says it is done with, as JSON text
 * or undefined for none, or failed, as
 * it says, by its process's end, or by a message its worker refused. `heard` hears each message
 * first, checked; one it throws on fails this attempt alone.
 */
/**
 * The most calls one script's process has in progress at once. Past it, nothing more is read from
 * it until one ends: its next call waits in its own process.
 */
const CALLS_AT_ONCE = 16;
const callsOf = new WeakMap<Channel<ToRunner>, number>();

/** Does `work`, a call of the script's process on `channel`, counted among its calls at once. */
function counted(channel: Channel<ToRunner>, work: () => Promise<void>): Promise<void> {
  const now = (callsOf.get(channel) ?? 0) + 1;
  callsOf.set(channel, now);
  if (now >= CALLS_AT_ONCE) channel.pause();
  return work().finally(() => {
    const left = (callsOf.get(channel) ?? 1) - 1;
    callsOf.set(channel, left);
    if (left < CALLS_AT_ONCE) channel.resume();
  });
}

function outcomeOf(
  script: ScriptProcess,
  heard: (message: Heard) => void,
): Promise<string | undefined> {
  return new Promise<string | undefined>((resolve, reject) => {
    script.listen((message) => {
      heard(message);
      if (message.t === "done") {
        // The output, as JSON text: it goes on to the control plane as it came.
        if (message.over !== undefined) reject(outputTooLarge(message.over));
        else resolve(message.output);
      } else if (message.t === "failed") {
        const { error } = message;
        const failure = new Error(error.message);
        if (error.stack) failure.stack = error.stack;
        // What an extract's check read of its table, for the source's history (decision 0026 §3).
        if (error.described !== undefined) Object.assign(failure, { described: error.described });
        reject(failure);
      }
    }, reject);
    script.child.once("exit", (code, signal) => reject(script.ended(code, signal)));
    script.child.once("error", reject);
  });
}

/**
 * Fails when `signal` aborts, with its reason. The script's process then has `ABORT_GRACE_MS` to
 * stop by itself before it is ended; `stopping` is given the timer that ends it.
 */
function abortedOf(
  script: ScriptProcess,
  signal: AbortSignal,
  stopping: (timer: NodeJS.Timeout) => void,
): Promise<never> {
  return new Promise<never>((_, reject) => {
    const stop = () => {
      stopping(setTimeout(() => script.kill(), ABORT_GRACE_MS));
      reject(signal.reason);
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * When a script's process is ended whatever it is doing, counted from its start: its job's limit,
 * then the grace a script told to stop has, then as long again. Its attempt's limit, counted
 * from the claim, comes first; this holds without it.
 */
function deadlineOf(job: { timeoutSeconds: number }): number {
  return job.timeoutSeconds * 1000 + 2 * ABORT_GRACE_MS;
}

/**
 * Runs a tenant's scripts. It only ever calls the control plane: it claims a
 * job, downloads the bundle the run is pinned to, runs the script in a process
 * of its own, and reports back. The script's process never holds the credential.
 */
export class Worker {
  readonly id = randomUUID();
  readonly #options: WorkerOptions;
  readonly #url: string;
  readonly #log: WorkerLog;
  readonly #cacheDir: string;
  readonly #runner: string;
  readonly #probe: MachineProbe;
  /** Bundles on disk by digest, least recently used first. */
  readonly #bundles = new Map<string, Promise<CachedBundle>>();
  #stopping = false;
  #inFlight = 0;
  #lastWork = Date.now();
  /** Since when the machine has been below its memory floor, as this worker saw it. */
  #shortSince: number | undefined;
  readonly #leaveAfterMs: number;
  #claims = new Set<AbortController>();
  /** The scripts in progress, by run, so the control plane can be told what each holds. */
  #scripts = new Map<string, ScriptProcess>();

  constructor(options: WorkerOptions) {
    this.#options = options;
    this.#url = trimTrailingSlashes(options.url);
    this.#log = options.log ?? (() => {});
    this.#cacheDir = options.cacheDir ?? join(tmpdir(), `volvel-worker-${this.id}`);
    this.#runner = options.runner ?? defaultRunner();
    this.#probe = options.probe ?? procProbe;
    this.#leaveAfterMs =
      options.lowMemoryLeaveSeconds !== undefined
        ? options.lowMemoryLeaveSeconds * 1000
        : 8000 + Math.random() * 8000;
  }

  /** Whether the machine has too little memory left to start another script. */
  #shortOfMemory(): boolean {
    const floor = this.#options.machine?.floorMb;
    if (!floor) return false;
    const memory = this.#probe.memory();
    return memory !== undefined && memory.availableMb < floor;
  }

  /** Works until `stop()` is called, the credential is refused, or it has been idle long enough. */
  async run(): Promise<"stopped" | "idle" | "refused"> {
    // A folder this worker makes for itself, unless it was given one.
    await ownFolder(this.#cacheDir, this.#options.cacheDir === undefined);
    let reason: "stopped" | "idle" | "refused" = "stopped";
    const concurrency = this.#options.concurrency ?? 4;
    const slots = Array.from({ length: concurrency }, async (_, slot) => {
      // Of more than one slot, the first is kept for short tasks a person waits for (decision
      // 0024 §3): a read waited 4.4 s behind an extract in a worker whose slots were all busy.
      const kinds: readonly string[] =
        concurrency > 1 && slot === 0 ? SHORT_TASK_KINDS : ["run", ...TASK_KINDS];
      while (!this.#stopping) {
        if (this.#shortOfMemory()) {
          this.#shortSince ??= Date.now();
          // A worker holding nothing is itself part of what is short. While it stayed, a
          // machine full of idle workers never got its memory back, and every script that
          // started was the one stopped for it.
          if (this.#leavesWhenShort()) {
            reason = "idle";
            this.#stopping = true;
            this.#log(
              "info",
              "Leaving: the machine is short of memory and this worker holds no run.",
            );
            break;
          }
          await sleep(LOW_MEMORY_WAIT_MS);
          continue;
        }
        this.#shortSince = undefined;
        try {
          const job = await this.#claim(kinds);
          if (job) {
            this.#inFlight += 1;
            try {
              await (isTask(job) ? this.#task(job) : this.#execute(job));
            } finally {
              this.#inFlight -= 1;
              this.#lastWork = Date.now();
            }
          } else if (this.#idle()) {
            reason = "idle";
            this.#stopping = true;
          }
        } catch (error) {
          if (error instanceof CredentialRefused) {
            reason = "refused";
            this.#stopping = true;
          } else if (!this.#stopping) {
            this.#log("warn", "The control plane could not be reached. Trying again.", {
              error: (error as Error).message,
            });
            await sleep(2000);
          }
        }
      }
    });
    await Promise.all(slots);
    await rm(this.#cacheDir, { recursive: true, force: true });
    return reason;
  }

  /**
   * Stops taking new work and lets runs in progress finish. A claim that is
   * still waiting is dropped: the control plane sees the connection close and
   * hands out nothing for it.
   */
  stop(): void {
    this.#stopping = true;
    for (const claim of this.#claims) claim.abort();
  }

  /** What the control plane is told with a claim, so it hands out a script only where one fits. */
  #memoryNow(): {
    availableMb?: number;
    floorMb?: number;
    scripts?: { runId: string; rssMb: number }[];
  } {
    const floorMb = this.#options.machine?.floorMb;
    const availableMb = this.#probe.memory()?.availableMb;
    if (!floorMb || availableMb === undefined) return {};
    const scripts = [...this.#scripts].flatMap(([runId, script]) => {
      const rssMb = script.heldMb();
      return rssMb === undefined ? [] : [{ runId, rssMb: Math.round(rssMb) }];
    });
    return {
      availableMb: Math.round(availableMb),
      floorMb,
      ...(scripts.length ? { scripts } : {}),
    };
  }

  /** Whether to give the machine this worker's memory back: only a worker that would exit when idle does. */
  #leavesWhenShort(): boolean {
    if (this.#options.idleExitSeconds === undefined || this.#inFlight > 0) return false;
    return this.#shortSince !== undefined && Date.now() - this.#shortSince > this.#leaveAfterMs;
  }

  #idle(): boolean {
    const limit = this.#options.idleExitSeconds;
    return (
      limit !== undefined && this.#inFlight === 0 && Date.now() - this.#lastWork > limit * 1000
    );
  }

  async #call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.#url}/api/v1/worker${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#options.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { body: body instanceof JsonText ? body.text : JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    if (response.status === 401) throw new CredentialRefused("The worker credential was refused.");
    if (response.status === 409) throw new AttemptOver();
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try {
        detail = JSON.parse(text).detail ?? text;
      } catch {
        // Not a problem document.
      }
      const message = `${method} ${path} answered ${response.status}: ${detail}`;
      if (response.status === 503 && response.headers.get("retry-after")) {
        throw new Busy(message, Number(response.headers.get("retry-after")) || 1);
      }
      throw Object.assign(new Error(message), { status: response.status, detail });
    }
    return (text === "" ? undefined : JSON.parse(text)) as T;
  }

  /**
   * Says how an attempt ended, and says it again while the control plane cannot take it: one
   * that is restarting, or whose database is, answers 5xx or not at all for some seconds. Said
   * once, every script that ended in those seconds was failed as not heard from, though its
   * work was done (phase 35: a database restart of 22 s failed the eight in progress). The
   * attempt's heartbeat goes on meanwhile. A refusal (4xx) is final at once.
   */
  async #report(path: string, body: unknown): Promise<void> {
    const until = Date.now() + (this.#options.reportRetrySeconds ?? REPORT_RETRY_SECONDS) * 1000;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.#call("POST", path, body);
        return;
      } catch (error) {
        const status = (error as { status?: number }).status;
        const passing =
          error instanceof Busy ||
          (!(error instanceof CredentialRefused) &&
            !(error instanceof AttemptOver) &&
            (status === undefined || status >= 500));
        if (!passing || Date.now() >= until) throw error;
        await sleep(Math.min(5000, 500 * 2 ** attempt));
      }
    }
  }

  async #claim(kinds: readonly string[]): Promise<Claimed | null> {
    const abort = new AbortController();
    this.#claims.add(abort);
    try {
      const reply = await this.#call<{ job: Claimed | null }>(
        "POST",
        "/claim",
        {
          workerId: this.id,
          version: WORKER_VERSION,
          waitSeconds: this.#options.claimWaitSeconds ?? 20,
          kinds,
          connectors: [...READ_CONNECTORS],
          ...(this.#options.machine
            ? {
                machine: {
                  name: this.#options.machine.name,
                  slots: this.#options.machine.slots,
                  ...this.#memoryNow(),
                },
              }
            : {}),
        },
        abort.signal,
      );
      // The control plane answered: this worker is well, whether or not there is work.
      const beat = this.#options.heartbeatFile ?? join(tmpdir(), "volvel-worker-alive");
      await touchAlive(beat).catch(() => {});
      return reply.job;
    } catch (error) {
      if (this.#stopping) return null;
      throw error;
    } finally {
      this.#claims.delete(abort);
    }
  }

  /**
   * A bundle's code on disk, downloaded and checked once, then reused by every
   * attempt that runs it. Each attempt imports it in a process of its own, so
   * nothing of it stays in the worker's memory. Past `MAX_BUNDLE_FILES` the
   * least recently used are removed.
   */
  #bundleFile(bundle: { id: string; digest: string }): Promise<CachedBundle> {
    let loading = this.#bundles.get(bundle.digest);
    if (loading) {
      // Most recently used goes last.
      this.#bundles.delete(bundle.digest);
      this.#bundles.set(bundle.digest, loading);
      return loading;
    }
    loading = (async () => {
      const content = await this.#call<Bundle>("GET", `/bundles/${bundle.id}`);
      if (bundleDigest(content) !== bundle.digest) {
        throw new Error("The downloaded bundle does not match its digest.");
      }
      const file = join(this.#cacheDir, `${bundle.digest}.mjs`);
      await writeFile(file, content.code);
      return { file, manifests: content.manifests };
    })();
    this.#bundles.set(bundle.digest, loading);
    loading.catch(() => this.#bundles.delete(bundle.digest));
    while (this.#bundles.size > MAX_BUNDLE_FILES) {
      const [oldest] = this.#bundles.keys();
      if (oldest === undefined) break;
      this.#bundles.delete(oldest);
      // An attempt that already started has the module loaded; a new one downloads it again.
      void rm(join(this.#cacheDir, `${oldest}.mjs`), { force: true });
    }
    return loading;
  }

  async #execute(job: Job): Promise<void> {
    const runPath = `/runs/${job.runId}`;
    const runLanding = httpLanding({
      url: this.#url,
      token: this.#options.token,
      holder: runPath,
      attempt: job.attempt,
    });
    const began = Date.now();
    /** Why the attempt failed, when it did: said on its span. */
    let failed: string | undefined;
    const abort = new AbortController();
    /** Why the attempt ended early, when the control plane ended it. */
    let ended: AttemptOver | CredentialRefused | undefined;

    // Log lines wait here until the control plane has them. A line that cannot be
    // sent stays for the next try; only past the limit, or at the very end, is it
    // given up, and then it is counted so the run can say so.
    // Each line is its JSON text, checked (`readFromRunner`): it waits as text, not as objects.
    const pending: string[] = [];
    /** The size of a line in `pending`, in bytes of its JSON text. */
    const sizeOf = (line: string) => Buffer.byteLength(line);
    let pendingBytes = 0;
    let lost = 0;
    /** Whether a send started because many lines wait is not done yet. */
    let sendingEarly = false;
    /** Whether the last send failed: then lines wait for the next heartbeat, not for the next line. */
    let sendFailed = false;
    const keep = (line: string) => {
      pending.push(line);
      pendingBytes += sizeOf(line);
      bound();
      // A script that writes many lines between heartbeats has them sent as they fill a request, by
      // their number or their bytes, so they do not wait past the limit and go.
      const full = pending.length >= LOG_BATCH || pendingBytes >= LOG_BATCH_BYTES;
      if (!sendingEarly && !sendFailed && full) {
        sendingEarly = true;
        void flush().finally(() => {
          sendingEarly = false;
        });
      }
    };
    const bound = () => {
      while (
        pending.length > 0 &&
        (pending.length > MAX_PENDING_LOGS || pendingBytes > MAX_PENDING_LOG_BYTES)
      ) {
        pendingBytes -= sizeOf(pending.shift() as string);
        lost += 1;
      }
    };
    let maxLines = LOG_BATCH;
    /** A line sent again cut, after the control plane refused it whole. Refused again, it goes. */
    let cut: string | undefined;
    const send = async () => {
      while (pending.length > 0) {
        // A part ends near the byte limit, and a line over it goes alone.
        const entries: string[] = [];
        let bytes = 0;
        while (pending.length > 0 && entries.length < maxLines) {
          const next = pending[0] as string;
          const size = sizeOf(next);
          if (entries.length > 0 && bytes + size > LOG_BATCH_BYTES) break;
          entries.push(next);
          pending.shift();
          bytes += size;
        }
        pendingBytes -= bytes;
        try {
          await this.#call(
            "POST",
            `${runPath}/logs`,
            new JsonText(`{"attempt":${job.attempt},"entries":[${entries.join(",")}]}`),
          );
          maxLines = LOG_BATCH;
        } catch (error) {
          // A line the control plane refuses for its size would be refused again for ever,
          // and the lines behind it with it: parts are halved until the one line is found.
          // That line is sent again cut to what the control plane keeps, and only if that is
          // refused too is it dropped and counted. The rest go on.
          if ((error as { status?: number }).status === 413) {
            if (entries.length > 1) {
              pending.unshift(...entries);
              pendingBytes += bytes;
              maxLines = Math.ceil(entries.length / 2);
            } else if (entries[0] !== cut) {
              cut = cutLine(entries[0] as string);
              pending.unshift(cut);
              pendingBytes += sizeOf(cut);
            } else {
              lost += 1;
            }
            continue;
          }
          pending.unshift(...entries);
          pendingBytes += bytes;
          bound();
          throw error;
        }
      }
    };
    // One send at a time, so lines arrive in the order they were written.
    let sending: Promise<void> = Promise.resolve();
    const flush = (tries = 1) => {
      sending = sending.then(async () => {
        for (let attempt = 0; attempt < tries; attempt += 1) {
          try {
            await send();
            sendFailed = false;
            return;
          } catch {
            sendFailed = true;
            if (attempt + 1 < tries) await sleep(LOG_RETRY_MS * 2 ** attempt);
          }
        }
      });
      return sending;
    };
    /** The last send of the attempt: what still cannot be sent is counted as lost. */
    const settle = async () => {
      await flush(LOG_FINAL_TRIES);
      lost += pending.length;
      pending.length = 0;
      pendingBytes = 0;
      return lost > 0 ? { logsLost: lost } : {};
    };

    const beat = async () => {
      await flush();
      try {
        // What the script holds goes with it: the control plane counts against the machine only
        // what a script has yet to take of what it was planned at.
        const rssMb = this.#scripts.get(job.runId)?.heldMb();
        const reply = await this.#call<{ cancelled: boolean }>("POST", `${runPath}/heartbeat`, {
          attempt: job.attempt,
          workerId: this.id,
          ...(rssMb === undefined ? {} : { rssMb: Math.round(rssMb) }),
        });
        if (reply.cancelled) {
          ended = new AttemptOver();
          abort.abort(new Error("The run was canceled."));
        }
      } catch {
        // A missed heartbeat is not fatal. The next one may get through.
      }
    };
    const heartbeat = setInterval(beat, Math.max(1, job.heartbeatSeconds) * 1000);
    // Once early, for a script still running then: its memory is known within two seconds, not ten.
    const firstBeat = setTimeout(beat, FIRST_BEAT_MS);
    const timeout = setTimeout(
      () =>
        abort.abort(
          new Error(`The run took longer than its limit of ${job.timeoutSeconds} seconds.`),
        ),
      job.timeoutSeconds * 1000,
    );

    let script: ScriptProcess | undefined;
    let killing: NodeJS.Timeout | undefined;
    try {
      const bundle = await this.#bundleFile(job.bundle);
      const memoryMb = job.memoryMb ?? DEFAULT_MEMORY_MB;
      script = startScript(
        this.#runner,
        this.#options.confine,
        memoryMb,
        this.#probe,
        deadlineOf(job),
      );
      const { channel } = script;
      const watched = script;
      this.#scripts.set(job.runId, script);

      const outcome = outcomeOf(script, (message) => {
        if (message.t !== "log") watched.look();
        if (message.t === "log") {
          keep(message.line);
        } else if (message.t === "call") {
          void counted(channel, () => this.#answer(job, channel, message)).catch((error) => {
            if (error instanceof AttemptOver || error instanceof CredentialRefused) {
              ended = error;
              abort.abort(error);
            }
          });
        } else if (message.t === "land") {
          // A model's run lands its rows under its own run and attempt (decision 0016 §8); the
          // control plane takes them only from a run that is the work of a model run.
          this.#land(runLanding, channel, message, (error) => {
            ended = error;
            abort.abort(error);
          });
        }
      });
      void channel.send({
        t: "start",
        job,
        bundleFile: bundle.file,
        manifests: bundle.manifests,
      });

      // A script that ignores the signal must not hold the attempt open past its limit:
      // it is told, then its process is ended.
      const aborted = abortedOf(script, abort.signal, (timer) => {
        killing = timer;
        void channel.send({
          t: "abort",
          message: String((abort.signal.reason as Error)?.message ?? abort.signal.reason),
        });
      });
      const output = await Promise.race([outcome, aborted]);
      const size = output === undefined ? 0 : Buffer.byteLength(output);
      if (size > MAX_OUTPUT_BYTES) throw outputTooLarge(size);
      const logs = await settle();
      await this.#report(`${runPath}/complete`, {
        attempt: job.attempt,
        ...logs,
        ...peakOf(script),
        ...(output === undefined ? {} : { outputJson: output }),
      });
    } catch (error) {
      const logs = await settle();
      if (error instanceof CredentialRefused || ended instanceof CredentialRefused) {
        throw ended ?? error;
      }
      // A canceled or reclaimed attempt has nothing left to report.
      if (ended || error instanceof AttemptOver) return;
      const failure = error instanceof Error ? error : new Error(String(error));
      failed = failure.message;
      await this.#report(`${runPath}/fail`, {
        attempt: job.attempt,
        ...peakOf(script),
        ...(error instanceof NoRetry ? { retry: false } : {}),
        ...logs,
        error: {
          message: failure.message.slice(0, SENT_MESSAGE_CHARS),
          ...(failure.stack ? { stack: failure.stack.slice(0, SENT_STACK_CHARS) } : {}),
        },
      }).catch((reportError) => {
        if (reportError instanceof CredentialRefused) throw reportError;
        if (!(reportError instanceof AttemptOver)) {
          this.#log("warn", "A failure could not be reported.", {
            runId: job.runId,
            error: reportError.message,
          });
        }
      });
    } finally {
      this.#scripts.delete(job.runId);
      clearInterval(heartbeat);
      clearTimeout(firstBeat);
      clearTimeout(timeout);
      // Whatever the script left running ends with its attempt. An aborted one had its
      // grace to stop by itself; any other is ended now.
      endScript(script, killing);
      // The worker's own span of the attempt, sent only by a worker told where to send it.
      const telemetry = this.#options.telemetry;
      const span = telemetry
        ? attemptSpan(telemetry, job, this.id, began, Date.now(), failed)
        : undefined;
      if (telemetry && span) void sendAttemptSpan(telemetry, span);
    }
  }

  /**
   * Does a task: in a process of its own, as a run is, with the same limits,
   * but given what it needs at its start and able to ask for nothing more.
   */
  async #task(job: TaskJob): Promise<void> {
    const taskPath = `/tasks/${job.taskId}`;
    const landing = httpLanding({ url: this.#url, token: this.#options.token, holder: taskPath });
    const abort = new AbortController();
    let ended: AttemptOver | CredentialRefused | undefined;
    const end = (error: unknown) => {
      if (error instanceof AttemptOver || error instanceof CredentialRefused) {
        ended = error;
        abort.abort(error);
      }
    };
    const heartbeat = setInterval(
      () => void this.#call("POST", `${taskPath}/heartbeat`).catch(end),
      Math.max(1, job.heartbeatSeconds) * 1000,
    );
    const timeout = setTimeout(
      () =>
        abort.abort(
          new Error(`The task took longer than its limit of ${job.timeoutSeconds} seconds.`),
        ),
      job.timeoutSeconds * 1000,
    );
    let script: ScriptProcess | undefined;
    let killing: NodeJS.Timeout | undefined;
    try {
      const bundle = job.request.bundle ? await this.#bundleFile(job.request.bundle) : undefined;
      const bound = job.request.connection
        ? await this.#call<Bound>("GET", `${taskPath}/connection`)
        : undefined;
      // The one data source the task reads, while this worker holds the task. It goes to the
      // task's process on its pipe and is never written down (decision 0018 §2).
      // Why the source could not be signed in to before it was read (decision 0025): Entra gave the
      // control plane no token, or this host has no Azure identity. In the source's own words.
      let refused: string | undefined;
      const source = job.request.source
        ? await this.#call<ServedSource>("GET", `${taskPath}/source`).catch((error: unknown) => {
            const { status, detail } = error as { status?: number; detail?: unknown };
            if ((status === 502 || status === 504) && typeof detail === "string" && detail) {
              refused = detail;
              return undefined;
            }
            throw error;
          })
        : undefined;
      // Signed in as this worker host's own Azure identity, where the source says so: the token is
      // asked for here, and the task's process is given it alone (decision 0025 §6).
      const given =
        source && typeof job.request.source === "string"
          ? await withHostIdentity(job.request.source, source, this.#options.sourceAllowance).catch(
              (error: Error) => {
                refused = error.message;
                return undefined;
              },
            )
          : source;
      if (refused !== undefined) {
        // A check found the source refusing, as a read of it would have: a finding, not a fault.
        if (job.kind === "read-source" && job.request.op === "check") {
          await this.#call("POST", `${taskPath}/complete`, {
            result: { ok: false, problem: refused.slice(0, 500), latencyMs: 0 },
          });
          return;
        }
        throw new Error(refused);
      }
      const memoryMb = job.memoryMb ?? DEFAULT_MEMORY_MB;
      script = startScript(
        this.#runner,
        this.#options.confine,
        memoryMb,
        this.#probe,
        deadlineOf(job),
      );
      const { channel } = script;
      const outcome = outcomeOf(script, (message) => {
        if (message.t === "call") {
          // A task is given what it needs. It may ask for nothing.
          void channel.send({
            t: "reply",
            id: message.id,
            error: "A task cannot make this call.",
          });
        } else if (message.t === "land") {
          // Except to land its model run's rows, under its own task (decision 0016 §8): the
          // control plane takes them only from a task whose subject is a model run.
          this.#land(landing, channel, message, end);
        }
      });
      void channel.send({
        t: "task",
        job,
        ...(bundle ? { bundleFile: bundle.file, manifests: bundle.manifests } : {}),
        ...(bound ? { bound } : {}),
        ...(given ? { source: given } : {}),
        ...(source && this.#options.sourceAllowance
          ? { sourceAllowance: this.#options.sourceAllowance }
          : {}),
      });
      const aborted = abortedOf(script, abort.signal, (timer) => {
        killing = timer;
      });
      const result = await Promise.race([outcome, aborted]);
      await this.#call("POST", `${taskPath}/complete`, { resultJson: result ?? "null" });
    } catch (error) {
      if (error instanceof CredentialRefused || ended instanceof CredentialRefused) {
        throw ended ?? error;
      }
      if (ended || error instanceof AttemptOver) return;
      const described = (error as { described?: unknown }).described;
      await this.#call("POST", `${taskPath}/fail`, {
        error: {
          message: ((error as Error).message ?? String(error)).slice(0, SENT_MESSAGE_CHARS),
          // What an extract's check read of its table, for the source's history (decision 0026 §3).
          ...(described !== undefined ? { described } : {}),
        },
      }).catch((reportError) => {
        if (reportError instanceof CredentialRefused) throw reportError;
        if (!(reportError instanceof AttemptOver)) {
          this.#log("warn", "A task's failure could not be reported.", {
            taskId: job.taskId,
            error: reportError.message,
          });
        }
      });
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timeout);
      endScript(script, killing);
    }
  }

  /**
   * Makes a landing call a script's process asked for, on its own job's landing, and answers it.
   * A refused credential, or an attempt the control plane says is over, ends the attempt.
   */
  #land(
    transport: LandingTransport,
    channel: Channel<ToRunner>,
    message: Extract<Heard, { t: "land" }>,
    over: (error: AttemptOver | CredentialRefused) => void,
  ): void {
    void counted(channel, () =>
      answerLanding(transport, message.call).then((reply) => {
        if (!reply.ok && reply.status === 401) over(new CredentialRefused(reply.message));
        void channel.send({ t: "landed", id: message.id, reply });
      }),
    ).catch((error: unknown) => {
      this.#log("warn", "A landing call could not be answered.", {
        error: (error as Error)?.message ?? String(error),
      });
    });
  }

  /** Makes a call a script asked for, if it is one its own run may make, and answers it. */
  async #answer(
    job: Job,
    channel: Channel<ToRunner>,
    message: Extract<Heard, { t: "call" }>,
  ): Promise<void> {
    const reply = (answer: ToRunner) => void channel.send(answer);
    // The path the worker sends is its own, built from the names in the one the script asked for.
    const own = ownCall(job, message.method, message.path);
    if (own === undefined) {
      reply({ t: "reply", id: message.id, error: "A script cannot make this call." });
      return;
    }
    // The attempt is the worker's to say, not the script's: it goes in the query, which the
    // control plane reads before the body. The body is JSON text, as the script's process sent it,
    // and it is passed on whole.
    const [base, query = ""] = own.split("?");
    const params = new URLSearchParams(query);
    params.set("attempt", String(job.attempt));
    const path = `${base}?${params}`;
    const body =
      message.method === "POST" && message.body !== undefined
        ? new JsonText(message.body)
        : undefined;
    try {
      // A busy control plane did nothing with the call, and says when to try again.
      let result: unknown;
      for (let attempt = 0; ; attempt += 1) {
        try {
          result = await this.#call<unknown>(message.method, path, body);
          break;
        } catch (error) {
          if (!(error instanceof Busy) || attempt >= BUSY_RETRIES) throw error;
          await sleep(Math.min(error.retryAfterSeconds, BUSY_WAIT_LIMIT) * 1000);
        }
      }
      reply({ t: "reply", id: message.id, result });
    } catch (error) {
      reply({ t: "reply", id: message.id, error: (error as Error).message ?? String(error) });
      if (error instanceof AttemptOver || error instanceof CredentialRefused) throw error;
    }
  }
}
