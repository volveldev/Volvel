// Which address a path means, on a connection's own base URL and nowhere else.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { addressUnder, httpConnector } from "./http.js";

const asked: string[] = [];
const server = createServer((request, response) => {
  asked.push(`${request.method} ${request.url}`);
  response.end("{}");
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/projects/p`;
});
beforeEach(() => {
  asked.length = 0;
});
afterAll(() => void server.close());

const clientOf = () =>
  httpConnector.create({ baseUrl: base }, "a-key", new AbortController().signal);

// "A path goes under the connection's baseUrl" (connections-in-scripts.md).
test.each([
  ["/messages:send", "/v1/projects/p/messages:send"],
  ["messages:send", "/v1/projects/p/messages:send"],
  ["./messages:send", "/v1/projects/p/messages:send"],
  ["/v1.beta+x-2:run?a=b:c&d=e://f", "/v1/projects/p/v1.beta+x-2:run?a=b:c&d=e://f"],
  ["/urn:isbn:123/pages", "/v1/projects/p/urn:isbn:123/pages"],
  ["/topics/a:publish", "/v1/projects/p/topics/a:publish"],
  ["/orders?at=https://other.example/", "/v1/projects/p/orders?at=https://other.example/"],
])("%s goes under the base URL", async (path, url) => {
  await clientOf().post(path, { a: 1 });
  expect(asked).toEqual([`POST ${url}`]);
});

/** The rule before #1029: what it refused stays refused, but for a colon in the first part. */
function before(path: string, baseUrl: string): URL | undefined {
  const own = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  try {
    const url = path === "" ? new URL(baseUrl) : new URL(path.replace(/^\/+/, ""), own);
    return url.origin === new URL(own).origin ? url : undefined;
  } catch {
    return undefined;
  }
}
function now(path: string, baseUrl: string): URL | undefined {
  try {
    return addressUnder(path, baseUrl);
  } catch {
    return undefined;
  }
}

/** Each says another address, or tries to: refused before, and refused now. */
const ELSEWHERE = [
  "https://evil.example/x",
  "HTTPS://evil.example/x",
  "http://api.example/x",
  "https:evil.example",
  "https:/\\evil.example",
  "https://api.example:8443/x",
  "https://api.example@evil.example/x",
  "https://user:pass@evil.example/x",
  "https://api.example.evil.example/",
  "//https://evil.example/x",
  "\\\\evil.example/x",
  "/\\\\evil.example/x",
  "\\/evil.example/x",
  "/\t//evil.example/x",
  "\t//evil.example/x",
  "\n\\\\evil.example",
  "ht\ntps://evil.example/x",
  "h\tttps:\t//evil.example/x",
  " https://evil.example/x",
  "\u0000https://evil.example/x",
  "https\n:\n/\n/evil.example",
  "ws://api.example/x",
  "wss:evil.example",
  "ftp://api.example/x",
  "file:///etc/passwd",
  "file:/etc/passwd",
  "custom://api.example/x",
  "custom:/api.example",
  "custom:\\\\api.example",
  "cus\ttom://api.example",
  "custom:\t//api.example",
  "mess\tages:send",
  " messages:send",
];
test.each(ELSEWHERE.map((path) => [JSON.stringify(path), path]))(
  "%s is refused",
  (_shown, path) => {
    for (const baseUrl of ["https://api.example/v1", "https://api.example/v1/"]) {
      // `https:evil.example` on an https base is a path under it, as a browser reads it.
      const read = before(path, baseUrl);
      if (path === "https:evil.example" || path === "https:/\\evil.example") {
        expect(now(path, baseUrl)?.href).toBe(read?.href);
        continue;
      }
      expect(read).toBeUndefined();
      expect(() => addressUnder(path, baseUrl)).toThrow(/own base URL|Invalid URL/);
    }
  },
);

test("a refused path sends nothing, and the message says what was wrong", async () => {
  const client = clientOf();
  await expect(client.get("https://evil.example/x?key=1")).rejects.toThrow(
    "A connection can only call its own base URL, not https://evil.example.",
  );
  await expect(client.get("custom://host/x?key=1")).rejects.toThrow(
    'A connection can only call its own base URL, not an address that starts with "custom:".',
  );
  expect(asked).toEqual([]);
});

test("a path whose colon form hides another address stays on the connection's host", () => {
  for (const path of [
    "javascript:alert(1)",
    "data:text/html,x",
    "blob:https://evil.example/x",
    "blob:https://api.example/x",
    "x:%2f%2fevil.example",
    "x:%5c%5cevil.example",
    "x:user@evil.example",
    "x:../../evil.example",
    "x:..//evil.example",
    "x:80//evil.example",
  ]) {
    const url = addressUnder(path, "https://api.example/v1");
    expect(`${url.protocol}//${url.host}`, path).toBe("https://api.example");
    expect(url.username, path).toBe("");
  }
});

test("whatever the path, only a colon in its first part is read in another way than before", () => {
  const piece = fc.constantFrom(
    ..."/ // \\ \\\\ . .. ./ ../ : :// @ ? # % %2e %2f %5c %00 https http ws file blob custom messages send evil.example api.example user:pass@ 80".split(
      " ",
    ),
    " ",
    "\t",
    "\n",
    "\r",
    "\u0000",
    "\u001f",
    "é",
    "\ud83d",
  );
  const path = fc.array(piece, { maxLength: 9 }).map((pieces) => pieces.join(""));
  const baseUrl = fc.constantFrom(
    "https://api.example",
    "https://api.example/v1",
    "https://api.example/v1/",
    "http://api.example:8080/v1",
  );
  fc.assert(
    fc.property(path, baseUrl, (one, at) => {
      const was = before(one, at);
      const is = now(one, at);
      const own = new URL(at);
      if (is) {
        // What is asked is on the connection's own scheme, host and port, always.
        expect(is.protocol).toBe(own.protocol);
        expect(is.host).toBe(own.host);
      }
      const colonFirst = /^\/*[a-z][a-z0-9+.-]*:(?![/\\])/i.test(one);
      // Never looser, but for that form; and what was let through goes where it went.
      if (is && !was) expect(colonFirst).toBe(true);
      if (is && was && !/^\/*blob:/i.test(one)) expect(is.href).toBe(was.href);
      if (was && !is) expect(was.protocol).toBe("blob:");
    }),
    { numRuns: 20_000 },
  );
});
