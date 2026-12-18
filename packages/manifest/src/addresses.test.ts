// The address rules on their own (issue #446, `pnpm mutation --module addresses`). The control
// plane's egress tests run them through its guard; these run each rule with nothing around it.
import { createServer, isIP, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  AddressGuard,
  checkedConnect,
  checkedConnector,
  checkedLookup,
  checkedSocket,
  isInternalAddress,
  isLoopbackAddress,
  NotTcpHost,
  parseAddressAllow,
} from "./addresses.js";

describe("an operator's list", () => {
  test("holds networks and host names, and skips empty entries", () => {
    expect(parseAddressAllow(" 10.0.0.0/8, ,db.internal,fd00::/8,192.168.1.5,::1 ", "X")).toEqual({
      networks: ["10.0.0.0/8", "fd00::/8", "192.168.1.5/32", "::1/128"],
      hosts: ["db.internal"],
    });
    expect(parseAddressAllow(undefined, "X")).toEqual({ networks: [], hosts: [] });
    expect(parseAddressAllow("", "X")).toEqual({ networks: [], hosts: [] });
    expect(parseAddressAllow("DB.Example.COM", "X")).toEqual({
      networks: [],
      hosts: ["db.example.com"],
    });
  });

  test("a network's prefix is a whole number from 0 to the family's bits", () => {
    expect(parseAddressAllow("10.0.0.0/0,fd00::/128", "X")).toEqual({
      networks: ["10.0.0.0/0", "fd00::/128"],
      hosts: [],
    });
    for (const entry of [
      "10.0.0.0/33",
      "10.0.0.0/-1",
      "fd00::/129",
      "10.0.0.0/8.5",
      "10.0.0.0/x",
    ]) {
      expect(parseAddressAllow(entry, "EGRESS_ALLOW"), entry).toBe(
        `EGRESS_ALLOW has an entry that is not a network: ${entry}.`,
      );
    }
  });

  test("anything else is refused, named with the setting", () => {
    for (const entry of ["db_1.internal", "host/8", "a b", "-x.y z", "http://db", "db.internal/"]) {
      expect(parseAddressAllow(`ok.host,${entry}`, "WORKER_SOURCE_ALLOW"), entry).toBe(
        `WORKER_SOURCE_ALLOW has an entry that is neither a network nor a host name: ${entry}.`,
      );
    }
  });
});

describe("which addresses are internal", () => {
  test("what is not an address at all counts as internal", () => {
    expect(isInternalAddress("example.com")).toBe(true);
    expect(isInternalAddress("")).toBe(true);
  });

  test("an IPv4 address carried in IPv6 is judged as the IPv4 address", () => {
    for (const address of [
      "::ffff:10.0.0.1",
      "::FFFF:10.0.0.1",
      "::ffff:a00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "64:ff9b::10.0.0.1",
      "64:ff9b::a9fe:a9fe",
      "fe80::1%eth0",
    ]) {
      expect(isInternalAddress(address), address).toBe(true);
    }
    // Public IPv4 addresses mapped into IPv6 stay public; a public IPv6 address is not read as
    // IPv4 because its last bytes look like one.
    for (const address of [
      "::ffff:8.8.8.8",
      "::ffff:808:808",
      "2606:4700:4700::1111",
      "2606:4700:4700::a00:1",
      "2001:4860:4860::8888",
      "1:0:0:0:0:ffff:a00:1",
      "64:ff9a::a00:1",
      "64:ff9b:0:0:0:1:a00:1",
    ]) {
      expect(isInternalAddress(address), address).toBe(false);
    }
  });

  test("loopback is found in either family, and carried in IPv6", () => {
    for (const address of [
      "127.0.0.1",
      "127.255.0.9",
      "::1",
      "::ffff:127.0.0.1",
      "64:ff9b::7f00:1",
    ]) {
      expect(isLoopbackAddress(address), address).toBe(true);
    }
    for (const address of ["10.0.0.1", "::2", "::ffff:10.0.0.1", "localhost", "2001:db8::1"]) {
      expect(isLoopbackAddress(address), address).toBe(false);
    }
  });
});

describe("a guard", () => {
  test("lets through a public address, and an internal one only when the list names it", () => {
    const none = new AddressGuard();
    expect(none.allows("example.com", "93.184.216.34")).toBe(true);
    expect(none.allows("example.com", "10.1.2.3")).toBe(false);
    expect(none.allows("example.com", "not-an-address")).toBe(false);
    const guard = new AddressGuard(
      parseAddressAllow("10.1.0.0/16,192.168.1.5,fd00:1::/32,DB.Internal", "X") as never,
    );
    expect(guard.allows("x", "10.1.200.3")).toBe(true);
    expect(guard.allows("x", "10.2.0.1")).toBe(false);
    expect(guard.allows("x", "192.168.1.5")).toBe(true);
    expect(guard.allows("x", "192.168.1.6")).toBe(false);
    expect(guard.allows("x", "fd00:1::9")).toBe(true);
    expect(guard.allows("x", "fd00:2::9")).toBe(false);
    // A mapped IPv4 address is held to the IPv4 networks.
    expect(guard.allows("x", "::ffff:10.1.0.7")).toBe(true);
    expect(guard.allows("x", "::ffff:10.2.0.7")).toBe(false);
    // A name on the list is let through whatever it resolves to, in any case.
    expect(guard.allows("db.internal", "10.9.9.9")).toBe(true);
    expect(guard.allows("DB.INTERNAL", "127.0.0.1")).toBe(true);
    expect(guard.listed("other", "not-an-address")).toBe(false);
  });

  test("a network written without its prefix is the one address", () => {
    const guard = new AddressGuard({ networks: ["10.0.0.5", "fd00::5"], hosts: [] });
    expect(guard.allows("x", "10.0.0.5")).toBe(true);
    expect(guard.allows("x", "10.0.0.6")).toBe(false);
    expect(guard.allows("x", "fd00::5")).toBe(true);
    expect(guard.allows("x", "fd00::6")).toBe(false);
  });
});

