import { createServer } from "node:net";
import { expect, test } from "vitest";
import { listen } from "./listener.js";

test("a first connection that fails is given up on: nothing goes on connecting behind it", async () => {
  // A server that ends every connection at once, and counts them.
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };

  await expect(
    listen({
      connectionString: `postgres://someone:secret@127.0.0.1:${port}/none`,
      channels: ["one"],
      onMessage: () => {},
    }),
  ).rejects.toThrow();
  // Long enough for two tries: the first comes after 250 ms, the second 500 ms later.
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  await new Promise((resolve) => server.close(resolve));
  expect(connections).toBe(1);
});
