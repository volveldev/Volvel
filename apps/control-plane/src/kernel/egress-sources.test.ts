import { createServer, type Server, type Socket } from "node:net";
import { sql } from "@volvel/db";
import { openExternalSqlServer } from "@volvel/db/external-sqlserver";
import { type RedirectingSqlServer, redirectingSqlServer } from "@volvel/db/testing-sources";
import { checkedConnector } from "@volvel/manifest/addresses";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { configureEgress, egressCheck } from "./egress.js";

/** Names this file's DNS answers itself, with the addresses given; other names resolve as usual. */
const names = vi.hoisted(() => new Map<string, string[]>());
vi.mock("node:dns", async (real) => {
  const dns = await real<typeof import("node:dns")>();
  const lookup = ((hostname: string, options: unknown, callback: unknown) => {
    const answer = names.get(hostname);
    if (!answer) return (dns.lookup as (...args: unknown[]) => void)(hostname, options, callback);
    const all = answer.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    const done = (typeof options === "function" ? options : callback) as (
      ...args: unknown[]
    ) => void;
    const wantsAll = typeof options === "object" && (options as { all?: boolean }).all;
    process.nextTick(() =>
      wantsAll ? done(null, all) : done(null, all[0]?.address, all[0]?.family),
    );
  }) as typeof dns.lookup;
  return { ...dns, default: { ...dns, lookup }, lookup };
});

/**
 * Where a connection to a bound source may go, past the host the tenant wrote: every server it
 * reaches is judged by the egress rules, as the host is.
 */

let inside: Server;
let insidePort: number;
const reached: Socket[] = [];

beforeAll(async () => {
  // An address the instance does not reach for a tenant: loopback, which `EGRESS_ALLOW` leaves out.
  inside = createServer((socket) => {
    reached.push(socket);
    socket.destroy();
  });
  await new Promise<void>((resolve) => inside.listen(0, "127.0.0.1", resolve));
  insidePort = (inside.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise((resolve) => inside.close(resolve));
});
afterEach(() => configureEgress({ networks: [], hosts: [] }));

describe("a SQL Server source", () => {
  let front: RedirectingSqlServer;
  beforeAll(async () => {
    front = await redirectingSqlServer({ host: "127.0.0.1", port: insidePort });
  });
  afterAll(() => front.close());

  /** Reads through the server at `port`, which the tenant named by a name the operator allows. */
  async function readThrough(port: number) {
    configureEgress({ networks: [], hosts: ["localhost"] });
    const db = openExternalSqlServer({
      host: "localhost",
      port,
      database: "sales",
      signIn: { kind: "sql-login", user: "reader", password: "secret" },
      tls: "encrypt",
      connector: checkedConnector({ host: "localhost", port }, egressCheck),
    });
    try {
      await expect(sql`select 1`.execute(db)).rejects.toThrow(/private or internal address/);
      expect(reached).toEqual([]);
    } finally {
      await db.destroy();
    }
  }

  /** Reads through a server that sends the connection on to `host`, at the listener inside. */
  async function readRedirectedTo(host: string) {
    const redirecting = await redirectingSqlServer({ host, port: insidePort });
    try {
      await readThrough(redirecting.port);
    } finally {
      await redirecting.close();
    }
  }

  test("a SQL Server's redirect to an address the instance refuses is refused", async () => {
    // The server the tenant named is allowed by its name; where it sends the connection is not.
    await readThrough(front.port);
  }, 20_000);

  test("a SQL Server's redirect to a name for loopback is refused", async () => {
    names.set("warehouse.example", ["127.0.0.1"]);
    await readRedirectedTo("warehouse.example");
  }, 20_000);

  test("a SQL Server's redirect to a name with a public and a private address is refused", async () => {
    // Every address the name has is judged, not only the first.
    names.set("mixed.example", ["93.184.216.34", "127.0.0.1"]);
    await readRedirectedTo("mixed.example");
  }, 20_000);
});
