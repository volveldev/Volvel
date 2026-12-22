import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { afterEach, describe, expect, it } from "vitest";
import { allowedCall, type Job, ownCall } from "./context.js";
import { type MachineProbe, procProbe } from "./machine.js";
import { Worker } from "./worker.js";

/**
 * The runner's side of its channel to the worker, as the code of a script may reach it: its
 * process is its own, so it may send its worker anything.
 */
const RUNNER_CHANNEL = new URL("../dist/runner-channel.js", import.meta.url).href;
/** The runner itself: a script runs in its process, so this is the module already loaded there. */
const RUNNER = new URL("../dist/runner.js", import.meta.url).href;

/**
 * How often a job asks for a heartbeat, as a control plane says it: `HEARTBEAT_SECONDS / 3`, in
 * `/worker/claim`. It is written here because the worker imports nothing of the control plane's.
 * Lines wait this long for the next heartbeat: a shorter one here hid lines lost on every instance.
 */
const BEAT_SECONDS = 10;

/** A value the control plane knows a run was given, and masks in what the run says. */
const KNOWN = "kv-7Hq2-known-value-Zp9";

/** The scripts these tests run, all in one bundle. */
const CODE = `
import { readFileSync, writeSync } from "node:fs";
import { serialize } from "node:v8";

/** The runner's channel to its worker, loaded by the scripts that talk on it themselves. */
const channel = () => import(${JSON.stringify(RUNNER_CHANNEL)});

/** Writes \`count\` log lines, pausing every 50 so heartbeats can send some. */
export const chatty = {
  async execute(input, ctx) {
    for (let i = 0; i < input.count; i += 1) {
      ctx.log.info("line " + i);
      if (i % 50 === 0) await new Promise((resolve) => setTimeout(resolve, input.pause));
    }
    return { wrote: input.count };
  },
};

/** Writes lines of \`size\` characters, \`count\` of them, and one huge line when told. */
export const wide = {
  async execute(input, ctx) {
    for (let i = 0; i < input.count; i += 1) ctx.log.info("w" + i + ":" + "x".repeat(input.size));
    if (input.huge) ctx.log.info("huge:" + "y".repeat(input.huge));
    ctx.log.info("last");
    return { ok: true };
  },
};

/**
 * Says a text that holds the known value from character \`at\`, with \`after\` characters behind
 * it: as a log line, as the reason a landing session is dropped, or as the message it fails with.
 */
export const across = {
  async execute(input, ctx) {
    const text = "x".repeat(input.at) + ${JSON.stringify(KNOWN)} + "y".repeat(input.after);
    if (input.as === "log") {
      ctx.log.info(text);
      return { ok: true };
    }
    if (input.as === "abort") {
      const { runnerLanding } = await import(${JSON.stringify(RUNNER)});
      await runnerLanding()
        .abort("0d9b7a52-5b7e-4e43-9a0c-6a1f6c3e8b11", text)
        .catch(() => undefined);
      return { ok: true };
    }
    throw new Error(text);
  },
};

/** Writes with console. */
export const consoler = {
  async execute() {
    console.log("hello", { a: 1 });
    console.error("bad");
    return { ok: true };
  },
};

/** Gives back more than the limit. */
export const bulky = {
  async execute() {
    return { blob: "z".repeat(11 * 1024 * 1024) };
  },
};

/** Says which process it is, then never yields and never looks at its signal. */
export const spin = {
  async execute(input, ctx) {
    ctx.log.info("pid", { pid: process.pid });
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (;;) {}
  },
};

/** Keeps everything it allocates. */
export const hog = {
  async execute() {
    const kept = [];
    for (;;) kept.push(new Array(1_000_000).fill(Math.random()));
  },
};

/** Holds \`mb\` of Buffers, outside the JavaScript heap, then waits. */
export const buffers = {
  async execute(input) {
    const held = [];
    for (let i = 0; i < input.mb / 10; i += 1) held.push(Buffer.alloc(10 * 1024 * 1024, i));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return { held: held.length };
  },
};

/** What a script can see of credentials. */
export const nosy = {
  async execute() {
    let environ = "";
    try {
      environ = readFileSync("/proc/self/environ", "utf8");
    } catch {}
    return {
      token: process.env.VOLVEL_WORKER_TOKEN ?? null,
      environHasToken: environ.includes("wt-secret"),
      keys: Object.keys(process.env).sort(),
    };
  },
};

/**
 * What a describe task calls. It tries to reach the control plane the only way it could. Asked
 * for \`stray:<what>\`, it writes its worker that, as \`stray\` does, and waits.
 */
export const __vx_describe = async (entry) => {
  if (entry === "across") {
    throw new Error("x".repeat(7990) + ${JSON.stringify(KNOWN)} + "y".repeat(20_000));
  }
  if (entry.startsWith("stray:")) {
    await put(strays[entry.slice(6)]());
    return await new Promise(() => setInterval(() => {}, 1000));
  }
  const { fromWorker, toWorker } = await channel();
  return await new Promise((resolve) => {
    fromWorker.on("message", (message) => {
      if (message.t === "reply" && message.id === 999) resolve({ entry, answer: message });
    });
    toWorker.send({ t: "call", id: 999, method: "GET", path: "/secrets/api-key" });
  });
};

/** Asks its worker, as its process may, for each path it is given, and says what each answered. */
export const wanderer = {
  async execute(input, ctx) {
    const { fromWorker, toWorker } = await channel();
    const answers = [];
    let next = 5000;
    for (const template of input.paths) {
      const id = (next += 1);
      const path = template.replaceAll("OWN", ctx.run.id);
      answers.push(
        await new Promise((resolve) => {
          const heard = (message) => {
            if (message.t !== "reply" || message.id !== id) return;
            fromWorker.off("message", heard);
            resolve({ path, error: message.error ?? null });
          };
          fromWorker.on("message", heard);
          toWorker.send({ t: "call", id, method: "GET", path });
        }),
      );
    }
    answers.push({ variable: await ctx.variable(".\t./.\t./" + input.other + "/secrets/api-key").catch((error) => error.message) });
    return answers;
  },
};

/** Asks its worker for a landing call there is no such thing as, and says what it answered. */
export const oddLanding = {
  async execute() {
    const { fromWorker, toWorker } = await channel();
    return await new Promise((resolve) => {
      fromWorker.on("message", (message) => {
        if (message.t === "landed" && message.id === 77) resolve(message.reply);
      });
      toWorker.send({ t: "land", id: 77, call: { op: "drop-everything" } });
    });
  },
};

/** A message to the worker, as its process may write one: its length in 4 bytes, then V8's bytes. */
const framed = (body) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
};

/** V8's bytes for { a: { a: ... } }, \`depth\` deep. */
const deepBytes = (depth) =>
  Buffer.concat([
    serialize(true).subarray(0, -1),
    Buffer.from('o"\\x01a'.repeat(depth) + "o{\\x00" + "{\\x01".repeat(depth), "latin1"),
  ]);

/** What \`stray\` writes to its worker, by name. */
const strays = {
  bigint: () => framed(serialize(oddLine({ count: 10n }))),
  circular: () => {
    const loop = { name: "loop" };
    loop.self = loop;
    return framed(serialize(oddLine(loop)));
  },
  deep: () => framed(deepBytes(20_000)),
  nothing: () => framed(serialize(null)),
  unknown: () => framed(serialize({ t: "shout" })),
  log: () => framed(serialize({ t: "log" })),
  call: () => framed(serialize({ t: "call", id: "one", method: "GET", path: "/runs/x/secrets/a" })),
  land: () =>
    framed(serialize({ t: "land", id: 1, call: { op: "chunk", session: "s", sequence: 1, firstRow: 1, body: "rows" } })),
  failed: () => framed(serialize({ t: "failed" })),
  unreadable: () => framed(Buffer.from([0xff, 0xff, 0xff, 0xff])),
  huge: () => Buffer.from([0xff, 0xff, 0xff, 0xf0, 0, 0, 0, 0]),
  dagFields: () => framed(serialize(oddLine(dag(28)))),
  dagOutput: () => framed(serialize({ t: "done", output: dag(28) })),
  dagDescribed: () => framed(serialize({ t: "failed", error: { message: "no", described: dag(28) } })),
  dagCommit: () =>
    framed(serialize({ t: "land", id: 1, call: { op: "commit", session: "s", chunks: dag(28), rows: 1 } })),
  // Only the length of a head, one byte past the most, then nothing.
  longHead: () => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(256 * 1024 + 1, 0);
    return head;
  },
  // A head that says 37 MB follow it, then nothing.
  longBulk: () =>
    framed(serialize({ t: "call", id: 1, method: "POST", path: "/runs/x/events", bulk: 37 * 1024 * 1024 })),
};

/** An object of \`depth\` levels, each holding the one below twice: small to send, huge as JSON. */
const dag = (depth) => {
  let held = { name: "leaf" };
  for (let i = 0; i < depth; i += 1) held = { a: held, b: held };
  return held;
};

const oddLine = (fields) => ({
  t: "log",
  entry: { time: new Date().toISOString(), level: "info", message: "odd", fields },
});

/** Writes all of \`bytes\` to the pipe its worker reads, waiting while it is full. */
const put = async (bytes) => {
  let at = 0;
  while (at < bytes.length) {
    try {
      at += writeSync(3, bytes, at);
    } catch (error) {
      if (error.code !== "EAGAIN") throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
};

/** Writes its worker one message the runner would never send, then writes a line and waits. */
export const stray = {
  async execute(input, ctx) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await put(strays[input.send]());
    await new Promise((resolve) => setTimeout(resolve, 200));
    ctx.log.info("after");
    await new Promise(() => setInterval(() => {}, 1000));
  },
};

/** Starts a process of its own that waits, says which it is, then waits as well. */
export const parent = {
  async execute(input, ctx) {
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    ctx.log.info("child", { pid: child.pid });
    await new Promise(() => setInterval(() => {}, 1000));
  },
};

/** Writes lines whose fields JSON cannot hold, then ends. */
export const noted = {
  async execute(input, ctx) {
    const loop = { name: "loop" };
    loop.self = loop;
    ctx.log.info("big", { count: 10n });
    ctx.log.info("loop", loop);
    ctx.log.info("plain", { ok: true });
    return { ok: true };
  },
};

/** Reaches the control plane through its context. */
export const caller = {
  async execute(input, ctx) {
    const secret = await ctx.secret("api-key");
    await ctx.events.publish("did.it", { secret });
    return { secret };
  },
};

/** Says that 36 MB follow, then writes them a byte at a time, and never ends. */
export const drip = {
  async execute() {
    await put(framed(serialize({ t: "done", bulk: 36 * 1024 * 1024 })));
    const one = Buffer.from([0x20]);
    for (;;) {
      for (let i = 0; i < 200; i += 1) {
        try {
          writeSync(3, one);
        } catch {}
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  },
};

/** Ends with an output of the text it is given, as JSON text that is not one value. */
export const spliced = {
  async execute(input) {
    await put(framed(Buffer.concat([serialize({ t: "done", bulk: Buffer.byteLength(input.text) })])));
    await put(Buffer.from(input.text));
    await new Promise(() => setInterval(() => {}, 1000));
  },
};

/** Sends an event whose body names an attempt of its own. */
export const ownAttempt = {
  async execute(input, ctx) {
    const { toWorker } = await channel();
    const body = Buffer.from('{"event":"e","payload":{},"attempt":7}');
    await put(framed(serialize({ t: "call", id: 5, method: "POST", path: "/runs/" + ctx.run.id + "/events", bulk: body.length })));
    await put(body);
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { sent: toWorker.open() };
  },
};

/** Asks for a secret 40 times at once. */
export const crowd = {
  async execute(input, ctx) {
    const all = await Promise.all(Array.from({ length: 40 }, () => ctx.secret("api-key")));
    return { answered: all.length };
  },
};

/** Writes 3,000 lines with fields of about 28 KB each, many small objects, then ends. */
export const wideFields = {
  async execute(input, ctx) {
    for (let i = 0; i < 3000; i += 1) {
      ctx.log.info("wide " + i, { at: i, rows: Array.from({ length: 3500 }, () => ({ a: 1 })) });
      if (i % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return { ok: true };
  },
};

/**
 * Writes 300 lines of 64 KB, about 20 MB, while its control plane takes no lines, then tells it
 * to take them again.
 */
export const manyLong = {
  async execute(input, ctx) {
    for (let i = 0; i < 300; i += 1) ctx.log.info(String(i).padEnd(64 * 1024, "x"));
    await ctx.events.publish("open-logs", {});
    return { ok: true };
  },
};

/** Writes 7,000 short lines while its control plane takes none, then tells it to take them again. */
export const manyShort = {
  async execute(input, ctx) {
    for (let i = 0; i < 7000; i += 1) ctx.log.info("line " + i);
    await ctx.events.publish("open-logs", {});
    return { ok: true };
  },
};

/** Writes a line of 5 MB, then one more. */
export const fiveMb = {
  async execute(input, ctx) {
    ctx.log.info("huge:" + "y".repeat(5 * 1000 * 1000));
    ctx.log.info("last");
    return { ok: true };
  },
};

/** Writes 5,000 lines of 8 KB, each with fields of almost 32 KB. */
export const fullLines = {
  async execute(input, ctx) {
    const pad = "f".repeat(31_900);
    for (let i = 0; i < 5000; i += 1) {
      ctx.log.info(String(i).padEnd(8 * 1024, "m"), { pad });
      if (i % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    return { ok: true };
  },
};

/** Writes a line of 6 MB. */
export const longLine = {
  async execute(input, ctx) {
    ctx.log.info("é".repeat(3 * 1024 * 1024));
    return { ok: true };
  },
};
`;

