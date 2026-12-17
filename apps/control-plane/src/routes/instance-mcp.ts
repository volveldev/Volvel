import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import { rank } from "@volvel/markup/fuzzy";
import { Type } from "typebox";
import { forbidden, HttpError, notFound } from "../kernel/errors.js";
import { figuresFor, instanceFiguresFor } from "../kernel/figures-for.js";
import type { Every } from "../kernel/figures-read.js";
import { gatherFacts, instanceHealth, judge, managedOn, tenantHealth } from "../kernel/health.js";
import { access, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Tool } from "../kernel/tools/tool.js";
import { nearSearch, SEARCH_CANDIDATES } from "../pagination.js";
import { serveTools } from "./mcp-server.js";

/**
 * The Model Context Protocol for the instance (#36): for an instance account's key, or an
 * operator's own, holding `instance:read`. It reads the instance's health, its tenants, and each
 * tenant's health and figures: counts and times, never a row, an input or an output. Inside a
 * tenant it offers nothing: the workspace's own endpoint serves an account that holds a role there.
 */

const FIGURES_MAX_HOURS = 24 * 30;
const LIST_MAX = 200;

type Caller = Pick<RequestContext, "authorize">;

const figuresInput = (by: "workspace" | "tenant", extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties: {
    ...extra,
    names: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 50,
      description:
        "Figures to read, such as runs.ended, runs.failed_share, queue_wait.avg_ms, wait.slots, refused.count. An unknown name is answered with the list.",
    },
    every: {
      enum: ["5m", "hour", "day", "all"],
      description:
        "The length of each period, or all for one figure over the whole span. Default: hour.",
    },
    hours: {
      type: "integer",
      minimum: 1,
      maximum: FIGURES_MAX_HOURS,
      description: `How many hours back to read, up to ${FIGURES_MAX_HOURS} (30 days). Default: 24.`,
    },
    by: { enum: [by], description: `Give a row for each ${by} in each period.` },
  },
  required: [...Object.keys(extra), "names"],
  additionalProperties: false,
});

const bad = (message: string) => new HttpError(400, "validation_failed", message);

function span(input: Record<string, unknown>) {
  if (!Array.isArray(input.names) || input.names.some((one) => typeof one !== "string")) {
    throw bad("names must be a list of figure names.");
  }
  const hours = input.hours === undefined ? 24 : Number(input.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > FIGURES_MAX_HOURS) {
    throw bad(`hours must be a whole number from 1 to ${FIGURES_MAX_HOURS}.`);
  }
  const to = new Date();
  const every = input.every as Every | undefined;
  return {
    names: (input.names as string[]).join(","),
    from: new Date(to.getTime() - hours * 3_600_000).toISOString(),
    to: to.toISOString(),
    ...(every ? { every } : {}),
  };
}

