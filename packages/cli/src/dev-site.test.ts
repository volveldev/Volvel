import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { APP_POLICY, WIDGET_POLICY } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { run } from "./cli.js";
import { startDevServer } from "./dev.js";
import { BuildError } from "./errors.js";

const example = (name: string) =>
  fileURLToPath(new URL(`../../../examples/${name}`, import.meta.url));
const scratch: string[] = [];
afterAll(() => Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true }))));

/** An instance that answers the calls the app makes and keeps what it was asked. */
let instance: Server;
const asked: { path: string; authorization?: string | undefined }[] = [];
/** The cookie header of each call the instance was asked, in order. */
const cookies: (string | undefined)[] = [];
let address = "";
/** The apps address the instance says it has, and where it sends a widget's file on to, if it does. */
let appsUrl: string | null = null;
let sentOnTo: (path: string) => string | undefined = () => undefined;
let widgetCalls = 0;
beforeAll(async () => {
  instance = createServer((request, response) => {
    asked.push({ path: request.url ?? "", authorization: request.headers.authorization });
    cookies.push(request.headers.cookie);
    if (request.url?.includes("/interfaces/")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          path: "screens/performance",
          body: { title: "Deployed title", pages: [] },
          tables: { visits: { columns: [] } },
          groupNames: { "groups/desk": "Front desk" },
          widgets: [{ type: "x/clinic-load", version: "1.0.0" }],
        }),
      );
      return;
    }
    if (request.url === "/api/v1/instance") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ appsUrl }));
      return;
    }
    if (request.url?.startsWith("/_widgets/")) {
      widgetCalls += 1;
      // It stops sending on after a few, so that a circle ends.
      const to = widgetCalls < 10 ? sentOnTo(request.url) : undefined;
      response.writeHead(to ? 307 : 200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "a=1",
        ...(to ? { location: to } : {}),
      });
      response.end(to ? "" : "<p>frame</p>");
      return;
    }
    response.writeHead(request.url?.endsWith("/logo") ? 404 : 200, {
      "content-type": "application/json",
    });
    response.end("{}");
  });
  await new Promise<void>((done) => instance.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(instance.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => instance.close(() => done())));

const options = (directory: string, app: string | undefined, screens?: string) => ({
  directory,
  app,
  port: 0,
  instance: { url: address, token: "key-1" },
  tenant: { id: "t1", slug: "fernhill", name: "Fernhill" },
  workspace: { id: "w1", slug: "main" },
  principal: { type: "member", id: "u1", name: "Dev", email: "dev@example.test" },
  ...(screens ? { screens } : {}),
});

/** The token a page was given in its context. */
const pageTokenOf = (html: string) =>
  (
    JSON.parse(
      /<script type="application\/json" id="vx-context"[^>]*>(.*?)<\/script>/.exec(html)?.[1] ??
        "{}",
    ) as { token?: { token: string } | null }
  ).token?.token ?? "";

async function runtime() {
  const dir = await mkdtemp(join(tmpdir(), "screens-"));
  scratch.push(dir);
  await mkdir(join(dir, "assets"));
  await writeFile(
    join(dir, "index.html"),
    '<!doctype html><html><head><title><!--vx:title--></title></head><body><div id="root"></div><script type="module" src="./assets/app.js"></script></body></html>',
  );
  await writeFile(join(dir, "assets", "app.js"), "console.log('runtime');");
  return dir;
}

