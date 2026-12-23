import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { S3ObjectStore } from "./storage.js";

/** The object store's client against a store that is slow, stops, or never answers (#1358). */

const SILENCE_MS = 1_000;
const CHUNK = Buffer.alloc(100_000, "x");
const CHUNKS = 12;
const MB = 1024 * 1024;
let server: Server;
let store: S3ObjectStore;
let asked = 0;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    asked += 1;
    request.on("error", () => {});
    response.on("error", () => {});
    if (request.url?.includes("silent")) {
      request.resume();
      return;
    }
    if (request.method === "PUT") {
      // Takes a megabyte, and then nothing for a while: never silent for as long as the limit, also
      // not at the end, when the last megabytes are only in the buffers between the two.
      let taken = 0;
      request.on("data", (data: Buffer) => {
        taken += data.length;
        if (taken < MB) return;
        taken = 0;
        request.pause();
        setTimeout(() => request.resume(), 40);
      });
      request.on("end", () => response.writeHead(200).end());
      return;
    }
    response.writeHead(200, { "content-length": CHUNK.length * CHUNKS });
    response.write(CHUNK);
    if (request.url?.includes("stops")) return;
    for (let n = 1; n < CHUNKS; n += 1) {
      await sleep(200);
      response.write(CHUNK);
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  store = new S3ObjectStore(
    {
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      region: "us-east-1",
      bucket: "files",
      accessKeyId: "key",
      secretAccessKey: "not-a-secret",
      forcePathStyle: true,
    },
    SILENCE_MS,
  );
});
afterAll(() => {
  store?.close();
  server?.closeAllConnections();
  server?.close();
});

/** How a call ended, or that it is still waiting after 15 seconds. */
const endOf = (call: Promise<unknown>) =>
  Promise.race([
    call.then(
      () => "done",
      (error: Error) => error.name,
    ),
    sleep(15_000, "still waiting", { ref: false }),
  ]);

describe("a store that is silent", () => {
  test("is given up, after three requests", async () => {
    asked = 0;
    expect(await endOf(store.remove("silent"))).toBe("TimeoutError");
    expect(asked).toBe(3);
    expect(await endOf(store.get("silent"))).toBe("TimeoutError");
    expect(await endOf(store.put("silent", "x", "text/plain"))).toBe("TimeoutError");
  }, 60_000);

  test("in the middle of a file is given up", async () => {
    expect(await endOf(store.get("stops"))).toBe("TimeoutError");
  }, 30_000);
});

describe("a store that is slow but steady", () => {
  test("takes a large file for longer than the limit", async () => {
    const started = Date.now();
    await store.put("slow", Buffer.alloc(64 * MB), "text/plain");
    expect(Date.now() - started).toBeGreaterThan(SILENCE_MS * 2);
  }, 20_000);

  test("sends a large file for longer than the limit", async () => {
    const started = Date.now();
    expect(await store.get("slow")).toHaveLength(CHUNK.length * CHUNKS);
    expect(Date.now() - started).toBeGreaterThan(SILENCE_MS * 2);
  }, 20_000);
});