function bundle(): Bundle {
  const body: Omit<Bundle, "digest"> = {
    formatVersion: 1,
    sdkVersion: "0.5.0",
    core: { min: "0.1.0", below: "99.0.0" },
    manifests: [],
    code: CODE,
  } as unknown as Omit<Bundle, "digest">;
  return { ...body, digest: bundleDigest(body) } as Bundle;
}

interface Ended {
  runId: string;
  kind: "complete" | "fail";
  body: Record<string, unknown>;
}

interface Platform {
  url: string;
  lines: string[];
  fields: Record<string, unknown>[];
  ended: Ended[];
  /** Every request the worker made, as "METHOD path". */
  requests: string[];
  bodies: Record<string, unknown>[];
  /** The most bytes a log request may hold before it is answered 413, as an older control plane did. */
  maxLogBody: number;
  /** How many log requests fail before they start to succeed. Infinity: they never do. */
  failLogs: number;
  /** How many reports of an attempt's end are answered 500 before they are taken. */
  failReports: number;
  /** How long a secret takes to be answered, in milliseconds. */
  secretMs: number;
  /** Secrets being answered now, and the most at once. */
  atOnce: number;
  mostAtOnce: number;
  /** Runs whose next heartbeat is told the run was canceled. */
  cancel: Set<string>;
}