export function instanceTools(kernel: Kernel, ctx: Caller): Tool[] {
  const { db } = kernel;
  /** A tenant by its slug or its ID. */
  const find = async (given: unknown) => {
    if (typeof given !== "string" || given.length === 0) {
      throw bad("tenant must be a tenant's slug or ID.");
    }
    const one = await db
      .selectFrom("tenant")
      .select(["id", "slug", "name"])
      .where((eb) => eb.or([eb("slug", "=", given), eb(sql<string>`id::text`, "=", given)]))
      .executeTakeFirst()
      .catch(() => undefined);
    if (one) return one;
    // An ID is a UUID: a slug that is not one cannot be compared with it.
    throw notFound("The tenant");
  };
  const tenantArg = {
    tenant: { type: "string", description: "The tenant's slug or ID." },
  };
  const read = () => ctx.authorize("instance:read", {});

  return [
    {
      name: "get_instance_health",
      effect: "read",
      description:
        "Reads whether the instance is whole: the database and the object store, how far it is migrated, the workers and the runs waiting, background steps that ran late, and the tenants that are not well, each with what to do. `status` is ok, waiting or failing, and `reasons` says in words what to do.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      call: async () => {
        await read();
        return instanceHealth(kernel);
      },
    },
    {
      name: "list_tenants",
      effect: "read",
      description:
        "Lists the instance's tenants by slug, with each one's health status now (ok, waiting or failing). Name part of a slug or a name to narrow it.",
      inputSchema: {
        type: "object",
        properties: {
          search: {
            type: "string",
            description: "A slug or a name, or part of one, as typed or spelled nearly so.",
          },
          limit: { type: "integer", minimum: 1, maximum: LIST_MAX, description: "Default: 50." },
        },
        additionalProperties: false,
      },
      call: async (input) => {
        await read();
        const limit = input.limit === undefined ? 50 : Number(input.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) {
          throw bad(`limit must be a whole number from 1 to ${LIST_MAX}.`);
        }
        const query = db.selectFrom("tenant").select(["id", "slug", "name"]);
        const search = typeof input.search === "string" ? input.search.trim() : "";
        // A search is narrowed in SQL, then ranked as the console matches (#733).
        const near = search ? nearSearch(search, ["slug", "name"]) : undefined;
        const rows = near
          ? rank(
              search,
              await query
                .where(near.where)
                .orderBy(near.closeness, "desc")
                .orderBy("slug")
                .limit(SEARCH_CANDIDATES)
                .execute(),
              ["slug", "name"],
            ).slice(0, limit)
          : await query.orderBy("slug").limit(limit).execute();
        // A tenant with nothing to say is well.
        const facts = await gatherFacts(kernel);
        const managed = managedOn(kernel);
        return {
          tenants: rows.map((one) => {
            const found = facts.get(one.id);
            return { ...one, status: found ? judge(found, managed).status : "ok" };
          }),
        };
      },
    },
    {
      name: "get_tenant_health",
      effect: "read",
      description:
        "Reads one tenant's health now: runs due and not taken, the oldest one's wait, the workers connected, and over the last 15 minutes the runs that ended, how many failed and why runs waited. `status` is ok, waiting or failing, and `reasons` says in words what to do.",
      inputSchema: {
        type: "object",
        properties: tenantArg,
        required: ["tenant"],
        additionalProperties: false,
      },
      call: async (input) => {
        await read();
        return tenantHealth(kernel, (await find(input.tenant)).id);
      },
    },
    {
      name: "get_tenant_figures",
      effect: "read",
      description:
        "Reads one tenant's figures: how runs, requests and refusals went, and why runs waited, in periods, counted every five minutes. Counts and times, never a row.",
      inputSchema: figuresInput("workspace", tenantArg),
      call: async (input) => {
        await read();
        const one = await find(input.tenant);
        return figuresFor(kernel, one.id, {
          ...span(input),
          ...(input.by === "workspace" ? { by: "workspace" as const } : {}),
        });
      },
    },
    {
      name: "get_instance_figures",
      effect: "read",
      description:
        "Reads every tenant's figures together, or a row for each tenant with by=tenant, in periods, counted every five minutes. Counts and times, never a row.",
      inputSchema: figuresInput("tenant"),
      call: async (input) => {
        await read();
        return instanceFiguresFor(kernel, {
          ...span(input),
          ...(input.by === "tenant" ? { by: "tenant" as const } : {}),
        });
      },
    },
    {
      name: "why_runs_wait",
      effect: "read",
      description:
        "Says why one tenant's runs wait: what its health says to do, how many are due and for how long, and in the last hour how often runs waited for no free slot, their fair share, memory, the workspace's limit, and how long they waited on average.",
      inputSchema: {
        type: "object",
        properties: tenantArg,
        required: ["tenant"],
        additionalProperties: false,
      },
      call: async (input) => {
        await read();
        const one = await find(input.tenant);
        const health = await tenantHealth(kernel, one.id);
        const now = new Date();
        const hour = await figuresFor(kernel, one.id, {
          names: "wait.slots,wait.share,wait.memory,wait.workspace_limit,queue_wait.avg_ms",
          from: new Date(now.getTime() - 3_600_000).toISOString(),
          to: now.toISOString(),
          every: "all",
        });
        const last: Record<string, number | null> = {
          "wait.slots": 0,
          "wait.share": 0,
          "wait.memory": 0,
          "wait.workspace_limit": 0,
          "queue_wait.avg_ms": null,
        };
        Object.assign(last, hour.items[0]?.values);
        return {
          tenant: one.slug,
          status: health.status,
          reasons: health.reasons,
          now: {
            due: health.now.due,
            oldestSeconds: health.now.oldestSeconds,
            dueWithoutWorker: health.now.dueWithoutWorker,
            workersConnected: health.now.workers.connected,
          },
          lastQuarterHour: health.recent.waited,
          lastHour: last,
        };
      },
    },
  ];
}

export function instanceMcpRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.post(
      "/mcp",
      {
        config: {
          access: access.custom(
            "Needs an API key that holds `instance:read` at the instance: an instance service account's, or an operator's own. Each tool asks again.",
          ),
        },
        schema: {
          summary: "The Model Context Protocol, for the instance",
          description:
            "Streamable HTTP, with no session: each request stands alone. Authenticate with an " +
            "API key that holds `instance:read`, usually an instance service account's. The tools " +
            "are `get_instance_health`, `list_tenants`, `get_tenant_health`, `get_tenant_figures`, " +
            "`get_instance_figures` and `why_runs_wait`: counts and times, never a tenant's rows. " +
            "Inside a tenant, connect to the workspace's own endpoint: an instance account that " +
            "holds a role there is offered that role's tools.",
          tags: ["agents"],
          body: Type.Unknown(),
          response: {
            200: Type.Unknown({
              description: "A JSON-RPC answer, as the Model Context Protocol defines it.",
            }),
          },
        },
      },
      async (request, reply) => {
        const { ctx } = request;
        if (ctx.principal.type === "anonymous") {
          throw new HttpError(
            401,
            "unauthenticated",
            "Send an API key to use the instance's tools.",
          );
        }
        // Not being let in is a refusal here, not a tenant that is not there.
        await ctx.authorize("instance:read", {}).catch((error) => {
          throw error instanceof HttpError && error.statusCode === 404
            ? forbidden("instance:read")
            : error;
        });
        await serveTools(
          request,
          reply,
          { name: "volvel:instance", version: kernel.version },
          async () => instanceTools(kernel, ctx),
        );
      },
    );
  };
}
