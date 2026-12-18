// How a guarded request is made and followed (issue #446, `pnpm mutation --module egress`).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  checkHost,
  configureEgress,
  EgressRefused,
  guardedFetch,
  parseEgressAllow,
} from "./egress.js";

let server: Server;
let base: string;
const seen: { method: string; url: string; body: string; headers: Record<string, unknown> }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      seen.push({
        method: request.method ?? "",
        url: request.url ?? "",
        body,
        headers: request.headers,
      });
      const [path, query] = (request.url ?? "").split("?");
      const status = Number(new URLSearchParams(query).get("status") ?? 302);
      if (path === "/loop") {
        response.writeHead(302, { location: "/loop" });
        return response.end();
      }
      if (path === "/redirect") {
        response.writeHead(status, { location: "/landing" });
        return response.end();
      }
      if (path === "/no-location") {
        response.writeHead(302);
        return response.end("stay");
      }
      if (path === "/elsewhere") {
        // Another origin: the same server under another name for it.
        response.writeHead(status, {
          location: `${base.replace("127.0.0.1", "localhost")}/landing`,
        });
        return response.end();
      }
      if (path === "/ok-with-location") {
        response.writeHead(200, { location: "/landing" });
        return response.end("here");
      }
      if (path === "/never") return;
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(`${request.method} ${body}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  seen.length = 0;
  configureEgress({ networks: ["127.0.0.1/32"], hosts: ["localhost"] });
});

describe("what is refused before anything is sent", () => {
  test("an internal address written in brackets, as IPv6 is in an address", async () => {
    configureEgress({ networks: [], hosts: [] });
    for (const url of ["http://[::1]:9/", "http://[::ffff:7f00:1]:9/", "http://[fe80::1]/"]) {
      const error = await guardedFetch(url).catch((one: unknown) => one);
      expect(error, url).toBeInstanceOf(EgressRefused);
      expect((error as Error).message, url).toMatch(/is a private or internal address/);
    }
  });

  test("an address that is no host at all, as a file, and https is not refused for its kind", async () => {
    await expect(guardedFetch("ftp://example.com/x")).rejects.toThrow(
      "Only http and https addresses can be reached, not ftp:",
    );
    const https = await guardedFetch(`${base.replace("http:", "https:")}/`).catch((one) => one);
    expect(String(https.message)).not.toMatch(/Only http and https/);
  });

  test("a refusal says why, by its own name", () => {
    const literal = new EgressRefused("10.0.0.1", "10.0.0.1");
    expect(literal.name).toBe("EgressRefused");
    expect(literal.message).toBe(
      "10.0.0.1 is a private or internal address, which the instance does not reach for a tenant. An operator can allow it with EGRESS_ALLOW.",
    );
    expect(new EgressRefused("db.example", "10.0.0.1").message).toMatch(
      /^db\.example resolves to a private or internal address/,
    );
    expect(parseEgressAllow("x/y")).toBe(
      "EGRESS_ALLOW has an entry that is neither a network nor a host name: x/y.",
    );
  });

  test("a host is checked by its address, or by the addresses its name has", async () => {
    configureEgress({ networks: [], hosts: [] });
    await expect(checkHost("10.0.0.1")).rejects.toBeInstanceOf(EgressRefused);
    await expect(checkHost("93.184.216.34")).resolves.toBeUndefined();
  });
});

describe("a request that is let through", () => {
  test("sends its method and body", async () => {
    const response = await guardedFetch(`${base}/echo`, { method: "PUT", body: "hello" });
    expect(await response.text()).toBe("PUT hello");
    expect(await (await guardedFetch(`${base}/echo`)).text()).toBe("GET ");
  });

  test("fails as it fails, not as a refusal, when nothing answers", async () => {
    const error = await guardedFetch("http://127.0.0.1:9/").catch((one: unknown) => one);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EgressRefused);
    expect((error as Error).message).toMatch(/fetch failed/);
  });

  test("gives up after its time limit", async () => {
    const started = Date.now();
    await expect(guardedFetch(`${base}/never`, { timeoutMs: 200 })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("redirects", () => {
  test("are followed, one hop at a time, and a 3xx with no address to go to is the answer", async () => {
    expect(await (await guardedFetch(`${base}/redirect`)).text()).toBe("GET ");
    expect(seen.map((one) => one.url)).toEqual(["/redirect", "/landing"]);
    const stay = await guardedFetch(`${base}/no-location`);
    expect(stay.status).toBe(302);
    expect(await stay.text()).toBe("stay");
  });

  test("only a 3xx is a redirect: from 300 to 399", async () => {
    expect(await (await guardedFetch(`${base}/ok-with-location`)).text()).toBe("here");
    expect(await (await guardedFetch(`${base}/redirect?status=300`)).text()).toBe("GET ");
    expect(await (await guardedFetch(`${base}/redirect?status=399`)).text()).toBe("GET ");
    const refused = await guardedFetch(`${base}/redirect?status=400`);
    expect(refused.status).toBe(400);
    expect(seen.map((one) => one.url)).toEqual([
      "/ok-with-location",
      "/redirect?status=300",
      "/landing",
      "/redirect?status=399",
      "/landing",
      "/redirect?status=400",
    ]);
  });

  test("are not followed when the caller asks for the redirect itself", async () => {
    const response = await guardedFetch(`${base}/redirect`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(seen).toHaveLength(1);
  });

  test("stop after five", async () => {
    await expect(guardedFetch(`${base}/loop`)).rejects.toThrow(
      `More than 5 redirects from ${base}/loop.`,
    );
    expect(seen).toHaveLength(6);
  });

  test("a 303, or a 301 or 302 to a POST, asks again with GET and no body", async () => {
    for (const status of [303, 301, 302]) {
      seen.length = 0;
      const response = await guardedFetch(`${base}/redirect?status=${status}`, {
        method: "POST",
        body: "form",
      });
      expect(await response.text(), String(status)).toBe("GET ");
      expect(seen[1]).toMatchObject({ method: "GET", body: "" });
    }
    // A 303 makes a GET of any method, PUT included.
    seen.length = 0;
    await guardedFetch(`${base}/redirect?status=303`, { method: "PUT", body: "x" });
    expect(seen[1]).toMatchObject({ method: "GET", body: "" });
  });

  test("a 307 or 308, and a 301 or 302 to a PUT, ask again the same way, body included", async () => {
    for (const [status, method] of [
      [307, "POST"],
      [308, "POST"],
      [302, "PUT"],
    ] as const) {
      seen.length = 0;
      const response = await guardedFetch(`${base}/redirect?status=${status}`, {
        method,
        body: "form",
      });
      expect(await response.text(), `${status} ${method}`).toBe(`${method} form`);
    }
  });

  test("a body is not sent to another origin, and a GET or HEAD has none to send", async () => {
    await expect(
      guardedFetch(`${base}/elsewhere?status=307`, { method: "POST", body: "secret" }),
    ).rejects.toThrow(/redirected to another address, and the request has a body/);
    expect((await guardedFetch(`${base}/elsewhere?status=307`, { method: "get" })).status).toBe(
      200,
    );
    expect((await guardedFetch(`${base}/elsewhere?status=307`, { method: "HEAD" })).status).toBe(
      200,
    );
  });

  test("to another origin, only the headers that carry a credential are left behind", async () => {
    await guardedFetch(`${base}/elsewhere?status=302`, {
      headers: {
        authorization: "Basic x",
        "x-cookie-jar": "kept",
        "x-authority-zone": "dropped",
        accept: "text/plain",
      },
    });
    const landed = seen.at(-1)?.headers ?? {};
    expect(landed.authorization).toBeUndefined();
    expect(landed["x-authority-zone"]).toBeUndefined();
    expect(landed["x-cookie-jar"]).toBe("kept");
    expect(landed.accept).toBe("text/plain");
  });
});
