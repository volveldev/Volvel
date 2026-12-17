import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { figuresFor, instanceFiguresFor } from "../kernel/figures-for.js";
import { READABLE } from "../kernel/figures-read.js";
import { instanceHealth, tenantHealth } from "../kernel/health.js";
import { InstanceHealthAnswer, TenantHealthAnswer } from "../kernel/health-answer.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { TenantParams } from "./shared.js";

const QUERY = {
  names: Type.String({
    description: `Figures to read, comma separated: ${READABLE.join(", ")}.`,
    maxLength: 2000,
  }),
  from: Type.Optional(
    Type.String({ format: "date-time", description: "From when. Default: a day before `to`." }),
  ),
  to: Type.Optional(Type.String({ format: "date-time", description: "Until when. Default: now." })),
  every: Type.Optional(
    Type.Union(
      [Type.Literal("5m"), Type.Literal("hour"), Type.Literal("day"), Type.Literal("all")],
      {
        description:
          "The length of each period, or `all` for one figure over the whole span. Default: hour.",
      },
    ),
  ),
};

const Row = Type.Object({
  at: Type.String({ format: "date-time", description: "The start of the period." }),
  tenant: Type.Optional(
    Type.Object({ id: Type.String(), slug: Type.String(), name: Type.String() }),
  ),
  workspace: Type.Optional(
    Type.Union([Type.Object({ id: Type.String(), slug: Type.String() }), Type.Null()]),
  ),
  values: Type.Record(Type.String(), Type.Union([Type.Number(), Type.Null()])),
});
const Answer = Type.Object(
  {
    from: Type.String({ format: "date-time" }),
    to: Type.String({ format: "date-time" }),
    every: Type.String(),
    /** What each figure asked for means. */
    figures: Type.Record(Type.String(), Type.String()),
    items: Type.Array(Row),
  },
  {
    description:
      "Every period of the span with something counted, at most 2,000. The list has no cursor: ask for a shorter span or a longer period instead.",
  },
);

/**
 * Figures (#30): what happened in a tenant, counted every five minutes and kept as the tenant's
 * retention says. A tenant's own are read by whoever holds `figures:read` there. Every tenant's
 * are the instance's, read by an operator with `instance:read` and no access grant: they are
 * counts and times, never rows, inputs or outputs (owner, 2026-11-28).
 */
export function figuresRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get(
      "/tenants/:t/figures",
      {
        config: { access: access.tenant("figures:read") },
        schema: {
          summary: "The tenant's figures",
          description:
            "How the tenant's runs, requests and refusals went, and why runs waited, in periods. " +
            "Counted every five minutes and kept as the tenant's retention for figures says. " +
            "`by=workspace` gives a row for each workspace in each period; requests about the " +
            "tenant as a whole have no workspace.",
          tags: ["figures"],
          params: TenantParams,
          querystring: Type.Object({ ...QUERY, by: Type.Optional(Type.Literal("workspace")) }),
          response: { 200: Answer },
        },
      },
      async ({ params, query }) => figuresFor(kernel, params.t, query),
    );

    app.get(
      "/tenants/:t/health",
      {
        config: { access: access.tenant("figures:read") },
        schema: {
          summary: "The tenant's health now",
          description:
            "Whether the tenant's runs are being taken and are succeeding: runs due and not " +
            "taken, the oldest one's wait, the workers connected, and over the last 15 minutes " +
            "the runs that ended, how many failed, how long runs waited and why. `status` is " +
            "`ok`, `waiting` or `failing`, and `reasons` says in words what to do.",
          tags: ["figures"],
          params: TenantParams,
          response: { 200: TenantHealthAnswer },
        },
      },
      async ({ params }) => tenantHealth(kernel, params.t),
    );

    app.get(
      "/instance/health",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "The instance's health, whole",
          description:
            "Whether the instance is whole. `/readyz` answers whether this replica is serving: " +
            "Postgres and the object store reachable. This answers the rest: whether the " +
            "database takes writes and how fast it answers, how far it is migrated, the workers " +
            "connected and the runs waiting, background steps that ran late, and the tenants " +
            "that are not well, each with what to do. Counts and times only, never a tenant's rows.",
          tags: ["instance"],
          response: { 200: InstanceHealthAnswer },
        },
      },
      async () => instanceHealth(kernel),
    );

    app.get(
      "/instance/figures",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "Every tenant's figures",
          description:
            "The instance's figures: every tenant's together, or a row for each tenant with " +
            "`by=tenant`. They are counts and times, never rows, inputs or outputs, so an " +
            "operator reads them with no access grant.",
          tags: ["figures"],
          querystring: Type.Object({ ...QUERY, by: Type.Optional(Type.Literal("tenant")) }),
          response: { 200: Answer },
        },
      },
      async ({ query }) => instanceFiguresFor(kernel, query),
    );
  };
}