interface Asked {
  /** A task in place of a run. */
  task?: { kind: string; request: Record<string, unknown> };
  entry: string;
  input?: unknown;
  timeoutSeconds?: number;
  memoryMb?: number;
  /** Asks for a heartbeat this often, in place of what an instance asks for. */
  heartbeatSeconds?: number;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

/** A control plane that hands out the given jobs in turn, then nothing, and records the rest. */
async function platform(jobs: Asked[], failLogs = 0): Promise<Platform & { runIds: string[] }> {
  const content = bundle();
  const queue = jobs.map((job) => ({ ...job, runId: randomUUID() }));
  const state = {
    url: "",
    lines: [] as string[],
    fields: [] as Record<string, unknown>[],
    ended: [] as Ended[],
    requests: [] as string[],
    bodies: [] as Record<string, unknown>[],
    failLogs,
    failReports: 0,
    maxLogBody: Number.POSITIVE_INFINITY,
    cancel: new Set<string>(),
    runIds: queue.map((job) => job.runId),
    secretMs: 0,
    atOnce: 0,
    mostAtOnce: 0,
  };
  // The body is read as bytes and decoded once: a character can be split across two parts of a
  // request, and a part decoded alone gives replacement characters in its place.
  const rawBody = async (request: IncomingMessage) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(chunk as Buffer);
    return Buffer.concat(parts).toString("utf8");
  };
  const reply = (response: ServerResponse, status: number, body?: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body === undefined ? "" : JSON.stringify(body));
  };
  const server = createServer(async (request, response) => {
    const asked = (request.url ?? "").replace("/api/v1/worker", "");
    const path = asked.split("?")[0] as string;
    const raw = await rawBody(request);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    // As the control plane reads them: an output or result as JSON text, beside what the worker
    // says itself.
    let unreadable = false;
    for (const [text, key] of [
      ["outputJson", "output"],
      ["resultJson", "result"],
    ] as const) {
      if (typeof body[text] === "string") {
        try {
          body[key] = JSON.parse(body[text] as string);
        } catch {
          unreadable = true;
        }
        delete body[text];
      }
    }
    state.requests.push(`${request.method} ${asked}`);
    state.bodies.push(body);
    if (unreadable) return reply(response, 400, { detail: "The output is not JSON." });
    const runId = path.split("/")[2] as string;
    if (path === "/claim") {
      const next = queue.shift();
      if (!next) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return reply(response, 200, { job: null });
      }
      if (next.task) {
        return reply(response, 200, {
          job: {
            kind: next.task.kind,
            taskId: next.runId,
            workspaceId: randomUUID(),
            request: { ...next.task.request, bundle: { id: randomUUID(), digest: content.digest } },
            timeoutSeconds: 30,
            memoryMb: 256,
            heartbeatSeconds: BEAT_SECONDS,
          },
        });
      }
      return reply(response, 200, {
        job: {
          runId: next.runId,
          attempt: 1,
          workspaceId: randomUUID(),
          script: { path: next.entry, entry: next.entry },
          input: next.input ?? {},
          bundle: { id: randomUUID(), digest: content.digest },
          timeoutSeconds: next.timeoutSeconds ?? 30,
          ...(next.memoryMb ? { memoryMb: next.memoryMb } : {}),
          heartbeatSeconds: next.heartbeatSeconds ?? BEAT_SECONDS,
          idempotencyKey: "key",
          trigger: { type: "api" },
        },
      });
    }
    if (path.startsWith("/bundles/")) return reply(response, 200, content);
    if (path.endsWith("/heartbeat")) {
      return reply(response, 200, { cancelled: state.cancel.has(runId) });
    }
    if (path.endsWith("/logs")) {
      if (Buffer.byteLength(raw) > state.maxLogBody)
        return reply(response, 413, { detail: "Too large." });
      if (state.failLogs > 0) {
        state.failLogs -= 1;
        return reply(response, 503, { detail: "Not now." });
      }
      const entries = body.entries as { message: string; fields?: Record<string, unknown> }[];
      if (entries.length > 500) return reply(response, 400, { detail: "Too many entries." });
      state.lines.push(...entries.map((entry) => entry.message));
      state.fields.push(...entries.flatMap((entry) => (entry.fields ? [entry.fields] : [])));
      return reply(response, 204);
    }
    if (path.includes("/secrets/api-key")) {
      state.atOnce += 1;
      state.mostAtOnce = Math.max(state.mostAtOnce, state.atOnce);
      await new Promise((resolve) => setTimeout(resolve, state.secretMs));
      state.atOnce -= 1;
      return reply(response, 200, { value: "s3cret" });
    }
    if (path.endsWith("/events")) {
      if (body.event === "open-logs") state.failLogs = 0;
      return reply(response, 204);
    }
    if ((path.endsWith("/complete") || path.endsWith("/fail")) && state.failReports > 0) {
      // A control plane whose database is away: it answers, and can record nothing.
      state.failReports -= 1;
      return reply(response, 500, { detail: "The database cannot be reached." });
    }
    if (path.endsWith("/complete")) {
      state.ended.push({ runId, kind: "complete", body });
      return reply(response, 204);
    }
    if (path.endsWith("/fail")) {
      state.ended.push({ runId, kind: "fail", body });
      return reply(response, 200, { final: true });
    }
    return reply(response, 404, { detail: path });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return state;
}

/** The control plane's body limit for a request of log lines (`LOGS_BODY_LIMIT`). */
const CONTROL_PLANE_LOGS_BODY_LIMIT = 4 * 1024 * 1024;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, ms: number) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await pause(20);
  return check();
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs a worker until `done` holds, or 20 seconds pass. */
async function work(state: Platform, done: () => boolean, token = "token", confine?: string) {
  const worker = new Worker({
    url: state.url,
    token,
    concurrency: 1,
    claimWaitSeconds: 1,
    ...(confine ? { confine } : {}),
  });
  const running = worker.run();
  await until(done, 20_000);
  worker.stop();
  await running;
}

const pidOf = (state: Platform) =>
  state.fields.find((fields) => typeof fields.pid === "number")?.pid as number | undefined;

describe("log delivery", () => {
  it("keeps lines the control plane could not take and delivers them all, in order", async () => {
    // About four seconds of writing: the first three sends fail, then they succeed.
    const state = await platform([{ entry: "chatty", input: { count: 1200, pause: 150 } }], 3);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.lines).toEqual(Array.from({ length: 1200 }, (_, i) => `line ${i}`));
  });

  it("delivers every one of many short lines written between two heartbeats", async () => {
    // About five seconds of writing, 90 KB in all: far fewer bytes than fill a request.
    const state = await platform([{ entry: "chatty", input: { count: 12_000, pause: 20 } }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.lines).toEqual(Array.from({ length: 12_000 }, (_, i) => `line ${i}`));
  });

  it("keeps the newest 5,000 lines while the control plane takes none", async () => {
    const state = await platform([{ entry: "manyShort" }], Number.POSITIVE_INFINITY);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.body.logsLost).toBe(2000);
    expect(state.lines).toEqual(Array.from({ length: 5000 }, (_, i) => `line ${2000 + i}`));
  });

  it("says how many lines were lost when the control plane never takes them", async () => {
    const state = await platform(
      [{ entry: "chatty", input: { count: 20, pause: 0 } }],
      Number.POSITIVE_INFINITY,
    );
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.ended[0]?.body.logsLost).toBe(20);
    expect(state.lines).toEqual([]);
  });
});

