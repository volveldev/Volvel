import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { POLICY_REPORT_PATH } from "./kernel/console-policy.js";
import { startTestApp, type TestApp } from "./testing.js";

let t: TestApp;
let directory: string;
const script = `console.log(${JSON.stringify("x".repeat(4000))});\n`;
// The console's page as its build leaves it: inline scripts, a module, and inline style.
const page =
  "<!doctype html><title>Console</title><script>boot()</script>\n" +
  '<script type="module" crossorigin src="/assets/index-Bof_UAWc.js"></script><style>b{}</style>\n';

beforeAll(async () => {
  // A console as its build leaves it: a page, a file named by its content, and compressed copies.
  directory = mkdtempSync(join(tmpdir(), "vx-console-"));
  mkdirSync(join(directory, "assets"));
  writeFileSync(join(directory, "index.html"), page);
  const asset = join(directory, "assets", "index-Bof_UAWc.js");
  writeFileSync(asset, script);
  writeFileSync(`${asset}.br`, brotliCompressSync(Buffer.from(script)));
  writeFileSync(`${asset}.gz`, gzipSync(Buffer.from(script)));
  mkdirSync(join(directory, "help", "assets", "screenshots"), { recursive: true });
  writeFileSync(join(directory, "help", "assets", "screenshots", "a.png"), "png");
  t = await startTestApp({ config: { consoleDir: directory } });
});

afterAll(async () => {
  await t?.stop();
  rmSync(directory, { recursive: true, force: true });
});

const get = (url: string, encoding?: string) =>
  t.app.inject({
    method: "GET",
    url,
    headers: encoding ? { "accept-encoding": encoding } : {},
  });

test("a file of the console is sent compressed to a browser that takes it, and kept for good", async () => {
  const brotli = await get("/assets/index-Bof_UAWc.js", "gzip, deflate, br");
  expect(brotli.statusCode).toBe(200);
  expect(brotli.headers["content-encoding"]).toBe("br");
  expect(brotli.headers["content-type"]).toContain("javascript");
  expect(brotliDecompressSync(brotli.rawPayload).toString()).toBe(script);
  expect(brotli.rawPayload.length).toBeLessThan(script.length / 10);
  // Its name changes when its content does, so a browser never asks again.
  expect(brotli.headers["cache-control"]).toBe("public, max-age=31536000, immutable");

  const gzip = await get("/assets/index-Bof_UAWc.js", "gzip");
  expect(gzip.headers["content-encoding"]).toBe("gzip");
  expect(gunzipSync(gzip.rawPayload).toString()).toBe(script);

  const plain = await get("/assets/index-Bof_UAWc.js");
  expect(plain.headers["content-encoding"]).toBeUndefined();
  expect(plain.body).toBe(script);
});

test("the page itself is asked for afresh, at any address that is one of its screens", async () => {
  for (const url of ["/", "/t/acme/workspaces/main/flows"]) {
    const page = await get(url, "br");
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(page.rawPayload).toString()).toContain("<title>Console</title>");
    expect(page.headers["cache-control"]).toBe("no-cache");
    expect(page.headers.etag).toBeUndefined();
    const gzip = await get(url, "gzip");
    expect(gunzipSync(gzip.rawPayload).toString()).toContain("<title>Console</title>");
  }
  // The API is not the console: an address it does not have is said to be missing.
  expect((await get("/api/v1/nothing-here")).statusCode).toBe(404);
  // A file that is not there is a screen's address like any other: the page answers, and says so itself.
  expect((await get("/assets/missing-00000000.js")).body).toContain("<title>Console</title>");
});

test("DOC-10 a help picture named by its path is asked for afresh; DOC-11 a help file that is not there is missing", async () => {
  const picture = await get("/help/assets/screenshots/a.png");
  expect(picture.statusCode).toBe(200);
  expect(picture.headers["cache-control"]).toBe("no-cache");
  const missing = await get("/help/pages/nope.json");
  expect(missing.statusCode).toBe(404);
  expect(missing.body).not.toContain("<title>Console</title>");
  // Help opens in the console's panel (`?help=`), not at an address of its own: anything under
  // /help/ is a file of the documentation, and one that is not there is missing.
  expect((await get("/help/some-topic")).statusCode).toBe(404);
});

