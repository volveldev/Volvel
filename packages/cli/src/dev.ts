import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { codeAppPolicy } from "@volvel/manifest";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import { loadVite, viteSettings } from "./apps.js";
import { appSources } from "./build.js";
import { ownHost, ownOrigin, says } from "./dev-guard.js";
import { siteApps, startSiteServer } from "./dev-site.js";
import { BuildError } from "./errors.js";

export interface DevOptions {
  /** The tenant repository. */
  directory: string;
  /** Where the code is, when a flag says so; else `volvel.yaml`, else `src/index.ts`. */
  entry?: string;
  resources?: string;
  /** The app's path, whatever its kind. May be left out when the repository has one app. */
  app: string | undefined;
  port: number;
  /**
   * Serve the page under the policy the platform serves an app with, so that what it would
   * refuse once deployed is refused here. On unless said otherwise.
   */
  strict?: boolean;
  instance: { url: string; token: string };
  tenant: { id: string; slug: string; name: string };
  workspace: { id: string; slug: string };
  principal: { type: string; id?: string | null; name: string | null; email: string | null };
  /** Where the files that draw an interface are; `SCREENS_DIR`, else beside this build. For tests. */
  screens?: string;
}

interface ProxyRequest {
  setHeader(name: string, value: string): void;
}

/** A font, by its name and by the type it is answered with. */
const FONT_FILE = /\.(?:woff2?|ttf|otf)$/i;
const FONT_TYPE = /^\s*font\//i;

/** Whether a `Referer` header is an address of this server, at this port. */
function fromOwnPage(referer: string | undefined, port: number): boolean {
  if (referer === undefined) return false;
  try {
    return ownOrigin(new URL(referer).origin, port);
  } catch {
    return false;
  }
}

/** The types a sandboxed page of this server loads in CORS mode: scripts, styles, fonts, WebAssembly. */
const MODULE_TYPE =
  /^\s*(?:(?:text|application)\/(?:javascript|ecmascript)|text\/css|font\/|application\/wasm)/i;
/**
 * The instance knows whether the tenant has a logo; an app asks so as to show none that is
 * not there. Left unsaid when the instance cannot be reached, as an older platform leaves it.
 */
async function tenantHasLogo(instance: string, tenantId: string): Promise<boolean | undefined> {
  return fetch(`${instance}/api/v1/tenants/${tenantId}/portal/logo`, { method: "HEAD" })
    .then((response) =>
      response.status === 200 ? true : response.status === 404 ? false : undefined,
    )
    .catch(() => undefined);
}

/**
 * Where the development server's reload socket may be connected to. A policy has no way to
 * write an IPv6 address as a host, so a page opened at `[::1]` is served by `'self'`, which the
 * browser matches to the socket of the same host and port.
 */
const DEV_SOCKETS = ["ws://localhost:*", "ws://127.0.0.1:*"];

/**
 * Gives the nonce to the scripts the development tooling put in the page and to no other: an
 * inline script the app's own `index.html` carries is refused, as the instance refuses it.
 * `own` is what the app's file said before the tooling worked on it.
 */