describe("log lines of any size", () => {
  it("sends 1.5 MB of lines in parts, so a limit of 1 MiB per request never holds them back", async () => {
    const state = await platform([{ entry: "wide", input: { count: 500, size: 3000 } }]);
    state.maxLogBody = 1024 * 1024;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.lines).toHaveLength(501);
    expect(state.lines.at(-1)).toBe("last");
    expect(state.requests.filter((one) => one.endsWith("/logs")).length).toBeGreaterThan(2);
  });

  it("sends again, cut, the one line a control plane refuses for its size, and sends the rest", async () => {
    const state = await platform([
      { entry: "wide", input: { count: 20, size: 100, huge: 200_000 } },
    ]);
    state.maxLogBody = 40_000;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.lines).toHaveLength(22);
    expect(state.lines.find((line) => line.startsWith("huge:"))).toBe(`huge:${"y".repeat(15_995)}`);
    expect(state.lines.at(-1)).toBe("last");
  });

  it("drops the one line a control plane refuses even cut, counts it, and sends the rest", async () => {
    const state = await platform([
      { entry: "wide", input: { count: 20, size: 100, huge: 200_000 } },
    ]);
    state.maxLogBody = 5_000;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.ended[0]?.body.logsLost).toBe(1);
    expect(state.lines).toHaveLength(21);
    expect(state.lines.some((line) => line.startsWith("huge:"))).toBe(false);
    expect(state.lines.at(-1)).toBe("last");
  });

  it("writes console output to the run's log", async () => {
    const state = await platform([{ entry: "consoler" }]);
    await work(state, () => state.ended.length === 1);
    expect(state.lines).toEqual(["hello { a: 1 }", "bad"]);
  });

  it("says a run succeeded again when the control plane could not take it, and never as failed", async () => {
    const state = await platform([{ entry: "consoler" }]);
    state.failReports = 2;
    await work(state, () => state.ended.length === 1);
    expect(state.ended.map((one) => one.kind)).toEqual(["complete"]);
    expect(state.requests.filter((one) => one.endsWith("/complete"))).toHaveLength(3);
    expect(state.requests.some((one) => one.endsWith("/fail"))).toBe(false);
  });

  it.runIf(process.platform === "linux")(
    "says what a script held, even one that ends at once",
    async () => {
      const state = await platform([{ entry: "consoler" }]);
      await work(state, () => state.ended.length === 1);
      // Looked at when it said it was done: a script over in a tenth of a second is still seen.
      expect(state.ended[0]?.body.peakMb).toBeGreaterThan(10);
    },
  );

  it("refuses an output over its limit before reporting the run done", async () => {
    const state = await platform([{ entry: "bulky" }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("fail");
    // The work was done: the control plane is told not to run it again.
    expect(state.ended[0]?.body.retry).toBe(false);
    expect(((state.ended[0]?.body ?? {}).error as { message: string }).message).toContain(
      "The output is larger than 10 MB",
    );
  });
});

/** What the control plane stores of a text: masked first, then cut to \`kept\` characters. */
const stored = (text: string, kept: number) => text.replaceAll(KNOWN, "[redacted]").slice(0, kept);

