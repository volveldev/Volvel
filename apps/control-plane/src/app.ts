import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { Database, isId, newId } from "@volvel/db";
import Fastify, { type RouteOptions } from "fastify";
import { Type } from "typebox";
import {
  API_DESCRIPTION,
  API_TAGS,
  errorCodeList,
  finish,
  SECURITY_SCHEMES,
} from "./api-description.js";
import type { Config, LogLevel } from "./config.js";
import { installFrontDoor } from "./kernel/apps/front.js";
import { fromSandbox, preflightFor, SANDBOX_CORS_HEADERS } from "./kernel/apps/sandbox-cors.js";
import { SYSTEM } from "./kernel/audit.js";
import { authOptions, signInFeatures } from "./kernel/auth.js";
import {
  consolePage,
  installSecurityHeaders,
  policyReportRoutes,
} from "./kernel/console-policy.js";
import { closeAllSources } from "./kernel/data/sources.js";
import { helpFile } from "./kernel/docs/help-files.js";
import { consoleDirectory } from "./kernel/docs/product.js";
import { noteEmptyValues, refuseEmptiedValues } from "./kernel/emptied-values.js";
import { pushTenantAccess } from "./kernel/git.js";
import { type Access, access, installAccessControl } from "./kernel/http.js";
import { defaultIcon, icoOf, webManifest } from "./kernel/icons.js";
import { createKernel, type Kernel } from "./kernel/kernel.js";
import { observe } from "./kernel/metrics.js";
import { postgresRateLimitStore } from "./kernel/ratelimit.js";
import { refuseOddParameters } from "./kernel/request-text.js";
import {
  newSpanId,
  newTraceId,
  parseTraceparent,
  type TraceContext,
  withTrace,
} from "./kernel/telemetry.js";
import { takeReleased } from "./kernel/tenant/releases.js";
import { trimmedKeyword } from "./kernel/trimmed.js";
import { errorHandler, notFoundHandler, Problem, publicPath } from "./problem.js";
import { accessRoutes } from "./routes/access.js";
import { accessReleaseRoutes } from "./routes/access-releases.js";
import { alertRoutes } from "./routes/alerts.js";
import { approvalLinkRoutes } from "./routes/approval-links.js";
import { appRoutes } from "./routes/apps.js";
import { assistantRoutes } from "./routes/assistant.js";
import { assistantConversationRoutes } from "./routes/assistant-conversations.js";
import { assistantReplyRoutes } from "./routes/assistant-replies.js";
import { authRoutes } from "./routes/auth.js";
import { authoringRoutes } from "./routes/authoring.js";
import { batchRoutes } from "./routes/batch.js";
import { brandingRoutes } from "./routes/branding.js";
import { compareRoutes } from "./routes/compare.js";
import { dashboardRoutes } from "./routes/dashboards.js";
import { dataRoutes } from "./routes/data.js";
import { docRoutes } from "./routes/docs.js";
import { driftRoutes } from "./routes/drift.js";
import { endUserRoutes } from "./routes/endusers.js";
import { environmentRoutes } from "./routes/environments.js";
import { executionRoutes } from "./routes/execution.js";
import { figuresRoutes } from "./routes/figures.js";
import { flowSampleRoutes } from "./routes/flow-samples.js";
import { flowRoutes } from "./routes/flows.js";
import { folderRoutes } from "./routes/folders.js";
import { gitRoutes } from "./routes/git.js";
import { healthRoutes } from "./routes/health.js";
import { iconRoutes, instanceIcon } from "./routes/icons.js";
import { identityRoutes } from "./routes/identity.js";
import { instanceRoutes } from "./routes/instance.js";
import { instanceAccountRoutes } from "./routes/instance-accounts.js";
import { instanceControlRoutes } from "./routes/instance-control.js";
import { instanceMcpRoutes } from "./routes/instance-mcp.js";
import { instanceSettingsRoutes } from "./routes/instance-settings.js";
import { interfaceRoutes } from "./routes/interfaces.js";
import { locationRoutes } from "./routes/locations.js";
import { masterKeyRoutes } from "./routes/master-key.js";
import { mcpRoutes } from "./routes/mcp.js";
import { memberResetRoutes } from "./routes/member-resets.js";
import { modelPreviewRoutes } from "./routes/model-previews.js";
import { modelRoutes } from "./routes/models.js";
import { operationsRoutes } from "./routes/operations.js";
import { pageActionRoutes } from "./routes/page-actions.js";
import { pageApprovalRoutes } from "./routes/page-approvals.js";
import { permissionRoutes } from "./routes/permissions.js";
import { pipelineRoutes } from "./routes/pipelines.js";
import { poolRoutes } from "./routes/pools.js";
import { portabilityRoutes } from "./routes/portability.js";
import { preferenceRoutes } from "./routes/preferences.js";
import { presenceRoutes } from "./routes/presence.js";
import { productDocsRoutes } from "./routes/product-docs.js";
import { promotionRequestRoutes } from "./routes/promotion-requests.js";
import { queryRoutes } from "./routes/queries.js";
import { scimRoutes } from "./routes/scim.js";
import { searchRoutes } from "./routes/search.js";
import { sourceReadRoutes } from "./routes/source-reads.js";
import { sourceSchemaRoutes } from "./routes/source-schemas.js";
import { sourceRoutes } from "./routes/sources.js";
import { ssoRoutes } from "./routes/sso.js";
import { streamRoutes } from "./routes/stream.js";
import { summaryRoutes } from "./routes/summary.js";
import { tenantRoutes } from "./routes/tenants.js";
import { termRoutes } from "./routes/terms.js";
import { widgetChoicesRoutes } from "./routes/widget-choices.js";
import { widgetDataRoutes } from "./routes/widget-data.js";
import { widgetRoutes } from "./routes/widgets.js";
import { workerRoutes } from "./routes/worker.js";
import { workerHostRoutes } from "./routes/worker-host.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import type { ObjectStore } from "./storage.js";
import { MemoryObjectStore } from "./storage.js";

