import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { newId, sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { readAsset, storeAsset, sweepAppFiles, sweepDueAppFiles } from "./kernel/apps/assets.js";
import { DEFAULT_THEME } from "./kernel/apps/theme.js";
import type { Message } from "./kernel/mail.js";
import type { MemoryObjectStore } from "./storage.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";
const PASSPHRASE = "correct horse battery staple";
const MAIN = "localhost:8080";
const DOMAIN = "portal.acme.test";

let t: TestApp; // apps by path on the instance's own address
let tenant: string;
let other: string; // another tenant
let prod: string;
let alice: Client; // tenant admin
let roles: Record<string, string>;
const mail: Message[] = [];

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const object = { type: "object" };

const files: Record<string, { app: string; path: string; type: string; content: Buffer }> = {
  page: {
    app: "portal",
    path: "index.html",
    type: "text/html",
    content: Buffer.from(
      '<!doctype html><html><head><title>Orders</title></head><body><div id="app"></div><script type="module" src="./assets/app-3f9a1c7e.js"></script></body></html>',
    ),
  },
  script: {
    app: "portal",
    path: "assets/app-3f9a1c7e.js",
    type: "text/javascript",
    content: Buffer.from('console.log("orders");'),
  },
  // Names a bundler or a site gives, which began with a letter or a digit before (APP-05).
  chunk: {
    app: "portal",
    path: "assets/_commonjsHelpers-9f8e7d6c.js",
    type: "text/javascript",
    content: Buffer.from("export {};"),
  },
  wellKnown: {
    app: "portal",
    path: ".well-known/assetlinks.json",
    type: "application/json",
    content: Buffer.from("[]"),
  },
  logo: {
    app: "portal",
    path: "logo-horizontal.svg",
    type: "image/svg+xml",
    content: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  },
  robots: { app: "portal", path: "robots.txt", type: "text/plain", content: Buffer.from("hello") },
  status: {
    app: "status",
    path: "index.html",
    type: "text/html",
    content: Buffer.from("<html><head></head><body>Order status</body></html>"),
  },
};
const sha = (content: Buffer) => createHash("sha256").update(content).digest("hex");

function bundle(change: (manifests: BundleManifest[]) => BundleManifest[] = (m) => m): Bundle {
  const manifests = change([
    manifest("role", "roles/public-page", { name: "public_page", permissions: ["app:read"] }),
    manifest("role", "roles/order-starter", { name: "order_starter", permissions: ["run:write"] }),
    manifest("table", "orders", {
      columns: { number: { type: "text", required: true }, owner_id: { type: "uuid" } },
      policy: { type: "owner", column: "owner_id" },
    }),
    manifest("script", "place-order", {
      entry: "placeOrder",
      input: object,
      output: object,
      timeoutSeconds: 30,
      retries: { limit: 0, delaySeconds: 0, backoff: false },
      uses: { connections: [], secrets: [], variables: [], tables: ["orders"] },
    }),
    manifest("theme", "theme", { tokens: { action: "#7a1f5c" } }),
    manifest("app", "portal", { title: "Orders", description: "Your orders", entry: "index.html" }),
    manifest("app", "status", { title: "Order status", entry: "index.html" }),
    manifest("binding", "bindings/portal-app", {
      role: "portal_user",
      principal: { type: "end_users" },
      resource: "portal",
    }),
    manifest("binding", "bindings/portal-rows", {
      role: "portal_user",
      principal: { type: "end_users" },
      resource: "orders",
    }),
    manifest("binding", "bindings/portal-start", {
      role: "order_starter",
      principal: { type: "end_users" },
      resource: "place-order",
    }),
    manifest("binding", "bindings/public-status", {
      role: "public_page",
      principal: { type: "anonymous" },
      resource: "status",
    }),
  ]);
  const unsigned = {
    formatVersion: 2 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const placeOrder = { execute: async () => ({}) };",
    assets: Object.values(files).map((file) => ({
      app: file.app,
      path: file.path,
      sha256: sha(file.content),
      size: file.content.length,
      contentType: file.type,
    })),
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const ws = (workspace = prod, of = tenant) => `/tenants/${of}/workspaces/${workspace}`;

const staffCookie = (visitor: { jar: Map<string, string> }) =>
  [...visitor.jar].map(([name, value]) => `${name}=${value}`).join("; ");

/** A browser at one address: it keeps the cookies it is given and sends them back there. */
function browser(app: TestApp, host: string) {
  const jar = new Map<string, string>();
  const call = async (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    options: { json?: unknown; form?: Record<string, string>; origin?: string } = {},
  ) => {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await app.app.inject({
      method,
      url,
      headers: {
        host,
        ...(cookie ? { cookie } : {}),
        ...(method !== "GET" ? { origin: options.origin ?? `http://${host}` } : {}),
        ...(options.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(options.json !== undefined ? { payload: options.json as object } : {}),
      ...(options.form ? { payload: new URLSearchParams(options.form).toString() } : {}),
    });
    for (const line of ([] as string[]).concat(response.headers["set-cookie"] ?? [])) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      const value = pair.slice(at + 1);
      if (value === "" || /max-age=0/i.test(line)) jar.delete(pair.slice(0, at));
      else jar.set(pair.slice(0, at), value);
    }
    let body: Any = response.body;
    if ((response.headers["content-type"] ?? "").toString().includes("json"))
      body = response.json();
    return {
      status: response.statusCode,
      body,
      headers: response.headers,
      bytes: response.rawPayload,
      location: response.headers.location as string | undefined,
    };
  };
  return {
    jar,
    get: (url: string) => call("GET", url),
    /** A file of an app written as code: sent on to its name made from the app's files (decision 0008). */
    async file(url: string) {
      const sent = await call("GET", url);
      if (sent.status !== 302 || !sent.location?.startsWith("/_apps/")) return sent;
      return call("GET", sent.location);
    },
    post: (url: string, json?: unknown, origin?: string) =>
      call("POST", url, { json: json ?? {}, ...(origin ? { origin } : {}) }),
    put: (url: string, json: unknown) => call("PUT", url, { json }),
    form: (url: string, form: Record<string, string>, origin?: string) =>
      call("POST", url, { form, ...(origin ? { origin } : {}) }),
    /** Signs a member in to the console, as its sign-in screen does. */
    async signInMember(email: string, password: string) {
      const response = await call("POST", "/api/v1/auth/sign-in/email", {
        json: { email, password },
      });
      return response.status;
    },
  };
}

async function seed(app: TestApp, slug: string, email: string) {
  const id = (await app.admin.post("/tenants", { slug, name: slug === "acme" ? "Acme Ltd" : slug }))
    .body.id as string;
  const grant = await app.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await app.admin.post(`/tenants/${id}/members`, {
    email,
    name: email,
    password: PASSWORD,
  });
  await app.admin.post(`/tenants/${id}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await app.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  return { id, client: await app.signIn(email, PASSWORD) };
}

async function uploadFiles(as: Client, base: string) {
  for (const file of Object.values(files)) {
    const response = await as.put(`${base}/bundle-assets/${sha(file.content)}`, file.content);
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
  }
}

/**
 * The link an invitation or a reset gave: handed back where no mail went, and otherwise read from
 * the newest mail sent to `to`, as only the person has it.
 */
function linkFrom(made: { url: string | null }, to: string): string {
  if (made.url) return made.url;
  const sent = [...mail].reverse().find((one) => one.to === to.toLowerCase());
  const link = /http\S+/.exec(sent?.text ?? "")?.[0];
  if (!link) throw new Error(`No link was handed back, and no mail to ${to} holds one.`);
  return link;
}

/** Makes an end user and sets their password through the invitation, as the person would. */
async function endUser(app: TestApp, as: Client, of: string, slug: string, email: string) {
  const created = await as.post(`/tenants/${of}/end-users`, { email, name: email.split("@")[0] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const link = new URL(linkFrom(created.body.invitation, email));
  const visitor = browser(app, MAIN);
  const set = await visitor.form(`/portal/${slug}/set-password`, {
    token: link.searchParams.get("token") as string,
    password: PASSWORD,
  });
  expect(set.status, set.body).toBe(303);
  return { id: created.body.endUser.id as string, browser: visitor, link };
}

beforeAll(async () => {
  t = await startTestApp();
  t.kernel.mail.deliver = async (message) => {
    mail.push(message);
  };
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const acme = await seed(t, "acme", "alice@acme.example");
  tenant = acme.id;
  alice = acme.client;
  other = (await seed(t, "globex", "gina@globex.example")).id;
  const signedIn = await t.app.inject({
    method: "POST",
    url: "/api/v1/auth/sign-in/email",
    headers: { origin: "http://localhost:8080" },
    payload: { email: "alice@acme.example", password: PASSWORD },
  });
  aliceCookie = ([] as string[])
    .concat(signedIn.headers["set-cookie"] ?? [])
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
});

afterAll(async () => {
  await t?.stop();
});

describe("an app in a bundle", () => {
  test("a bundle is refused until every file it lists has been uploaded", async () => {
    const refused = await alice.post(`${ws()}/bundles`, bundle());
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("assets_missing");
    expect(refused.body.errors).toHaveLength(7);

    const wrong = await alice.put(`${ws()}/bundle-assets/${"0".repeat(64)}`, files.page?.content);
    expect(wrong.status).toBe(400);
    await uploadFiles(alice, ws());
    expect(
      (await alice.get(`${ws()}/bundle-assets/${sha(files.script?.content as Buffer)}`)).body,
    ).toEqual({
      sha256: sha(files.script?.content as Buffer),
      size: files.script?.content.length,
    });
    // The same bytes again are already there.
    expect(
      (
        await alice.put(
          `${ws()}/bundle-assets/${sha(files.page?.content as Buffer)}`,
          files.page?.content,
        )
      ).status,
    ).toBe(200);
  });

  test("a format 1 bundle cannot carry an app, and an app needs its page among its files", async () => {
    const { assets: _assets, ...rest } = bundle();
    const old = { ...rest, formatVersion: 1 as const };
    const first = await alice.post(`${ws()}/bundles`, { ...old, digest: bundleDigest(old) });
    expect(first.status).toBe(400);
    expect(JSON.stringify(first.body.errors)).toContain("apps need bundle format 2");

    const noPage = bundle((manifests) =>
      manifests.map((m) =>
        m.path === "status" ? { ...m, body: { ...m.body, entry: "home.html" } } : m,
      ),
    );
    const second = await alice.post(`${ws()}/bundles`, noPage);
    expect(second.status).toBe(400);
    expect(JSON.stringify(second.body.errors)).toContain(
      "its entry home.html is not among the app's files",
    );

    const twoThemes = bundle((manifests) => [...manifests, manifest("theme", "theme-two", {})]);
    expect(JSON.stringify((await alice.post(`${ws()}/bundles`, twoThemes)).body.errors)).toContain(
      "a workspace can have one theme",
    );
  });

  test("it deploys, and the workspace lists its apps with where each is served", async () => {
    const uploaded = await alice.post(`${ws()}/bundles`, bundle());
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

    const apps = (await alice.get(`${ws()}/apps`)).body.items;
    expect(apps).toMatchObject([
      {
        path: "portal",
        title: "Orders",
        url: "http://localhost:8080/apps/acme/main/portal/",
        files: 6,
        access: ["every end user"],
      },
      { path: "status", title: "Order status", access: ["anyone"] },
    ]);
  });
});

describe("who an app is open to (APP-03, APP-14)", () => {
  test("names groups of end users and service accounts, and the broader bindings that reach the app", async () => {
    const group = await alice.post(`/tenants/${tenant}/end-user-groups`, { name: "customers" });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    const account = await alice.post(`/tenants/${tenant}/service-accounts`, { name: "robot" });
    expect(account.status, JSON.stringify(account.body)).toBe(201);
    const reader = await alice.post(`/tenants/${tenant}/roles`, {
      name: "app_looker",
      permissions: ["app:read"],
    });
    const nothing = await alice.post(`/tenants/${tenant}/roles`, {
      name: "table_looker",
      permissions: ["table:read"],
    });
    const gave = async (body: Record<string, unknown>) => {
      const made = await alice.post(`/tenants/${tenant}/bindings`, body);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body.id as string;
    };
    const portal = (await alice.get(`${ws()}/apps`)).body.items.find(
      (one: Any) => one.path === "portal",
    );
    const made = [
      await gave({
        workspaceId: prod,
        resourceId: portal.id,
        principalType: "end_user_group",
        principalId: group.body.id,
        roleId: reader.body.id,
      }),
      await gave({
        workspaceId: prod,
        resourceId: portal.id,
        principalType: "service_account",
        principalId: account.body.id,
        roleId: reader.body.id,
      }),
      // At the workspace and at the tenant: they reach every app, and the screen said nothing.
      await gave({ workspaceId: prod, principalType: "anonymous", roleId: reader.body.id }),
      await gave({ principalType: "end_users", roleId: reader.body.id }),
      // A role that does not open apps changes nothing.
      await gave({
        workspaceId: prod,
        principalType: "end_user_group",
        principalId: group.body.id,
        roleId: nothing.body.id,
      }),
    ];
    try {
      const shown = (await alice.get(`${ws()}/apps`)).body.items.find(
        (one: Any) => one.path === "portal",
      );
      expect(shown.access).toEqual(
        expect.arrayContaining(["every end user", "customers", "robot"]),
      );
      expect(shown.access).not.toContain("end_user_group");
      expect(shown.access).not.toContain("service_account");
      expect(shown.broaderAccess).toEqual(
        expect.arrayContaining([
          { scope: "workspace", label: "anyone" },
          { scope: "tenant", label: "every end user" },
        ]),
      );
      expect(shown.broaderAccess).toHaveLength(2);
    } finally {
      for (const id of made) await alice.delete(`/tenants/${tenant}/bindings/${id}`);
      await alice.delete(`/tenants/${tenant}/end-user-groups/${group.body.id}`);
      await alice.delete(`/tenants/${tenant}/service-accounts/${account.body.id}`);
    }
  });
});

describe("serving by path, on the instance's own address", () => {
  test("someone who is not signed in is sent to the sign-in page, and a member sees the app", async () => {
    const visitor = browser(t, MAIN);
    const sent = await visitor.get("/apps/acme/main/portal/");
    expect(sent.status).toBe(303);
    expect(sent.location).toBe(
      `/portal/acme/sign-in?return=${encodeURIComponent("/apps/acme/main/portal/")}`,
    );
    const page = await visitor.get(sent.location as string);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Acme Ltd");
    expect(page.body).toContain('name="return" value="/apps/acme/main/portal/"');
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(page.body).not.toContain("<script");
    // Its policy allows no inline style either, so it must carry none.
    expect(page.body).not.toContain("style=");

    const staff = browser(t, MAIN);
    expect(await staff.signInMember("alice@acme.example", PASSWORD)).toBe(200);
    const app = await staff.get("/apps/acme/main/portal/");
    expect(app.status).toBe(200);
    expect(app.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(app.headers["content-security-policy"]).not.toContain("unsafe-eval");
    expect(app.headers["cache-control"]).toBe("no-store");
    expect(app.body).toContain('<base href="/apps/acme/main/portal/">');
    expect(app.body).toContain(`/api/v1/tenants/${tenant}/workspaces/${prod}/theme.css`);
    const context = JSON.parse(
      /<script type="application\/json" id="vx-context">(.*?)<\/script>/.exec(
        app.body,
      )?.[1] as string,
    );
    expect(context).toMatchObject({
      api: "/api/v1",
      // No logo is set yet, so an app knows not to show one.
      tenant: { id: tenant, slug: "acme", logo: false },
      workspace: { id: prod, slug: "main" },
      app: { path: "portal", title: "Orders" },
      base: "/apps/acme/main/portal/",
      portal: "/portal/acme",
      principal: { type: "member", email: "alice@acme.example", groups: [], attributes: {} },
    });
  });

  test("a member's groups reach an app written as code, as they reach one made in the console (APP-16)", async () => {
    const staff = browser(t, MAIN);
    await staff.signInMember("alice@acme.example", PASSWORD);
    const me = (await alice.get(`/tenants/${tenant}/members`)).body.items.find(
      (member: Any) => member.email === "alice@acme.example",
    );
    const group = await alice.post(`/tenants/${tenant}/groups`, { name: "Night shift" });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    await alice.put(`/tenants/${tenant}/groups/${group.body.id}/members/${me.id}`);
    try {
      const page = await staff.get("/apps/acme/main/portal/");
      const context = JSON.parse(
        /<script type="application\/json" id="vx-context">(.*?)<\/script>/.exec(
          page.body,
        )?.[1] as string,
      );
      expect(context.principal.groups).toEqual(["Night shift"]);
    } finally {
      await alice.delete(`/tenants/${tenant}/groups/${group.body.id}`);
    }
  });

  test("files come with their type, hashed ones may be kept, and a screen of the app gets the page", async () => {
    const staff = browser(t, MAIN);
    await staff.signInMember("alice@acme.example", PASSWORD);
    // A file is sent on to a name made from the app's files, which needs no sign-in and never
    // changes (decision 0008).
    const sent = await staff.get("/apps/acme/main/portal/assets/app-3f9a1c7e.js");
    expect(sent.status).toBe(302);
    expect(sent.headers["cache-control"]).toBe("no-store");
    // A module script is fetched with CORS: the step that sends it on says it may be read too.
    expect(sent.headers["access-control-allow-origin"]).toBe("*");
    expect(sent.location).toMatch(
      new RegExp(`^/_apps/${tenant}/[0-9a-z-]+/[0-9a-f]{32}/assets/app-3f9a1c7e\\.js$`),
    );
    const script = await browser(t, MAIN).get(sent.location as string);
    expect(script.status).toBe(200);
    expect(script.headers["content-type"]).toContain("text/javascript");
    expect(script.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(script.headers["x-content-type-options"]).toBe("nosniff");
    expect(script.headers["access-control-allow-origin"]).toBe("*");
    expect(String(script.headers["content-security-policy"])).toContain("sandbox");
    expect(script.headers["set-cookie"]).toBeUndefined();
    expect(script.bytes.equals(files.script?.content as Buffer)).toBe(true);
    // Another app's name, or a name that is not one, serves nothing.
    const name = (sent.location as string).split("/")[4] as string;
    expect((await staff.get((sent.location as string).replace(name, "0".repeat(32)))).status).toBe(
      404,
    );
    expect((await staff.file("/apps/acme/main/portal/robots.txt")).status).toBe(200);
    expect((await staff.file("/apps/acme/main/portal/.well-known/assetlinks.json")).status).toBe(
      200,
    );
    expect(
      (await staff.file("/apps/acme/main/portal/assets/_commonjsHelpers-9f8e7d6c.js")).status,
    ).toBe(200);

    expect((await staff.get("/apps/acme/main/portal/customers/42")).body).toContain(
      '<div id="app">',
    );
    // A screen whose last part has a dot is a screen too, to a browser that asks for a page
    // (APP-15), and a file that is not there is still missing for one that asks for a file.
    const asked = (path: string, accept: string) =>
      t.app.inject({
        url: `/apps/acme/main/portal/${path}`,
        headers: { host: MAIN, accept, cookie: staffCookie(staff) },
      });
    expect(
      (await asked("users/j.smith", "text/html,application/xhtml+xml,*/*;q=0.8")).statusCode,
    ).toBe(200);
    expect((await asked("assets/gone.js", "*/*")).statusCode).toBe(404);
    expect((await staff.get("/apps/acme/main/portal/missing.png")).status).toBe(404);
    expect((await staff.get("/apps/acme/main/portal")).status).toBe(308);
    expect((await staff.get("/apps/acme/main/nothing/")).status).toBe(404);
    expect((await staff.get("/apps/nobody/main/orders/")).status).toBe(404);
    // The console is still where it was.
    expect((await staff.get("/api/v1/me")).status).toBe(200);
  });

  test("a public app is served to anyone; a private one's page needs a sign-in, and its files do not", async () => {
    const visitor = browser(t, MAIN);
    const page = await visitor.get("/apps/acme/main/status/");
    expect(page.status).toBe(200);
    expect(page.body).toContain("Order status");
    expect(page.body).toContain('"principal":{"type":"anonymous"');
    expect(page.body).toContain('"token":null');
    expect((await visitor.get("/apps/acme/main/portal/")).status).toBe(303);
    // Files are fetched by a name made from them, with no sign-in (decision 0008).
    expect((await visitor.file("/apps/acme/main/portal/assets/app-3f9a1c7e.js")).status).toBe(200);
  });

  test("one page with its files is one counted request, not one for each file (HOST-21)", async () => {
    const counted = async () =>
      Number(
        (
          await sql<{ n: string }>`
            select coalesce(sum(hits), 0) as n from rate_limit where key like 'front:guest-pages:%'
          `.execute(t.db)
        ).rows[0]?.n,
      );
    const before = await counted();
    const visitor = browser(t, MAIN);
    expect((await visitor.get("/apps/acme/main/status/")).status).toBe(200);
    for (const file of ["app-3f9a1c7e.js", "style.css", "font.woff2", "logo.png", "icon.svg"]) {
      await visitor.get(`/apps/acme/main/status/assets/${file}`);
    }
    // One page, five files: one write to the database.
    expect((await counted()) - before).toBe(1);
  });
});

describe("an instance with no address for apps", () => {
  test("serves apps written as code at the console's address, sandboxed (decision 0008)", async () => {
    expect((await t.app.inject({ url: "/api/v1/instance" })).json().appsAddress).toBe("console");
    const page = await browser(t, MAIN).get("/apps/acme/main/status/");
    expect(page.status).toBe(200);
    expect(page.body).toContain("Order status");
    expect(String(page.headers["content-security-policy"])).toContain("sandbox allow-scripts");
    expect(String(page.headers["content-security-policy"])).not.toContain("allow-same-origin");
  });
});

describe("a page of an app written as code is sandboxed and acts with an app token (decision 0008)", () => {
  /** What a sandboxed page sends: `Origin: null`, no cookie, and its token if it has one. */
  const sandboxed = (
    token: string | undefined,
    method: "GET" | "POST" | "OPTIONS",
    url: string,
    more: { host?: string; cookie?: string; headers?: Record<string, string> } = {},
  ) =>
    t.app.inject({
      method,
      url,
      headers: {
        host: more.host ?? MAIN,
        origin: "null",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(more.cookie ? { cookie: more.cookie } : {}),
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
        ...more.headers,
      },
      ...(method === "POST" ? { payload: "{}" } : {}),
    });
  const contextOf = (body: string) =>
    JSON.parse(
      /<script type="application\/json" id="vx-context">(.*?)<\/script>/.exec(body)?.[1] as string,
    );
  const rows = () => `/api/v1/tenants/${tenant}/workspaces/${prod}/rows/orders`;

  test("a member's page at the console's address holds a token that reaches only what apps use", async () => {
    const staff = browser(t, MAIN);
    await staff.signInMember("alice@acme.example", PASSWORD);
    const page = await staff.get("/apps/acme/main/portal/");
    expect(page.status).toBe(200);
    expect(String(page.headers["content-security-policy"])).toContain(
      "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals",
    );
    expect(page.headers["cache-control"]).toBe("no-store");
    const context = contextOf(page.body);
    // The platform's script, after the context it reads and before the app's own: it gives a
    // client built before 0.7 the token.
    expect(page.body).toMatch(
      /id="vx-context">.*?<\/script><script src="\/_platform\/app-token\.js"><\/script>/s,
    );
    const shim = await staff.get("/_platform/app-token.js");
    expect(shim.status).toBe(200);
    expect(shim.headers["content-type"]).toContain("javascript");
    expect(context.token.token).toMatch(/^vxa_/);
    expect(Date.parse(context.token.expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000);
    const token = context.token.token as string;

    // What apps use: rows of the tenant's tables, read with CORS for the sandbox.
    const read = await sandboxed(token, "GET", rows());
    expect(read.statusCode, read.body).toBe(200);
    expect(read.headers["access-control-allow-origin"]).toBe("*");
    expect(read.headers["access-control-allow-credentials"]).toBeUndefined();
    // Nothing of the console: the member's own account, the tenant's members, the instance.
    expect((await sandboxed(token, "GET", "/api/v1/me")).statusCode).toBe(403);
    expect((await sandboxed(token, "GET", `/api/v1/tenants/${tenant}/members`)).statusCode).toBe(
      403,
    );
    expect((await sandboxed(token, "GET", "/api/v1/tenants")).statusCode).toBe(403);
    // The console's cookie, sent with no origin, is no one's.
    expect(
      (await sandboxed(undefined, "GET", "/api/v1/me", { cookie: aliceCookie })).statusCode,
    ).toBe(401);
  });

  test("a preflight is answered for a page with no origin, and for no other", async () => {
    const asked = {
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization, content-type",
    };
    const preflight = await sandboxed(undefined, "OPTIONS", rows(), { headers: asked });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("*");
    expect(String(preflight.headers["access-control-allow-headers"])).toContain("authorization");
    expect(preflight.headers["access-control-allow-credentials"]).toBeUndefined();
    const elsewhere = await t.app.inject({
      method: "OPTIONS",
      url: rows(),
      headers: { host: MAIN, origin: "https://elsewhere.example", ...asked },
    });
    expect(elsewhere.headers["access-control-allow-origin"]).toBeUndefined();
  });

  test("a token holds to its tenant, its address and its signature", async () => {
    const staff = browser(t, MAIN);
    await staff.signInMember("alice@acme.example", PASSWORD);
    const token = contextOf((await staff.get("/apps/acme/main/portal/")).body).token
      .token as string;
    // Another tenant's tables.
    const there = await sandboxed(token, "GET", `/api/v1/tenants/${other}/workspaces`);
    expect([403, 404]).toContain(there.statusCode);
    // Another address: the token was given at this one.
    expect((await sandboxed(token, "GET", rows(), { host: DOMAIN })).statusCode).toBe(401);
    // A token changed by a letter.
    const [body, signature] = token.slice(4).split(".") as [string, string];
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    const forged = `vxa_${Buffer.from(JSON.stringify({ ...claims, t: other })).toString("base64url")}.${signature}`;
    expect((await sandboxed(forged, "GET", rows())).statusCode).toBe(401);
  });

  test("a token is renewed with itself while its sign-in lasts, and ends with it", async () => {
    const ed = await endUser(t, alice, tenant, "acme", "renewal@customer.example");
    const page = await ed.browser.get("/apps/acme/main/status/");
    const { token } = contextOf(page.body).token as { token: string };
    expect(contextOf(page.body).principal.type).toBe("end_user");
    const renewed = await sandboxed(token, "GET", "/api/v1/app-token");
    expect(renewed.statusCode, renewed.body).toBe(200);
    expect(renewed.json().token).toMatch(/^vxa_/);
    expect(renewed.headers["cache-control"]).toBe("no-store");
    // Ten minutes later it is refused; the renewed one is newer.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    try {
      expect((await sandboxed(token, "GET", `/api/v1/tenants/${tenant}/session`)).statusCode).toBe(
        401,
      );
    } finally {
      vi.useRealTimers();
    }
    // Signing out with the token ends the sign-in it stands on: the cookie stands for nothing.
    const fresh = renewed.json().token as string;
    expect(
      (await sandboxed(fresh, "POST", `/api/v1/tenants/${tenant}/end-user-auth/sign-out`))
        .statusCode,
    ).toBe(204);
    expect((await sandboxed(fresh, "GET", "/api/v1/app-token")).statusCode).toBe(401);
    expect((await ed.browser.get("/apps/acme/main/portal/")).status).toBe(303);
  });
});

describe("the portal home on an instance with no address for apps (APP-09)", () => {
  test("lists the apps written as code, which are served there", async () => {
    const staff = browser(t, MAIN);
    expect(await staff.signInMember("alice@acme.example", PASSWORD)).toBe(200);
    expect((await staff.get("/portal/acme/")).body as string).toContain("Order status");
  });
});

describe("end users", () => {
  let ed: Awaited<ReturnType<typeof endUser>>;
  let eve: Awaited<ReturnType<typeof endUser>>;

  test("an invitation link sets the password once and signs the person in", async () => {
    const created = await alice.post(`/tenants/${tenant}/end-users`, {
      email: "Ed@Customer.example",
      name: "Ed",
    });
    expect(created.status).toBe(201);
    expect(created.body.endUser).toMatchObject({
      email: "ed@customer.example",
      hasPassword: false,
    });
    // The instance sends mail here, so the link went to the person, and only to them.
    expect(created.body.invitation).toMatchObject({ emailed: true, url: null });
    expect(mail.at(-1)).toMatchObject({ to: "ed@customer.example" });
    const link = new URL(linkFrom(created.body.invitation, "ed@customer.example"));
    expect(`${link.origin}${link.pathname}`).toBe("http://localhost:8080/portal/acme/set-password");
    const token = link.searchParams.get("token") as string;

    const visitor = browser(t, MAIN);
    const form = await visitor.get(`${link.pathname}${link.search}`);
    expect(form.status).toBe(200);
    expect(form.body).toContain("ed@customer.example");
    const short = await visitor.form("/portal/acme/set-password", { token, password: "short" });
    expect(short.status).toBe(400);
    const set = await visitor.form("/portal/acme/set-password", { token, password: PASSWORD });
    expect(set.status).toBe(303);
    expect([...visitor.jar.keys()]).toEqual([`vx_app_${tenant}`]);
    // Used: it works for nobody again.
    expect((await browser(t, MAIN).get(`${link.pathname}${link.search}`)).status).toBe(410);
    expect(
      (
        await browser(t, MAIN).post(`/api/v1/tenants/${tenant}/end-user-auth/passwords`, {
          token,
          password: PASSWORD,
        })
      ).status,
    ).toBe(410);

    const app = await visitor.get("/apps/acme/main/portal/");
    expect(app.status).toBe(200);
    expect(app.body).toContain('"principal":{"type":"end_user"');
    ed = { id: created.body.endUser.id, browser: visitor, link };
    eve = await endUser(t, alice, tenant, "acme", "eve@customer.example");

    expect(
      (await alice.post(`/tenants/${tenant}/end-users`, { email: "ed@customer.example" })).status,
    ).toBe(409);
    expect(
      (await alice.post(`/tenants/${tenant}/end-users`, { email: "not an email" })).status,
    ).toBe(400);
  });

  test("signing in and out, by the page and by the API", async () => {
    const visitor = browser(t, MAIN);
    const wrong = await visitor.form("/portal/acme/sign-in", {
      email: "ed@customer.example",
      password: "wrong-password-1",
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toContain("The email or the password is not right.");
    const right = await visitor.form("/portal/acme/sign-in", {
      email: "ed@customer.example",
      password: PASSWORD,
      return: "/apps/acme/main/portal/",
    });
    expect(right.status).toBe(303);
    expect(right.location).toBe("/apps/acme/main/portal/");
    // Never to another site, whatever the form says.
    const elsewhere = await browser(t, MAIN).form("/portal/acme/sign-in", {
      email: "ed@customer.example",
      password: PASSWORD,
      return: "//evil.example/",
    });
    expect(elsewhere.location).toBe("/portal/acme/");

    const home = await visitor.get("/portal/acme/");
    expect(home.body).toContain('href="/apps/acme/main/portal/"');
    expect(home.body).not.toContain("style=");
    expect(home.body).toContain("Order status");
    expect((await visitor.form("/portal/acme/sign-out", {})).status).toBe(303);
    expect((await visitor.get("/apps/acme/main/portal/")).status).toBe(303);

    const api = browser(t, MAIN);
    const base = `/api/v1/tenants/${tenant}`;
    expect(
      (
        await api.post(`${base}/end-user-auth/sign-in`, {
          email: "ed@customer.example",
          password: "nope-nope-nope",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await api.post(`${base}/end-user-auth/sign-in`, {
          email: "nobody@customer.example",
          password: PASSWORD,
        })
      ).status,
    ).toBe(401);
    const signedIn = await api.post(`${base}/end-user-auth/sign-in`, {
      email: "ed@customer.example",
      password: PASSWORD,
    });
    expect(signedIn.status).toBe(200);
    expect((await api.get(`${base}/session`)).body).toEqual({
      principal: {
        type: "end_user",
        id: ed.id,
        name: "Ed",
        email: "ed@customer.example",
        groupKeys: [],
        groups: [],
        // Ed set his password from an invitation that went by mail: the address is proved (#31).
        attributes: { email: "ed@customer.example" },
        emailProved: true,
      },
      signUp: false,
    });
    expect((await api.post(`${base}/end-user-auth/sign-out`)).status).toBe(204);
    expect((await api.get(`${base}/session`)).body.principal.type).toBe("anonymous");
  });

  test("signing out without a session of the tenant writes nothing", async () => {
    const ended = async () =>
      (
        await t.db
          .selectFrom("audit_entry")
          .select("id")
          .where("action", "=", "app_session.ended")
          .execute()
      ).length;
    const before = await ended();
    // Not signed in, at this tenant, at another and at one that is not there: the same answer.
    for (const id of [tenant, other, "00000000-0000-4000-8000-000000000000"]) {
      expect((await t.anonymous.post(`/tenants/${id}/end-user-auth/sign-out`)).status).toBe(204);
    }
    // Signed in to this tenant's apps, signing out of another tenant ends nothing.
    const api = browser(t, MAIN);
    const base = `/api/v1/tenants/${tenant}`;
    expect(
      (
        await api.post(`${base}/end-user-auth/sign-in`, {
          email: "ed@customer.example",
          password: PASSWORD,
        })
      ).status,
    ).toBe(200);
    expect((await api.post(`/api/v1/tenants/${other}/end-user-auth/sign-out`)).status).toBe(204);
    expect(await ended()).toBe(before);
    expect((await api.get(`${base}/session`)).body.principal.type).toBe("end_user");
    // Their own sign-out ends their session, and that is recorded once.
    expect((await api.post(`${base}/end-user-auth/sign-out`)).status).toBe(204);
    expect(await ended()).toBe(before + 1);
    expect((await api.get(`${base}/session`)).body.principal.type).toBe("anonymous");
  });

  test("a form or a change sent from another site is refused", async () => {
    const visitor = browser(t, MAIN);
    const form = await visitor.form(
      "/portal/acme/sign-in",
      { email: "ed@customer.example", password: PASSWORD },
      "https://evil.example",
    );
    expect(form.status).toBe(403);
    const change = await ed.browser.post(
      `/api/v1/tenants/${tenant}/workspaces/${prod}/rows/orders`,
      { number: "X-1" },
      "https://evil.example",
    );
    expect(change.status).toBe(403);
    expect(change.body.code).toBe("cross_site");
  });

  test("each end user reads and writes their own rows and nobody else's", async () => {
    const rows = `/api/v1/tenants/${tenant}/workspaces/${prod}`;
    const first = await ed.browser.post(`${rows}/rows/orders`, { number: "A-1" });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const mine = first.body.items[0];
    expect(mine.owner_id).toBe(ed.id);
    expect((await eve.browser.post(`${rows}/rows/orders`, { number: "B-1" })).status).toBe(201);
    // Writing a row as someone else is refused by the table itself.
    expect(
      (await eve.browser.post(`${rows}/rows/orders`, { number: "B-2", owner_id: ed.id })).status,
    ).toBe(403);

    expect(
      (await ed.browser.get(`${rows}/rows/orders`)).body.items.map((row: Any) => row.number),
    ).toEqual(["A-1"]);
    expect(
      (await eve.browser.get(`${rows}/rows/orders`)).body.items.map((row: Any) => row.number),
    ).toEqual(["B-1"]);
    expect((await eve.browser.get(`${rows}/row/${mine.id}/orders`)).status).toBe(404);
    // Staff with a reading role see every row.
    expect((await alice.get(`${ws()}/rows/orders`)).body.items).toHaveLength(2);
  });

  test("an end user holds nothing outside what apps use, whatever role they are bound to", async () => {
    // A mistake an admin could make: the whole tenant handed to every end user.
    const mistake = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "end_users",
      roleId: roles.tenant_admin,
    });
    expect(mistake.status).toBe(201);
    const base = `/api/v1/tenants/${tenant}`;
    for (const path of ["/members", "/end-users", "/audit", "/domains", "/portal"]) {
      expect((await ed.browser.get(`${base}${path}`)).status, path).toBe(403);
    }
    expect((await ed.browser.get(`${base}/workspaces/${prod}/secrets`)).status).toBe(403);
    expect((await ed.browser.post(`${base}/exports`, { passphrase: PASSPHRASE })).status).toBe(403);
    // What it does widen is what apps use: with data_all, every row.
    expect(
      (await ed.browser.get(`${base}/workspaces/${prod}/rows/orders`)).body.items,
    ).toHaveLength(2);
    expect((await alice.delete(`/tenants/${tenant}/bindings/${mistake.body.id}`)).status).toBe(204);
    expect(
      (await ed.browser.get(`${base}/workspaces/${prod}/rows/orders`)).body.items,
    ).toHaveLength(1);
  });

  test("a pool belongs to its tenant: the same email elsewhere is someone else", async () => {
    const gina = await t.signIn("gina@globex.example", PASSWORD);
    const twin = await endUser(t, gina, other, "globex", "ed@customer.example");
    expect(twin.id).not.toBe(ed.id);
    // Ed of Acme, at Globex, is nobody.
    expect((await ed.browser.get(`/api/v1/tenants/${other}/session`)).body.principal.type).toBe(
      "anonymous",
    );
    expect((await ed.browser.get(`/api/v1/tenants/${other}/end-users`)).status).toBe(401);
    // And Globex's Ed has no standing in Acme, though both are signed in from one browser.
    const both = browser(t, MAIN);
    await both.post(`/api/v1/tenants/${tenant}/end-user-auth/sign-in`, {
      email: "ed@customer.example",
      password: PASSWORD,
    });
    await both.post(`/api/v1/tenants/${other}/end-user-auth/sign-in`, {
      email: "ed@customer.example",
      password: PASSWORD,
    });
    expect((await both.get(`/api/v1/tenants/${tenant}/session`)).body.principal.id).toBe(ed.id);
    expect((await both.get(`/api/v1/tenants/${other}/session`)).body.principal.id).toBe(twin.id);
    // A cookie's value moved to the other tenant's name is worth nothing.
    const stolen = browser(t, MAIN);
    stolen.jar.set(`vx_app_${other}`, both.jar.get(`vx_app_${tenant}`) as string);
    expect((await stolen.get(`/api/v1/tenants/${other}/session`)).body.principal.type).toBe(
      "anonymous",
    );
  });

  test("a script started from an app knows who started it, and only a script the person may start runs", async () => {
    const runs = `/api/v1/tenants/${tenant}/workspaces/${prod}/runs`;
    const started = await ed.browser.post(runs, { script: "place-order", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.startedBy).toMatchObject({ type: "end_user", id: ed.id });
    expect((await ed.browser.get(`${runs}/${started.body.id}`)).status).toBe(200);
    // Not another person's run, and not the list of everyone's.
    expect((await eve.browser.get(`${runs}/${started.body.id}`)).status).toBe(403);
    expect((await ed.browser.get(runs)).status).toBe(403);
    expect((await ed.browser.post(runs, { script: "nothing", input: {} })).status).toBe(403);

    const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "apps" });
    const claim = await t.app.inject({
      method: "POST",
      url: "/api/v1/worker/claim",
      headers: { authorization: `Bearer ${credential.body.token}` },
      payload: { workerId: "018f0000-0000-7000-8000-000000000001", waitSeconds: 0 },
    });
    expect(claim.json().job.startedBy).toEqual({ type: "end_user", id: ed.id });
    // Acting for someone the tenant does not have is refused.
    const acting = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/runs/${started.body.id}/data`,
      headers: { authorization: `Bearer ${credential.body.token}` },
      payload: {
        attempt: 1,
        table: "orders",
        op: "find",
        as: "018f0000-0000-7000-8000-00000000dead",
      },
    });
    expect(acting.statusCode, acting.body).toBe(400);
    const forEd = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/runs/${started.body.id}/data`,
      headers: { authorization: `Bearer ${credential.body.token}` },
      payload: { attempt: 1, table: "orders", op: "find", as: ed.id },
    });
    expect(forEd.statusCode, forEd.body).toBe(200);
    expect(forEd.json().result.items.map((row: Any) => row.number)).toEqual(["A-1"]);
  });

  test("a guest may not start a script or a flow, since they could never read the run (APP-02)", async () => {
    const flowRole = await alice.post(`/tenants/${tenant}/roles`, {
      name: "guest_flow_starter",
      permissions: ["flow_run:write"],
    });
    const scriptRole = await alice.post(`/tenants/${tenant}/roles`, {
      name: "guest_script_starter",
      permissions: ["run:write"],
    });
    const bound = await Promise.all(
      [scriptRole.body.id, flowRole.body.id].map(async (roleId) => {
        const made = await alice.post(`/tenants/${tenant}/bindings`, {
          workspaceId: prod,
          principalType: "anonymous",
          roleId,
        });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        return made.body.id as string;
      }),
    );
    const guest = browser(t, MAIN);
    const base = `/api/v1/tenants/${tenant}/workspaces/${prod}`;
    const script = await guest.post(`${base}/runs`, { script: "place-order", input: {} });
    expect(script.status, JSON.stringify(script.body)).toBe(403);
    expect(script.body.detail).toContain("Sign in");
    const flow = await guest.post(`${base}/flow-runs`, { flow: "anything", input: {} });
    expect(flow.status, JSON.stringify(flow.body)).toBe(403);
    expect(flow.body.detail).toContain("Sign in");
    for (const id of bound) await alice.delete(`/tenants/${tenant}/bindings/${id}`);
  });

  test("sign-up is off until the tenant turns it on", async () => {
    const base = `/api/v1/tenants/${tenant}`;
    const visitor = browser(t, MAIN);
    expect((await visitor.get("/portal/acme/sign-up")).status).toBe(404);
    expect(
      (
        await visitor.post(`${base}/end-user-auth/sign-up`, {
          email: "new@customer.example",
          password: PASSWORD,
        })
      ).status,
    ).toBe(403);
    expect((await visitor.get("/portal/acme/sign-in")).body).not.toContain("Create an account");

    const on = await alice.put(`/tenants/${tenant}/portal`, { signUp: true });
    expect(on.body).toMatchObject({
      signUp: true,
      mail: true,
      portalUrl: "http://localhost:8080/portal/acme/",
    });
    expect((await visitor.get("/portal/acme/sign-in")).body).toContain("Create an account");
    // Mail is sent here, so the address is proved before anyone signs in as it (#31).
    const before = mail.length;
    const made = await visitor.form("/portal/acme/sign-up", {
      email: "new@customer.example",
      name: "New",
      password: PASSWORD,
    });
    expect(made.status).toBe(200);
    expect(made.body).toContain("Check your email");
    expect((await visitor.get(`${base}/session`)).body.principal.type).toBe("anonymous");
    await expect.poll(() => mail.length).toBe(before + 1);
    expect(mail.at(-1)?.to).toBe("new@customer.example");

    // The right password is not enough yet; a new link goes, in case the first was lost.
    const early = await visitor.form("/portal/acme/sign-in", {
      email: "new@customer.example",
      password: PASSWORD,
    });
    expect(early.status).toBe(403);
    expect(early.body).toContain("not proved yet");
    await expect.poll(() => mail.length).toBe(before + 2);
    // A wrong password says nothing about proof. (Through the API: the portal's forms are
    // limited per address, and the suite's tests all come from one.)
    const wrong = await browser(t, MAIN).post(`${base}/end-user-auth/sign-in`, {
      email: "new@customer.example",
      password: "not-the-password",
    });
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.body)).not.toContain("proved");

    // The newest link works; opening it uses nothing, so a mail scanner cannot spend it.
    const link = new URL(/http\S+/.exec(mail.at(-1)?.text ?? "")?.[0] as string);
    expect(link.pathname).toBe("/portal/acme/prove");
    const opened = await visitor.get(`${link.pathname}${link.search}`);
    expect(opened.body).toContain("Finish making your account");
    expect((await visitor.get(`${link.pathname}${link.search}`)).status).toBe(200);
    const proved = await visitor.form("/portal/acme/prove", {
      token: link.searchParams.get("token") as string,
    });
    expect(proved.status).toBe(303);
    expect((await visitor.get(`${base}/session`)).body.principal).toMatchObject({
      type: "end_user",
      email: "new@customer.example",
      emailProved: true,
      attributes: { email: "new@customer.example" },
    });
    // Used once.
    expect((await browser(t, MAIN).get(`${link.pathname}${link.search}`)).status).toBe(410);
    // The first link was ended by the second.
    const first = new URL(/http\S+/.exec(mail.at(-2)?.text ?? "")?.[0] as string);
    expect((await browser(t, MAIN).get(`${first.pathname}${first.search}`)).status).toBe(410);

    const again = await browser(t, MAIN).form("/portal/acme/sign-up", {
      email: "new@customer.example",
      password: PASSWORD,
    });
    expect(again.status).toBe(409);

    // Through the API: 202 and a link, a refused sign-in, then the link signs the person in.
    const api = browser(t, MAIN);
    const byApi = await api.post(`${base}/end-user-auth/sign-up`, {
      email: "api@customer.example",
      password: PASSWORD,
    });
    expect(byApi.status, JSON.stringify(byApi.body)).toBe(202);
    expect(byApi.body).toEqual({ awaitingProof: true, email: "api@customer.example", sent: true });
    const refused = await api.post(`${base}/end-user-auth/sign-in`, {
      email: "api@customer.example",
      password: PASSWORD,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("email_unproved");
    const token = new URL(/http\S+/.exec(mail.at(-1)?.text ?? "")?.[0] as string).searchParams.get(
      "token",
    );
    const byLink = await api.post(`${base}/end-user-auth/proofs`, { token });
    expect(byLink.status, JSON.stringify(byLink.body)).toBe(200);
    expect(byLink.body.principal).toMatchObject({
      email: "api@customer.example",
      emailProved: true,
    });
    expect((await api.post(`${base}/end-user-auth/proofs`, { token })).status).toBe(410);
    // A link sign-up mailed is not a password link.
    expect(
      (await api.post(`${base}/end-user-auth/passwords`, { token, password: PASSWORD })).status,
    ).toBe(410);

    // Staff see which addresses are proved.
    const listed = (await alice.get(`/tenants/${tenant}/end-users?search=api@customer`)).body.items;
    expect(listed[0]).toMatchObject({ awaitingProof: false });
    expect(listed[0].emailProvedAt).toBeTruthy();
    await alice.put(`/tenants/${tenant}/portal`, { signUp: false });
  });

  test("where the instance sends no mail, sign-up signs the person in, and the address is unproved", async () => {
    const base = `/api/v1/tenants/${tenant}`;
    await alice.put(`/tenants/${tenant}/portal`, { signUp: true });
    const deliver = t.kernel.mail.deliver;
    t.kernel.mail.deliver = undefined;
    try {
      const visitor = browser(t, MAIN);
      const made = await visitor.post(`${base}/end-user-auth/sign-up`, {
        email: "nomail@customer.example",
        password: PASSWORD,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const session = (await visitor.get(`${base}/session`)).body.principal;
      expect(session).toMatchObject({ type: "end_user", emailProved: false });
      // Nothing a row rule could match on: the typed address is not the person's proved one.
      expect(session.attributes.email).toBeUndefined();
    } finally {
      t.kernel.mail.deliver = deliver;
      await alice.put(`/tenants/${tenant}/portal`, { signUp: false });
    }
  });

  test("where the instance no longer sends mail, a link from staff ends the wait for the mailed one", async () => {
    const base = `/api/v1/tenants/${tenant}`;
    const email = "nora@customer.example";
    const signIn = async () =>
      (await browser(t, MAIN).form("/portal/acme/sign-in", { email, password: PASSWORD })).status;
    const person = async () =>
      (await alice.get(`/tenants/${tenant}/end-users?search=nora@customer`)).body.items[0];
    const useLink = async () => {
      const { id } = await person();
      const made = await alice.post(`/tenants/${tenant}/end-users/${id}/links`, {
        purpose: "reset",
      });
      const token = new URL(made.body.url).searchParams.get("token") as string;
      const used = await browser(t, MAIN).form("/portal/acme/set-password", {
        token,
        password: PASSWORD,
      });
      expect(used.status).toBe(303);
    };
    await t.db.deleteFrom("rate_limit").execute();
    await alice.put(`/tenants/${tenant}/portal`, { signUp: true });
    const up = await browser(t, MAIN).post(`${base}/end-user-auth/sign-up`, {
      email,
      password: PASSWORD,
    });
    expect(up.status, JSON.stringify(up.body)).toBe(202);
    expect(await signIn()).toBe(403);
    const deliver = t.kernel.mail.deliver;
    try {
      t.kernel.mail.deliver = undefined;
      // Nothing but the link ends it.
      expect(await signIn()).toBe(403);
      await useLink();
      expect(await signIn()).toBe(303);
      expect(await person()).toMatchObject({ awaitingProof: false, emailProvedAt: null });
    } finally {
      t.kernel.mail.deliver = deliver;
      await alice.put(`/tenants/${tenant}/portal`, { signUp: false });
    }
    // Mail is sent again: they still sign in, and no rule on their address matches them.
    const nora = browser(t, MAIN);
    expect((await nora.form("/portal/acme/sign-in", { email, password: PASSWORD })).status).toBe(
      303,
    );
    const { principal } = (await nora.get(`${base}/session`)).body;
    expect(principal.emailProved).toBe(false);
    expect(principal.attributes.email).toBeUndefined();
  });

  test("a tenant cannot set an attribute called email: it is the proved address", async () => {
    const someone = (await alice.get(`/tenants/${tenant}/end-users?search=nomail`)).body.items[0];
    const set = await alice.patch(`/tenants/${tenant}/end-users/${someone.id}`, {
      attributes: { email: "someone-else@customer.example" },
    });
    expect(set.status).toBe(400);
    expect(set.body.detail).toContain("built in");
  });

  test("a forgotten password: a link by mail, saying the same for any email", async () => {
    const base = `/api/v1/tenants/${tenant}`;
    const before = mail.length;
    expect(
      (
        await browser(t, MAIN).post(`${base}/end-user-auth/password-links`, {
          email: "nobody@customer.example",
        })
      ).body,
    ).toEqual({ sent: true });
    expect(
      (
        await browser(t, MAIN).post(`${base}/end-user-auth/password-links`, {
          email: "eve@customer.example",
        })
      ).body,
    ).toEqual({ sent: true });
    await expect.poll(() => mail.length).toBe(before + 1);
    const url = new URL(/http\S+/.exec(mail.at(-1)?.text ?? "")?.[0] as string);
    const visitor = browser(t, MAIN);
    expect((await visitor.get(`${url.pathname}${url.search}`)).body).toContain(
      "Choose a new password",
    );
    const reset = await visitor.post(`${base}/end-user-auth/passwords`, {
      token: url.searchParams.get("token"),
      password: "another-good-password",
    });
    expect(reset.status).toBe(200);
    // The sign-ins from before the reset are over.
    expect((await eve.browser.get(`${base}/session`)).body.principal.type).toBe("anonymous");
    eve.browser = visitor;

    const page = await browser(t, MAIN).form("/portal/acme/forgot", {
      email: "ed@customer.example",
    });
    expect(page.body).toContain("If that email has an account, a link is on its way.");
    await expect.poll(() => mail.length).toBe(before + 2);

    // Changing it when signed in keeps this sign-in and needs the current password.
    expect(
      (
        await visitor.put(`${base}/end-user-auth/password`, {
          current: "wrong-wrong-wrong",
          password: PASSWORD,
        })
      ).status,
    ).toBe(400);
    const asEve = t.withHeaders({
      host: MAIN,
      cookie: [...visitor.jar].map(([name, value]) => `${name}=${value}`).join("; "),
    });
    expect(
      (
        await asEve.put(`/tenants/${tenant}/end-user-auth/password`, {
          current: "another-good-password",
          password: PASSWORD,
        })
      ).status,
    ).toBe(204);
    expect((await visitor.get(`${base}/session`)).body.principal.type).toBe("end_user");
    // Signing out through the API ends that sign-in and no other.
    const second = browser(t, MAIN);
    await second.post(`${base}/end-user-auth/sign-in`, {
      email: "eve@customer.example",
      password: PASSWORD,
    });
    const asSecond = t.withHeaders({
      host: MAIN,
      cookie: [...second.jar].map(([name, value]) => `${name}=${value}`).join("; "),
    });
    expect((await asSecond.post(`/tenants/${tenant}/end-user-auth/sign-out`)).status).toBe(204);
    expect((await second.get(`${base}/session`)).body.principal.type).toBe("anonymous");
    expect((await visitor.get(`${base}/session`)).body.principal.type).toBe("end_user");
    expect(
      (
        await alice.put(`/tenants/${tenant}/end-user-auth/password`, {
          current: "x",
          password: PASSWORD,
        })
      ).status,
    ).toBe(403);
  });

  test("asking for a reset again does not end the link already sent (C21)", async () => {
    const base = `/api/v1/tenants/${tenant}`;
    const ask = () =>
      browser(t, MAIN).post(`${base}/end-user-auth/password-links`, {
        email: "ed@customer.example",
      });
    const before = mail.length;
    await ask();
    await expect.poll(() => mail.length).toBe(before + 1);
    const first = new URL(/http\S+/.exec(mail.at(-1)?.text ?? "")?.[0] as string);
    // Someone who only knows the email asks again.
    await ask();
    await expect.poll(() => mail.length).toBe(before + 2);
    const second = new URL(/http\S+/.exec(mail.at(-1)?.text ?? "")?.[0] as string);
    expect(second.search).not.toBe(first.search);
    // Both links still open the form: the first was not ended by the second.
    for (const url of [first, second]) {
      const page = await browser(t, MAIN).get(`${url.pathname}${url.search}`);
      expect(page.body).toContain("Choose a new password");
    }
  });

  test("staff list, rename, disable and delete end users, and make new links", async () => {
    const listed = (await alice.get(`/tenants/${tenant}/end-users?search=EVE`)).body.items;
    expect(listed).toMatchObject([
      { email: "eve@customer.example", hasPassword: true, disabled: false },
    ]);
    expect(listed[0].lastSignedInAt).not.toBeNull();

    const link = await alice.post(`/tenants/${tenant}/end-users/${eve.id}/links`, {
      purpose: "reset",
    });
    expect(link.status).toBe(201);
    expect(linkFrom(link.body, "eve@customer.example")).toContain(
      "/portal/acme/set-password?token=",
    );

    const disabled = await alice.patch(`/tenants/${tenant}/end-users/${eve.id}`, {
      name: "Eve A.",
      disabled: true,
    });
    expect(disabled.body).toMatchObject({ name: "Eve A.", disabled: true });
    expect((await eve.browser.get(`/api/v1/tenants/${tenant}/session`)).body.principal.type).toBe(
      "anonymous",
    );
    expect(
      (
        await browser(t, MAIN).post(`/api/v1/tenants/${tenant}/end-user-auth/sign-in`, {
          email: "eve@customer.example",
          password: PASSWORD,
        })
      ).status,
    ).toBe(401);
    expect(
      (await alice.post(`/tenants/${tenant}/end-users/${eve.id}/links`, { purpose: "reset" }))
        .status,
    ).toBe(400);
    expect(
      (await alice.patch(`/tenants/${tenant}/end-users/${eve.id}`, { disabled: false })).body
        .disabled,
    ).toBe(false);

    expect((await alice.delete(`/tenants/${tenant}/end-users/${eve.id}`)).status).toBe(204);
    expect((await alice.get(`/tenants/${tenant}/end-users?search=eve`)).body.items).toEqual([]);
    // Her row stays, with the owner it had.
    expect((await alice.get(`${ws()}/rows/orders`)).body.items).toHaveLength(2);
    // Another tenant's admin sees none of it: to her this tenant is not there, though its apps
    // are open to anyone.
    const gina = await t.signIn("gina@globex.example", PASSWORD);
    expect((await gina.get(`/tenants/${tenant}/end-users`)).status).toBe(404);
  });
});

describe("groups of end users", () => {
  let gil: Awaited<ReturnType<typeof endUser>>;
  let hana: Awaited<ReturnType<typeof endUser>>;
  let finance: string;
  const groups = () => `/tenants/${tenant}/end-user-groups`;
  /** Whether someone may start flows in the workspace: 404 for a flow that is not there, 403 for no. */
  const mayStartFlows = async (who: { browser: ReturnType<typeof browser> }) =>
    (
      await who.browser.post(`/api/v1/tenants/${tenant}/workspaces/${prod}/flow-runs`, {
        flow: "no-such-flow",
      })
    ).status === 404;

  test("a group is made, named once, and people of the tenant are put in it", async () => {
    gil = await endUser(t, alice, tenant, "acme", "gil@customer.example");
    hana = await endUser(t, alice, tenant, "acme", "hana@customer.example");
    const created = await alice.post(groups(), { name: "finance", description: "Sees invoices." });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    finance = created.body.id;
    expect((await alice.post(groups(), { name: "finance" })).status).toBe(409);
    expect((await alice.post(groups(), { name: "two\nlines" })).status).toBe(400);

    expect((await alice.put(`${groups()}/${finance}/members/${gil.id}`)).status).toBe(204);
    // Twice changes nothing.
    expect((await alice.put(`${groups()}/${finance}/members/${gil.id}`)).status).toBe(204);
    expect((await alice.get(`${groups()}/${finance}`)).body.members).toEqual([
      { id: gil.id, email: "gil@customer.example", name: "gil" },
    ]);
    expect((await alice.get(groups())).body.items).toEqual([
      expect.objectContaining({ name: "finance", description: "Sees invoices.", memberCount: 1 }),
    ]);
    // Someone of another tenant cannot be put in it, and another tenant cannot see it.
    const gina = await t.signIn("gina@globex.example", PASSWORD);
    const outsider = (await gina.post(`/tenants/${other}/end-users`, { email: "o@else.example" }))
      .body.endUser.id;
    expect((await alice.put(`${groups()}/${finance}/members/${outsider}`)).status).toBe(404);
    expect((await gina.get(`/tenants/${other}/end-user-groups/${finance}`)).status).toBe(404);

    const listed = (await alice.get(`/tenants/${tenant}/end-users?search=gil`)).body.items;
    expect(listed[0].groups).toEqual(["finance"]);
  });

  test("a role given to the group reaches the people in it, and nobody else", async () => {
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "flow_starter",
      description: "Starts flows.",
      permissions: ["flow_run:write"],
    });
    expect(await mayStartFlows(gil)).toBe(false);
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: prod,
      principalType: "end_user_group",
      principalId: finance,
      roleId: role.body.id,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    expect(await mayStartFlows(gil)).toBe(true);
    expect(await mayStartFlows(hana)).toBe(false);
    const listed = (await alice.get(`/tenants/${tenant}/bindings`)).body.items.find(
      (binding: Any) => binding.principalType === "end_user_group",
    );
    expect(listed.principalLabel).toBe("finance");
    // A group of another tenant, or a group of members, is not a group of end users here.
    expect(
      (
        await alice.post(`/tenants/${tenant}/bindings`, {
          workspaceId: prod,
          principalType: "end_user_group",
          principalId: gil.id,
          roleId: role.body.id,
        })
      ).status,
    ).toBe(400);

    // Joining and leaving take effect on the next request.
    await alice.put(`${groups()}/${finance}/members/${hana.id}`);
    expect(await mayStartFlows(hana)).toBe(true);
    expect((await alice.delete(`${groups()}/${finance}/members/${hana.id}`)).status).toBe(204);
    expect(await mayStartFlows(hana)).toBe(false);
    expect((await alice.delete(`${groups()}/${finance}/members/${hana.id}`)).status).toBe(404);
  });

  test("a group still gives an end user nothing outside what apps use", async () => {
    const wide = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "end_user_group",
      principalId: finance,
      roleId: roles.tenant_admin,
    });
    expect(wide.status).toBe(201);
    expect(
      (await gil.browser.get(`/api/v1/tenants/${tenant}/workspaces/${prod}/secrets`)).status,
    ).toBe(403);
    expect((await gil.browser.get(`/api/v1/tenants/${tenant}/end-user-groups`)).status).toBe(403);
    await alice.delete(`/tenants/${tenant}/bindings/${wide.body.id}`);
  });

  test("attributes are facts about a person, kept as short named values", async () => {
    const set = await alice.patch(`/tenants/${tenant}/end-users/${gil.id}`, {
      attributes: { customer_id: "C-100", region: "north" },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.attributes).toEqual({ customer_id: "C-100", region: "north" });
    expect(set.body.groups).toEqual(["finance"]);
    expect(
      (
        await alice.patch(`/tenants/${tenant}/end-users/${gil.id}`, {
          attributes: { "Bad Name": "x" },
        })
      ).status,
    ).toBe(400);
    // Renaming someone leaves their attributes alone.
    const renamed = await alice.patch(`/tenants/${tenant}/end-users/${gil.id}`, { name: "Gil" });
    expect(renamed.body.attributes).toEqual({ customer_id: "C-100", region: "north" });
    // An app may read the person's own groups and attributes, to know which team is theirs.
    expect(
      (await gil.browser.get(`/api/v1/tenants/${tenant}/session`)).body.principal,
    ).toMatchObject({
      type: "end_user",
      groups: ["finance"],
      attributes: { customer_id: "C-100", region: "north" },
    });
  });

  test("deleting a person or a group takes the memberships and what the group was given with it", async () => {
    await alice.put(`${groups()}/${finance}/members/${hana.id}`);
    expect((await alice.delete(`/tenants/${tenant}/end-users/${hana.id}`)).status).toBe(204);
    expect((await alice.get(`${groups()}/${finance}`)).body.members).toHaveLength(1);

    expect((await alice.delete(`${groups()}/${finance}`)).status).toBe(204);
    expect(await mayStartFlows(gil)).toBe(false);
    expect(
      (await alice.get(`/tenants/${tenant}/bindings`)).body.items.filter(
        (binding: Any) => binding.principalType === "end_user_group",
      ),
    ).toEqual([]);
    expect((await alice.delete(`${groups()}/${finance}`)).status).toBe(404);
  });
});

describe("rows ruled by group and by attribute", () => {
  let ivy: Awaited<ReturnType<typeof endUser>>;
  let jon: Awaited<ReturnType<typeof endUser>>;
  let kay: Awaited<ReturnType<typeof endUser>>;
  let financeGroup: string;
  const table = (body: Record<string, unknown>) =>
    alice.put(`${ws()}/resources/invoices`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body,
    });
  const columns = {
    number: { type: "text", required: true },
    // An enum, held as text: a group's key is one of its values.
    team: { type: "enum", values: ["finance", "sales", "ops"] },
    customer: { type: "text" },
    assignee: { type: "uuid" },
    paid: { type: "boolean" },
  };
  const rules = [
    { allow: "read", when: { column: "team", in: "groups" } },
    { allow: "all", when: { column: "customer", equals: { attribute: "customer_id" } } },
    { allow: "write", when: { column: "assignee", is: "principal" } },
  ];
  const numbers = async (who: { browser: ReturnType<typeof browser> }) =>
    ((await who.browser.get(`${rowsOf()}/rows/invoices`)).body.items as Any[])
      .map((row) => row.number)
      .sort();
  const rowsOf = () => `/api/v1/tenants/${tenant}/workspaces/${prod}`;
  const byNumber: Record<string, string> = {};

  test("a rule must name a column the table has, of a kind it can compare", async () => {
    const missing = await table({
      columns,
      policy: { type: "rules", rules: [{ allow: "read", when: { column: "nope", in: "groups" } }] },
    });
    expect(missing.status).toBe(400);
    expect(JSON.stringify(missing.body.errors)).toContain('there is no column \\"nope\\"');
    const wrongKind = await table({
      columns,
      policy: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "paid", is: "principal" } }],
      },
    });
    expect(wrongKind.status).toBe(400);
    expect(JSON.stringify(wrongKind.body.errors)).toContain(
      "a rule cannot compare the boolean column",
    );
    // An enum names a group or equals an attribute, but a person's ID is not one of its values.
    const enumPerson = await table({
      columns,
      policy: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "team", is: "principal" } }],
      },
    });
    expect(enumPerson.status).toBe(400);
    expect(JSON.stringify(enumPerson.body.errors)).toContain(
      "a rule cannot compare the enum column",
    );
    expect((await table({ columns, policy: { type: "rules", rules: [] } })).status).toBe(400);
  });

  test("three people, one table: each sees the rows the rules give them", async () => {
    const made = await table({ columns, policy: { type: "rules", rules } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await alice.get(`${ws()}/tables/invoices`)).body.policy).toEqual({
      type: "rules",
      rules,
    });
    // Every end user may use the table. Which rows is the rules' business.
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: prod,
      resourceId: made.body.id,
      principalType: "end_users",
      roleId: roles.portal_user,
    });

    ivy = await endUser(t, alice, tenant, "acme", "ivy@customer.example");
    jon = await endUser(t, alice, tenant, "acme", "jon@customer.example");
    kay = await endUser(t, alice, tenant, "acme", "kay@customer.example");
    const group = async (name: string, ...people: string[]) => {
      const id = (await alice.post(`/tenants/${tenant}/end-user-groups`, { name })).body
        .id as string;
      for (const person of people)
        await alice.put(`/tenants/${tenant}/end-user-groups/${id}/members/${person}`);
      return id;
    };
    financeGroup = await group("finance", ivy.id);
    await group("sales", jon.id);
    // A group of end users is named as a group of members is: any one-line name.
    const spaced = await alice.post(`/tenants/${tenant}/end-user-groups`, { name: "Front desk" });
    expect(spaced.status, JSON.stringify(spaced.body)).toBe(201);
    expect(
      (await alice.post(`/tenants/${tenant}/end-user-groups`, { name: " padded " })).status,
    ).toBe(400);
    // It is renamed and stays the same group. It cannot take the name that is another's key:
    // a row that holds that key would become its row.
    const renamed = await alice.patch(`/tenants/${tenant}/end-user-groups/${spaced.body.id}`, {
      name: "Reception",
      description: "Greets visitors.",
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({
      id: spaced.body.id,
      name: "Reception",
      description: "Greets visitors.",
    });
    const shadowing = await alice.patch(`/tenants/${tenant}/end-user-groups/${spaced.body.id}`, {
      name: "finance",
    });
    expect(shadowing.status).toBe(409);
    expect(
      (await alice.delete(`/tenants/${tenant}/end-user-groups/${spaced.body.id}`)).status,
    ).toBe(204);
    await alice.patch(`/tenants/${tenant}/end-users/${ivy.id}`, {
      attributes: { customer_id: "C-200" },
    });
    await alice.patch(`/tenants/${tenant}/end-users/${kay.id}`, {
      attributes: { customer_id: "C-100" },
    });

    // Staff, who may see every row, write the rows the rest of this is about.
    const seeded = await alice.post(`${ws()}/rows/invoices`, {
      rows: [
        { number: "INV-1", team: "finance", customer: "C-100" },
        { number: "INV-2", team: "sales", customer: "C-200" },
        { number: "INV-3", team: "ops", customer: "C-300", assignee: ivy.id },
        { number: "INV-4", team: "ops", customer: "C-300" },
      ],
    });
    expect(seeded.status, JSON.stringify(seeded.body)).toBe(201);
    for (const row of seeded.body.items as Any[]) byNumber[row.number] = row.id;

    // Ivy: her group's row, her customer's row, and the row assigned to her.
    expect(await numbers(ivy)).toEqual(["INV-1", "INV-2", "INV-3"]);
    // Jon: his group's row. Kay: her customer's row. Nobody: the row no rule gives anyone.
    expect(await numbers(jon)).toEqual(["INV-2"]);
    expect(await numbers(kay)).toEqual(["INV-1"]);
    expect((await alice.get(`${ws()}/rows/invoices`)).body.items).toHaveLength(4);
    // A row the rules hide is not there at all, by its ID either.
    expect((await jon.browser.get(`${rowsOf()}/row/${byNumber["INV-1"]}/invoices`)).status).toBe(
      404,
    );
  });

  test("totals follow the rules too: each person's are of their own rows", async () => {
    const count = async (who: { browser: ReturnType<typeof browser> }, query = "") =>
      (await who.browser.get(`${rowsOf()}/aggregate/invoices${query}`)).body.items;
    expect(await count(ivy)).toEqual([{ by: {}, values: { count: 3 } }]);
    expect(await count(jon)).toEqual([{ by: {}, values: { count: 1 } }]);
    expect(await count(kay, "?group=team")).toEqual([
      { by: { team: "finance" }, values: { count: 1 } },
    ]);
    const staff = await alice.get(`${ws()}/aggregate/invoices?group=team&sort=-count`);
    expect(staff.body.items[0]).toEqual({ by: { team: "ops" }, values: { count: 2 } });
    // Staff who may see every row can ask for a person's totals. A person held to the rules cannot.
    expect(
      (await alice.get(`${ws()}/aggregate/invoices?as=${jon.id}`)).body.items[0].values.count,
    ).toBe(1);
    expect((await ivy.browser.get(`${rowsOf()}/aggregate/invoices?as=${jon.id}`)).status).toBe(403);
  });

  test("seeing a row is not being able to change it: only a write rule lets someone write", async () => {
    const patch = (who: typeof ivy, number: string, change: object) =>
      who.browser.post === undefined
        ? Promise.reject(new Error("no browser"))
        : t.app
            .inject({
              method: "PATCH",
              url: `${rowsOf()}/row/${byNumber[number]}/invoices`,
              headers: {
                host: MAIN,
                origin: `http://${MAIN}`,
                cookie: [...who.browser.jar].map(([name, value]) => `${name}=${value}`).join("; "),
              },
              payload: change,
            })
            .then((response) => response.statusCode);
    // Read through her group only: she sees INV-1 and cannot change it.
    expect(await patch(ivy, "INV-1", { paid: true })).not.toBe(200);
    // Hers by her customer, with a rule that allows everything.
    expect(await patch(ivy, "INV-2", { paid: true })).toBe(200);
    // Assigned to her, with a rule that allows writing.
    expect(await patch(ivy, "INV-3", { paid: true })).toBe(200);
    const after = Object.fromEntries(
      ((await alice.get(`${ws()}/rows/invoices`)).body.items as Any[]).map((row) => [
        row.number,
        row.paid,
      ]),
    );
    expect(after).toMatchObject({ "INV-1": null, "INV-2": true, "INV-3": true });

    // Adding a row: only one that a write rule would give back to whoever adds it.
    expect(
      (
        await jon.browser.post(`${rowsOf()}/rows/invoices`, {
          number: "J-1",
          team: "sales",
          assignee: null,
        })
      ).status,
    ).toBe(403);
    expect(
      (await kay.browser.post(`${rowsOf()}/rows/invoices`, { number: "K-1", customer: "C-100" }))
        .status,
    ).toBe(201);
    expect(
      (
        await kay.browser.post(`${rowsOf()}/rows/invoices`, {
          number: "K-2",
          customer: "C-999",
          assignee: null,
        })
      ).status,
    ).toBe(403);
    // A row added with nobody named is assigned to whoever added it.
    const own = await jon.browser.post(`${rowsOf()}/rows/invoices`, { number: "J-2" });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect(own.body.items[0].assignee).toBe(jon.id);
    expect(await numbers(jon)).toEqual(["INV-2", "J-2"]);
  });

  test("staff who may see every row can read the table as one of its users would", async () => {
    const as = async (client: Client, id: string) =>
      client.get(`${ws()}/rows/invoices?sort=number&as=${id}`);
    expect((await as(alice, jon.id)).body.items.map((row: Any) => row.number)).toEqual([
      "INV-2",
      "J-2",
    ]);
    expect((await as(alice, kay.id)).body.items.map((row: Any) => row.number)).toEqual([
      "INV-1",
      "K-1",
    ]);
    // Not someone of another tenant, and not by someone who is held to the rules themselves.
    expect((await as(alice, "00000000-0000-7000-8000-00000000dead")).status).toBe(400);
    const peek = await ivy.browser.get(`${rowsOf()}/rows/invoices?as=${jon.id}`);
    expect(peek.status).toBe(403);
  });

  test("leaving a group, or losing an attribute, takes the rows away at once", async () => {
    await alice.delete(`/tenants/${tenant}/end-user-groups/${financeGroup}/members/${ivy.id}`);
    expect(await numbers(ivy)).toEqual(["INV-2", "INV-3"]);
    await alice.patch(`/tenants/${tenant}/end-users/${ivy.id}`, { attributes: {} });
    expect(await numbers(ivy)).toEqual(["INV-3"]);
    // Someone with no attribute does not match rows that have no customer either.
    expect(await numbers(jon)).not.toContain("INV-4");
  });

  test("the policy can be changed, and going back to open shows every row to all who may use the table", async () => {
    const opened = await table({ columns, policy: { type: "open" } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    // The four that staff wrote, and the two that the rules let people add.
    expect((await numbers(jon)).length).toBe(6);
    const owned = await table({ columns, policy: { type: "owner", column: "assignee" } });
    expect(owned.status).toBe(200);
    expect(await numbers(jon)).toEqual(["J-2"]);
    const ruled = await table({
      columns,
      policy: { type: "rules", rules: [{ allow: "read", when: { everyone: true } }] },
    });
    expect(ruled.status).toBe(200);
    expect((await numbers(kay)).length).toBe(6);
    // Everyone reads, and nobody but staff writes.
    expect((await kay.browser.post(`${rowsOf()}/rows/invoices`, { number: "K-9" })).status).toBe(
      403,
    );
  });

  test("a rule on the built-in email matches a proved address, and never one only typed (#31)", async () => {
    const made = await alice.put(`${ws()}/resources/letters`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: {
        columns: { subject: { type: "text", required: true }, owner_email: { type: "text" } },
        policy: {
          type: "rules",
          rules: [
            { allow: "read", when: { column: "owner_email", equals: { attribute: "email" } } },
          ],
        },
      },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: prod,
      resourceId: made.body.id,
      principalType: "end_users",
      roleId: roles.portal_user,
    });
    const base = `/api/v1/tenants/${tenant}`;
    // One person whose invitation went by mail, and one whose link staff handed over by hand.
    const person = async (email: string) => {
      const created = await alice.post(`/tenants/${tenant}/end-users`, { email });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const visitor = browser(t, MAIN);
      const set = await visitor.post(`${base}/end-user-auth/passwords`, {
        token: new URL(linkFrom(created.body.invitation, email)).searchParams.get("token"),
        password: PASSWORD,
      });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
      return { visitor, emailed: created.body.invitation.emailed as boolean };
    };
    const mailed = await person("lena@customer.example");
    expect(mailed.emailed).toBe(true);
    const deliver = t.kernel.mail.deliver;
    t.kernel.mail.deliver = undefined;
    const handed = await person("max@customer.example").finally(() => {
      t.kernel.mail.deliver = deliver;
    });
    expect(handed.emailed).toBe(false);

    await alice.post(`${ws()}/rows/letters`, {
      rows: [
        { subject: "For Lena", owner_email: "lena@customer.example" },
        { subject: "For Max", owner_email: "max@customer.example" },
      ],
    });
    const subjects = async (visitor: ReturnType<typeof browser>) =>
      ((await visitor.get(`${rowsOf()}/rows/letters`)).body.items as Any[]).map(
        (row) => row.subject,
      );
    expect(await subjects(mailed.visitor)).toEqual(["For Lena"]);
    // Max signed in with an address nobody proved: the rule matches nothing for him.
    expect(await subjects(handed.visitor)).toEqual([]);
    expect((await handed.visitor.get(`${base}/session`)).body.principal.emailProved).toBe(false);
  });
});