describe("a value written across the place where the control plane cuts", () => {
  /** The text is stored masked, with no start of the value left in the clear. */
  const maskedWhole = (sent: string, kept: number) => {
    expect(sent).toContain(KNOWN);
    const text = stored(sent, kept);
    expect(text).toContain("[redacted]");
    expect(text).not.toContain(KNOWN.slice(0, 4));
  };

  it("is sent whole in a log line sent again, cut, after it was refused for its size", async () => {
    const state = await platform([
      { entry: "across", input: { as: "log", at: 7990, after: 200_000 } },
    ]);
    state.maxLogBody = 40_000;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.lines).toHaveLength(1);
    maskedWhole(state.lines[0] as string, 8000);
  });

  it("is sent whole in the message a run fails with", async () => {
    const state = await platform([{ entry: "across", input: { at: 7990, after: 20_000 } }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("fail");
    const error = state.ended[0]?.body.error as { message: string };
    expect(error.message.length).toBe(16_000);
    maskedWhole(error.message, 8000);
  });

  it("is sent whole in the stack a run fails with", async () => {
    // The stack starts "Error: " and the message.
    const state = await platform([{ entry: "across", input: { at: 31_990 - 7, after: 40_000 } }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("fail");
    const error = state.ended[0]?.body.error as { stack: string };
    expect(error.stack.indexOf(KNOWN)).toBe(31_990);
    maskedWhole(error.stack, 32_000);
  });

  it("is sent whole in the message a task fails with", async () => {
    const state = await platform([
      { entry: "unused", task: { kind: "describe", request: { entry: "across" } } },
    ]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("fail");
    const error = state.ended[0]?.body.error as { message: string };
    expect(error.message.length).toBe(16_000);
    maskedWhole(error.message, 8000);
  });

  it("is sent whole in the reason a landing session is dropped", async () => {
    const state = await platform([
      { entry: "across", input: { as: "abort", at: 1990, after: 10_000 } },
    ]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]?.kind).toBe("complete");
    const at = state.requests.findIndex((request) => request.includes("/abort"));
    expect(at).toBeGreaterThanOrEqual(0);
    const reason = (state.bodies[at] as { reason: string }).reason;
    expect(reason.length).toBe(4000);
    maskedWhole(reason, 2000);
  });
});

describe("a process per attempt", () => {
  it("ends a script that ignores its time limit, process and all", async () => {
    const state = await platform([{ entry: "spin", timeoutSeconds: 2 }]);
    const started = Date.now();
    await work(state, () => state.ended.length === 1);
    expect(Date.now() - started).toBeLessThan(7000);
    expect(state.ended[0]).toMatchObject({ kind: "fail" });
    const timedOut = state.ended[0]?.body.error as { message: string } | undefined;
    expect(timedOut?.message).toContain("longer than its limit of 2 seconds");
    const pid = pidOf(state);
    expect(pid).toBeTypeOf("number");
    // Told to stop, then given a few seconds, then ended.
    expect(await until(() => !alive(pid as number), 5000)).toBe(true);
  });

  it("ends a canceled run's process, and reports nothing for it", async () => {
    // The worker hears of the cancel at a heartbeat: what is timed here is what it does then.
    const state = await platform([{ entry: "spin", timeoutSeconds: 60, heartbeatSeconds: 1 }]);
    const [runId] = state.runIds;
    const worker = new Worker({
      url: state.url,
      token: "token",
      concurrency: 1,
      claimWaitSeconds: 1,
    });
    const running = worker.run();
    await until(() => pidOf(state) !== undefined, 10_000);
    const pid = pidOf(state) as number;
    expect(alive(pid)).toBe(true);
    state.cancel.add(runId as string);
    const canceledAt = Date.now();
    expect(await until(() => !alive(pid), 8000)).toBe(true);
    expect(Date.now() - canceledAt).toBeLessThan(5000 + 1000);
    worker.stop();
    await running;
    expect(state.ended).toEqual([]);
  });

  it("ends what a script started, with the script, at its time limit", async () => {
    const state = await platform([{ entry: "parent", timeoutSeconds: 2 }]);
    await work(state, () => state.ended.length === 1);
    const pid = state.fields.find((fields) => typeof fields.pid === "number")?.pid as number;
    expect(pid).toBeTypeOf("number");
    // Told to stop, then given a few seconds, then ended with every process of its group.
    expect(await until(() => !alive(pid), 6000)).toBe(true);
  });

  it("fails a script past its memory, and the next run on the worker still succeeds", async () => {
    const state = await platform([
      { entry: "hog", memoryMb: 64 },
      { entry: "chatty", input: { count: 1, pause: 0 } },
    ]);
    await work(state, () => state.ended.length === 2);
    expect(state.ended[0]).toMatchObject({ kind: "fail" });
    const failed = state.ended[0]?.body.error as { message: string } | undefined;
    expect(failed?.message).toBe("The script ran out of memory (64 MB).");
    expect(state.ended[1]).toMatchObject({ kind: "complete", body: { output: { wrote: 1 } } });
  });

  it.skipIf(procProbe.memory() === undefined)(
    "fails a script that holds more than its memory outside the heap",
    async () => {
      const state = await platform([
        { entry: "buffers", memoryMb: 64, input: { mb: 300 } },
        { entry: "buffers", memoryMb: 512, input: { mb: 100 } },
      ]);
      await work(state, () => state.ended.length === 2);
      const failed = state.ended[0]?.body.error as { message: string } | undefined;
      expect(failed?.message).toBe("The script ran out of memory (64 MB).");
      // Within its memory, Buffers and all, a script is left alone.
      expect(state.ended[1]).toMatchObject({ kind: "complete", body: { output: { held: 10 } } });
    },
  );

  it("gives a script no credential and almost none of the worker's environment", async () => {
    const state = await platform([{ entry: "nosy" }]);
    await work(state, () => state.ended.length === 1, "wt-secret-token");
    const output = state.ended[0]?.body.output as {
      token: string | null;
      environHasToken: boolean;
      keys: string[];
    };
    expect(output.token).toBeNull();
    expect(output.environHasToken).toBe(false);
    for (const key of output.keys) {
      expect(["PATH", "TZ", "LANG", "TMPDIR", "NODE_EXTRA_CA_CERTS"]).toContain(key);
    }
  });

  it("makes a script's calls for it, for its own run and attempt", async () => {
    const state = await platform([{ entry: "caller" }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({
      kind: "complete",
      body: { output: { secret: "s3cret" } },
    });
    const [runId] = state.runIds;
    expect(state.requests).toContain(`GET /runs/${runId}/secrets/api-key?attempt=1`);
    // The attempt is the worker's, in the query; the body is the runner's, as it wrote it.
    const event = state.bodies[state.requests.indexOf(`POST /runs/${runId}/events?attempt=1`)];
    expect(event).toEqual({ attempt: 1, event: "did.it", payload: { secret: "s3cret" } });
  });
});

/**
 * Runs the worker as its own process, as it is run, until `done` holds or 15 seconds pass, and
 * says whether the process was still running then.
 */
async function workApart(
  state: Platform,
  done: () => boolean,
): Promise<{ running: boolean; peakMb: number | undefined }> {
  const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
  const worker = spawn(
    process.execPath,
    [bin, "--url", state.url, "--token", "token", "--concurrency", "1"],
    { env: { PATH: process.env.PATH ?? "" }, stdio: "ignore" },
  );
  await until(() => done() || worker.exitCode !== null || worker.signalCode !== null, 15_000);
  // A last report may still be on its way when the process ended.
  await until(done, 500);
  const running = worker.exitCode === null && worker.signalCode === null;
  // The most the worker's process held, where the system says.
  let peakMb: number | undefined;
  try {
    const status = readFileSync(`/proc/${worker.pid}/status`, "utf8");
    const kb = /VmHWM:\s+(\d+) kB/.exec(status)?.[1];
    if (kb) peakMb = Number(kb) / 1024;
  } catch {
    // Not Linux, or the process is gone.
  }
  worker.kill("SIGKILL");
  return { running, peakMb };
}

describe("whatever a script's process sends, its worker goes on", () => {
  /** What the runner never sends, by what is sent, and how the run it came from ends. */
  const cases = [
    { send: "bigint", ends: "a log line that is not in the runner's format" },
    { send: "circular", ends: "a log line that is not in the runner's format" },
    { send: "deep", ends: "a message that could not be read" },
    { send: "unreadable", ends: "a message that could not be read" },
    { send: "huge", ends: "a message of 4096.0 MB, over the limit of 256 KB" },
    { send: "nothing", ends: "a message that does not say what it is" },
    { send: "unknown", ends: "a message of a kind its worker does not know" },
    { send: "log", ends: "a log line that is not in the runner's format" },
    { send: "call", ends: "a call that is not in the runner's format" },
    { send: "land", ends: "a landing call that is not in the runner's format" },
    { send: "failed", ends: "a failure that is not in the runner's format" },
    { send: "dagFields", ends: "a log line that is not in the runner's format" },
    { send: "dagOutput", ends: "an output that is not in the runner's format" },
    { send: "dagDescribed", ends: "a failure that is not in the runner's format" },
    { send: "dagCommit", ends: "a landing call that is not in the runner's format" },
    { send: "longHead", ends: "a message of 257 KB, over the limit of 256 KB" },
    { send: "longBulk", ends: "a message of 37.0 MB, over the limit of 36.0 MB" },
  ] as const;

  it.each(cases)(
    "a run that sends $send ends by its time limit, and the worker runs the next one",
    async (one) => {
      const state = await platform([
        { entry: "stray", input: { send: one.send }, timeoutSeconds: 2 },
        { entry: "consoler" },
      ]);
      const started = Date.now();
      let firstEnded = 0;
      const { running, peakMb } = await workApart(state, () => {
        if (state.ended.length > 0 && !firstEnded) firstEnded = Date.now();
        return state.ended.length === 2;
      });
      expect(running).toBe(true);
      expect(state.ended.map((ended) => ended.kind)).toEqual(["fail", "complete"]);
      // The limit is 2 seconds; the worker process starts within the rest.
      expect(firstEnded - started).toBeLessThan(5000);
      // What the message held was not built into objects: the worker holds what it held before.
      if (peakMb !== undefined) expect(peakMb).toBeLessThan(300);
      const message = (state.ended[0]?.body.error as { message?: string } | undefined)?.message;
      expect(message).toBe(
        `The worker stopped the script, because the script's process sent ${one.ends}.`,
      );
    },
  );

  it("a message that comes a byte at a time is read within the same memory, and ends by its time limit", async () => {
    const state = await platform([{ entry: "drip", timeoutSeconds: 2 }, { entry: "consoler" }]);
    const started = Date.now();
    let firstEnded = 0;
    const { running, peakMb } = await workApart(state, () => {
      if (state.ended.length > 0 && !firstEnded) firstEnded = Date.now();
      return state.ended.length === 2;
    });
    expect(running).toBe(true);
    expect(state.ended.map((ended) => ended.kind)).toEqual(["fail", "complete"]);
    // The limit is 2 seconds, and a script that goes on past it is ended 3 seconds after.
    expect(firstEnded - started).toBeLessThan(9000);
    // One buffer of 36 MB, and the worker's own: about 100 MB.
    if (peakMb !== undefined) expect(peakMb).toBeLessThan(200);
    expect(state.ended[0]?.body.error).toMatchObject({
      message: "The run took longer than its limit of 2 seconds.",
    });
  });

  it("an output's text changes nothing the worker says beside it", async () => {
    const state = await platform([
      { entry: "spliced", input: { text: 'null,"peakMb":1,"logsLost":9,"attempt":9' } },
      { entry: "spliced", input: { text: '{"kept":true}' } },
    ]);
    await work(state, () => state.ended.length === 2);
    const complete = state.bodies.filter((_, at) => state.requests[at]?.endsWith("/complete"));
    expect(complete).toHaveLength(2);
    // The text goes as one string: the control plane reads it, and refuses it.
    const { peakMb, ...said } = complete[0] as Record<string, unknown>;
    expect(said).toEqual({ attempt: 1 });
    expect(peakMb).not.toBe(1);
    expect(state.ended[0]).toMatchObject({ kind: "fail", body: { attempt: 1 } });
    expect((state.ended[0]?.body.error as { message?: string } | undefined)?.message).toMatch(
      /answered 400: The output is not JSON\.$/,
    );
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.ended[1]).toMatchObject({
      kind: "complete",
      body: { attempt: 1, output: { kept: true } },
    });
    for (const body of state.bodies) expect(body.peakMb === 1 || body.logsLost === 9).toBe(false);
  });

  it("a call's body changes nothing the worker says of its attempt", async () => {
    const state = await platform([{ entry: "ownAttempt" }]);
    await work(state, () => state.ended.length === 1);
    const [runId] = state.runIds;
    const at = state.requests.indexOf(`POST /runs/${runId}/events?attempt=1`);
    expect(at).toBeGreaterThan(-1);
    // Sent as the script wrote it; the control plane reads the attempt from the query.
    expect(state.bodies[at]).toEqual({ event: "e", payload: {}, attempt: 7 });
  });

  it("a script's calls go 16 at a time, and each is answered", async () => {
    const state = await platform([{ entry: "crowd" }]);
    state.secretMs = 200;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { answered: 40 } } });
    expect(state.mostAtOnce).toBe(16);
  });

  it("log lines that wait to be sent are kept to 16 MB, the oldest going first", async () => {
    const state = await platform([{ entry: "manyLong" }], Number.POSITIVE_INFINITY);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { ok: true } } });
    const lost = state.ended[0]?.body.logsLost as number;
    // About 20 MB were written, and 16 MB of them wait.
    expect(lost).toBeGreaterThanOrEqual(40);
    expect(lost).toBeLessThan(70);
    expect(state.lines.map((line) => Number.parseInt(line, 10))).toEqual(
      Array.from({ length: 300 - lost }, (_, i) => lost + i),
    );
  });

  it.skipIf(process.platform === "win32")(
    "a worker started through a confining program starts each script's process through it too",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "confine-"));
      const marks = join(dir, "marks");
      const confine = join(dir, "confine");
      writeFileSync(confine, `#!/bin/sh\necho "$$" >> '${marks}'\nexec "$@"\n`, { mode: 0o755 });
      try {
        const state = await platform([{ entry: "caller" }, { entry: "consoler" }]);
        await work(state, () => state.ended.length === 2, "token", confine);
        expect(state.ended.map((ended) => ended.kind)).toEqual(["complete", "complete"]);
        expect(readFileSync(marks, "utf8").trim().split("\n")).toHaveLength(2);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("log lines with wide fields that wait to be sent take about the room of their text", async () => {
    const state = await platform([{ entry: "wideFields" }], Number.POSITIVE_INFINITY);
    const { running, peakMb } = await workApart(state, () => state.ended.length === 1);
    expect(running).toBe(true);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { ok: true } } });
    // About 84 MB of fields were written, 16 MB of them wait, and none could be sent.
    expect(state.ended[0]?.body.logsLost).toBe(3000);
    if (peakMb !== undefined) expect(peakMb).toBeLessThan(300);
  });

  it("a log line's message is kept to 64 KB", async () => {
    const state = await platform([{ entry: "longLine" }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { ok: true } } });
    expect(state.lines).toHaveLength(1);
    expect(Buffer.byteLength(state.lines[0] as string)).toBeLessThanOrEqual(64 * 1024);
    expect(Buffer.byteLength(state.lines[0] as string)).toBeGreaterThan(64 * 1024 - 4);
  });

  it("a line of 5 MB is kept, cut, by a control plane that takes 4 MiB a request", async () => {
    const state = await platform([{ entry: "fiveMb" }]);
    state.maxLogBody = CONTROL_PLANE_LOGS_BODY_LIMIT;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { ok: true } } });
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.lines).toHaveLength(2);
    // At least what the control plane keeps of a message, and far less than was written.
    expect(state.lines[0]?.startsWith("huge:yyy")).toBe(true);
    expect((state.lines[0] as string).length).toBeGreaterThanOrEqual(8000);
    expect((state.lines[0] as string).length).toBeLessThanOrEqual(64 * 1024);
    expect(state.lines[1]).toBe("last");
  });

  it("5,000 lines of 8 KB, each with 32 KB of fields, all reach a control plane that takes 4 MiB a request", async () => {
    const state = await platform([{ entry: "fullLines" }]);
    state.maxLogBody = CONTROL_PLANE_LOGS_BODY_LIMIT;
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { ok: true } } });
    expect(state.ended[0]?.body.logsLost).toBeUndefined();
    expect(state.lines).toHaveLength(5000);
    expect(state.lines.map((line) => Number.parseInt(line, 10))).toEqual(
      Array.from({ length: 5000 }, (_, i) => i),
    );
    expect(state.fields.every((fields) => (fields.pad as string).length === 31_900)).toBe(true);
  });

  it("a log line whose fields JSON cannot hold keeps a note, and the run goes on", async () => {
    const state = await platform([{ entry: "noted" }]);
    await work(state, () => state.ended.length === 1);
    expect(state.ended[0]).toMatchObject({ kind: "complete", body: { output: { ok: true } } });
    expect(state.lines).toEqual(["big", "loop", "plain"]);
    const dropped = { dropped: "These fields could not be written as JSON, and were not kept." };
    expect(state.fields).toEqual([dropped, dropped, { ok: true }]);
  });

  it("a task that sends a failure not as the runner writes one fails, and the worker runs the next run", async () => {
    const state = await platform([
      { entry: "unused", task: { kind: "describe", request: { entry: "stray:failed" } } },
      { entry: "consoler" },
    ]);
    const { running } = await workApart(state, () => state.ended.length === 2);
    expect(running).toBe(true);
    expect(state.ended.map((ended) => ended.kind)).toEqual(["fail", "complete"]);
    expect(state.ended[0]?.body.error).toEqual({
      message:
        "The worker stopped the script, because the script's process sent a failure that is not in the runner's format.",
    });
  });
});