describe("volvel dev draws an interface and a docs app from their files", () => {
  test("an interface: the runtime, its context and its definition from the file", async () => {
    const dev = await startDevServer(options(example("fernhill"), "performance", await runtime()));
    try {
      expect(dev.app.path).toBe("performance");
      const page = await fetch(dev.url);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toBe(APP_POLICY);
      const html = await page.text();
      expect(html).toContain('id="vx-context"');
      expect(html).toContain('"interface":"screens/performance"');
      expect(html).toContain("./assets/app.js");
      expect(html).toContain("/_dev/reload.js");
      expect(html).toContain("/theme.css");
      // A screen of the app is the same page; a file is the runtime's own.
      expect((await fetch(`${dev.url}visits`)).status).toBe(200);
      expect(await (await fetch(`${dev.url}assets/app.js`)).text()).toContain("runtime");
      expect((await fetch(`${dev.url}assets/gone.js`)).status).toBe(404);
      // The runtime asks for field help: it is told there is none here, not refused.
      const fields = await fetch(`${dev.url}help/fields.json`);
      expect(fields.status).toBe(200);
      expect(await fields.json()).toEqual({});
      // The definition is the file's; everything else the instance answers with it is kept.
      const definition = (await (
        await fetch(`${dev.url}api/v1/tenants/t1/workspaces/w1/interfaces/screens/performance`)
      ).json()) as { body: { title: string } };
      expect(definition.body.title).toBe("Clinic performance");
      expect(definition).toEqual({
        path: "screens/performance",
        body: definition.body,
        tables: { visits: { columns: [] } },
        groupNames: { "groups/desk": "Front desk" },
        widgets: [{ type: "x/clinic-load", version: "1.0.0" }],
      });
      // Any other call goes to the instance as the developer, when it carries the page's token.
      const token = pageTokenOf(html);
      expect(token.length).toBeGreaterThanOrEqual(32);
      await fetch(`${dev.url}api/v1/me`, { headers: { authorization: `Bearer ${token}` } });
      expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer key-1" });
      await fetch(`${dev.url}api/v1/me`);
      expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: undefined });
    } finally {
      await dev.close();
    }
  }, 60_000);

  test("an interface: a widget's frame comes from the instance or its apps address, and nowhere else", async () => {
    const own = { ...options(example("fernhill"), "performance", await runtime()), strict: false };
    const dev = await startDevServer(own);
    /** A server that keeps what it was asked, and answers with a frame or sends the call on. */
    const other = async (next?: string) => {
      const got: {
        path: string;
        authorization?: string | undefined;
        cookie?: string | undefined;
      }[] = [];
      const server = createServer((request, response) => {
        const { authorization, cookie } = request.headers;
        got.push({ path: request.url ?? "", authorization, cookie });
        const to = got.length < 10 ? next : undefined;
        response.writeHead(to ? 307 : 200, {
          "content-type": "text/html; charset=utf-8",
          ...(to ? { location: to } : {}),
        });
        response.end(to ? "" : "<p>from the apps address</p>");
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return { url, got, close: () => new Promise<void>((done) => server.close(() => done())) };
    };
    const apps = await other();
    const elsewhere = await other();
    const onward = await other(`${elsewhere.url}/_widgets/next`);
    const path = "/_widgets/fernhill/x/clinic-load@1.0.0/frame.html";
    const token = pageTokenOf(await (await fetch(dev.url)).text());
    const frame = async (says: string | null, to: typeof sentOnTo, method = "GET") => {
      appsUrl = says;
      sentOnTo = to;
      widgetCalls = 0;
      const answer = await fetch(new URL(path, dev.url), {
        method,
        headers: { authorization: `Bearer ${token}`, cookie: "session=1" },
      });
      expect(answer.headers.get("set-cookie")).toBeNull();
      if (method === "GET") {
        expect.soft(answer.headers.get("content-security-policy")).toBe(WIDGET_POLICY);
      }
      return { status: answer.status, body: await answer.text() };
    };
    const refused = {
      status: 502,
      body: "A widget's frame comes from the instance or its apps address, and nowhere else.",
    };
    try {
      // From the instance itself, asked for as no one.
      const before = asked.length;
      expect(await frame(null, () => undefined)).toEqual({ status: 200, body: "<p>frame</p>" });
      expect(asked.slice(before)).toEqual([{ path, authorization: undefined }]);
      expect(cookies.slice(before)).toEqual([undefined]);
      expect((await frame(null, () => undefined, "POST")).status).toBe(405);

      // From the apps address the instance says it has, at the same path, also as no one.
      expect(await frame(apps.url, (asked) => `${apps.url}${asked}`)).toEqual({
        status: 200,
        body: "<p>from the apps address</p>",
      });
      expect(apps.got.splice(0)).toEqual([{ path, authorization: undefined, cookie: undefined }]);

      // Another path there, or no apps address said.
      expect.soft(await frame(apps.url, () => `${apps.url}/other`)).toEqual(refused);
      expect.soft(await frame(apps.url, () => "/other"), "on the instance").toEqual(refused);
      expect.soft(await frame(null, (asked) => `${apps.url}${asked}`)).toEqual(refused);
      expect.soft(await frame(apps.url, (asked) => `ftp://127.0.0.1${asked}`)).toEqual(refused);
      expect.soft(apps.got).toEqual([]);
      // Another port of this computer.
      expect.soft(await frame(apps.url, (asked) => `${elsewhere.url}${asked}`)).toEqual(refused);
      // One call on, and no more.
      expect.soft(await frame(onward.url, (asked) => `${onward.url}${asked}`)).toEqual(refused);
      expect.soft(onward.got.length).toBe(1);
      expect.soft(elsewhere.got).toEqual([]);
      // The dev server itself, by each name it answers to.
      const { port } = new URL(dev.url);
      for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
        const self = `http://${name}:${port}`;
        expect.soft(await frame(self, (asked) => `${self}${asked}`), name).toEqual(refused);
        expect.soft(widgetCalls, name).toBe(1);
      }
    } finally {
      appsUrl = null;
      sentOnTo = () => undefined;
      await Promise.all([apps.close(), elsewhere.close(), onward.close()]);
      await dev.close();
    }
  }, 60_000);

  test("an interface: its definition is asked for uncompressed, as it is read here", async () => {
    // A proxy in front of an instance, which compresses for a caller that takes it.
    const proxy = createServer((request, response) => {
      const answer = JSON.stringify({ body: { pages: [] }, widgets: [{ type: "x/clinic-load" }] });
      const zipped = String(request.headers["accept-encoding"] ?? "").includes("gzip");
      response.writeHead(200, {
        "content-type": "application/json",
        ...(zipped ? { "content-encoding": "gzip" } : {}),
      });
      response.end(zipped ? gzipSync(answer) : answer);
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const dev = await startDevServer({
      ...options(example("fernhill"), "performance", await runtime()),
      instance: { url, token: "key-1" },
    });
    try {
      const definition = await fetch(
        `${dev.url}api/v1/tenants/t1/workspaces/w1/interfaces/screens/performance`,
        { headers: { "accept-encoding": "gzip" } },
      );
      expect(((await definition.json()) as { widgets?: unknown }).widgets).toEqual([
        { type: "x/clinic-load" },
      ]);
    } finally {
      await dev.close();
      await new Promise<void>((done) => proxy.close(() => done()));
    }
  }, 60_000);

  test("an interface without the screens files says what is missing", async () => {
    await expect(
      startDevServer(options(example("fernhill"), "performance", join(tmpdir(), "no-screens"))),
    ).rejects.toThrow(/SCREENS_DIR/);
  }, 60_000);

  test("a docs app: its page, its search, its own files and a notice of what is not here", async () => {
    const dev = await startDevServer(options(example("fernhill"), "handbook"));
    try {
      const home = await fetch(dev.url);
      expect(home.status).toBe(200);
      const html = await home.text();
      expect(html).toContain("Fernhill handbook");
      expect(html).toContain("from the files on this computer by volvel dev");
      expect(home.headers.get("content-security-policy")).toContain("script-src 'self'");
      const css = /href="(\/_platform\/docs\.[0-9a-f]{10}\.css)"/.exec(html)?.[1];
      expect(css).toBeDefined();
      expect((await fetch(`${dev.url}${css?.slice(1)}`)).status).toBe(200);
      const search = await fetch(`${dev.url}_search?q=handbook`);
      expect(search.status).toBe(200);
      const answer = (await (await fetch(`${dev.url}_search.json?q=handbook`)).json()) as {
        pages: unknown[];
      };
      expect(answer.pages.length).toBeGreaterThan(0);
      const missing = await fetch(`${dev.url}no/such/page`);
      expect(missing.status).toBe(404);
      expect(await missing.text()).toContain("There is no page here");
    } finally {
      await dev.close();
    }
  }, 60_000);

  test("a docs app is reloaded when a page changes, and says so when the pages do not build", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tenant-"));
    scratch.push(dir);
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "platform", "docs", "help"), { recursive: true });
    await mkdir(join(dir, "node_modules", "@volvel"), { recursive: true });
    await symlink(
      join(example("acme"), "node_modules", "@volvel", "sdk"),
      join(dir, "node_modules", "@volvel", "sdk"),
    );
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    await writeFile(
      join(dir, "src", "index.ts"),
      'import { defineApp } from "@volvel/sdk";\nexport const help = defineApp({ path: "help", title: "Help", docs: "help" });\n',
    );
    const home = join(dir, "platform", "docs", "help", "index.md");
    await writeFile(home, "---\ntitle: Help\n---\n\nFirst words.\n");
    // The one app needs no name.
    const dev = await startDevServer(options(dir, undefined));
    try {
      expect(await (await fetch(dev.url)).text()).toContain("First words.");
      const events = await fetch(`${dev.url}_dev/events`);
      const reader = events.body?.getReader();
      await reader?.read();
      await writeFile(home, "---\ntitle: Help\n---\n\nSecond words.\n");
      const said = await reader?.read();
      expect(new TextDecoder().decode(said?.value)).toContain("reload");
      await reader?.cancel();
      expect(await (await fetch(dev.url)).text()).toContain("Second words.");
    } finally {
      await dev.close();
    }
  }, 60_000);

  test("a docs app with a changelog answers the feed its pages link", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tenant-"));
    scratch.push(dir);
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "platform", "docs", "help", "changelog"), { recursive: true });
    await mkdir(join(dir, "node_modules", "@volvel"), { recursive: true });
    await symlink(
      join(example("acme"), "node_modules", "@volvel", "sdk"),
      join(dir, "node_modules", "@volvel", "sdk"),
    );
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    await writeFile(
      join(dir, "src", "index.ts"),
      'import { defineApp } from "@volvel/sdk";\nexport const help = defineApp({ path: "help", title: "Help", docs: "help" });\n',
    );
    await writeFile(
      join(dir, "platform", "docs", "help", "index.md"),
      "---\ntitle: Help\n---\n\nWords.\n",
    );
    await writeFile(
      join(dir, "platform", "docs", "help", "changelog", "2026-11-24-opened.md"),
      "---\ntitle: We opened\n---\n\nSaturdays now.\n",
    );
    const dev = await startDevServer(options(dir, undefined));
    try {
      const page = await (await fetch(dev.url)).text();
      expect(page).toContain('href="/changelog.xml"');
      const feed = await fetch(`${dev.url}changelog.xml`);
      expect(feed.status).toBe(200);
      expect(feed.headers.get("content-type")).toContain("application/rss+xml");
      expect(await feed.text()).toContain("<title>We opened</title>");
    } finally {
      await dev.close();
    }
  }, 60_000);

  test("a picture beside the docs pages is served as a picture, never as a page", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tenant-"));
    scratch.push(dir);
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "platform", "docs", "help"), { recursive: true });
    await mkdir(join(dir, "node_modules", "@volvel"), { recursive: true });
    await symlink(
      join(example("acme"), "node_modules", "@volvel", "sdk"),
      join(dir, "node_modules", "@volvel", "sdk"),
    );
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    await writeFile(
      join(dir, "src", "index.ts"),
      'import { defineApp } from "@volvel/sdk";\nexport const help = defineApp({ path: "help", title: "Help", docs: "help" });\n',
    );
    await writeFile(
      join(dir, "platform", "docs", "help", "index.md"),
      "---\ntitle: Help\n---\n\n![A plan](plan.svg)\n",
    );
    await writeFile(
      join(dir, "platform", "docs", "help", "plan.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>parent.done = 1</script></svg>',
    );
    const dev = await startDevServer(options(dir, undefined));
    try {
      const picture = await fetch(`${dev.url}plan.svg`);
      expect(picture.status).toBe(200);
      expect(picture.headers.get("content-type")).toBe("image/svg+xml");
      expect(picture.headers.get("content-security-policy")).toBe("sandbox");
      expect(picture.headers.get("x-content-type-options")).toBe("nosniff");
    } finally {
      await dev.close();
    }
  }, 60_000);

  test("an unknown app is refused with the apps there are, and no name with several asks for one", async () => {
    const unknown = await startDevServer(options(example("fernhill"), "nope")).catch((e) => e);
    expect(unknown).toBeInstanceOf(BuildError);
    expect((unknown as BuildError).problems.join(" ")).toMatch(
      /no app at "nope".*handbook \(docs\).*performance \(interface\)/s,
    );
    const several = await startDevServer(options(example("fernhill"), undefined)).catch((e) => e);
    expect((several as BuildError).problems.join(" ")).toContain("Say which app:");
  }, 60_000);

  test("the help says the kinds of app", async () => {
    const out: string[] = [];
    await run(["dev", "--help"], { out: (line) => out.push(line), err: () => {}, env: {} });
    const help = out.join("\n");
    expect(help).toContain("interface");
    expect(help).toContain("docs site");
    expect(help).toContain("app made of files");
    // The packed CLI carries the runtime: an interface does not need SCREENS_DIR.
    expect(help).not.toContain("needs the platform's screens files");
    expect(help).toContain("which the CLI carries");
  });
});