describe("branding", () => {
  test("the kit's values here are the ones in its stylesheet", async () => {
    const css = await readFile(
      new URL("../../../packages/ui/src/tokens.css", import.meta.url),
      "utf8",
    );
    const [light = "", dark = ""] = css.split("@media (prefers-color-scheme: dark)");
    const read = (text: string) =>
      Object.fromEntries(
        [...text.matchAll(/--vx-([a-z-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2]]),
      );
    expect(read(light.split("@theme")[0] as string)).toEqual(DEFAULT_THEME.tokens);
    expect(read(dark.split("@theme")[0] as string)).toEqual(DEFAULT_THEME.dark);
  });

  test("a tenant sets tokens, a workspace overrides them, and both are stylesheets anyone may load", async () => {
    const set = await alice.put(`/tenants/${tenant}/portal`, {
      theme: { tokens: { action: "#123456", canvas: "#fafafa" }, dark: { action: "#abcdef" } },
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.theme.tokens).toEqual({ action: "#123456", canvas: "#fafafa" });

    const ofTenant = await browser(t, MAIN).get(`/api/v1/tenants/${tenant}/theme.css`);
    expect(ofTenant.headers["content-type"]).toContain("text/css");
    expect(ofTenant.body).toContain("--vx-action: #123456;");
    expect(ofTenant.body).toContain("--vx-canvas: #fafafa;");
    expect(ofTenant.body).toContain("--vx-action: #abcdef;");
    // What was not set keeps the kit's value.
    expect(ofTenant.body).toContain(`--vx-ink: ${DEFAULT_THEME.tokens.ink};`);

    const ofWorkspace = (
      await browser(t, MAIN).get(`/api/v1/tenants/${tenant}/workspaces/${prod}/theme.css`)
    ).body;
    expect(ofWorkspace).toContain("--vx-action: #7a1f5c;");
    expect(ofWorkspace).toContain("--vx-canvas: #fafafa;");
  });

  test("a value that is more than a color, a length or a font list is refused", async () => {
    for (const value of [
      "red; } body { display: none",
      "url(https://evil.example/x)",
      "var(--x)",
      "#fff</style>",
    ]) {
      const refused = await alice.put(`/tenants/${tenant}/portal`, {
        theme: { tokens: { action: value } },
      });
      expect(refused.status, value).toBe(400);
    }
    expect(
      (await alice.put(`/tenants/${tenant}/portal`, { theme: { tokens: { nonsense: "#fff" } } }))
        .status,
    ).toBe(400);
    const inBundle = bundle((manifests) =>
      manifests.map((m) =>
        m.kind === "theme" ? { ...m, body: { tokens: { font: "url(x)" } } } : m,
      ),
    );
    expect((await alice.post(`${ws()}/bundles`, inBundle)).status).toBe(400);
  });

  test("a logo is an image, shown on the sign-in page", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    expect((await alice.put(`/tenants/${tenant}/portal/logo`, Buffer.from("<svg/>"))).status).toBe(
      400,
    );
    const set = await t.app.inject({
      method: "PUT",
      url: `/api/v1/tenants/${tenant}/portal/logo`,
      headers: { ...aliceHeaders(), "content-type": "image/png" },
      payload: png,
    });
    expect(set.statusCode, set.body).toBe(204);
    const logo = await browser(t, MAIN).get(`/api/v1/tenants/${tenant}/portal/logo`);
    expect(logo.headers["content-type"]).toBe("image/png");
    expect(logo.bytes.equals(png)).toBe(true);
    // Opened on its own, as the instance's logo is, it runs nothing.
    expect(logo.headers["content-security-policy"]).toBe(
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    expect((await browser(t, MAIN).get("/portal/acme/sign-in")).body).toContain(
      `/api/v1/tenants/${tenant}/portal/logo`,
    );
    expect((await alice.get(`/tenants/${tenant}/portal`)).body.logo).toBe(true);
    // An app is told there is one now.
    const staff = browser(t, MAIN);
    await staff.signInMember("alice@acme.example", PASSWORD);
    const page = (await staff.get("/apps/acme/main/portal/")).body;
    const context = JSON.parse(
      /<script type="application\/json" id="vx-context">(.*?)<\/script>/.exec(page)?.[1] as string,
    );
    expect(context.tenant.logo).toBe(true);
    // Its address has the same version for an app as on the sign-in page.
    const { logoVersion } = (await alice.get(`/tenants/${tenant}/portal`)).body;
    expect(logoVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(context.tenant.logoVersion).toBe(logoVersion);
    expect((await browser(t, MAIN).get("/portal/acme/sign-in")).body).toContain(
      `/portal/logo?v=${logoVersion}`,
    );
  });
});

let aliceCookie = "";
const aliceHeaders = () => ({ cookie: aliceCookie, origin: "http://localhost:8080" });

describe("a hostname of the tenant's own", () => {
  let domainId: string;

  test("it is registered for one app, and enabled once its owner is shown to agree", async () => {
    expect(
      (
        await alice.post(`/tenants/${tenant}/domains`, {
          workspaceId: prod,
          app: "portal",
          hostname: "localhost",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await alice.post(`/tenants/${tenant}/domains`, {
          workspaceId: prod,
          app: "nothing",
          hostname: DOMAIN,
        })
      ).status,
    ).toBe(400);
    const created = await alice.post(`/tenants/${tenant}/domains`, {
      workspaceId: prod,
      app: "portal",
      hostname: "Portal.Acme.Test",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({
      hostname: DOMAIN,
      app: "portal",
      enabled: false,
      verifiedAt: null,
      url: `http://${DOMAIN}/`,
    });
    expect(created.body.challenge.name).toBe(`_vx-challenge.${DOMAIN}`);
    expect(created.body.challenge.value).toMatch(/^vx-domain=[0-9a-f]{40}$/);
    domainId = created.body.id;

    // Another tenant may register the name too, until one of them proves it. It gets a different
    // record to publish, and the name is not its own: nothing is served, and it cannot enable it.
    const gina = await t.signIn("gina@globex.example", PASSWORD);
    const otherWorkspace = (
      await gina.post(`/tenants/${other}/workspaces`, {
        slug: "main",
        name: "Main",
        type: "production",
      })
    ).body.id as string;
    const theirs = await gina.post(`/tenants/${other}/domains`, {
      workspaceId: otherWorkspace,
      app: "",
      hostname: DOMAIN,
    });
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
    expect(theirs.body.challenge.value).not.toBe(created.body.challenge.value);
    expect(theirs.body).toMatchObject({ enabled: false, verifiedAt: null });
    const taken = await gina.patch(`/tenants/${other}/domains/${theirs.body.id}`, {
      enabled: true,
    });
    expect(taken.status, JSON.stringify(taken.body)).toBe(409);
    expect(taken.body.code).toBe("domain_not_verified");
    // And an app of the other tenant's workspace cannot be given to this tenant's name.
    expect(
      (
        await gina.post(`/tenants/${other}/domains`, {
          workspaceId: prod,
          app: "portal",
          hostname: DOMAIN,
        })
      ).status,
    ).toBe(400);
    await gina.delete(`/tenants/${other}/domains/${theirs.body.id}`);

    // Not yet enabled: the name is the instance by another name, and serves no app.
    expect((await browser(t, DOMAIN).get("/api/v1/domain-check")).status).toBe(200);

    const checked = await alice.post(`/tenants/${tenant}/domains/${domainId}/checks`);
    expect(checked.body.verifiedAt).toBeNull();
    expect(checked.body.checkError).toContain("No TXT record");
    const refused = await alice.patch(`/tenants/${tenant}/domains/${domainId}`, { enabled: true });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("domain_not_verified");

    // An operator may enable a name that exists only inside a network.
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Internal name",
      roleId: roles.tenant_admin,
    });
    const enabled = await t.admin.patch(`/tenants/${tenant}/domains/${domainId}`, {
      enabled: true,
    });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    // The tenant may turn it off and on again: what an operator enabled stays theirs to use
    // (APP-13).
    const domainUrlPath = `/tenants/${tenant}/domains/${domainId}`;
    expect((await alice.patch(domainUrlPath, { enabled: false })).body.enabled).toBe(false);
    const again = await alice.patch(domainUrlPath, { enabled: true });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.enabled).toBe(true);
    // An operator who turns it off takes that back: only an operator enables it then.
    await t.admin.patch(domainUrlPath, { enabled: false });
    expect((await alice.patch(domainUrlPath, { enabled: true })).status).toBe(409);
    expect((await t.admin.patch(domainUrlPath, { enabled: true })).status).toBe(200);
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
    expect((await alice.get(`/tenants/${tenant}/domains`)).body.items).toMatchObject([
      { hostname: DOMAIN, enabled: true },
    ]);
    expect((await alice.get(`${ws()}/apps`)).body.items[0].domains).toEqual([
      { hostname: DOMAIN, url: `http://${DOMAIN}/`, enabled: true },
    ]);
  });

  test("the app is at its root, with its own sign-in pages, and nothing else of the instance is there", async () => {
    const visitor = browser(t, DOMAIN);
    const sent = await visitor.get("/");
    expect(sent.status).toBe(303);
    expect(sent.location).toBe("/_/sign-in?return=%2F");
    expect((await visitor.get("/_/sign-in")).body).toContain('action="/_/sign-in"');
    const signedIn = await visitor.form("/_/sign-in", {
      email: "ed@customer.example",
      password: PASSWORD,
      return: "/",
    });
    expect(signedIn.status).toBe(303);
    const page = await visitor.get("/");
    expect(page.status).toBe(200);
    expect(page.body).toContain('<base href="/">');
    expect(page.body).toContain('"portal":"/_"');
    expect(
      (await visitor.file("/assets/app-3f9a1c7e.js")).bytes.equals(files.script?.content as Buffer),
    ).toBe(true);
    expect((await visitor.get("/customers/42")).body).toContain('<div id="app">');
    // The other app of the workspace is not here, and neither is the path form.
    expect((await visitor.get("/apps/acme/main/status/")).body).toContain('<div id="app">');
    expect((await visitor.get("/portal/acme/sign-in")).body).toContain('<div id="app">');

    // The API answers for this tenant only.
    expect((await visitor.get(`/api/v1/tenants/${tenant}/session`)).body.principal.type).toBe(
      "end_user",
    );
    expect((await visitor.get(`/api/v1/tenants/${other}/session`)).status).toBe(404);
    // A sign-in is good where it was made: not at the instance's address, and not the other way.
    const moved = browser(t, MAIN);
    for (const [name, value] of visitor.jar) moved.jar.set(name, value);
    expect((await moved.get(`/api/v1/tenants/${tenant}/session`)).body.principal.type).toBe(
      "anonymous",
    );
  });

  test("a member's console sign-in means nothing there, and members cannot sign in there", async () => {
    const response = await t.app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenant}/session`,
      headers: { host: DOMAIN, cookie: aliceCookie },
    });
    expect(response.json().principal.type).toBe("anonymous");
    const members = await t.app.inject({
      method: "GET",
      url: `/api/v1/tenants/${tenant}/members`,
      headers: { host: DOMAIN, cookie: aliceCookie },
    });
    expect(members.statusCode).toBe(401);
    const visitor = browser(t, DOMAIN);
    expect(await visitor.signInMember("alice@acme.example", PASSWORD)).toBe(404);
  });

  test("staff are carried over by a code that works once, to a sign-in for this tenant's apps only", async () => {
    const visitor = browser(t, DOMAIN);
    const start = await visitor.get("/_/staff?return=%2Fcustomers%2F42");
    expect(start.status).toBe(303);
    const handoff = new URL(start.location as string);
    expect(handoff.origin).toBe("http://localhost:8080");
    expect(handoff.pathname).toBe("/api/v1/app-handoffs/start");

    // Not signed in at the console: sent there first.
    const anonymous = await t.app.inject({
      method: "GET",
      url: `${handoff.pathname}${handoff.search}`,
      headers: { host: MAIN },
    });
    expect(anonymous.statusCode).toBe(302);
    expect(anonymous.headers.location).toMatch(/^\/\?return=/);

    const carried = await t.app.inject({
      method: "GET",
      url: `${handoff.pathname}${handoff.search}`,
      headers: { host: MAIN, cookie: aliceCookie },
    });
    expect(carried.statusCode, carried.body).toBe(302);
    const exchange = new URL(carried.headers.location as string);
    expect(exchange.host).toBe(DOMAIN);

    // The code is for that address. It does nothing at the instance's own.
    expect((await browser(t, MAIN).get(`${exchange.pathname}${exchange.search}`)).status).toBe(404);
    const arrived = await visitor.get(`${exchange.pathname}${exchange.search}`);
    expect(arrived.status).toBe(302);
    expect(arrived.location).toBe("/customers/42");
    const again = await browser(t, DOMAIN).get(`${exchange.pathname}${exchange.search}`);
    expect(again.status).toBe(403);
    expect(again.body).toContain("<h1>This sign-in did not finish</h1>");
    expect(again.body).toContain('href="/customers/42"');

    const session = (await visitor.get(`/api/v1/tenants/${tenant}/session`)).body;
    expect(session.principal).toMatchObject({ type: "member", email: "alice@acme.example" });
    expect((await visitor.get("/")).status).toBe(200);
    // Alice is a tenant admin. This sign-in still reaches only what apps use.
    expect(
      (await visitor.get(`/api/v1/tenants/${tenant}/workspaces/${prod}/rows/orders`)).body.items,
    ).toHaveLength(2);
    for (const path of ["/members", "/end-users", "/domains", `/workspaces/${prod}/secrets`]) {
      expect((await visitor.get(`/api/v1/tenants/${tenant}${path}`)).status, path).toBe(403);
    }
    // Nor the member's own account: its tenants, its API keys.
    expect((await visitor.get("/api/v1/tenants")).status).toBe(403);
    expect((await visitor.get("/api/v1/me")).status).toBe(403);
    expect((await visitor.post("/api/v1/api-keys", { name: "from an app" })).status).toBe(403);

    // A code cannot be asked for an address that is not this tenant's.
    const elsewhere = await t.app.inject({
      method: "GET",
      url: `/api/v1/app-handoffs/start?tenant=${tenant}&to=${encodeURIComponent("https://evil.example")}`,
      headers: { host: MAIN, cookie: aliceCookie },
    });
    expect(elsewhere.statusCode).toBe(400);
    const wrongTenant = await t.app.inject({
      method: "GET",
      url: `/api/v1/app-handoffs/start?tenant=${other}&to=${encodeURIComponent(`http://${DOMAIN}`)}`,
      headers: { host: MAIN, cookie: aliceCookie },
    });
    expect(wrongTenant.statusCode).toBe(400);

    // Nor by a member of the instance who is not this tenant's.
    const gina = browser(t, MAIN);
    await gina.signInMember("gina@globex.example", PASSWORD);
    const outsider = await gina.get(
      `/api/v1/app-handoffs/start?tenant=${tenant}&to=${encodeURIComponent(`http://${DOMAIN}`)}`,
    );
    expect(outsider.status).toBe(404);
    expect(outsider.body).toContain("<h1>Not staff here</h1>");
    expect(outsider.body).toContain(`href="http://${DOMAIN}/"`);
    // Without what it needs, a page too, and never a way to another site.
    const broken = await gina.get(
      `/api/v1/app-handoffs/start?tenant=${tenant}&to=${encodeURIComponent("https://evil.example")}`,
    );
    expect(broken.status).toBe(400);
    expect(broken.body).toContain("<h1>This link does not work</h1>");
    expect(broken.body).not.toContain("evil.example");
    // At an app's address a change must come from that address, not even from the console's.
    const fromConsole = await visitor.post(
      `/api/v1/tenants/${tenant}/workspaces/${prod}/rows/orders`,
      { number: "X-9" },
      "http://localhost:8080",
    );
    expect(fromConsole.status).toBe(403);
    expect(fromConsole.body.code).toBe("cross_site");
  });

  test("an invitation can be made for the hostname, and removing the hostname ends what was there", async () => {
    const link = await alice.post(`/tenants/${tenant}/end-users`, {
      email: "dora@customer.example",
      domainId,
    });
    expect(linkFrom(link.body.invitation, "dora@customer.example")).toContain(
      `http://${DOMAIN}/_/set-password?token=`,
    );
    const moved = await alice.patch(`/tenants/${tenant}/domains/${domainId}`, { app: "status" });
    expect(moved.body.app).toBe("status");
    expect((await browser(t, DOMAIN).get("/")).body).toContain("Order status");

    expect((await alice.delete(`/tenants/${tenant}/domains/${domainId}`)).status).toBe(204);
    // The name is again the instance by another name.
    expect((await browser(t, DOMAIN).get("/apps/acme/main/status/")).body).toContain(
      "Order status",
    );
  });

  test("a hostname for the portal serves its home at the root and every app by path", async () => {
    const hostname = "everything.acme.test";
    const created = await alice.post(`/tenants/${tenant}/domains`, {
      workspaceId: prod,
      app: "",
      hostname,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ app: "", url: `http://${hostname}/` });
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Internal name",
      roleId: roles.tenant_admin,
    });
    await t.admin.patch(`/tenants/${tenant}/domains/${created.body.id}`, { enabled: true });
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);

    const listed = (await alice.get(`${ws()}/apps`)).body.items;
    expect(listed.find((app: { path: string }) => app.path === "status").domains).toContainEqual({
      hostname,
      url: `http://${hostname}/status/`,
      enabled: true,
    });

    const visitor = browser(t, hostname);
    expect((await visitor.get("/")).body).toContain('href="/_/sign-in"');
    await visitor.form("/_/sign-in", {
      email: "ed@customer.example",
      password: PASSWORD,
      return: "/",
    });
    const home = await visitor.get("/");
    expect(home.status).toBe(200);
    expect(home.body).toContain('href="/portal/"');
    const status = await visitor.get("/status");
    expect(status.status).toBe(308);
    expect(status.location).toBe("/status/");
    expect((await visitor.get("/status/")).body).toContain("Order status");
    const app = await visitor.get("/portal/");
    expect(app.body).toContain('<base href="/portal/">');
    expect((await visitor.get("/nothing/")).status).toBe(404);

    expect((await alice.delete(`/tenants/${tenant}/domains/${created.body.id}`)).status).toBe(204);
  });
});