test("p34-b4r the console's page lets a frame be only the instance's own: a widget's frame cannot navigate itself to carry what it was given to another site", async () => {
  // A sandboxed frame may send itself anywhere (`location.href = "https://x/?" + data`), and
  // its own policy cannot stop that; only the page that holds it can, by `frame-src`.
  for (const url of ["/", "/t/acme/workspaces/main/flows"]) {
    const page = await get(url);
    const policy = String(page.headers["content-security-policy"] ?? "");
    expect(policy, url).toMatch(/(^|; )frame-src 'self'( |$|;)/);
    expect(policy, url).not.toMatch(/frame-src[^;]*\*/);
  }
  // Files that are not the page carry no such policy.
  expect(
    (await get("/assets/index-Bof_UAWc.js")).headers["content-security-policy"],
  ).toBeUndefined();
});

test("p35 the console's page is not drawn inside another site's page", async () => {
  for (const url of ["/", "/t/acme/workspaces/main/flows"]) {
    const policy = String((await get(url)).headers["content-security-policy"] ?? "");
    expect(policy, url).toMatch(/(^|; )frame-ancestors 'self'( |$|;)/);
  }
});

/** The nonce a policy gives scripts, if it gives one. */
const nonceOf = (policy: string) => /script-src [^;]*'nonce-([^']+)'/.exec(policy)?.[1];

test("#892 every page of the console runs only its own scripts: its files, and the inline scripts of that one answer", async () => {
  const seen = new Set<string>();
  // The sign-in page, a screen, a file that is not there: each is the console's page.
  for (const url of [
    "/",
    "/sign-in",
    "/t/acme/workspaces/main/flows",
    "/assets/missing-00000000.js",
  ]) {
    const answer = await get(url);
    const policy = String(answer.headers["content-security-policy"] ?? "");
    const nonce = nonceOf(policy);
    expect(nonce, url).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    seen.add(nonce as string);
    expect(policy, url).toMatch(/(^|; )script-src 'self' 'nonce-[^']+'(;|$)/);
    expect(policy, url).not.toContain("unsafe-eval");
    expect(policy, url).not.toMatch(/script-src[^;]*unsafe-inline/);
    for (const directive of [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'self'",
      "worker-src 'self'",
      "connect-src 'self'",
      `report-uri ${POLICY_REPORT_PATH}`,
    ]) {
      expect(policy, url).toMatch(new RegExp(`(^|; )${directive.replace(/[/']/g, "\\$&")}(;|$)`));
    }
    // Every script of the page carries the nonce; the style does not need one.
    expect(answer.body.match(/<script\b[^>]*>/g), url).toEqual([
      `<script nonce="${nonce}">`,
      `<script nonce="${nonce}" type="module" crossorigin src="/assets/index-Bof_UAWc.js">`,
    ]);
    expect(answer.headers["cross-origin-opener-policy"], url).toBe("same-origin");
    expect(answer.headers["x-content-type-options"], url).toBe("nosniff");
    expect(answer.headers["referrer-policy"], url).toBe("strict-origin-when-cross-origin");
    // The instance is served over http here: the browser would not keep it anyway.
    expect(answer.headers["strict-transport-security"], url).toBeUndefined();
  }
  // No two answers share a nonce.
  expect(seen.size).toBe(4);
});

