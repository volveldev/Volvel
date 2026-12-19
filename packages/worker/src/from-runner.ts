import {
  LOG_MESSAGE_BYTES,
  SENT_MESSAGE_CHARS,
  SENT_REASON_CHARS,
  SENT_STACK_CHARS,
} from "./channel.js";
import type { LogEntry } from "./context.js";
import type { LandingCall } from "./landing.js";

/** The most a log line's fields keep as JSON. A line over it is sent with a note in their place. */
const LOG_FIELDS_BYTES = 32_000;
/** The most of what a failed check read that is kept, as JSON. More is left out. */
const DESCRIBED_BYTES = 64 * 1024;

const LEVELS: readonly string[] = ["debug", "info", "warn", "error"];
/** A time as the runner writes it, and as the control plane takes it. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/**
 * A message from a script's process, checked: what its worker uses of it. What a value holds is
 * JSON text, as it came: the worker passes it on, or reads it only when it is small.
 */
export type Heard =
  | { t: "call"; id: number; method: "GET" | "POST"; path: string; body?: string }
  | { t: "land"; id: number; call: LandingCall }
  /** `line` is the log line as JSON text, checked: `{time, level, message, fields?}`. */
  | { t: "log"; line: string }
  /** `output` is JSON text, or undefined for none; `over`, the size of one past the limit. */
  | { t: "done"; output?: string; over?: number }
  | { t: "failed"; error: { message: string; stack?: string; described?: unknown } };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** JSON text read as a value, or undefined when it is not JSON. Only for text that is small. */
function parsed(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

/**
 * A log line's fields as JSON text, as the control plane takes them: an object of at most
 * `LOG_FIELDS_BYTES`. The text is kept as it came once it is read as an object, and not the
 * object, so lines that wait to be sent take the room of their text. Text over the limit is not
 * read, and fields that are not an object keep a note in their place, so one line cannot hold the
 * rest back.
 */
function fieldsText(text: Buffer): string | undefined {
  if (text.length === 0) return undefined;
  if (text.length > LOG_FIELDS_BYTES) {
    return JSON.stringify({
      truncated: `These fields were ${text.length} bytes, and only ${LOG_FIELDS_BYTES / 1000} KB are kept.`,
    });
  }
  const written = text.toString("utf8");
  const read = parsed(written);
  if (read === undefined) {
    return JSON.stringify({
      dropped: "These fields could not be read as JSON, and were not kept.",
    });
  }
  if (!isRecord(read.value)) {
    return JSON.stringify({ dropped: "These fields were not an object, and were not kept." });
  }
  return written;
}

/** A landing call's head and its bytes, checked: each value is what its kind of call holds. */
function landingCall(call: unknown, bulk: Buffer | undefined): LandingCall | undefined {
  if (!isRecord(call) || typeof call.op !== "string") return undefined;
  switch (call.op) {
    case "open":
      return { op: "open" };
    case "chunk":
      // The session and the numbers are checked again where they become part of a path.
      if (
        !bulk ||
        typeof call.session !== "string" ||
        !isCount(call.sequence) ||
        !isCount(call.firstRow)
      ) {
        return undefined;
      }
      return {
        op: "chunk",
        session: call.session,
        sequence: call.sequence,
        firstRow: call.firstRow,
        body: bulk,
      };
    case "commit":
      if (typeof call.session !== "string" || !isCount(call.chunks) || !isCount(call.rows)) {
        return undefined;
      }
      return { op: "commit", session: call.session, chunks: call.chunks, rows: call.rows };
    case "abort":
      if (typeof call.session !== "string" || typeof call.reason !== "string") return undefined;
      return {
        op: "abort",
        session: call.session,
        reason: call.reason.slice(0, SENT_REASON_CHARS),
      };
    default:
      // A call there is no such thing as: its worker answers that it is not one.
      return { op: call.op } as unknown as LandingCall;
  }
}

/**
 * A message from a script's process, and the bytes after it, checked: the script runs in that
 * process and may send its worker anything. What is not the shape the runner sends is said as a
 * problem, in place of the message. Nothing here walks a value the process made: each is a string,
 * a number, or bytes.
 */
export function readFromRunner(
  message: unknown,
  bulk: Buffer | undefined,
): Heard | { problem: string } {
  if (!isRecord(message) || typeof message.t !== "string") {
    return { problem: "a message that does not say what it is" };
  }
  switch (message.t) {
    case "log": {
      if (
        typeof message.time !== "string" ||
        !TIME.test(message.time) ||
        typeof message.level !== "string" ||
        !LEVELS.includes(message.level) ||
        !bulk ||
        !isCount(message.messageBytes) ||
        message.messageBytes > bulk.length
      ) {
        return { problem: "a log line that is not as the runner writes one" };
      }
      const fields = fieldsText(bulk.subarray(message.messageBytes));
      const entry: Omit<LogEntry, "fields"> = {
        time: message.time,
        level: message.level as LogEntry["level"],
        // The runner sends 64 KB of a message at most, and no more is kept of one.
        message: bulk
          .subarray(0, Math.min(message.messageBytes, LOG_MESSAGE_BYTES))
          .toString("utf8"),
      };
      const line = JSON.stringify(entry);
      // The fields are one JSON object, checked above: written in as the last key.
      return {
        t: "log",
        line: fields === undefined ? line : `${line.slice(0, -1)},"fields":${fields}}`,
      };
    }
    case "call":
      if (
        !Number.isSafeInteger(message.id) ||
        (message.method !== "GET" && message.method !== "POST") ||
        typeof message.path !== "string" ||
        "body" in message
      ) {
        return { problem: "a call that is not as the runner writes one" };
      }
      return {
        t: "call",
        id: message.id as number,
        method: message.method,
        path: message.path,
        ...(bulk ? { body: bulk.toString("utf8") } : {}),
      };
    case "land": {
      const call = landingCall(message.call, bulk);
      if (!Number.isSafeInteger(message.id) || !call) {
        return { problem: "a landing call that is not as the runner writes one" };
      }
      return { t: "land", id: message.id as number, call };
    }
    case "done":
      if ("output" in message || (message.over !== undefined && !isCount(message.over))) {
        return { problem: "an output that is not as the runner writes one" };
      }
      return {
        t: "done",
        ...(bulk ? { output: bulk.toString("utf8") } : {}),
        ...(message.over !== undefined ? { over: message.over as number } : {}),
      };
    case "failed": {
      const error = message.error;
      if (
        !isRecord(error) ||
        typeof error.message !== "string" ||
        (error.stack !== undefined && typeof error.stack !== "string") ||
        "described" in error
      ) {
        return { problem: "a failure that is not as the runner writes one" };
      }
      // What a failed check read goes on to the control plane: more than is kept is left out.
      const described =
        bulk && bulk.length <= DESCRIBED_BYTES ? parsed(bulk.toString("utf8")) : undefined;
      return {
        t: "failed",
        error: {
          message: error.message.slice(0, SENT_MESSAGE_CHARS),
          ...(error.stack !== undefined ? { stack: error.stack.slice(0, SENT_STACK_CHARS) } : {}),
          ...(described !== undefined ? { described: described.value } : {}),
        },
      };
    }
    default:
      return { problem: "a message of a kind its worker does not know" };
  }
}