describe("an app with a hostname of its own (decision 0008)", () => {
  test("is no longer served at the shared address: it is sent to its hostname, path and query kept", async () => {
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Turn the name on",
      roleId: roles.tenant_admin,
    });
    const created = await alice.post(`/tenants/${tenant}/domains`, {
      workspaceId: prod,
      app: "portal",
      hostname: DOMAIN,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const staff = browser(t, MAIN);
    await staff.signInMember("alice@acme.example", PASSWORD);
    try {
      // Not proved yet: still served where it was.
      expect((await staff.get("/apps/acme/main/portal/")).status).toBe(200);
      await t.admin.patch(`/tenants/${tenant}/domains/${created.body.id}`, { enabled: true });
      await t.db
        .updateTable("app_domain")
        .set({ verified_at: new Date() })
        .where("id", "=", created.body.id)
        .execute();
      const sent = await staff.get("/apps/acme/main/portal/customers/42?tab=open");
      expect(sent.status).toBe(308);
      expect(sent.location).toBe(`http://${DOMAIN}/customers/42?tab=open`);
      expect((await staff.get("/apps/acme/main/portal/")).location).toBe(`http://${DOMAIN}/`);
      // The workspace's other apps stay where they are.
      expect((await staff.get("/apps/acme/main/status/")).status).toBe(200);
    } finally {
      await alice.delete(`/tenants/${tenant}/domains/${created.body.id}`);
      await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
      t.kernel.hosts.forget(DOMAIN);
    }
  });
});

