import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { type TSchema, Type } from "typebox";
import { badRequest } from "../kernel/errors.js";
import { FIGURES } from "../kernel/figures.js";
import {
  DERIVED,
  type Every,
  namedFigures,
  READABLE,
  type ReadableFigure,
  readFigures,
} from "../kernel/figures-read.js";
import { instanceHealth, tenantHealth } from "../kernel/health.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { TenantParams } from "./shared.js";

const Status = Type.Union([Type.Literal("ok"), Type.Literal("waiting"), Type.Literal("failing")], {
  description:
    "`ok`: nothing needs doing. `waiting`: runs wait longer than they should, or cannot be taken. `failing`: runs fail, or something the instance needs is down.",
});
const Reasons = Type.Array(Type.String(), {
  description: "What is wrong, in sentences that say what to do. Empty when the status is ok.",
});
const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);

/** What a tenant's health answers. Also the output of the `get_health` tool. */
export const TenantHealthAnswer = Type.Object({
  status: Status,
  reasons: Reasons,
  at: Type.String({ format: "date-time" }),
  now: Type.Object({
    due: Type.Integer({ description: "Runs due now and not yet taken." }),
    running: Type.Integer(),
    oldestSeconds: Nullable(
      Type.Integer({ description: "How long the oldest due run has waited." }),
    ),
    dueWithoutWorker: Type.Integer({
      description:
        "Due runs that no connected worker of the tenant could take, by pool and workspace.",
    }),
    workers: Type.Object({
      connected: Type.Integer({ description: "Workers heard from in the last 90 seconds." }),
      managed: Type.Integer(),
      managedWorkersOn: Type.Boolean({
        description:
          "Whether the instance starts workers itself, so none connected yet is normal for a moment.",
      }),
    }),
  }),
  recent: Type.Object({
    minutes: Type.Integer({ description: "How far back `recent` looks." }),
    ended: Type.Integer({ description: "Runs that ended." }),
    failedShare: Nullable(
      Type.Number({ description: "The share of them that did not succeed, 0 to 1." }),
    ),
    averageWaitMs: Nullable(
      Type.Number({ description: "How long runs waited before they started, on average." }),
    ),
    waited: Type.Object({
      noSlot: Type.Integer(),
      fairShare: Type.Integer(),
      memory: Type.Integer(),
      workspaceLimit: Type.Integer(),
      mostDueWithNoWorker: Type.Integer(),
    }),
    refused: Type.Integer({ description: "Requests and webhook calls refused." }),
  }),
});

const InstanceHealthAnswer = Type.Object({
  status: Status,
  reasons: Reasons,
  at: Type.String({ format: "date-time" }),
  database: Type.Object({
    ok: Type.Boolean(),
    error: Type.Optional(Type.String()),
    readOnly: Type.Optional(Type.Boolean()),
    latencyMs: Type.Optional(Type.Integer()),
  }),
  objectStore: Type.Object({ ok: Type.Boolean(), error: Type.Optional(Type.String()) }),
  migrations: Type.Object({
    level: Nullable(
      Type.Integer({
        description:
          "The highest migration applied. A replica migrates the database when it starts and refuses to serve one newer than its code, so a serving replica is at the level its code expects.",
      }),
    ),
  }),
  workers: Type.Object({
    connected: Type.Integer(),
    managed: Type.Integer(),
    standalone: Type.Integer(),
    managedWorkersOn: Type.Boolean(),
  }),
  runs: Type.Object({
    due: Type.Integer(),
    running: Type.Integer(),
    oldestSeconds: Nullable(Type.Integer()),
  }),
  lateSteps: Type.Array(
    Type.Object({
      step: Type.String(),
      at: Type.String({ format: "date-time" }),
      count: Type.Integer(),
      limitMs: Type.Integer(),
    }),
    { description: "Background steps that ran past their limit in this replica lately." },
  ),
  tenants: Type.Array(
    Type.Object({
      id: Type.String(),
      slug: Type.String(),
      name: Type.String(),
      status: Status,
      reasons: Reasons,
    }),
    { description: "The tenants whose status is not ok." },
  ),
  tenantsNotWell: Type.Integer(),
});

/** The longest span one request reads, and the most periods it gives back. */
const MAX_SPAN_DAYS = 400;
const MAX_PERIODS = 2000;
const PERIOD_MS: Record<Exclude<Every, "all">, number> = {
  "5m": 5 * 60_000,
  hour: 3_600_000,
  day: 86_400_000,
};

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

/** The names, span and period a request asks for, checked. */
function asked(query: { names: string; from?: string; to?: string; every?: Every }) {
  const names = [
    ...new Set(
      query.names
        .split(",")
        .map((one) => one.trim())
        .filter(Boolean),
    ),
  ];
  const unknown = names.filter((one) => !READABLE.includes(one as ReadableFigure));
  if (names.length === 0 || unknown.length > 0) {
    throw badRequest(
      unknown.length > 0
        ? `There is no figure called ${unknown.map((one) => `"${one}"`).join(", ")}. Figures: ${READABLE.join(", ")}.`
        : "Name at least one figure.",
    );
  }
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - 86_400_000);
  if (!(from < to)) throw badRequest("`from` must be before `to`.");
  if (to.getTime() - from.getTime() > MAX_SPAN_DAYS * 86_400_000) {
    throw badRequest(`One request reads at most ${MAX_SPAN_DAYS} days.`);
  }
  const every: Every = query.every ?? "hour";
  if (every !== "all" && (to.getTime() - from.getTime()) / PERIOD_MS[every] > MAX_PERIODS) {
    throw badRequest(
      `That is more than ${MAX_PERIODS} periods: ask for a longer period or a shorter span.`,
    );
  }
  return { names: names as ReadableFigure[], from, to, every };
}

const meaning = (names: readonly ReadableFigure[]) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (FIGURES as Record<string, string>)[name] ?? (DERIVED as Record<string, string>)[name] ?? "",
    ]),
  );

/**
 * What the figures API answers for one tenant: also what the `get_figures` tool answers.
 * `query` is checked as the route checks it.
 */
export async function figuresFor(
  kernel: Kernel,
  tenantId: string,
  query: { names: string; from?: string; to?: string; every?: Every; by?: "workspace" },
) {
  const ask = asked(query);
  const rows = await readFigures(kernel.db, {
    ...ask,
    tenantId,
    ...(query.by ? { by: query.by } : {}),
  });
  return {
    from: ask.from.toISOString(),
    to: ask.to.toISOString(),
    every: ask.every,
    figures: meaning(ask.names),
    items: await namedFigures(kernel.db, rows),
  };
}

/** What the figures API answers for every tenant together, or a row for each tenant. */
export async function instanceFiguresFor(
  kernel: Kernel,
  query: { names: string; from?: string; to?: string; every?: Every; by?: "tenant" },
) {
  const ask = asked(query);
  const rows = await readFigures(kernel.db, { ...ask, ...(query.by ? { by: query.by } : {}) });
  return {
    from: ask.from.toISOString(),
    to: ask.to.toISOString(),
    every: ask.every,
    figures: meaning(ask.names),
    items: await namedFigures(kernel.db, rows),
  };
}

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