describe("the interface runtime travels with the CLI", () => {
  test("it is found with no SCREENS_DIR set, and a pack of the CLI holds it", async () => {
    const { execFileSync } = await import("node:child_process");
    const { existsSync } = await import("node:fs");
    const cliFolder = fileURLToPath(new URL("..", import.meta.url));
    // The built file, which is where the packed copy sits beside.
    const { screensDirectory } = await import(join(cliFolder, "dist/dev-site.js"));
    execFileSync("node", ["bundle.mjs"], { cwd: cliFolder });
    expect(existsSync(join(cliFolder, "dist/screens/index.html"))).toBe(true);
    const saved = process.env.SCREENS_DIR;
    delete process.env.SCREENS_DIR;
    try {
      expect(screensDirectory()).toBe(join(cliFolder, "dist/screens"));
    } finally {
      if (saved !== undefined) process.env.SCREENS_DIR = saved;
    }
    const packed = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: cliFolder,
      encoding: "utf8",
    });
    const files = (JSON.parse(packed)[0].files as { path: string }[]).map((one) => one.path);
    expect(files).toContain("dist/volvel.mjs");
    expect(files).toContain("dist/screens/index.html");
  }, 120_000);
});

/** Sends a request as written, path and headers included, and gives its status. */
function send(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<number> {
  return answer(port, path, headers, method).then((one) => one.status);
}

/** As `send`, with the answer's headers and body, sent to the given address of this computer. */
function answer(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
  address = "localhost",
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((done, failed) => {
    const call = httpRequest(
      {
        host: address,
        port,
        path,
        method,
        headers: { host: `localhost:${port}`, ...headers },
        timeout: 2000,
      },
      (reply) => {
        let body = "";
        reply.setEncoding("utf8");
        reply.on("data", (chunk: string) => {
          body += chunk;
        });
        reply.on("end", () =>
          done({ status: reply.statusCode ?? 0, headers: reply.headers, body }),
        );
      },
    );
    call.on("timeout", () => call.destroy(new Error("timed out")));
    call.on("error", failed);
    call.end();
  });
}

/** This computer's address on its network, if it has one: where another computer reaches it. */
const networkAddress = Object.values(networkInterfaces())
  .flat()
  .find((one) => one?.family === "IPv4" && !one.internal)?.address;

/** Whether a connection to that address and port is answered at all. */
const reachable = (address: string, port: number) =>
  answer(port, "/", {}, "GET", address).then(
    () => true,
    () => false,
  );

describe("volvel dev sends the developer's calls only to the instance, and only from its own pages", () => {
  /** Another server on this computer, standing in for any address that is not the instance. */
  let other: Server;
  let otherHost = "";
  const reached: { path: string; authorization?: string | undefined }[] = [];
  let dev: Awaited<ReturnType<typeof startDevServer>>;
  let port = 0;
  let mine: Record<string, string> = {};
  beforeAll(async () => {
    other = createServer((request, response) => {
      reached.push({ path: request.url ?? "", authorization: request.headers.authorization });
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    otherHost = `127.0.0.1:${(other.address() as AddressInfo).port}`;
    dev = await startDevServer(options(example("fernhill"), "performance", await runtime()));
    port = Number(new URL(dev.url).port);
    mine = { authorization: `Bearer ${pageTokenOf(await (await fetch(dev.url)).text())}` };
  }, 60_000);
  afterAll(async () => {
    await dev?.close();
    await new Promise<void>((done) => other.close(() => done()));
  });

  test("a call whose path names another address is refused, and nothing is sent there", async () => {
    const before = asked.length;
    for (const path of [
      `//${otherHost}/api/x`,
      `//${otherHost}/portal/fernhill`,
      `http://${otherHost}/api/x`,
    ]) {
      expect(await send(port, path, mine), path).toBeGreaterThanOrEqual(400);
    }
    // This one is a path of this server once read: the interface's page answers it.
    expect(await send(port, `/x/..//${otherHost}/api/x`, mine)).toBe(200);
    expect(reached).toEqual([]);
    // The instance itself is asked for nothing that names another address.
    expect(asked.slice(before).some((one) => one.path.includes(otherHost))).toBe(false);
    // A call of the app still goes to the instance, as the developer.
    expect(await send(port, "/api/v1/me?x=1", mine)).toBe(200);
    expect(asked.at(-1)).toEqual({ path: "/api/v1/me?x=1", authorization: "Bearer key-1" });
  });

  test("a request addressed to another host name is refused", async () => {
    const before = asked.length;
    expect(await send(port, "/api/v1/me", { host: `elsewhere.example:${port}` })).toBe(403);
    expect(await send(port, "/", { host: "elsewhere.example" })).toBe(403);
    expect(await send(port, "/portal/fernhill", { host: `elsewhere.example:${port}` })).toBe(403);
    expect(asked.length).toBe(before);
    // The computer's own names are answered.
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]) {
      expect(await send(port, "/api/v1/me", { host }), host).toBe(200);
    }
    expect(await send(port, "/", { host: `LOCALHOST:${port}` })).toBe(200);
  });

  test("a call from a page of another site is refused; one from its own pages is sent on", async () => {
    const before = asked.length;
    for (const origin of ["https://elsewhere.example", "null", `http://localhost:${port + 1}`]) {
      expect(await send(port, "/api/v1/me", { origin }), origin).toBe(403);
      expect(await send(port, "/portal/fernhill/sign-in", { origin }, "POST"), origin).toBe(403);
    }
    expect(asked.length).toBe(before);
    expect(await send(port, "/api/v1/me", { ...mine, origin: `http://localhost:${port}` })).toBe(
      200,
    );
    expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer key-1" });
    expect(
      await send(port, "/portal/fernhill/sign-in", { origin: `http://localhost:${port}` }, "POST"),
    ).toBe(200);
    expect(asked.at(-1)?.path).toBe("/portal/fernhill/sign-in");
  });

  test("a call to the instance carries no cookie of this address", async () => {
    await send(port, "/api/v1/me", { ...mine, cookie: "session=s1" });
    expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer key-1" });
    expect(cookies.at(-1)).toBeUndefined();
  });

  test("a call another site's page makes is refused, even with no origin", async () => {
    const before = asked.length;
    for (const site of ["cross-site", "same-site"]) {
      expect(await send(port, "/api/v1/me", { ...mine, "sec-fetch-site": site }), site).toBe(403);
    }
    expect(asked.length).toBe(before);
    expect(await send(port, "/api/v1/me", { ...mine, "sec-fetch-site": "same-origin" })).toBe(200);
    expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer key-1" });
  });

  test("a call without the page's token is sent on as no one", async () => {
    for (const authorization of [undefined, "Bearer key-1", `${mine.authorization}x`]) {
      // A browser that does not say where a request comes from, as an older one.
      await send(port, "/api/v1/me", authorization ? { authorization } : {});
      expect(asked.at(-1), authorization).toEqual({ path: "/api/v1/me", authorization: undefined });
    }
    // The page renews its token as when deployed, and is given the same one.
    const renewed = await answer(port, "/api/v1/app-token", mine);
    expect(`Bearer ${JSON.parse(renewed.body).token}`).toBe(mine.authorization);
  });

  test.skipIf(networkAddress === undefined)(
    "it is not reached at this computer's network address",
    async () => {
      expect(await reachable(networkAddress as string, port)).toBe(false);
      expect(await reachable("127.0.0.1", port)).toBe(true);
    },
  );
});

describe("volvel dev for an app made of files lets only its own pages act as the developer", () => {
  let dev: Awaited<ReturnType<typeof startDevServer>>;
  let port = 0;
  let pageToken = "";
  beforeAll(async () => {
    dev = await startDevServer(options(example("acme"), "public"));
    port = Number(new URL(dev.url).port);
    const page = await answer(port, "/");
    const context = JSON.parse(
      /<script type="application\/json" id="vx-context"[^>]*>(.*?)<\/script>/.exec(
        page.body,
      )?.[1] as string,
    ) as { token?: { token: string } | null };
    pageToken = context.token?.token ?? "";
  }, 60_000);
  afterAll(() => dev?.close());

  test("a call from its page, with the token the page was given, reaches the instance as the developer", async () => {
    expect(pageToken.length).toBeGreaterThanOrEqual(32);
    // The page is sandboxed: it says no origin of its own.
    const call = await answer(port, "/api/v1/me", {
      origin: "null",
      authorization: `Bearer ${pageToken}`,
    });
    expect(call.status).toBe(200);
    expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer key-1" });
    // As with --no-strict, where the page is this server's own.
    await answer(port, "/api/v1/me", {
      origin: `http://localhost:${port}`,
      authorization: `Bearer ${pageToken}`,
    });
    expect(asked.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer key-1" });
    // It renews its token as when deployed, and is given the same one.
    const renewed = await answer(port, "/api/v1/app-token", {
      origin: "null",
      authorization: `Bearer ${pageToken}`,
    });
    expect(JSON.parse(renewed.body).token).toBe(pageToken);
    // Its modules are read by it, as a page with no origin.
    const module = await answer(port, "/main.tsx", {
      origin: "null",
      referer: `http://localhost:${port}/`,
    });
    expect(module.status).toBe(200);
    expect(module.headers["access-control-allow-origin"]).toBe("*");
  });

  test("a call without the page's token is sent on as no one", async () => {
    for (const authorization of [undefined, "Bearer key-1", `Bearer ${pageToken}x`]) {
      await answer(port, "/api/v1/me", {
        origin: "null",
        ...(authorization ? { authorization } : {}),
      });
      expect(asked.at(-1), authorization).toEqual({ path: "/api/v1/me", authorization: undefined });
    }
  });

  test("another site's page and another host name are refused, and nothing is readable to them", async () => {
    const before = asked.length;
    for (const path of ["/api/v1/me", "/portal/acme/sign-in"]) {
      const foreign = await answer(port, path, { origin: "https://elsewhere.example" });
      expect(foreign.status, path).toBe(403);
      expect(foreign.headers["access-control-allow-origin"], path).toBeUndefined();
      const asking = await answer(
        port,
        path,
        {
          origin: "https://elsewhere.example",
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization",
        },
        "OPTIONS",
      );
      expect(asking.headers["access-control-allow-origin"], path).toBeUndefined();
      expect((await answer(port, path, { host: `elsewhere.example:${port}` })).status, path).toBe(
        403,
      );
    }
    // The sign-in pages are sent from themselves, not from a sandboxed page.
    expect((await answer(port, "/portal/acme/sign-in", { origin: "null" }, "POST")).status).toBe(
      403,
    );
    expect(asked.length).toBe(before);
    // The page that holds the token is not readable by another page, at any address it is served.
    for (const path of ["/", "/index.html", "/orders/7"]) {
      for (const accept of ["text/html", "*/*"]) {
        const page = await answer(port, path, {
          origin: "null",
          accept,
          referer: `http://localhost:${port}/`,
        });
        expect(page.body, `${path} ${accept}`).toContain('id="vx-context"');
        expect(page.headers["access-control-allow-origin"], `${path} ${accept}`).toBeUndefined();
      }
    }
    const elsewhere = await answer(port, "/", { origin: "https://elsewhere.example" });
    expect(elsewhere.headers["access-control-allow-origin"]).toBeUndefined();
  });

  test("another site's sandboxed page reads none of the app's modules", async () => {
    // Every sandboxed document says `Origin: null`. One of another site says its own address,
    // or none, as where it comes from.
    for (const path of ["/main.tsx", "/@vite/client", "/main.tsx?raw"]) {
      for (const referer of [
        undefined,
        "https://elsewhere.example/",
        `http://localhost:${port + 1}/`,
      ]) {
        const read = await answer(port, path, { origin: "null", ...(referer ? { referer } : {}) });
        expect(read.status, `${path} ${referer}`).toBe(403);
        expect(read.headers["access-control-allow-origin"], `${path} ${referer}`).toBeUndefined();
        expect(read.body, `${path} ${referer}`).not.toMatch(/import|createRoot|token/);
      }
    }
    // Its own page, which says this server's address, is given them.
    for (const path of ["/main.tsx", "/@vite/client"]) {
      const own = await answer(port, path, {
        origin: "null",
        referer: `http://127.0.0.1:${port}/x`,
      });
      expect(own.status, path).toBe(200);
      expect(own.headers["access-control-allow-origin"], path).toBe("*");
    }
  });

  test("a font is readable to a sandboxed page that says no address, and nothing else is", async () => {
    // A browser asks for a font of the page's own styles with no Referer.
    const font = `/@fs${fileURLToPath(new URL("../../ui/fonts/geist-latin.woff2", import.meta.url))}`;
    const read = await answer(port, font, { origin: "null" });
    expect(read.status).toBe(200);
    expect(read.headers["content-type"]).toMatch(/^font\//);
    expect(read.headers["access-control-allow-origin"]).toBe("*");
    // The same name answered as a module is not readable.
    const asModule = await answer(port, `${font}?import`, { origin: "null" });
    expect(asModule.headers["access-control-allow-origin"]).toBeUndefined();
  });

  test("its page loads each module it names by an import, which says the page's address", async () => {
    // A browser asks for a `<script type="module" src>` of a sandboxed page with no Referer; an
    // import from an inline module of the page says the page's address.
    const page = await answer(port, "/");
    expect(page.body).not.toMatch(/<script\b[^>]*\ssrc=/i);
    const nonce = /'nonce-([^']+)'/.exec(String(page.headers["content-security-policy"]))?.[1];
    const named = [
      ...page.body.matchAll(/<script nonce="([^"]+)" type="module">import "([^"]+)";<\/script>/g),
    ];
    expect(named.map((one) => one[2])).toEqual(expect.arrayContaining(["/@vite/client"]));
    expect(named.length).toBeGreaterThanOrEqual(2);
    for (const [, given, path] of named) {
      expect(given).toBe(nonce);
      const read = await answer(
        port,
        new URL(path as string, `http://localhost:${port}/`).pathname,
        {
          origin: "null",
          referer: `http://localhost:${port}/`,
        },
      );
      expect(read.status, path).toBe(200);
      expect(read.headers["access-control-allow-origin"], path).toBe("*");
    }
  });

  test("a call to the instance carries no cookie of this address", async () => {
    await answer(port, "/api/v1/me", {
      origin: "null",
      authorization: `Bearer ${pageToken}`,
      cookie: "session=s1",
    });
    expect(cookies.at(-1)).toBeUndefined();
  });

  test("a path that names another address is not sent there", async () => {
    const before = asked.length;
    await answer(port, "//127.0.0.1:9/api/x", {
      origin: "null",
      authorization: `Bearer ${pageToken}`,
    });
    expect(asked.slice(before).some((one) => one.authorization === "Bearer key-1")).toBe(false);
  });

  test.skipIf(networkAddress === undefined)(
    "it is not reached at this computer's network address",
    async () => {
      expect(await reachable(networkAddress as string, port)).toBe(false);
    },
  );
});