describe("a second address for apps", () => {
  let s: TestApp;
  let id: string;
  let workspace: string;
  const APPS = "apps.localhost:8080";

  beforeAll(async () => {
    s = await startTestApp({ config: { appsUrl: "http://apps.localhost:8080" } });
    const acme = await seed(s, "acme", "alice@acme.example");
    id = acme.id;
    workspace = (
      await acme.client.post(`/tenants/${id}/workspaces`, {
        slug: "main",
        name: "Main",
        type: "production",
      })
    ).body.id;
    await uploadFiles(acme.client, ws(workspace, id));
    const uploaded = await acme.client.post(`${ws(workspace, id)}/bundles`, bundle());
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    await acme.client.post(`${ws(workspace, id)}/deployments`, { bundleId: uploaded.body.id });
    expect((await acme.client.get(`${ws(workspace, id)}/apps`)).body.items[0].url).toBe(
      "http://apps.localhost:8080/apps/acme/main/portal/",
    );
  });
  afterAll(async () => {
    await s?.stop();
  });

  test("a staff sign-in that is refused is a page, the same for a tenant that is not there", async () => {
    const other = await seed(s, "globex", "gina@globex.example");
    const gina = browser(s, MAIN);
    await gina.signInMember("gina@globex.example", PASSWORD);
    const start = (tenantId: string) =>
      gina.get(
        `/api/v1/app-handoffs/start?tenant=${tenantId}&to=${encodeURIComponent(`http://${APPS}`)}&return=%2Fportal%2Facme%2F`,
      );
    const [notIn, notThere] = [await start(id), await start(newId())];
    expect([notIn.status, notThere.status]).toEqual([404, 404]);
    expect(notIn.body).toContain("<h1>Not staff here</h1>");
    expect(notIn.body).toContain("gina@globex.example");
    expect(notIn.body).toContain(`href="http://${APPS}/portal/acme/"`);
    expect(notThere.body).toBe(notIn.body);
    expect((await gina.get("/_platform/portal-theme.css")).body).toContain("--vx-action");
    expect((await start(other.id)).status).toBe(302);

    // Past the limit too.
    const flood = () =>
      s.app.inject({
        url: `/api/v1/app-handoffs/start?tenant=${id}&to=${encodeURIComponent(`http://${APPS}`)}`,
        headers: { host: MAIN },
        remoteAddress: "203.0.113.70",
      });
    let last = await flood();
    for (let tries = 0; last.statusCode !== 429 && tries < 70; tries += 1) last = await flood();
    expect(last.statusCode).toBe(429);
    expect(last.body).toContain("<h1>Too many tries</h1>");
  });

  test("apps are served there and not at the instance's own address", async () => {
    const main = browser(s, MAIN);
    await main.signInMember("alice@acme.example", PASSWORD);
    const sent = await main.get("/apps/acme/main/status/?x=1");
    expect(sent.status).toBe(307);
    expect(sent.location).toBe("http://apps.localhost:8080/apps/acme/main/status/?x=1");

    const there = browser(s, APPS);
    expect((await there.get("/apps/acme/main/status/")).body).toContain("Order status");
    // No console, and no member sign-in.
    expect((await there.get("/")).status).toBe(404);
    expect((await there.get("/tenants")).status).toBe(404);
    expect(await there.signInMember("alice@acme.example", PASSWORD)).toBe(404);
    // The console's cookie, were it ever sent there, is not looked at.
    for (const [name, value] of main.jar) there.jar.set(name, value);
    expect((await there.get(`/api/v1/tenants/${id}/session`)).body.principal.type).toBe(
      "anonymous",
    );
    expect((await there.get("/apps/acme/main/portal/")).status).toBe(303);
  });

  test("staff are carried over to it the same way", async () => {
    const main = browser(s, MAIN);
    await main.signInMember("alice@acme.example", PASSWORD);
    const there = browser(s, APPS);
    const start = await there.get(
      `/portal/acme/staff?return=${encodeURIComponent("/apps/acme/main/portal/")}`,
    );
    const handoff = new URL(start.location as string);
    const carried = await main.get(`${handoff.pathname}${handoff.search}`);
    expect(carried.status, JSON.stringify(carried.body)).toBe(302);
    const exchange = new URL(carried.location as string);
    expect(exchange.host).toBe(APPS);
    const arrived = await there.get(`${exchange.pathname}${exchange.search}`);
    expect(arrived.location).toBe("/apps/acme/main/portal/");
    expect((await there.get("/apps/acme/main/portal/")).status).toBe(200);
    expect((await there.get(`/api/v1/tenants/${id}/members`)).status).toBe(403);
  });
});

