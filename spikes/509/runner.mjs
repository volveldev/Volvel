// A stand-in for the worker's runner process (packages/worker/src/runner.ts), for one code model
// run: imports the bundle `volvel build` wrote, reads the model's output schema from its code
// (a `describe`), runs it, writes its rows as CSV in the declared columns, gzips chunks of at most
// 10,000 rows or 4 MB, and hands each to the worker as bytes. PROTOTYPE #509, never merged.
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const send = (message) => new Promise((resolve) => process.send(message, undefined, {}, resolve));
const waiting = new Map();
let next = 0;
let inflight = 0;
let failedChunk;
const ackWaiters = [];
const acked = () => new Promise((resolve) => ackWaiters.push(resolve));
const call = (method, path) =>
  new Promise((resolve, reject) => {
    next += 1;
    waiting.set(next, { resolve, reject });
    void send({ t: "call", id: next, method, path });
  });

/** A value as Postgres's CSV reads it into a column of this type. */
function field(value, type) {
  if (value === null || value === undefined) return "";
  let s;
  if (type === "json") s = JSON.stringify(value);
  else if (value instanceof Date) s = value.toISOString();
  else s = String(value);
  return s === "" || /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

process.on("message", async (message) => {
  if (message.t === "reply") {
    const w = waiting.get(message.id);
    waiting.delete(message.id);
    return message.error ? w.reject(new Error(message.error)) : w.resolve(message.result);
  }
  if (message.t === "taken") {
    inflight -= 1;
    if (message.error) failedChunk = message.error;
    const w = ackWaiters.shift();
    if (w) w();
    return;
  }
  if (message.t !== "start") return;
  const { bundleFile, entry, columns, check, chunkRows, chunkBytes } = message;
  try {
    const exports = await import(pathToFileURL(bundleFile).href);
    const model = exports[entry];
    if (typeof model?.rows !== "function") throw new Error(`The bundle exports no model named "${entry}".`);
    if (message.describe) {
      // As __vx_describe does for a script: the output's JSON Schema, by the zod the bundle was built with.
      const t0 = performance.now();
      const schema = model.output.toJSONSchema({ io: "output", unrepresentable: "any" });
      return await send({ t: "done", described: schema, ms: performance.now() - t0 });
    }
    const ctx = {
      variable: (path) => call("GET", `variables/${path}`),
      log: (...a) => send({ t: "log", message: a.join(" ") }),
    };
    const header = `${columns.map((c) => c.name).join(",")}\n`;
    let text = header;
    let rows = 0;
    let seq = 0;
    let total = 0;
    let checkMs = 0;
    let writeMs = 0;
    let gzipMs = 0;
    let raw = 0;
    let sent = 0;
    const flush = async () => {
      if (rows === 0) return;
      const t = performance.now();
      const body = gzipSync(text, { level: 6 });
      gzipMs += performance.now() - t;
      raw += Buffer.byteLength(text);
      sent += body.length;
      seq += 1;
      // Bytes, not JSON, cross to the worker.
      await send({ t: "chunk", seq, rows, body });
      inflight += 1;
      // At most four chunks in flight: the code waits here, so its memory stays bounded.
      while (inflight >= 4) await acked();
      if (failedChunk) throw new Error(failedChunk);
      text = header;
      rows = 0;
    };
    const t0 = performance.now();
    for await (const row of model.rows(ctx)) {
      total += 1;
      let value = row;
      if (check) {
        const t = performance.now();
        const parsed = model.output.safeParse(row);
        checkMs += performance.now() - t;
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new Error(`Row ${total} does not match the model's output: \`${issue.path.join(".")}\` ${issue.message}.`);
        }
        value = parsed.data;
      }
      const t = performance.now();
      text += `${columns.map((c) => field(value[c.name], c.type)).join(",")}\n`;
      writeMs += performance.now() - t;
      rows += 1;
      if (rows >= chunkRows || text.length >= chunkBytes) await flush();
    }
    await flush();
    while (inflight > 0) await acked();
    if (failedChunk) throw new Error(failedChunk);
    await send({
      t: "done",
      rows: total,
      chunks: seq,
      figures: { totalMs: performance.now() - t0, checkMs, writeMs, gzipMs, rawMb: raw / 1e6, sentMb: sent / 1e6, rssMb: process.memoryUsage().rss / 1e6 },
    });
  } catch (error) {
    await send({ t: "failed", error: { message: error.message } });
  }
});