describe("a checked lookup", () => {
  const refuseInternal = (host: string, address: string) =>
    isInternalAddress(address) ? new Error(`refused ${host}`) : undefined;
  const lookup = (host: string, options: object) =>
    new Promise<{
      error: NodeJS.ErrnoException | null;
      address: unknown;
      family?: number | undefined;
    }>((resolve) =>
      checkedLookup(refuseInternal)(host, options as never, (error, address, family) =>
        resolve({ error, address, family }),
      ),
    );

  test("answers an address it lets through, the first or all as asked", async () => {
    const one = await lookup("127.0.0.1", {});
    expect(one.error?.message).toBe("refused 127.0.0.1");
    expect(one.address).toBe("");
    const allowed = checkedLookup(() => undefined);
    const first = await new Promise<{ address: unknown; family?: number | undefined }>((resolve) =>
      allowed("127.0.0.1", {} as never, (_e, address, family) => resolve({ address, family })),
    );
    expect(first).toEqual({ address: "127.0.0.1", family: 4 });
    const all = await new Promise<unknown>((resolve) =>
      allowed("127.0.0.1", { all: true } as never, (_e, list) => resolve(list)),
    );
    expect(all).toEqual([{ address: "127.0.0.1", family: 4 }]);
  });

  test("passes on the resolver's own error", async () => {
    const failed = await lookup("no-such-host.invalid", {});
    expect(failed.error?.code).toMatch(/ENOTFOUND|EAI_AGAIN/);
  });
});

describe("a checked connection", () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const outcome = (socket: import("node:net").Socket) =>
    new Promise<string>((resolve) => {
      socket.once("connect", () => {
        socket.destroy();
        resolve("connected");
      });
      socket.once("error", (error) => resolve(error.message));
    });
  const refuse = () => new Error("refused");

  test("to an address, the address is checked as it is", async () => {
    expect(await outcome(checkedConnect({ host: "127.0.0.1", port }, refuse))).toBe("refused");
    expect(await outcome(checkedConnect({ host: "127.0.0.1", port }, undefined))).toBe("connected");
    expect(await outcome(checkedConnect({ host: "127.0.0.1", port }, () => undefined))).toBe(
      "connected",
    );
  });

  test("to a name, through the checked lookup", async () => {
    expect(await outcome(checkedConnect({ host: "localhost", port }, refuse))).toBe("refused");
  });

  test("a name is not judged as an address: each address it resolves to is", async () => {
    // Lets any address through, and nothing that is not one.
    const addressesOnly = (_host: string, address: string) =>
      isIP(address) ? undefined : new Error("refused");
    expect(await outcome(checkedConnect({ host: "localhost", port }, addressesOnly))).toBe(
      "connected",
    );
  });

  test("to a path or anything that is not a host, never", async () => {
    const error = await outcome(checkedConnect({ host: "/var/run/postgresql", port }, undefined));
    expect(error).toBe("/var/run/postgresql is not a host name or an IP address.");
    expect(new NotTcpHost("x").name).toBe("NotTcpHost");
  });

  test("an IPv6 address in brackets is checked without them", async () => {
    const seen: string[] = [];
    const error = await outcome(
      checkedConnect({ host: "[::1]", port }, (host) => {
        seen.push(host);
        return refuse();
      }),
    );
    expect(error).toBe("refused");
    expect(seen).toEqual(["::1"]);
  });

  test("a driver's connector connects, and passes a refusal on as its error", async () => {
    const socket = await checkedConnector({ host: "127.0.0.1", port }, undefined)();
    expect(socket.listenerCount("error")).toBe(0);
    socket.destroy();
    await expect(checkedConnector({ host: "127.0.0.1", port }, refuse)()).rejects.toThrow(
      "refused",
    );
    // A redirect names another server: it is checked the same way.
    const seen: string[] = [];
    await expect(
      checkedConnector({ host: "127.0.0.1", port }, (host) => {
        seen.push(host);
        return refuse();
      })({ host: "127.0.0.2", port }),
    ).rejects.toThrow("refused");
    expect(seen).toEqual(["127.0.0.2"]);
  });

  test("a socket a driver connects later goes through the same rules, and only over TCP", async () => {
    const make = checkedSocket(refuse);
    expect(await outcome(make().connect(port, "127.0.0.1"))).toBe("refused");
    const open = checkedSocket(undefined);
    expect(await outcome(open().connect(port, "127.0.0.1"))).toBe("connected");
    // `pg` connects to a Unix socket with one path.
    expect(await outcome(open().connect("/var/run/postgresql/.s.PGSQL.5432" as never))).toBe(
      "/var/run/postgresql/.s.PGSQL.5432 is not a host name or an IP address.",
    );
    expect(await outcome(open().connect(port as never))).toBe(
      `${port} is not a host name or an IP address.`,
    );
    expect(await outcome(open().connect("/tmp/s" as never, "127.0.0.1" as never))).toBe(
      "/tmp/s is not a host name or an IP address.",
    );
    expect(await outcome(open().connect({ port, host: "127.0.0.1" } as never))).toBe(
      "[object Object] is not a host name or an IP address.",
    );
  });
});
