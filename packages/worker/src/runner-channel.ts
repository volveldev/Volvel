import { EventEmitter } from "node:events";
import { fstatSync } from "node:fs";
import { Socket } from "node:net";
import { type Channel, openChannel } from "./channel.js";
import type { FromRunner, ToRunner } from "./runner.js";

/** The pipe a worker starts a script's process with, to talk to it. */
const PIPE_FD = 3;

/** Whether this process was started with the worker's pipe: imported anywhere else, it was not. */
function hasPipe(): boolean {
  try {
    const stat = fstatSync(PIPE_FD);
    return stat.isSocket() || stat.isFIFO();
  } catch {
    return false;
  }
}

/** What the worker says to this process, each message as a `message` event. */
export const fromWorker = new EventEmitter<{ message: [ToRunner] }>();

/**
 * This process's side of the channel to its worker (see `openChannel`). Without its worker there
 * is no one to report to: when the pipe closes, the process ends.
 */
export const toWorker: Channel<FromRunner> = (() => {
  if (!hasPipe()) {
    const none = () => {};
    return { send: () => Promise.resolve(), open: () => false, pause: none, resume: none };
  }
  const pipe = new Socket({ fd: PIPE_FD, readable: true, writable: true });
  pipe.on("close", () => process.exit(1));
  return openChannel<ToRunner, FromRunner>(
    pipe,
    // What the worker sends is the worker's own: a file it read for the script can be large.
    { headBytes: 0xffff_ffff, bulkBytes: 0 },
    (message) => {
      fromWorker.emit("message", message);
      return undefined;
    },
    () => process.exit(1),
  );
})();