describe("a script's call reaches only its own run", () => {
  const job = { runId: "r1" } as Job;
  const away = [
    "/runs/r1/secrets/.\t./.\t./r2/secrets/key",
    "/runs/r1/secrets/.\r./.\n./r2/secrets/key",
    "/runs/r1/secrets/\t../\n../r2/secrets/key",
    "/runs/r1/secrets/..\r/..\n/r2/secrets/key",
    "/runs/r1/secrets/.%09./.%0A./r2/secrets/key",
    "/runs/r1/secrets/%2e%2e/%2E%2E/r2/secrets/key",
    "/runs/r1/secrets/.%2e/%2e./r2/secrets/key",
    "/runs/r1/secrets/../../r2/secrets/key",
    "/runs/r1/secrets/./key",
    "/runs/r1/variables/a/./../../../r2/secrets/key",
    "/runs/r1/connections//r2",
    "/runs/r1/secrets/key\u0000",
  ];
  it.each(away)("%j is refused", (path) => {
    expect(ownCall(job, "GET", path)).toBeUndefined();
  });
  it("whatever the path a script asks for, what is sent stays under its own run", () => {
    const names = ["key", "a b", "%2e%2e", "a%2Fb", "ü", "x?y", "#", ";", "'", "~"];
    for (const name of names) {
      for (const kind of ["secrets", "variables", "connections"]) {
        const sent = ownCall(job, "GET", `/runs/r1/${kind}/${encodeURIComponent(name)}?attempt=1`);
        expect(sent, name).toBeDefined();
        const url = new URL(sent as string, "http://control.invalid/api/v1/worker/");
        expect(url.pathname.startsWith(`/runs/r1/${kind}/`), sent).toBe(true);
        expect(decodeURIComponent(url.pathname.split("/").at(-1) as string)).toBe(name);
      }
    }
    expect(ownCall(job, "GET", "/runs/r1/variables/clinic/fees?attempt=1")).toBe(
      "/runs/r1/variables/clinic/fees?attempt=1",
    );
  });
  it("a script's process that asks for another run's path is refused, and nothing reaches the other run", async () => {
    const other = randomUUID();
    const state = await platform([
      {
        entry: "wanderer",
        input: {
          other,
          paths: [
            `/runs/OWN/secrets/.\t./.\t./${other}/secrets/api-key`,
            `/runs/OWN/secrets/.\r./.\n./${other}/secrets/api-key`,
            `/runs/OWN/secrets/%2e%2e/%2e%2e/${other}/secrets/api-key`,
            `/runs/OWN/secrets/../../${other}/secrets/api-key`,
          ],
        },
      },
    ]);
    await work(state, () => state.ended.length === 1);
    const [runId] = state.runIds;
    expect(state.ended[0]?.kind).toBe("complete");
    expect(state.requests.filter((request) => request.includes(other))).toEqual([]);
    const answers = state.ended[0]?.body.output as { error?: string | null }[];
    for (const answer of answers.slice(0, 4)) {
      expect(answer.error).toBe("A script cannot make this call.");
    }
    for (const request of state.requests) {
      const path = request.split(" ")[1] as string;
      if (path === "/claim" || path.startsWith("/bundles/")) continue;
      expect(path.startsWith(`/runs/${runId}/`), request).toBe(true);
    }
  });
});