test("#892 an answer of the API carries the standard headers too, and no page policy", async () => {
  const answer = await get("/api/v1/nothing-here");
  expect(answer.headers["x-content-type-options"]).toBe("nosniff");
  expect(answer.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(answer.headers["content-security-policy"]).toBeUndefined();
});

test("#892 a report of a broken policy is logged, cut short, and limited", async () => {
  const warn = vi.spyOn(t.app.kernel.log, "warn");
  try {
    const legacy = await t.app.inject({
      method: "POST",
      url: POLICY_REPORT_PATH,
      headers: { "content-type": "application/csp-report" },
      payload: JSON.stringify({
        "csp-report": {
          "document-uri": "http://localhost:8080/t/acme?q=secret",
          "effective-directive": "script-src-elem",
          "blocked-uri": "inline",
          "script-sample": "x".repeat(2000),
        },
      }),
    });
    expect(legacy.statusCode).toBe(204);
    const reporting = await t.app.inject({
      method: "POST",
      url: POLICY_REPORT_PATH,
      headers: { "content-type": "application/reports+json" },
      payload: JSON.stringify([
        {
          type: "csp-violation",
          body: {
            documentURL: "http://localhost:8080/",
            effectiveDirective: "img-src",
            blockedURL: "http://elsewhere.example/a.png",
            disposition: "enforce",
          },
        },
        { type: "deprecation", body: { id: "x" } },
      ]),
    });
    expect(reporting.statusCode).toBe(204);
    const logged = warn.mock.calls.map(
      (call) => (call[0] as { policyViolation?: Record<string, unknown> }).policyViolation,
    );
    expect(logged).toEqual([
      {
        page: "http://localhost:8080/t/acme",
        directive: "script-src-elem",
        blocked: "inline",
        sample: "x".repeat(300),
      },
      {
        page: "http://localhost:8080/",
        directive: "img-src",
        blocked: "http://elsewhere.example/a.png",
        disposition: "enforce",
      },
    ]);

    // More than 16 KB is not read.
    const big = await t.app.inject({
      method: "POST",
      url: POLICY_REPORT_PATH,
      headers: { "content-type": "application/csp-report" },
      payload: JSON.stringify({ "csp-report": { "blocked-uri": "x".repeat(20_000) } }),
    });
    expect(big.statusCode).toBe(413);

    // From one address, thirty a minute are logged; the rest are answered and not logged.
    warn.mockClear();
    for (let i = 0; i < 40; i++) {
      const answer = await t.app.inject({
        method: "POST",
        url: POLICY_REPORT_PATH,
        remoteAddress: "203.0.113.9",
        headers: { "content-type": "application/csp-report" },
        payload: JSON.stringify({ "csp-report": { "blocked-uri": "eval" } }),
      });
      expect(answer.statusCode).toBe(204);
    }
    expect(warn.mock.calls.filter((call) => "policyViolation" in (call[0] as object))).toHaveLength(
      30,
    );
  } finally {
    warn.mockRestore();
  }
});

test("#892 in report-only mode the script policy is reported only; frames and plugins are still refused", async () => {
  const other = await startTestApp({
    config: { consoleDir: directory, contentSecurityPolicy: "report-only" },
  });
  try {
    const answer = await other.app.inject({ method: "GET", url: "/t/acme" });
    const enforced = String(answer.headers["content-security-policy"]);
    const reported = String(answer.headers["content-security-policy-report-only"]);
    expect(enforced).toContain("frame-ancestors 'self'");
    expect(enforced).toContain("object-src 'none'");
    expect(enforced).toMatch(/frame-src 'self'/);
    expect(enforced).not.toContain("script-src");
    expect(reported).toMatch(/script-src 'self' 'nonce-/);
    expect(answer.body).toContain(`<script nonce="${nonceOf(reported)}">`);
  } finally {
    await other.stop();
  }
});

test("#892 an instance served over https asks the browser to come back only over https", async () => {
  const other = await startTestApp({
    config: { consoleDir: directory, publicUrl: "https://console.example.com" },
  });
  try {
    for (const url of ["/", "/api/v1/nothing-here"]) {
      const answer = await other.app.inject({
        method: "GET",
        url,
        headers: { host: "console.example.com" },
      });
      expect(answer.headers["strict-transport-security"], url).toBe("max-age=31536000");
    }
    // A hostname a tenant registered for an app is the tenant's: the instance does not pin it.
    other.app.kernel.hosts.domain = async (hostname: string) => ({
      id: "d",
      tenantId: "t",
      workspaceId: "w",
      appPath: "shop",
      hostname,
    });
    const theirs = await other.app.inject({
      method: "GET",
      url: "/api/v1/nothing-here",
      headers: { host: "shop.example.org" },
    });
    expect(theirs.headers["strict-transport-security"]).toBeUndefined();
    expect(theirs.headers["x-content-type-options"]).toBe("nosniff");
  } finally {
    await other.stop();
  }
});
