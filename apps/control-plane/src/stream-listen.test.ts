import type { Database } from "@volvel/db";
import type { FastifyBaseLogger } from "fastify";
import { expect, test, vi } from "vitest";
import { StreamHub, type Subscriber } from "./kernel/stream.js";

/** The hub listens once, for every stream and every waiting worker of this replica. */

const log = { info: () => {}, warn: () => {} } as unknown as FastifyBaseLogger;

const subscriber = (send: Subscriber["send"] = () => {}): Subscriber => ({
  tenantId: "t",
  may: new Map(),
  principal: "member:m",
  send,
});

test("a first try to listen that failed is made again for the next stream", async () => {
  const close = vi.fn(async () => {});
  const listen = vi
    .fn()
    .mockRejectedValueOnce(new Error("sorry, too many clients already"))
    .mockResolvedValue({ pid: 1, close });
  const hub = new StreamHub({ listen } as unknown as Database, log);

  await expect(hub.subscribe(subscriber())).rejects.toThrow("too many clients");
  const unsubscribe = await hub.subscribe(subscriber());
  expect(unsubscribe).toBeTypeOf("function");
  // One connection from then on, however many streams there are.
  await hub.subscribe(subscriber());
  expect(listen).toHaveBeenCalledTimes(2);
  await hub.close();
  expect(close).toHaveBeenCalledTimes(1);
});

test("a worker's claim is woken again once listening works, after a first try that failed", async () => {
  let said: ((channel: string, payload: string) => void) | undefined;
  const listen = vi
    .fn()
    .mockRejectedValueOnce(new Error("the database is starting up"))
    .mockImplementation(async (options: { onMessage: typeof said }) => {
      said = options.onMessage;
      return { pid: 1, close: async () => {} };
    });
  const hub = new StreamHub({ listen } as unknown as Database, log);
  (await hub.armWork("t")).cancel();

  const armed = await hub.armWork("t");
  const began = Date.now();
  const waited = armed.wait(5_000);
  said?.("vx_runs", JSON.stringify({ k: "run", t: "t", w: "w", id: "r" }));
  await waited;
  expect(Date.now() - began).toBeLessThan(2_000);
  await hub.close();
});