describe("a docs app's own files, on an instance with an apps address", () => {
  let s: TestApp;
  const APPS = "apps.localhost:8080";
  const GUIDE = "guide.acme.test";
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const SVG = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
  );
  /** Each docs app's files: the type the bundle says each is, the type its name says, and its content. */
  const own = (app: string) => [
    { app, path: "img/till.png", type: "text/html", named: "image/png", content: PNG },
    { app, path: "img/plan.svg", type: "text/html", named: "image/svg+xml", content: SVG },
  ];
  const assets = [...own("help"), ...own("guide")];

  const doc = (path: string) =>
    manifest("doc", path, { source: "---\ntitle: Home\n---\n\n![The till](img/till.png)\n" });
  const open = (app: string) =>
    manifest("binding", `bindings/${app}`, {
      role: "portal_user",
      principal: { type: "anonymous" },
      resource: app,
    });
  /** Two docs apps, `help` and `guide`, with the files given. */
  const docsBundle = (files: { app: string; path: string; type: string; content: Buffer }[]) => {
    const unsigned = {
      formatVersion: 4 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        doc("handbook/index"),
        doc("manual/index"),
        manifest("app", "help", { title: "Help", docs: "handbook" }),
        manifest("app", "guide", { title: "Guide", docs: "manual" }),
        open("help"),
        open("guide"),
      ],
      code: "export {};",
      assets: files.map((file) => ({
        app: file.app,
        path: file.path,
        sha256: sha(file.content),
        size: file.content.length,
        contentType: file.type,
      })),
    };
    return { ...unsigned, digest: bundleDigest(unsigned) };
  };
  /** Where the bundles are uploaded, and by whom. */
  let at: { client: Client; base: string };

  /** The sandbox the response is served in, or undefined when it has none. */
  const sandboxOf = (headers: Record<string, unknown>) =>
    String(headers["content-security-policy"] ?? "")
      .split(";")
      .map((directive) => directive.trim())
      .find((directive) => directive.split(/\s+/)[0] === "sandbox");

  beforeAll(async () => {
    s = await startTestApp({ config: { appsUrl: "http://apps.localhost:8080" } });
    const acme = await seed(s, "acme", "alice@acme.example");
    const workspace = (
      await acme.client.post(`/tenants/${acme.id}/workspaces`, {
        slug: "main",
        name: "Main",
        type: "production",
      })
    ).body.id as string;
    for (const file of [PNG, SVG]) {
      const put = await acme.client.put(
        `${ws(workspace, acme.id)}/bundle-assets/${sha(file)}`,
        file,
      );
      expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
    }
    at = { client: acme.client, base: ws(workspace, acme.id) };
    const uploaded = await acme.client.post(
      `${ws(workspace, acme.id)}/bundles`,
      docsBundle(assets),
    );
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const deployed = await acme.client.post(`${ws(workspace, acme.id)}/deployments`, {
      bundleId: uploaded.body.id,
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    await s.db
      .insertInto("app_domain")
      .values({
        id: randomUUID(),
        tenant_id: acme.id,
        workspace_id: workspace,
        app_path: "guide",
        hostname: GUIDE,
        enabled: true,
        verified_at: new Date(),
        created_by_type: "system",
        created_by_id: null,
      })
      .execute();
  });
  afterAll(async () => {
    await s?.stop();
  });

  /** Every file of both apps, each at the address its app is served at. */
  const served = async () => {
    const answers = [];
    for (const file of own("help")) {
      answers.push({
        file,
        ...(await browser(s, APPS).get(`/apps/acme/main/help/${file.path}`)),
      });
    }
    for (const file of own("guide")) {
      answers.push({ file, ...(await browser(s, GUIDE).get(`/${file.path}`)) });
    }
    return answers;
  };

  test("a docs app's own files are sandboxed at every address", async () => {
    for (const { file, status, headers } of await served()) {
      expect(status, `${file.app}/${file.path}`).toBe(200);
      // A sandbox that lets nothing run and gives the file no origin.
      expect(sandboxOf(headers), `${file.app}/${file.path}`).toBe("sandbox");
    }
    // The pages that show them are still the generated docs pages, which show the picture.
    const home = await browser(s, APPS).get("/apps/acme/main/help/");
    expect(home.status).toBe(200);
    expect(home.body).toContain('src="/apps/acme/main/help/img/till.png"');
    expect((await browser(s, GUIDE).get("/")).body).toContain('src="/img/till.png"');
  });

  test("a docs app's file is served with the type its name says", async () => {
    for (const { file, headers, bytes } of await served()) {
      expect(headers["content-type"], `${file.app}/${file.path}`).toBe(file.named);
      expect(headers["x-content-type-options"]).toBe("nosniff");
      // The file as it was deployed, with nothing added to it.
      expect(bytes.equals(file.content), `${file.app}/${file.path}`).toBe(true);
    }
  });

  test("a docs app carries only pictures: a bundle that gives one another file is refused", async () => {
    const page = Buffer.from("<!doctype html><title>A page</title>");
    // The file is there: only what it is stands in the way.
    expect(
      (await at.client.put(`${at.base}/bundle-assets/${sha(page)}`, page)).status,
    ).toBeLessThan(300);
    const uploaded = await at.client.post(
      `${at.base}/bundles`,
      docsBundle([
        ...assets,
        { app: "help", path: "notes.html", type: "image/png", content: page },
        { app: "guide", path: "index.html", type: "text/html", content: page },
      ]),
    );
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(400);
    const said = (uploaded.body.errors as { path: string; message: string }[]).map(
      (one) => `${one.path}: ${one.message}`,
    );
    expect(said).toContainEqual(
      expect.stringMatching(/^help \(app\): notes\.html is not a picture\./),
    );
    expect(said).toContainEqual(
      expect.stringMatching(/^guide \(app\): index\.html is not a picture\./),
    );
  });
});

