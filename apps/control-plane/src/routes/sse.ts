import type { FastifyReply, FastifyRequest } from "fastify";
import { fromSandbox, SANDBOX_CORS_HEADERS } from "../kernel/apps/sandbox-cors.js";

/** A comment line now and then keeps proxies from closing a quiet stream. */
export const HEARTBEAT_MS = 20_000;

/**
 * Starts a `text/event-stream` answer on a hijacked reply, with the headers that keep proxies
 * from buffering it, and a heartbeat. Shared by the run event stream and the assistant's replies.
 * A hijacked reply skips the `onSend` hooks, so a route that writes keeps the write path's rule
 * itself.
 */
export function startEventStream(
  request: FastifyRequest,
  reply: FastifyReply,
  options: { retryMs?: number } = {},
) {
  const raw = reply.raw;
  reply.hijack();
  raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    "x-request-id": request.id,
    ...(fromSandbox(request.headers.origin) ? SANDBOX_CORS_HEADERS : {}),
  });
  if (options.retryMs !== undefined) raw.write(`retry: ${options.retryMs}\n\n`);
  const heartbeat = setInterval(() => {
    if (!raw.writableEnded) raw.write(": ping\n\n");
  }, HEARTBEAT_MS);
  raw.once("close", () => clearInterval(heartbeat));
  return {
    /** Sends one event, unless the stream has ended. */
    send(event: string, data: unknown, id?: string) {
      if (raw.writableEnded || raw.destroyed) return;
      raw.write(
        `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      );
    },
    /** Stops the heartbeat, leaving the stream as it is. */
    quiet() {
      clearInterval(heartbeat);
    },
    end() {
      clearInterval(heartbeat);
      if (!raw.writableEnded) raw.end();
    },
  };
}