export function nonceToolingScripts(html: string, own: string, nonce: string): string {
  const inline = /<script\b(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;
  const mine = new Set([...own.matchAll(inline)].map((one) => one[2]));
  return html.replace(inline, (whole, attributes: string, body: string) =>
    mine.has(body) || /\bnonce=|type=["']application\/json["']/.test(attributes)
      ? whole
      : whole.replace(/^<script\b/i, `<script nonce="${nonce}"`),
  );
}

/**
 * A sandboxed page's `<script type="module" src>` is asked for with no `Referer`, so the server
 * could not tell it from another site's (Chromium sends none for a script the HTML names). An
 * import from an inline module of the page says the page's address. So each module script that
 * names a file becomes an inline module, with the run's nonce, that imports the same file: the
 * same address, in the same order.
 */
export function importModuleScripts(html: string, nonce: string): string {
  const named =
    /<script\b(?=[^>]*\stype=["']module["'])(?=[^>]*\ssrc=["']([^"']+)["'])[^>]*>\s*<\/script>/gi;
  return html.replace(named, (_whole, src: string) => {
    const address = src
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    return `<script nonce="${nonce}" type="module">import ${forHtml(address)};</script>`;
  });
}

const forHtml = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * Serves one app from its source with Vite, reloading as it changes. The page
 * gets the same context the platform gives it when deployed. Its API calls go
 * to the chosen instance with the developer's own key, so the app shows that
 * workspace's data as the developer may see it.
 */
export async function startDevServer(options: DevOptions) {
  const directory = resolve(options.directory);
  const apps = await appSources({
    directory,
    ...(options.entry ? { entry: options.entry } : {}),
    ...(options.resources ? { resources: options.resources } : {}),
  });
  const sites = await siteApps({
    directory,
    ...(options.entry ? { entry: options.entry } : {}),
    ...(options.resources ? { resources: options.resources } : {}),
  });
  const all = [
    ...apps.map((candidate) => ({ path: candidate.path, kind: "files" as const })),
    ...sites.map((candidate) => ({ path: candidate.path, kind: candidate.kind })),
  ].sort((one, other) => (one.path < other.path ? -1 : 1));
  if (all.length === 0) throw new BuildError(["This repository defines no app."]);
  const names = all.map((candidate) => `${candidate.path} (${candidate.kind})`).join(", ");
  const chosen = options.app ? all.find((candidate) => candidate.path === options.app) : all[0];
  if (options.app && !chosen) {
    throw new BuildError([
      `This repository has no app at "${options.app}". Its apps: ${names}.`,
      "volvel dev draws an app made of files, an interface and a docs site.",
    ]);
  }
  if (!chosen || (!options.app && all.length > 1)) {
    throw new BuildError([`Say which app: ${names}.`]);
  }
  const instance = trimTrailingSlashes(options.instance.url);
  const logo = await tenantHasLogo(instance, options.tenant.id);
  const site = sites.find((candidate) => candidate.path === chosen.path);
  if (site) {
    return startSiteServer({
      directory,
      ...(options.entry ? { entry: options.entry } : {}),
      ...(options.resources ? { resources: options.resources } : {}),
      app: site,
      port: options.port,
      ...(options.strict === undefined ? {} : { strict: options.strict }),
      ...(options.screens ? { screens: options.screens } : {}),
      instance: options.instance,
      tenant: options.tenant,
      workspace: options.workspace,
      principal: options.principal,
      logo,
    });
  }
  const app = apps.find((candidate) => candidate.path === chosen.path) as (typeof apps)[number];
  const { vite, plugins } = await loadVite(directory);
  const pageToken = randomBytes(32).toString("base64url");
  // Known once the server listens.
  let ownPort = -1;
  const guard = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const refuse = (why: string) => {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end(why);
    };
    if (!ownHost(request.headers.host, ownPort)) {
      return refuse(`volvel dev answers only at http://localhost:${ownPort}/.`);
    }
    const url = request.url ?? "/";
    const origin = request.headers.origin;
    if (url.startsWith("/portal")) {
      // The sign-in pages are reached by going to them, and their forms are sent from them.
      if (origin !== undefined && !ownOrigin(origin, ownPort)) {
        return refuse("volvel dev answers only the pages it serves.");
      }
      return next();
    }
    if (url.startsWith("/api")) {
      // A page of this server is sandboxed, so it says no origin of its own (`null`); with
      // --no-strict it is this server's. What it acts with is the token this run gave it: a call
      // that says it is sent on as the developer, and any other as no one. Whether the page may
      // read the answer is the instance's to say, as when deployed.
      if (origin !== undefined && origin !== "null" && !ownOrigin(origin, ownPort)) {
        return refuse("volvel dev answers only the pages it serves.");
      }
      const mine = says(request.headers.authorization, `Bearer ${pageToken}`);
      // The page renews its token as when deployed; here the run's token lasts the run.
      if (mine && url.split("?")[0] === "/api/v1/app-token") {
        response.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          ...(origin === "null" ? { "access-control-allow-origin": "*" } : {}),
        });
        response.end(JSON.stringify(context.token));
        return;
      }
      if (mine) {
        request.headers.authorization = `Bearer ${options.instance.token}`;
      } else {
        delete request.headers.authorization;
      }
      // The page acts with its token alone, as when deployed: no cookie of this address goes on.
      delete request.headers.cookie;
      return next();
    }
    // A sandboxed page asks for its modules, styles and fonts as a page with no origin does, and
    // may read only those: an answer of any other type, the page that holds the run's token above
    // all, gets no header that lets another page read it. The type is looked at as the answer is
    // sent, whether it was set before or with the status.
    if (origin === "null") {
      // Every sandboxed document on the web says `null`. This server's page is told apart by
      // where it says the request comes from: an address of this server. Another site's
      // sandboxed page says its own address, or none, and is not answered.
      // A font is the one exception: a browser asks for a font of the page's own styles (Vite
      // puts them in the page) with no address, and a font holds no source and no token. Only a
      // font's answer is then readable.
      const mine = fromOwnPage(request.headers.referer, ownPort);
      if (!mine && !FONT_FILE.test(url.split("?")[0] ?? "")) {
        return refuse("volvel dev answers only the pages it serves.");
      }
      const readable = mine ? MODULE_TYPE : FONT_TYPE;
      const writeHead = response.writeHead.bind(response) as (...args: unknown[]) => ServerResponse;
      response.writeHead = ((...args: unknown[]) => {
        const given = args.find(
          (one, at) => at > 0 && typeof one === "object" && one !== null && !Array.isArray(one),
        ) as Record<string, unknown> | undefined;
        const named = given
          ? Object.entries(given).find(([name]) => name.toLowerCase() === "content-type")?.[1]
          : undefined;
        const type = String(named ?? response.getHeader("content-type") ?? "");
        if (readable.test(type)) response.setHeader("access-control-allow-origin", "*");
        else response.removeHeader("access-control-allow-origin");
        return writeHead(...args);
      }) as typeof response.writeHead;
    }
    next();
  };
  const context = {
    api: "/api/v1",
    tenant: { ...options.tenant, ...(logo === undefined ? {} : { logo }) },
    workspace: options.workspace,
    app: { path: app.path, title: app.title },
    base: "/",
    // The sign-in pages are the instance's, reached through this server, so that a person
    // who signs in comes back here and not to the instance.
    portal: `/portal/${options.tenant.slug}`,
    principal: { id: null, ...options.principal },
    // Sandboxed as when deployed (decision 0008): the page sends no cookie, and calls the API with
    // the token it is given. Here the token is made for this run and known only to the pages this
    // server serves; this server puts the developer's key in its place on the way to the instance.
    token: { token: pageToken, expiresAt: "9999-12-31T23:59:59.000Z" },
  };
  const theme = `/api/v1/tenants/${options.tenant.id}/workspaces/${options.workspace.id}/theme.css`;
  // The development server's own inline scripts carry a nonce made for this run, and its
  // reload socket is the one thing besides the page's own origin that may be connected to.
  const nonce = randomBytes(16).toString("base64");
  const policy =
    options.strict === false ? undefined : codeAppPolicy({ nonce, connect: DEV_SOCKETS });
  const own = new Map<string, string>();
  const settings = viteSettings(resolve(directory, app.source), plugins);
  const server = await vite.createServer({
    ...settings,
    base: "/",
    logLevel: "warn",
    clearScreen: false,
    plugins: [
      ...("plugins" in settings ? (settings.plugins as unknown[]) : []),
      ...(policy
        ? [
            {
              name: "volvel-app-policy",
              // Before the tooling: what the app's own file says.
              transformIndexHtml: {
                order: "pre" as const,
                handler: (html: string, context: { path: string }) => {
                  own.set(context.path, html);
                },
              },
            },
            {
              name: "volvel-app-nonce",
              transformIndexHtml: {
                order: "post" as const,
                handler: (html: string, context: { path: string }) =>
                  importModuleScripts(
                    nonceToolingScripts(html, own.get(context.path) ?? "", nonce),
                    nonce,
                  ),
              },
            },
          ]
        : []),
      {
        name: "volvel-dev-guard",
        configureServer: (server: { middlewares: { use: (handler: typeof guard) => void } }) => {
          server.middlewares.use(guard);
        },
      },
      {
        name: "volvel-app-context",
        transformIndexHtml: () => [
          {
            tag: "script",
            attrs: { type: "application/json", id: "vx-context" },
            children: forHtml(context),
            injectTo: "head-prepend",
          },
          { tag: "link", attrs: { rel: "stylesheet", href: theme }, injectTo: "head" },
        ],
      },
    ],
    server: {
      port: options.port,
      strictPort: false,
      // This computer only, whatever the app's own Vite config says.
      host: "localhost",
      ...(policy ? { headers: { "content-security-policy": policy } } : {}),
      // `guard` says who may read what: the platform's calls are not answered to any page.
      cors: false,
      proxy: {
        "/portal": {
          target: instance,
          changeOrigin: true,
          // A form sent from this server is checked against the instance's own address.
          configure: (proxy: {
            on: (event: string, handler: (req: ProxyRequest) => void) => void;
          }) => proxy.on("proxyReq", (req) => req.setHeader("origin", instance)),
        },
        // The developer's key is put in by `guard`, for this server's pages only.
        "/api": { target: instance, changeOrigin: true },
      },
    },
  });
  await server.listen();
  const address = server.httpServer?.address();
  ownPort = typeof address === "object" && address ? address.port : options.port;
  return {
    app,
    url: `http://localhost:${ownPort}/`,
    close: () => server.close() as Promise<void>,
  };
}