export const API_PREFIX = "/api/v1";

const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

export interface AppOptions {
  database: Database;
  storage: ObjectStore;
  version: string;
  config: Config;
  /** Omit to disable logging. */
  logLevel?: LogLevel;
  /** Where the log's lines go instead of standard output. For tests that read them. */
  logStream?: { write(line: string): void };
  /** Receives every registered route. For tests. */
  onRoute?: (route: RouteOptions) => void;
  /** Builds the app only to describe it: see `describeApi`. */
  describing?: boolean;
}

/** What Fastify is given for `TRUSTED_PROXIES`: a count of hops from this server, or networks. */
export function trustProxy(trusted: number | string[]) {
  return typeof trusted === "number" ? (_address: string, hop: number) => hop < trusted : trusted;
}

/** The built console, when there is one to serve. */
export async function buildApp(options: AppOptions) {
  const app = Fastify({
    logger: options.logLevel
      ? {
          level: options.logLevel,
          ...(options.logStream ? { stream: options.logStream } : {}),
          // An address can hold a secret: the log says the route, not the token.
          serializers: {
            req: (request) => ({
              method: request.method,
              url: publicPath(request),
              host: request.host,
              remoteAddress: request.ip,
            }),
          },
        }
      : false,
    requestIdHeader: false,
    ajv: { customOptions: { keywords: [trimmedKeyword] } },
    // On shutdown, do not wait for idle connections or for workers that are long-polling.
    forceCloseConnections: true,
    // Behind a proxy, the caller's address is what the proxy added to the forwarding header.
    // What the caller wrote is not believed past the proxies the operator says (TRUSTED_PROXIES).
    trustProxy: trustProxy(options.config.trustedProxies),
    genReqId: (request) => {
      const incoming = request.headers["x-request-id"];
      return typeof incoming === "string" && REQUEST_ID.test(incoming) ? incoming : newId();
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  const kernel = createKernel(
    options.database,
    options.storage,
    options.version,
    options.config,
    app.log,
    options.describing,
  );
  app.decorate("kernel", kernel);
  // An access change is committed to the tenant's branch once it is in the
  // database. It has applied already: a push that fails is logged, and the next one carries it.
  app.addHook("onResponse", async (request) => {
    if (request.method === "GET") return;
    for (const release of await takeReleased(kernel.db)) {
      void pushTenantAccess(
        kernel,
        request.ctx?.actor ?? { principal: SYSTEM },
        release.tenantId,
        release,
      )
        .then((pushed) => {
          if (pushed.status === "failed") {
            kernel.log.warn(
              { tenantId: release.tenantId, problem: pushed.problem },
              "the tenant's access could not be committed to its branch",
            );
          }
        })
        .catch((error) =>
          kernel.log.error({ err: error }, "the tenant's access could not be committed"),
        );
    }
  });
  app.addHook("onClose", () => kernel.expressions.close());
  // What was counted since the last minute is written before the instance stops.
  app.addHook("onClose", () => kernel.figures.stop());
  app.addHook("onClose", () => closeAllSources());
  app.addHook("onClose", () => kernel.data.close());
  app.addHook("onClose", () => kernel.stream.close());
  // The assistant's turns end first, while the database is there to keep what they wrote (#725).
  app.addHook("preClose", () => kernel.assistantTurns.close());

  app.setErrorHandler(errorHandler);
  app.decorateRequest("trace", null as unknown as TraceContext);
  app.decorateRequest("traceParent", undefined);
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
    // A caller that is already part of a trace says so, and the request joins it.
    const incoming = parseTraceparent(request.headers.traceparent);
    request.traceParent = incoming?.spanId;
    request.trace = { traceId: incoming?.traceId ?? newTraceId(), spanId: newSpanId() };
    reply.header("x-trace-id", request.trace.traceId);
    // A page of an app written as code has no origin of its own, and calls the API with its
    // app token: it may read the answer, never with a cookie (decision 0008).
    if (fromSandbox(request.headers.origin)) {
      // Asked before a request the page may send only once allowed: at the API, and for an app's
      // files too, which a browser asks for first when something adds a header of its own.
      if (request.method === "OPTIONS" && request.headers["access-control-request-method"]) {
        return reply
          .code(204)
          .headers(preflightFor(request.headers["access-control-request-headers"]))
          .send();
      }
      if (request.url.startsWith(`${API_PREFIX}/`)) reply.headers(SANDBOX_CORS_HEADERS);
    }
  });
  // What the handler starts, a run or a flow run, is found to belong to the request's trace.
  app.addHook("preHandler", (request, _reply, done) => withTrace(request.trace, done));
  // A webhook takes its query as it was sent, and refuses what it cannot start with in its own words.
  app.addHook("preValidation", async (request) => {
    const { url, config } = request.routeOptions;
    if (url?.startsWith(`${API_PREFIX}/`) && !config.anyQuery) refuseOddParameters(request);
    noteEmptyValues(request);
  });
  app.addHook("preHandler", async (request) => refuseEmptiedValues(request));
  app.addHook("onResponse", async (request, reply) => {
    const route = request.routeOptions.url ?? "unmatched";
    const status = String(reply.statusCode);
    const seconds = reply.elapsedTime / 1000;
    observe.http(kernel.metrics, { method: request.method, route, status }, seconds);
    const kind = request.routeOptions.config?.access?.kind;
    // A request about a tenant counts in its figures (#30): a worker's asking for work does not.
    const about = request.params as { t?: string; w?: string } | undefined;
    if (about?.t && isId(about.t) && kind !== "worker" && kind !== "worker-host") {
      const workspace = about.w && isId(about.w) ? about.w : null;
      const code = reply.statusCode;
      kernel.figures.add(about.t, workspace, "requests.count");
      kernel.figures.add(about.t, workspace, "requests.ms", reply.elapsedTime);
      if (code === 401 || code === 403) kernel.figures.add(about.t, workspace, "refused.auth");
      else if (code === 429 || code === 503) kernel.figures.add(about.t, workspace, "refused.rate");
      else if (code >= 500) kernel.figures.add(about.t, workspace, "requests.errors");
    }
    // A worker asking for work, and a scrape, are not work anyone follows.
    if (!kernel.telemetry.tracing || kind === "worker" || kind === "worker-host") return;
    if (request.routeOptions.config?.traced === false) return;
    const end = Date.now();
    kernel.telemetry.span({
      ...request.trace,
      parentSpanId: request.traceParent,
      name: `${request.method} ${route}`,
      kind: "server",
      start: end - reply.elapsedTime,
      end,
      attributes: {
        "http.request.method": request.method,
        "http.route": route,
        "http.response.status_code": reply.statusCode,
        "url.path": publicPath(request),
        "platform.request.id": request.id,
        "platform.tenant.id": (request.params as { t?: string } | undefined)?.t,
      },
      error: reply.statusCode >= 500 ? `HTTP ${reply.statusCode}` : undefined,
    });
  });
  app.addHook("onClose", () => kernel.telemetry.close());
  if (options.onRoute) app.addHook("onRoute", options.onRoute);

  app.addHook("onClose", () => kernel.mail.close());
  // Apps and their sign-in pages, at whichever address the request came to.
  installFrontDoor(app, kernel);
  // The standard headers on every answer, and the console's content security policy on its pages.
  installSecurityHeaders(app, kernel);

  // Applies only to routes that ask for it, such as public webhooks. Counted in Postgres,
  // so a limit holds across every replica.
  await app.register(rateLimit, { global: false, store: postgresRateLimitStore(kernel) });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Volvel API",
        version: options.version,
        description: API_DESCRIPTION,
      },
      // Every path below already begins `/api/v1`, so the server is the instance itself.
      servers: [{ url: "/", description: "This instance" }],
      tags: API_TAGS.map((tag) => ({ ...tag })),
      components: { securitySchemes: SECURITY_SCHEMES },
    },
    // What a route needs is in its own configuration. It is written into the description
    // from there, so the two cannot differ.
    transform: ({ schema, url, route }) => {
      const needs = (route.config as { access?: Access } | undefined)?.access;
      return {
        url,
        schema: needs ? ({ ...schema, "x-access": needs } as typeof schema) : schema,
      };
    },
  });

  let description: Record<string, unknown> | undefined;
  /** Our routes plus the authentication library's, as one description. */
  async function describe() {
    if (description) return description;
    const own = app.swagger() as unknown as {
      paths: Record<string, unknown>;
      components?: { schemas?: Record<string, unknown> };
    };
    const auth = (await kernel.auth.api.generateOpenAPISchema()) as {
      paths: Record<string, unknown>;
      components?: { schemas?: Record<string, unknown> };
    };
    const authPaths = Object.fromEntries(
      Object.entries(auth.paths).map(([path, item]) => [`${API_PREFIX}/auth${path}`, item]),
    );
    description = {
      ...own,
      "x-error-codes": errorCodeList(),
      paths: { ...own.paths, ...authPaths },
      components: {
        ...own.components,
        schemas: {
          ...auth.components?.schemas,
          ...own.components?.schemas,
          Problem: { ...Problem, $id: undefined },
        },
      },
    };
    finish(
      description as unknown as Parameters<typeof finish>[0],
      signInFeatures(authOptions(kernel.db, options.config)),
    );
    return description;
  }

  await app.register(
    async (api) => {
      installAccessControl(api, kernel);
      await api.register(healthRoutes(options));
      await api.register(instanceRoutes(options));
      await api.register(brandingRoutes(kernel));
      await api.register(instanceControlRoutes(kernel));
      await api.register(figuresRoutes(kernel));
      await api.register(authRoutes(kernel));
      await api.register(identityRoutes(kernel));
      await api.register(instanceAccountRoutes(kernel));
      await api.register(tenantRoutes(kernel));
      await api.register(assistantRoutes(kernel));
      await api.register(assistantConversationRoutes(kernel));
      await api.register(assistantReplyRoutes(kernel));
      await api.register(permissionRoutes(kernel));
      await api.register(accessReleaseRoutes(kernel));
      await api.register(workspaceRoutes(kernel));
      await api.register(executionRoutes(kernel));
      await api.register(authoringRoutes(kernel));
      await api.register(gitRoutes(kernel));
      await api.register(mcpRoutes(kernel));
      await api.register(instanceMcpRoutes(kernel));
      await api.register(flowRoutes(kernel));
      await api.register(flowSampleRoutes(kernel));
      await api.register(dataRoutes(kernel));
      await api.register(iconRoutes(kernel));
      await api.register(queryRoutes(kernel));
      await api.register(modelRoutes(kernel));
      await api.register(pipelineRoutes(kernel));
      await api.register(modelPreviewRoutes(kernel));
      await api.register(sourceRoutes(kernel));
      await api.register(sourceReadRoutes(kernel));
      await api.register(sourceSchemaRoutes(kernel));
      await api.register(locationRoutes(kernel));
      await api.register(environmentRoutes(kernel));
      await api.register(portabilityRoutes(kernel));
      await api.register(endUserRoutes(kernel));
      await api.register(ssoRoutes(kernel));
      await api.register(scimRoutes(kernel));
      await api.register(interfaceRoutes(kernel));
      await api.register(termRoutes(kernel));
      await api.register(docRoutes(kernel));
      await api.register(dashboardRoutes(kernel));
      await api.register(widgetDataRoutes(kernel));
      await api.register(widgetRoutes(kernel));
      await api.register(widgetChoicesRoutes(kernel));
      await api.register(pageActionRoutes(kernel));
      await api.register(pageApprovalRoutes(kernel));
      await api.register(appRoutes(kernel));
      await api.register(workerRoutes(kernel));
      await api.register(searchRoutes(kernel));
      await api.register(folderRoutes(kernel));
      await api.register(preferenceRoutes(kernel));
      await api.register(batchRoutes(kernel));
      await api.register(compareRoutes(kernel));
      await api.register(alertRoutes(kernel));
      await api.register(workerHostRoutes(kernel));
      await api.register(summaryRoutes(kernel));
      await api.register(operationsRoutes(kernel));
      await api.register(streamRoutes(kernel));
      await api.register(presenceRoutes(kernel));
      await api.register(poolRoutes(kernel));
      await api.register(masterKeyRoutes(kernel));
      await api.register(instanceSettingsRoutes(kernel));
      await api.register(promotionRequestRoutes(kernel));
      await api.register(driftRoutes(kernel));
      await api.register(accessRoutes(kernel));
      await api.register(approvalLinkRoutes(kernel));
      await api.register(memberResetRoutes(kernel));
      await api.register(policyReportRoutes(kernel));
      api.get(
        "/openapi.json",
        {
          config: { access: access.public },
          schema: {
            summary: "This API description",
            description:
              "This document, as OpenAPI 3.1: every route of the API with what it needs and how it can fail, and the sign-in library's routes.",
            tags: ["instance"],
            response: { 200: Type.Object({}, { additionalProperties: true }) },
          },
        },
        async () => describe(),
      );
    },
    { prefix: API_PREFIX },
  );

  // What a browser asks for at the root of a site, whatever page it is on: the icon for its
  // tab, and what the console is called when it is kept on a home screen.
  app.get(
    "/favicon.ico",
    { config: { access: access.public }, schema: { hide: true } },
    async (_request, reply) => {
      const icon = (await instanceIcon(kernel, 32)) ?? defaultIcon(32);
      return reply
        .header("content-type", "image/x-icon")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "public, max-age=300")
        .send(icoOf(icon, 32));
    },
  );
  app.get(
    "/site.webmanifest",
    { config: { access: access.public }, schema: { hide: true } },
    async (_request, reply) => {
      const branding = await kernel.db
        .selectFrom("instance_branding")
        .select("product_name")
        .executeTakeFirst();
      return reply
        .header("content-type", "application/manifest+json")
        .header("cache-control", "public, max-age=300")
        .send(
          webManifest(
            branding?.product_name ?? "Console",
            `${API_PREFIX}/instance/branding/icons`,
            "/",
          ),
        );
    },
  );

  const consoleDir = consoleDirectory(options.config);
  if (consoleDir) {
    await app.register(fastifyStatic, {
      root: consoleDir,
      wildcard: false,
      // The build leaves a Brotli and a gzip copy beside each file. One of them is sent when
      // the browser takes it, and nothing is compressed while a request waits.
      preCompressed: true,
      cacheControl: false,
      // The documentation under help/ is answered by one handler, below: it knows which of its
      // names say what a file holds for ever, and answers a missing file as missing.
      // The page itself is answered below, with a nonce of its own at each answer.
      globIgnore: ["help/**", "index.html*"],
      setHeaders(response, path) {
        // A file under assets has a hash of its content in its name, so it never changes.
        const hashed =
          /[\\/]assets[\\/]/.test(path) && /-[\w-]{8}\.[a-z0-9]+(\.(br|gz))?$/i.test(path);
        response.header(
          "cache-control",
          hashed ? "public, max-age=31536000, immutable" : "no-cache",
        );
      },
    });
    app.get(
      "/help/*",
      { config: { access: access.public }, schema: { hide: true } },
      async (request, reply) => {
        let name: string;
        try {
          name = decodeURIComponent((request.params as { "*": string })["*"]);
        } catch {
          return notFoundHandler(request, reply);
        }
        const file = helpFile(consoleDir, name, String(request.headers["accept-encoding"] ?? ""));
        if (!file) return notFoundHandler(request, reply);
        reply
          .header("content-type", file.type)
          .header("x-content-type-options", "nosniff")
          .header("vary", "accept-encoding")
          // Only a picture named by a hash of itself never changes: the rest is what this release holds.
          .header(
            "cache-control",
            file.immutable ? "public, max-age=31536000, immutable" : "no-cache",
          );
        if (file.encoding) reply.header("content-encoding", file.encoding);
        return reply.send(file.body);
      },
    );
  }
  productDocsRoutes(app, kernel);
  const page = consoleDir ? consolePage(consoleDir, kernel) : undefined;
  app.setNotFoundHandler((request, reply) => {
    const isApi = request.url === "/api" || request.url.startsWith("/api/");
    // The console is a single-page app: any other path is one of its screens.
    // The help's files, and /docs, have routes of their own: what is missing there is missing.
    if (page && request.method === "GET" && !isApi) return page(request, reply);
    return notFoundHandler(request, reply);
  });

  app.decorate("describeApi", describe);
  return app;
}

declare module "fastify" {
  interface FastifyRequest {
    /** The trace this request is part of, and the span the request itself is. */
    trace: TraceContext;
    /** The caller's span, when the caller sent a `traceparent`. */
    traceParent: string | undefined;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    kernel: Kernel;
    /** The API's OpenAPI description, with the sign-in library's routes. Nothing in it needs a database. */
    describeApi: () => Promise<Record<string, unknown>>;
  }
}

/**
 * The API's description, made without a database: the app is built over a connection that is never
 * opened, the sign-in library is given a store in memory, and nothing is asked of either. For the
 * documentation's generators, which run where no Postgres is.
 */
export async function describeApi(options: {
  version: string;
  config: Config;
}): Promise<Record<string, unknown>> {
  const app = await buildApp({
    database: new Database({
      connectionString: "postgres://describing@127.0.0.1:1/none",
      maxConnections: 1,
    }),
    storage: new MemoryObjectStore(),
    version: options.version,
    config: options.config,
    describing: true,
  });
  try {
    await app.ready();
    return await app.describeApi();
  } finally {
    await app.close();
  }
}
