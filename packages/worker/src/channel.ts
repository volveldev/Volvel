import type { Duplex } from "node:stream";
import { deserialize, serialize } from "node:v8";

/**
 * The most bytes that may follow one message from a script's process: a stored file of 25 MB, as
 * base64 in a call's body, fits. The worker reads no more, and the runner sends no more.
 */
export const BULK_BYTES = 36 * 1024 * 1024;

/**
 * The most bytes of a log line's message that are sent, and kept by the worker. The control plane
 * keeps 8,000 characters of a message, masked: this is more than that, so a secret written across
 * the 8,000th character is still whole when it is masked, and small enough that a request of log
 * lines never goes over the control plane's body limit for one.
 */
export const LOG_MESSAGE_BYTES = 64 * 1024;

/**
 * What is sent of a failure's message and stack, and of the reason a landing session is dropped,
 * in characters. The control plane masks the values a run was given in each, and then keeps half
 * of it: 8,000 characters of a message, 32,000 of a stack and 2,000 of a reason. A value written
 * across the place where it cuts is still whole when it is masked. A control plane older than
 * 0.14.0 takes no more than it keeps.
 */
export const SENT_MESSAGE_CHARS = 16_000;
export const SENT_STACK_CHARS = 64_000;
export const SENT_REASON_CHARS = 4000;

/** The bytes before each message that say how long its head is. */
const LENGTH_BYTES = 4;

/** One side of the channel between a worker and a script's process. */
export interface Channel<Out> {
  /**
   * Sends a message, and after it `bulk`, when given: bytes the other side takes as they are.
   * It resolves once the message is written, and at once on a closed channel.
   */
  send(message: Out, bulk?: Uint8Array): Promise<void>;
  /** Whether a message sent now can still arrive. */
  open(): boolean;
  /**
   * Reads nothing more until `resume`: what the other side writes waits in the pipe, and its
   * writes wait in turn. A message read before the pause is still handed on.
   */
  pause(): void;
  resume(): void;
}

/** The most one side reads of one message. */
export interface ChannelLimits {
  /** The most bytes of a message's head, which is read as V8 wrote it. */
  headBytes: number;
  /** The most bytes that may follow a head, which are not read but handed on as they are. */
  bulkBytes: number;
}

const sized = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

/**
 * The channel between a worker and a script's process, on a pipe of their own. Each message is
 * the length of its head in 4 bytes, then the head as V8 writes it. A head whose `bulk` is a whole
 * number is followed by that many bytes, which are handed on as a buffer and never read as V8's:
 * a chunk of landed rows (decision 0016 §8), or what crosses as JSON text.
 *
 * The other side may write anything to the pipe. A head over `limits.headBytes`, or a bulk over
 * `limits.bulkBytes`, is refused when its length arrives, before any of it is read. Each is read
 * into one buffer of its size. One that
 * cannot be read, that `heard` refuses by returning a problem, or that `heard` throws on, goes to
 * `broken`, and nothing is read after it. Nothing a message holds can throw past this side.
 */
export function openChannel<In, Out>(
  pipe: Duplex,
  limits: ChannelLimits,
  heard: (message: In, bulk: Buffer | undefined) => string | undefined,
  broken: (problem: string) => void,
): Channel<Out> {
  /**
   * What is read next, into a buffer of its own size, made once its length is known: a head's
   * length, a head, or a bulk after its head. A message that comes a byte at a time costs no
   * more than one that comes whole.
   */
  let next: { length: true } | { head: true } | { bulk: true; message: In } = { length: true };
  let target = Buffer.alloc(LENGTH_BYTES);
  let filled = 0;
  let stopped = false;
  const expect = (size: number, what: typeof next) => {
    target = size === LENGTH_BYTES ? Buffer.alloc(LENGTH_BYTES) : Buffer.allocUnsafe(size);
    filled = 0;
    next = what;
  };
  const stop = (problem: string) => {
    stopped = true;
    target = Buffer.alloc(0);
    broken(problem);
  };
  /** Hands a whole message on. Says why it was refused, if it was. */
  const deliver = (message: In, bulk: Buffer | undefined): string | undefined => {
    try {
      return heard(message, bulk);
    } catch (error) {
      return `a message that could not be used (${(error as Error)?.message ?? String(error)})`;
    }
  };
  /** Uses what was read, now that all of it has come. Says why it stopped, if it was refused. */
  const use = (): string | undefined => {
    if ("length" in next) {
      const size = target.readUInt32BE(0);
      if (size > limits.headBytes) {
        return `a message of ${sized(size)}, over the limit of ${sized(limits.headBytes)}`;
      }
      expect(size, { head: true });
      return undefined;
    }
    if ("head" in next) {
      let message: In;
      try {
        message = deserialize(target) as In;
      } catch {
        return "a message that could not be read";
      }
      const bulk = (message as { bulk?: unknown } | null)?.bulk;
      if (bulk === undefined) {
        expect(LENGTH_BYTES, { length: true });
        return deliver(message, undefined);
      }
      if (!Number.isSafeInteger(bulk) || (bulk as number) < 0) {
        return "a message with a size that is not a whole number";
      }
      if ((bulk as number) > limits.bulkBytes) {
        return `a message of ${sized(bulk as number)}, over the limit of ${sized(limits.bulkBytes)}`;
      }
      expect(bulk as number, { bulk: true, message });
      return undefined;
    }
    const { message } = next;
    const bulk = target;
    expect(LENGTH_BYTES, { length: true });
    return deliver(message, bulk);
  };
  let paused = false;
  /** What was read and not yet used when the channel was paused. */
  let rest: Buffer | undefined;
  const take = (chunk: Buffer) => {
    let at = 0;
    while (!stopped) {
      if (filled === target.length) {
        const problem = use();
        if (problem !== undefined) stop(problem);
        continue;
      }
      if (at >= chunk.length) return;
      if (paused) {
        rest = chunk.subarray(at);
        return;
      }
      const copied = chunk.copy(
        target,
        filled,
        at,
        at + Math.min(target.length - filled, chunk.length - at),
      );
      filled += copied;
      at += copied;
    }
  };
  pipe.on("data", take);
  // A pipe whose other end is gone says so here. It must not end the process that holds it.
  pipe.on("error", () => {});
  const open = () => !pipe.destroyed && pipe.writable;
  return {
    open,
    pause() {
      paused = true;
      pipe.pause();
    },
    resume() {
      if (!paused) return;
      paused = false;
      const left = rest;
      rest = undefined;
      if (left) take(left);
      if (!paused) pipe.resume();
    },
    send(message, bulk) {
      if (!open()) return Promise.resolve();
      const head = serialize(bulk ? { ...message, bulk: bulk.length } : message);
      const length = Buffer.alloc(LENGTH_BYTES);
      length.writeUInt32BE(head.length, 0);
      return new Promise<void>((resolve) => {
        pipe.write(Buffer.concat(bulk ? [length, head, bulk] : [length, head]), () => resolve());
      });
    },
  };
}