describe("moving a tenant", () => {
  test("end users, app files and branding arrive, and people sign in with the password they had", async () => {
    const b = await startTestApp();
    try {
      const exported = await alice.post(`/tenants/${tenant}/exports`, { passphrase: PASSPHRASE });
      expect(exported.status).toBe(200);
      const imported = await b.admin.upload(
        "/instance/tenant-imports",
        exported.bytes,
        "application/x-tar",
        {
          "x-export-passphrase": PASSPHRASE,
        },
      );
      expect(imported.status, JSON.stringify(imported.body)).toBe(201);

      const visitor = browser(b, MAIN);
      const signedIn = await visitor.form("/portal/acme/sign-in", {
        email: "ed@customer.example",
        password: PASSWORD,
      });
      expect(signedIn.status, signedIn.body).toBe(303);
      const page = await visitor.get("/apps/acme/main/portal/");
      expect(page.status).toBe(200);
      expect(
        (await visitor.file("/apps/acme/main/portal/assets/app-3f9a1c7e.js")).bytes.equals(
          files.script?.content as Buffer,
        ),
      ).toBe(true);
      expect(
        (
          await visitor.get(`/api/v1/tenants/${tenant}/workspaces/${prod}/rows/orders`)
        ).body.items.map((row: Any) => row.number),
      ).toEqual(["A-1"]);
      expect((await visitor.get(`/api/v1/tenants/${tenant}/theme.css`)).body).toContain(
        "--vx-action: #123456;",
      );
      expect((await visitor.get(`/api/v1/tenants/${tenant}/portal/logo`)).status).toBe(200);
      // Sign-ins and hostnames belong to the instance the tenant left.
      expect(
        await b.db.selectFrom("app_session").select("id").where("host", "!=", MAIN).execute(),
      ).toEqual([]);
      expect(await b.db.selectFrom("app_domain").select("id").execute()).toEqual([]);
      // Each file keeps its object's name, and goes with the tenant.
      const stored = b.kernel.storage as MemoryObjectStore;
      const objects = () =>
        [...stored.objects.keys()].filter((key) => key.startsWith("assets/")).sort();
      const rows = await b.db
        .selectFrom("bundle_asset")
        .select(["sha256", "storage_key"])
        .execute();
      expect(objects()).toEqual(rows.map((row) => row.storage_key).sort());
      expect(objects()).toContainEqual(
        expect.stringMatching(
          new RegExp(`^assets/${tenant}/${sha(files.script?.content as Buffer)}/[0-9a-f-]{36}$`),
        ),
      );
      const gone = await b.admin.post(`/tenants/${tenant}/deletion`, { confirm: "acme" });
      expect(gone.status, JSON.stringify(gone.body)).toBe(204);
      expect(objects()).toEqual([]);
    } finally {
      await b.stop();
    }
  });
});