describe("a script's landing call the worker has no answer for", () => {
  it("is refused, and the worker carries on", async () => {
    const state = await platform([{ entry: "oddLanding" }, { entry: "caller" }]);
    await work(state, () => state.ended.length === 2);
    expect(state.ended[0]).toMatchObject({
      kind: "complete",
      body: {
        output: { ok: false, message: expect.stringContaining("open, chunk, commit or abort") },
      },
    });
    expect(state.ended[1]).toMatchObject({
      kind: "complete",
      body: { output: { secret: "s3cret" } },
    });
  });
});

describe("whatever names a call holds, what the worker sends stays under the run's own address", () => {
  it("for many random paths", () => {
    const job = { runId: "0d9b7a52-5b7e-4e43-9a0c-6a1f6c3e8b11" } as Job;
    const own = `/api/v1/worker/runs/${job.runId}/`;
    const pieces = [
      ".",
      "..",
      "%2e",
      "%2E",
      "%2f",
      "%5c",
      "\\",
      "/",
      "\t",
      "\n",
      "\r",
      "\u0000",
      "\u007f",
      "\u0085",
      " ",
      "?",
      "#",
      "%",
      "%25",
      "a",
      "b",
      "ü",
      "runs",
      "r2",
      "%09",
      "%0a",
      "~",
      "'",
    ];
    let seed = 42;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    let sent = 0;
    for (let i = 0; i < 20000; i += 1) {
      const segments: string[] = [];
      for (let k = 0; k < 1 + random(6); k += 1) {
        let segment = "";
        for (let j = 0; j < 1 + random(3); j += 1) segment += pieces[random(pieces.length)];
        segments.push(segment);
      }
      const kind = ["secrets", "variables", "connections", "connection-group-members", "files"][
        random(5)
      ];
      const path = `/runs/${job.runId}/${kind}/${segments.join("/")}`;
      const built = ownCall(job, "GET", path);
      if (built === undefined) continue;
      sent += 1;
      const url = new URL(`http://control.invalid/api/v1/worker${built}`);
      expect(url.pathname.startsWith(`${own}${kind}/`), JSON.stringify(path)).toBe(true);
    }
    expect(sent).toBeGreaterThan(100);
  });
});

describe("what a script may ask its worker to call", () => {
  const job = { runId: "r1" } as Job;
  it("allows its own run's reads and writes", () => {
    expect(allowedCall(job, "GET", "/runs/r1/secrets/key?attempt=1")).toBe(true);
    expect(allowedCall(job, "GET", "/runs/r1/connection-group-members/a%2Fb/crm")).toBe(true);
    expect(allowedCall(job, "POST", "/runs/r1/data")).toBe(true);
    expect(allowedCall(job, "POST", "/runs/r1/events")).toBe(true);
    expect(allowedCall(job, "POST", "/runs/r1/tags")).toBe(true);
  });
  it("refuses another run, the run's own report, and anything that folds into a path elsewhere", () => {
    expect(allowedCall(job, "GET", "/runs/r2/secrets/key")).toBe(false);
    expect(allowedCall(job, "POST", "/runs/r1/complete")).toBe(false);
    expect(allowedCall(job, "POST", "/runs/r1/heartbeat")).toBe(false);
    expect(allowedCall(job, "POST", "/runs/r1/logs")).toBe(false);
    expect(allowedCall(job, "GET", "/runs/r1/secrets/../../r2/secrets/key")).toBe(false);
    expect(allowedCall(job, "GET", "/runs/r1/secrets/%2e%2e/%2E%2E/r2/secrets/key")).toBe(false);
    expect(allowedCall(job, "GET", "/runs/r1/secrets\\..\\..\\r2")).toBe(false);
    expect(allowedCall(job, "GET", "/claim")).toBe(false);
    expect(allowedCall(job, "DELETE", "/runs/r1/data")).toBe(false);
  });
});

