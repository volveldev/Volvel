import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RedirectingSqlServer, redirectingSqlServer } from "@volvel/db/testing-sources";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { openSourceReader, type ServedSource, type SourceAllowance } from "./source.js";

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
 * Where a worker's reader of a source may connect: a host name or an address over TCP, and every
 * server it reaches judged by what the worker may reach, as the host is.
 */

const listening = (server: Server, at: string | { port: number; host: string }) =>
  new Promise<void>((resolve) => server.listen(at, resolve));

describe("a source host that is a path is refused", () => {
  let dir: string;
  let local: Server;
  const reached: Socket[] = [];
  beforeAll(async () => {
    // A Postgres socket in a folder: what `pg` would connect to for a host that is that folder.
    dir = await mkdtemp(join(tmpdir(), "volvel-source-"));
    local = createServer((socket) => {
      reached.push(socket);
      socket.destroy();
    });
    await listening(local, join(dir, ".s.PGSQL.5432"));
  });
  afterAll(async () => {
    await new Promise((resolve) => local.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const served = (connector: ServedSource["connector"], host: string): ServedSource =>
    connector === "postgres"
      ? { connector, host, port: 5432, database: "d", user: "u", schema: "public", ssl: false }
      : connector === "mysql"
        ? { connector, host, port: 3306, database: "d", user: "u", tls: "verify" }
        : {
            connector,
            host,
            port: 1433,
            database: "d",
            schema: "dbo",
            tls: "verify",
            signIn: { kind: "sql-login", user: "u" },
          };

  const allowances: (SourceAllowance | undefined)[] = [
    undefined,
    { allow: "", setting: "WORKER_SOURCE_ALLOW" },
    { allow: "", setting: "EGRESS_ALLOW" },
  ];

  test("by every connector, with or without a list of what the worker may reach", async () => {
    for (const connector of ["postgres", "mysql", "sqlserver"] as const) {
      for (const allowance of allowances) {
        const reader = openSourceReader("vetsupply", served(connector, dir), { allowance });
        try {
          await expect(reader.describe(), `${connector}, ${allowance?.setting}`).rejects.toThrow(
            `The data source "vetsupply" has the host ${dir}, which is not a host name or an IP address.`,
          );
        } finally {
          await reader.close();
        }
      }
    }
    expect(reached).toEqual([]);
  });
});

describe("a SQL Server source", () => {
  let inside: Server;
  let insidePort: number;
  let front: RedirectingSqlServer;
  const reached: Socket[] = [];
  beforeAll(async () => {
    inside = createServer((socket) => {
      reached.push(socket);
      socket.destroy();
    });
    await listening(inside, { port: 0, host: "127.0.0.1" });
    insidePort = (inside.address() as { port: number }).port;
    front = await redirectingSqlServer({ host: "127.0.0.1", port: insidePort });
  });
  afterAll(async () => {
    await front.close();
    await new Promise((resolve) => inside.close(resolve));
  });

  /** A worker beside the control plane, whose list allows the server the tenant named by name. */
  const readerAt = (port: number) =>
    openSourceReader(
      "vetsupply",
      {
        connector: "sqlserver",
        host: "localhost",
        port,
        database: "sales",
        schema: "dbo",
        tls: "encrypt",
        signIn: { kind: "sql-login", user: "reader", password: "secret" },
      },
      { allowance: { allow: "localhost", setting: "EGRESS_ALLOW" } },
    );

  /** Reads through a server that sends the connection on to `host`, at the listener inside. */
  async function readRedirectedTo(host: string) {
    const redirecting = await redirectingSqlServer({ host, port: insidePort });
    const reader = readerAt(redirecting.port);
    try {
      await expect(reader.describe()).rejects.toThrow(
        /a private address the worker host does not let workers reach/,
      );
      expect(reached).toEqual([]);
    } finally {
      await reader.close();
      await redirecting.close();
    }
  }

  test("a SQL Server's redirect to an address the worker may not reach is refused", async () => {
    // Where the server the tenant named sends the connection is judged on its own.
    const reader = readerAt(front.port);
    try {
      await expect(reader.describe()).rejects.toThrow(
        /a private address the worker host does not let workers reach/,
      );
      expect(reached).toEqual([]);
    } finally {
      await reader.close();
    }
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