describe("files no app names any more (APP-17)", () => {
  test("are swept after a deploy once they are a week old, and no sooner, and what is named stays", async () => {
    const sweep = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "sweep",
        name: "Sweep",
        type: "production",
      })
    ).body.id as string;
    const place = ws(sweep);
    const page = (text: string) => Buffer.from(`<html><head></head><body>${text}</body></html>`);
    const deployWith = async (content: Buffer) => {
      const asset = { app: "site", path: "index.html", sha256: sha(content) };
      expect(
        (await alice.put(`${place}/bundle-assets/${asset.sha256}`, content)).status,
      ).toBeLessThan(300);
      const unsigned = {
        formatVersion: 2 as const,
        sdkVersion: "0.5.0",
        core: { min: "0.0.0", below: "99.0.0" },
        manifests: [manifest("app", "site", { title: "Site", entry: "index.html" })],
        code: "export {};",
        assets: [{ ...asset, size: content.length, contentType: "text/html" }],
      };
      const bundled = await alice.post(`${place}/bundles`, {
        ...unsigned,
        digest: bundleDigest(unsigned),
      });
      expect(bundled.status, JSON.stringify(bundled.body)).toBe(201);
      const deployed = await alice.post(`${place}/deployments`, { bundleId: bundled.body.id });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
      return { sha: asset.sha256, bundleId: bundled.body.id as string };
    };
    const held = async (sha256: string) =>
      (await alice.get(`${place}/bundle-assets/${sha256}`)).status === 200;

    const first = await deployWith(page("first"));
    const second = await deployWith(page("second"));
    await sweepDueAppFiles(t.kernel);
    // Young: the first is no longer named by the active bundle, but may be deployed again.
    expect(await held(first.sha)).toBe(true);
    // A week on, it is only the active bundle that names a file.
    const old = new Date(Date.now() - 8 * 86_400_000);
    await t.db
      .updateTable("bundle")
      .set({ created_at: old })
      .where("workspace_id", "=", sweep)
      .execute();
    await t.db
      .updateTable("bundle_asset")
      .set({ created_at: old })
      .where("tenant_id", "=", tenant)
      .execute();
    const third = await deployWith(page("third"));
    await sweepDueAppFiles(t.kernel);
    expect(await held(first.sha)).toBe(false);
    expect(await held(second.sha)).toBe(false);
    expect(await held(third.sha)).toBe(true);
    // The files of other workspaces, which are also old, are named by theirs and stay.
    expect(await held(sha(files.script?.content as Buffer))).toBe(true);
  });
});