describe("tasks", () => {
  it("a describe task is given nothing to call: a call it makes is refused, and it says what it found", async () => {
    const control = await platform([
      { entry: "unused", task: { kind: "describe", request: { entry: "typed" } } },
    ]);
    const worker = new Worker({ url: control.url, token: "wt-secret", claimWaitSeconds: 0 });
    const running = worker.run();
    await until(() => control.requests.some((request) => request.endsWith("/complete")), 15_000);
    worker.stop();
    await running;
    // The claim said which kinds this worker takes, and which databases it reads (decision 0023 §9).
    const claims = control.bodies.filter((_, at) => control.requests[at] === "POST /claim") as {
      kinds: string[];
    }[];
    const all = ["run", "describe", "deliver", "test-connection", "describe-source", "extract"];
    expect(claims).toContainEqual(
      expect.objectContaining({
        kinds: [...all, "read-source"],
        connectors: ["postgres", "mysql", "sqlserver"],
      }),
    );
    // One slot of its four is kept for the short tasks a person waits for (decision 0024 §3).
    expect(claims).toContainEqual(
      expect.objectContaining({ kinds: ["read-source", "describe-source", "test-connection"] }),
    );
    expect(claims.every((claim) => claim.kinds.length === 3 || claim.kinds.includes("run"))).toBe(
      true,
    );
    const done = control.requests.findIndex((request) => request.endsWith("/complete"));
    expect(control.requests[done]).toBe(`POST /tasks/${control.runIds[0]}/complete`);
    expect(control.bodies[done]).toEqual({
      result: {
        entry: "typed",
        answer: { t: "reply", id: 999, error: "A task cannot make this call." },
      },
    });
    // Nothing but the bundle and the report was asked of the control plane.
    expect(control.requests.filter((request) => !request.startsWith("POST /claim"))).toEqual([
      expect.stringMatching(/^GET \/bundles\//),
      `POST /tasks/${control.runIds[0]}/complete`,
    ]);
  });
});

describe("a standalone worker's health (HOST-MP7)", () => {
  it("touches its heartbeat file when the control plane answers a request for work, work or not", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const folder = await mkdtemp(join(tmpdir(), "worker-alive-"));
    const heartbeatFile = join(folder, "alive");
    const control = await platform([]);
    const worker = new Worker({
      url: control.url,
      token: "wt-secret",
      claimWaitSeconds: 0,
      heartbeatFile,
    });
    const running = worker.run();
    await until(() => control.requests.some((request) => request === "POST /claim"), 15_000);
    await until(() => existsSync(heartbeatFile), 5000);
    worker.stop();
    await running;
    expect((await readFile(heartbeatFile, "utf8")).trim()).toMatch(/^\d{4}-\d\d-\d\dT/);
    await rm(folder, { recursive: true });
  });
});

describe("a standalone worker's files in the shared temp folder", () => {
  it("writes its heartbeat into the file itself, never through a link put in its place", async () => {
    const { mkdtemp, readFile, rm, symlink, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const folder = await mkdtemp(join(tmpdir(), "worker-alive-"));
    const elsewhere = join(folder, "elsewhere");
    await writeFile(elsewhere, "kept\n");
    const heartbeatFile = join(folder, "alive");
    await symlink(elsewhere, heartbeatFile);
    const control = await platform([]);
    const worker = new Worker({
      url: control.url,
      token: "wt-secret",
      claimWaitSeconds: 0,
      heartbeatFile,
    });
    const running = worker.run();
    await until(
      () => control.requests.filter((request) => request === "POST /claim").length >= 2,
      15_000,
    );
    worker.stop();
    await running;
    expect(await readFile(elsewhere, "utf8")).toBe("kept\n");
    await rm(folder, { recursive: true });
  });

  it("keeps its bundles in a folder of its own that only its user may read", async () => {
    const { stat } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const control = await platform([]);
    const worker = new Worker({ url: control.url, token: "wt-secret", claimWaitSeconds: 0 });
    const running = worker.run();
    await until(() => control.requests.some((request) => request === "POST /claim"), 15_000);
    const folder = await stat(join(tmpdir(), `volvel-worker-${worker.id}`));
    worker.stop();
    await running;
    expect(folder.isDirectory()).toBe(true);
    expect(folder.mode & 0o777).toBe(0o700);
    expect(folder.uid).toBe(process.getuid?.() ?? folder.uid);
  });

  it("does not keep its bundles through a link, or in a folder already there", async () => {
    const { mkdtemp, mkdir, rm, symlink } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const folder = await mkdtemp(join(tmpdir(), "worker-cache-"));
    const real = join(folder, "real");
    await mkdir(real);
    const linked = join(folder, "linked");
    await symlink(real, linked);
    const control = await platform([]);
    const through = new Worker({ url: control.url, token: "wt-secret", cacheDir: linked });
    await expect(through.run()).rejects.toThrow(/not a folder that belongs to this worker/);
    // Its default folder is new each time: one already there is refused.
    const worker = new Worker({ url: control.url, token: "wt-secret" });
    await symlink(real, join(tmpdir(), `volvel-worker-${worker.id}`));
    await expect(worker.run()).rejects.toThrow(/EEXIST/);
    await rm(join(tmpdir(), `volvel-worker-${worker.id}`));
    expect(control.requests).toEqual([]);
    await rm(folder, { recursive: true });
  });
});

describe("a machine shared with other workers", () => {
  /** A machine whose free memory the test sets. */
  const machine = (available: { mb: number }): MachineProbe => ({
    memory: () => ({ totalMb: 2048, availableMb: available.mb }),
    rssMb: () => undefined,
    children: () => [],
  });

  it("claims nothing while the machine is below its memory floor, then carries on", async () => {
    const state = await platform([{ entry: "chatty", input: { count: 1, pause: 0 } }]);
    const free = { mb: 100 };
    const worker = new Worker({
      url: state.url,
      token: "token",
      concurrency: 1,
      claimWaitSeconds: 1,
      machine: { name: "m1", slots: 4, floorMb: 200 },
      probe: machine(free),
    });
    const running = worker.run();
    await pause(1500);
    expect(state.requests.filter((request) => request === "POST /claim")).toEqual([]);
    free.mb = 1000;
    await until(() => state.ended.length === 1, 10_000);
    worker.stop();
    await running;
    expect(state.ended[0]).toMatchObject({ kind: "complete" });
    // Each claim names the machine and its slots, so the control plane can hold all its workers to them.
    const claim = state.bodies[state.requests.indexOf("POST /claim")];
    // It also says what memory it saw, so a burst of claims is not all granted on one reading.
    expect(claim?.machine).toEqual({ name: "m1", slots: 4, availableMb: 1000, floorMb: 200 });
  });

  it("leaves when the machine stays short of memory and it holds no run, if it is one that exits when idle", async () => {
    const state = await platform([]);
    const worker = new Worker({
      url: state.url,
      token: "token",
      concurrency: 1,
      claimWaitSeconds: 1,
      idleExitSeconds: 600,
      lowMemoryLeaveSeconds: 1,
      machine: { name: "m1", slots: 4, floorMb: 200 },
      probe: machine({ mb: 100 }),
    });
    // Its memory is part of what is short: it gives it back, long before it would count as idle.
    expect(await worker.run()).toBe("idle");
    expect(state.requests.filter((request) => request === "POST /claim")).toEqual([]);
  }, 15_000);

  it("stays through a shortage when it never exits by itself: nobody would start it again", async () => {
    const state = await platform([]);
    const worker = new Worker({
      url: state.url,
      token: "token",
      concurrency: 1,
      claimWaitSeconds: 1,
      lowMemoryLeaveSeconds: 1,
      machine: { name: "m1", slots: 4, floorMb: 200 },
      probe: machine({ mb: 100 }),
    });
    const running = worker.run();
    await pause(3500);
    worker.stop();
    expect(await running).toBe("stopped");
  }, 15_000);
});