describe("an app's file and the object store (#1261)", () => {
  const upload = (content: Buffer) => alice.put(`${ws()}/bundle-assets/${sha(content)}`, content);
  const rowOf = (content: Buffer) =>
    t.db
      .selectFrom("bundle_asset")
      .select("storage_key")
      .where("tenant_id", "=", tenant)
      .where("sha256", "=", sha(content))
      .executeTakeFirst();
  /** The objects of one file, whatever row names them. */
  const objectsOf = (content: Buffer) =>
    [...(t.kernel.storage as MemoryObjectStore).objects.keys()].filter((key) =>
      key.includes(sha(content)),
    );
  /** Holds each call until `go`. */
  const held = (method: "put" | "remove") => {
    let go = () => {};
    const gate = new Promise<void>((resolve) => {
      go = resolve;
    });
    const real = t.kernel.storage[method].bind(t.kernel.storage) as (
      ...args: unknown[]
    ) => Promise<void>;
    const spy = vi
      .spyOn(t.kernel.storage, method)
      .mockImplementation(async (...args: unknown[]) => {
        await gate;
        return real(...args);
      });
    return {
      reached: () => vi.waitFor(() => expect(spy).toHaveBeenCalled()),
      go: () => {
        spy.mockRestore();
        go();
      },
    };
  };

  test("uploads to a slow store hold no database connection while they wait", async () => {
    const slow = held("put");
    // More than the test instance's pool holds (`startTestApp`).
    const uploads = Array.from({ length: 8 }, (_, n) => upload(Buffer.from(`slow ${n}`)));
    try {
      await slow.reached();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const first = await Promise.race([
        alice.get(`${ws()}/bundle-assets/${sha(Buffer.from("other"))}`).then((one) => one.status),
        new Promise((resolve) => setTimeout(resolve, 3000, "waited for the store")),
      ]);
      expect(first).toBe(404);
    } finally {
      slow.go();
    }
    expect((await Promise.all(uploads)).map((one) => one.status)).toEqual(Array(8).fill(201));
  });

  test("a file uploaded again while the sweep removes the old one is kept", async () => {
    const content = Buffer.from("swept and uploaded again");
    expect((await upload(content)).status).toBe(201);
    await t.db
      .updateTable("bundle_asset")
      .set({ created_at: new Date(Date.now() - 9 * 86_400_000) })
      .where("tenant_id", "=", tenant)
      .where("sha256", "=", sha(content))
      .execute();
    // The sweep has deleted the row, and has not removed the object yet.
    const slow = held("remove");
    const swept = sweepAppFiles(t.kernel, tenant);
    await slow.reached();
    expect(await rowOf(content)).toBeUndefined();
    expect((await upload(content)).status).toBe(201);
    slow.go();
    await swept;
    expect((await readAsset(t.kernel, tenant, sha(content))).equals(content)).toBe(true);
    expect(objectsOf(content)).toEqual([(await rowOf(content))?.storage_key]);
  });

  test("a file swept after an upload found it is stored again", async () => {
    const content = Buffer.from("found and then swept");
    expect((await upload(content)).status).toBe(201);
    let saves = 0;
    const isNew = await storeAsset(t.kernel, tenant, sha(content), content, async (keep) => {
      saves += 1;
      if (saves === 1) {
        await t.db.deleteFrom("bundle_asset").where("sha256", "=", sha(content)).execute();
      }
      return t.db.transaction().execute(keep);
    });
    expect([isNew, saves]).toEqual([true, 2]);
    expect((await readAsset(t.kernel, tenant, sha(content))).equals(content)).toBe(true);
  });

  test("a file is read from the folder of its own tenant and checksum, or from where 0.14.0 stored it", async () => {
    const content = Buffer.from("stored before");
    const name = async (key: string) => {
      await t.db.deleteFrom("bundle_asset").where("sha256", "=", sha(content)).execute();
      await t.kernel.storage.put(key, content, "application/octet-stream");
      await t.db
        .insertInto("bundle_asset")
        .values({
          tenant_id: tenant,
          sha256: sha(content),
          size_bytes: content.length,
          storage_key: key,
        })
        .execute();
      return readAsset(t.kernel, tenant, sha(content));
    };
    const folder = `assets/${tenant}/${sha(content)}`;
    for (const key of [
      `files/${tenant}/${randomUUID()}`,
      `assets/${tenant}/${sha(Buffer.from("another"))}`,
      `assets/${randomUUID()}/${sha(content)}`,
      `${folder}/${randomUUID()}/more`,
      `${folder}${randomUUID()}`,
    ])
      await expect(name(key), key).rejects.toMatchObject({ statusCode: 404 });
    expect((await name(folder)).equals(content)).toBe(true);
    expect((await upload(content)).status).toBe(200);
  });

  test("a cloned workspace keeps the files it shares after the first workspace is deleted and swept", async () => {
    const make = await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "original",
      name: "Original",
      type: "dev",
    });
    expect(make.status, JSON.stringify(make.body)).toBe(201);
    const place = ws(make.body.id);
    const content = Buffer.from("<html><head></head><body>cloned</body></html>");
    expect((await alice.put(`${place}/bundle-assets/${sha(content)}`, content)).status).toBe(201);
    const unsigned = {
      formatVersion: 2 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [manifest("app", "site", { title: "Site", entry: "index.html" })],
      code: "export {};",
      assets: [
        {
          app: "site",
          path: "index.html",
          sha256: sha(content),
          size: content.length,
          contentType: "text/html",
        },
      ],
    };
    const bundled = await alice.post(`${place}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned),
    });
    expect(bundled.status, JSON.stringify(bundled.body)).toBe(201);
    const deployed = await alice.post(`${place}/deployments`, { bundleId: bundled.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const asked = await alice.post(`${place}/clones`, { slug: "copied", name: "Copied" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const clone = await vi.waitFor(
      async () => {
        const now = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
        expect(now.body.status, JSON.stringify(now.body)).toBe("succeeded");
        return now.body.workspaceId as string;
      },
      { timeout: 10_000, interval: 50 },
    );
    const deleted = await alice.delete(`${place}?confirm=original`);
    expect(deleted.status, JSON.stringify(deleted.body)).toBeLessThan(300);
    // A week on, only the clone's bundle names the file.
    const old = new Date(Date.now() - 9 * 86_400_000);
    await t.db
      .updateTable("bundle")
      .set({ created_at: old })
      .where("workspace_id", "=", clone)
      .execute();
    await t.db
      .updateTable("bundle_asset")
      .set({ created_at: old })
      .where("tenant_id", "=", tenant)
      .where("sha256", "=", sha(content))
      .execute();
    await sweepAppFiles(t.kernel, tenant);
    const staff = browser(t, MAIN);
    expect(await staff.signInMember("alice@acme.example", PASSWORD)).toBe(200);
    const page = await staff.get("/apps/acme/copied/site/");
    expect([clone === make.body.id, page.status]).toEqual([false, 200]);
    expect(objectsOf(content)).toEqual([(await rowOf(content))?.storage_key]);
  });

  test("the same file uploaded twice at the same moment is kept once", async () => {
    const content = Buffer.from("twice");
    const slow = held("put");
    const both = [upload(content), upload(content)];
    await slow.reached();
    await new Promise((resolve) => setTimeout(resolve, 200));
    slow.go();
    expect((await Promise.all(both)).map((one) => one.status).sort()).toEqual([200, 201]);
    expect(objectsOf(content)).toEqual([(await rowOf(content))?.storage_key]);
    expect((await readAsset(t.kernel, tenant, sha(content))).equals(content)).toBe(true);
  });

  test("a store that fails leaves no row, and a save that fails removes no object", async () => {
    const content = Buffer.from("not stored");
    const spy = vi.spyOn(t.kernel.storage, "put").mockRejectedValueOnce(new Error("store down"));
    expect((await upload(content)).status).toBeGreaterThanOrEqual(500);
    spy.mockRestore();
    expect(await rowOf(content)).toBeUndefined();
    await expect(
      storeAsset(t.kernel, tenant, sha(content), content, (keep) =>
        t.db.transaction().execute(async (trx) => {
          await keep(trx);
          throw new Error("not saved");
        }),
      ),
    ).rejects.toThrow("not saved");
    expect(await rowOf(content)).toBeUndefined();
    // Its answer was lost, but it was saved: the object stays.
    await expect(
      storeAsset(t.kernel, tenant, sha(content), content, async (keep) => {
        await t.db.transaction().execute(keep);
        throw new Error("the answer was lost");
      }),
    ).rejects.toThrow("the answer was lost");
    expect((await readAsset(t.kernel, tenant, sha(content))).equals(content)).toBe(true);
  });
});

describe("a bundle stored while the files are swept (APP-17)", () => {
  test("never names a file that is then deleted", async () => {
    const ws2 = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "race",
        name: "Race",
        type: "production",
      })
    ).body.id as string;
    const place = ws(ws2);
    const content = Buffer.from("<html><head></head><body>race</body></html>");
    const sum = sha(content);
    expect((await alice.put(`${place}/bundle-assets/${sum}`, content)).status).toBeLessThan(300);
    await t.db
      .updateTable("bundle_asset")
      .set({ created_at: new Date(Date.now() - 9 * 86_400_000) })
      .where("tenant_id", "=", tenant)
      .where("sha256", "=", sum)
      .execute();
    const unsigned = {
      formatVersion: 2 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [manifest("app", "site", { title: "Site", entry: "index.html" })],
      code: "export {};",
      assets: [
        {
          app: "site",
          path: "index.html",
          sha256: sum,
          size: content.length,
          contentType: "text/html",
        },
      ],
    };
    let store: Promise<{ status: number; body: Any }> | undefined;
    const swept = sweepAppFiles(t.kernel, tenant, async () => {
      // The sweep has listed and holds its lock: a bundle naming the old file is stored now.
      store = alice.post(`${place}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) });
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    await swept;
    const stored = await (store as Promise<{ status: number; body: Any }>);
    const held = (await alice.get(`${place}/bundle-assets/${sum}`)).status === 200;
    // Either the file is still there under the bundle, or the store saw it gone and said so.
    if (stored.status === 201) expect(held).toBe(true);
    else expect([stored.status, stored.body.code]).toEqual([409, "assets_missing"]);
  });
});

describe("guards", () => {
  test("the logo can be removed again", async () => {
    expect((await alice.delete(`/tenants/${tenant}/portal/logo`)).status).toBe(204);
    expect((await browser(t, MAIN).get(`/api/v1/tenants/${tenant}/portal/logo`)).status).toBe(404);
  });

  test("someone not signed in is limited in how fast they may ask", async () => {
    const visitor = browser(t, "localhost:8080");
    const statuses = new Set<number>();
    for (let n = 0; n < 125; n++) {
      statuses.add((await visitor.get(`/api/v1/tenants/${tenant}/session`)).status);
    }
    expect([...statuses].sort()).toEqual([200, 429]);
    // Someone signed in is not counted with them.
    const staff = await alice.get(`/tenants/${tenant}/session`);
    expect(staff.status).toBe(200);
  });

  test("every change left an audit entry, and every new route was exercised", () => {
    expect(
      t.unaudited.filter(
        // Signing out with no session of the tenant ends nothing, so it records nothing.
        (route) => !/\/rows?\//.test(route) && !route.endsWith("/end-user-auth/sign-out"),
      ),
      JSON.stringify(t.unaudited),
    ).toEqual([]);
    const apps = /\/(end-users|end-user-groups|end-user-auth|bundle-assets|portal|domains)(\/|$)/;
    // Signing in, signing up and using a link are public routes, which record what they do
    // themselves. The logo is sent as an image, which this client cannot do: its entry is read here.
    const own = /end-user-auth\/(sign-in|sign-up|password-links|passwords|proofs)$|portal\/logo$/;
    expect(
      t.unexercised(
        (route) =>
          apps.test(route) &&
          // A provider's email domains are exercised in sso.test.ts.
          !route.includes("/identity-providers/") &&
          // A tenant's icons are exercised in branding.test.ts.
          !route.includes("/portal/icons") &&
          !(own.test(route) && !route.startsWith("DELETE")),
      ),
    ).toEqual([]);
  });

  test("what the public routes did is in the audit log", async () => {
    const actions = (
      await t.db
        .selectFrom("audit_entry")
        .select("action")
        .distinct()
        .where("tenant_id", "=", tenant)
        .execute()
    ).map((row) => row.action);
    for (const action of [
      "end_user.signed_in",
      "end_user.signed_up",
      "end_user.invitation_accepted",
      "end_user.reset_requested",
      "end_user.password_reset",
      "portal.logo_set",
      "app_session.handed_off",
      "app_session.started",
    ]) {
      expect(actions, action).toContain(action);
    }
  });
});
