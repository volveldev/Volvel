import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { newId, sql } from "@volvel/db";
import { Type } from "typebox";
import { conflict, notFound } from "../kernel/errors.js";
import { hasOutsideCodeWriters, workerUserMode } from "../kernel/execution/isolation.js";
import { assertPoolNameFree, WORKER_STALE_SECONDS } from "../kernel/execution/workers.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { listOf } from "../pagination.js";
import { Id, iso, NoContent, TenantParams, Time } from "./shared.js";

const PoolName = Type.String({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 40 });
const Pool = Type.Object({
  id: Type.Union([Id, Type.Null()], {
    description: "Null for the default pool, which is not a record.",
  }),
  name: Type.Union([Type.String(), Type.Null()], { description: "Null for the default pool." }),
  description: Type.String(),
  credentials: Type.Integer({ description: "Credentials not revoked that serve it." }),
  online: Type.Integer({ description: "Workers heard from in the last minute and a half." }),
  lastSeenAt: Type.Union([Time, Type.Null()], {
    description: "When a worker of the pool was last heard from, however long ago.",
  }),
  workspaces: Type.Array(Type.Object({ id: Id, name: Type.String() }), {
    description: "Workspaces with a script that runs on it.",
  }),
  managed: Type.Boolean({ description: "Whether the instance starts workers for it itself." }),
  sources: Type.Array(
    Type.Object({
      workspaceId: Id,
      workspace: Type.String(),
      path: Type.String(),
      reach: Type.Union([Type.Literal("instance"), Type.Literal("workers")], {
        description:
          "`workers`: only this pool's workers reach it, so its browsing, Test and health wait for one (decision 0024). `instance`: Volvel reaches it, and this pool runs its extracts.",
      }),
    }),
    {
      description:
        "The data sources bound in the tenant's workspaces that this pool reads: by their binding's pool, else their definition's `worker:`, else the default pool. At most 200.",
    },
  ),
});

const ManagedWorkers = Type.Object({
  state: Type.Union(
    [
      Type.Literal("off"),
      Type.Literal("unavailable"),
      Type.Literal("host"),
      Type.Literal("isolated"),
      Type.Literal("shared"),
      Type.Literal("refused"),
    ],
    {
      description:
        "`off`: this tenant has the instance starting its workers turned off. `unavailable`: it has them " +
        "on, and the instance starts none for anyone. `host`: it does, in a worker " +
        "host on a network of its own. `isolated`: it does, beside the control plane, as a " +
        "user of their own, because only the operator writes this tenant's code. `shared`: " +
        "the same, as the control plane's own user. `refused`: it would, but workers beside " +
        "the control plane share its network, and people outside the operator write this " +
        "tenant's code, so it needs a worker host or a standalone worker.",
    },
  ),
});

/** A tenant's worker pools: where its code runs, and whether anything is there to run it. */
export function poolRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get(
      "/tenants/:t/managed-workers",
      {
        config: { access: access.tenant("worker:read") },
        schema: {
          summary: "Whether the instance runs this tenant's code on workers it starts",
          description: "Says whether the instance's own worker host serves the tenant.",
          tags: ["workers"],
          params: TenantParams,
          response: { 200: ManagedWorkers },
        },
      },
      async ({ params }) => {
        const tenant = await kernel.db
          .selectFrom("tenant")
          .select("managed_workers")
          .where("id", "=", params.t)
          .executeTakeFirstOrThrow();
        const mode = workerUserMode();
        if (!tenant.managed_workers) return { state: "off" as const };
        if (mode === "off") return { state: "unavailable" as const };
        if (mode === "host") return { state: "host" as const };
        // MANAGED_WORKER_USER=same: the operator says everyone who writes code works for them.
        if (mode === "shared") return { state: "shared" as const };
        // Beside the control plane, only code the operator alone writes runs (decision 0001).
        if (await hasOutsideCodeWriters(kernel, params.t)) return { state: "refused" as const };
        return { state: mode === "isolated" ? ("isolated" as const) : ("shared" as const) };
      },
    );

    const { db } = kernel;

    app.get(
      "/tenants/:t/worker-pools",
      {
        config: { access: access.tenant("worker:read") },
        schema: {
          summary: "Worker pools, with the workers and workspaces of each",
          description:
            "The default pool first: the one a script that names no pool runs on. A pool " +
            "named by a script and served by nobody shows with no worker online.",
          tags: ["workers"],
          params: TenantParams,
          response: { 200: listOf(Pool) },
        },
      },
      async ({ params }) => {
        const pools = await db
          .selectFrom("worker_pool")
          .selectAll()
          .where("tenant_id", "=", params.t)
          .orderBy("name")
          .execute();
        const credentials = await db
          .selectFrom("worker_credential")
          .select(["pool", "managed"])
          .where("tenant_id", "=", params.t)
          .where("revoked_at", "is", null)
          .execute();
        const workers = await db
          .selectFrom("worker")
          .innerJoin("worker_credential", "worker_credential.id", "worker.credential_id")
          .select(["worker_credential.pool", "worker.last_seen_at"])
          .where("worker.tenant_id", "=", params.t)
          .execute();
        const named = await sql<{ pool: string | null; id: string; name: string }>`
          select distinct r.body->>'worker' as pool, w.id, w.name
          from resource r join workspace w on w.id = r.workspace_id
          where r.tenant_id = ${params.t} and r.kind = 'script'
        `.execute(db);
        // The data sources each pool reads: the binding's pool, else the definition's (decision 0024 §2).
        const read = await sql<{
          pool: string | null;
          workspace_id: string;
          workspace: string;
          path: string;
          reach: "instance" | "workers";
        }>`
          select coalesce(b.pool, r.body->>'worker') as pool, b.workspace_id, w.name as workspace,
            b.path, b.reach
          from data_source_binding b
          join workspace w on w.id = b.workspace_id
          left join resource r
            on r.workspace_id = b.workspace_id and r.kind = 'data_source' and r.path = b.path
          where b.tenant_id = ${params.t}
          order by w.name, b.path
          limit 200
        `.execute(db);
        const fresh = Date.now() - WORKER_STALE_SECONDS * 1000;
        const describe = (name: string | null, id: string | null, description: string) => {
          const mine = workers.filter((worker) => worker.pool === name);
          const last = mine.reduce<Date | null>(
            (latest, worker) =>
              !latest || worker.last_seen_at > latest ? worker.last_seen_at : latest,
            null,
          );
          const served = new Map(
            named.rows.filter((row) => row.pool === name).map((row) => [row.id, row.name]),
          );
          return {
            id,
            name,
            description,
            credentials: credentials.filter((one) => one.pool === name).length,
            online: mine.filter((worker) => worker.last_seen_at.getTime() > fresh).length,
            lastSeenAt: last ? iso(last) : null,
            workspaces: [...served].map(([wid, wname]) => ({ id: wid, name: wname })),
            managed: credentials.some((one) => one.pool === name && one.managed),
            sources: read.rows
              .filter((row) => (row.pool || null) === name)
              .map((row) => ({
                workspaceId: row.workspace_id,
                workspace: row.workspace,
                path: row.path,
                reach: row.reach,
              })),
          };
        };
        // A pool that scripts or data sources name but nobody made yet is shown, so its absence is seen.
        const unmade = [
          ...new Set(
            [...named.rows, ...read.rows]
              .map((row) => row.pool)
              .filter((pool): pool is string => !!pool),
          ),
        ].filter((pool) => !pools.some((one) => one.name === pool));
        const byScript = new Set(named.rows.map((row) => row.pool));
        return {
          items: [
            describe(null, null, "Runs every script that names no pool."),
            ...pools.map((pool) => describe(pool.name, pool.id, pool.description)),
            ...unmade.map((pool) =>
              describe(
                pool,
                null,
                byScript.has(pool)
                  ? "Named by a script, and not made as a pool yet."
                  : "Named by a data source, and not made as a pool yet.",
              ),
            ),
          ],
        };
      },
    );

    app.post(
      "/tenants/:t/worker-pools",
      {
        config: { access: access.tenant("worker:write") },
        schema: {
          summary: "Make a worker pool",
          description:
            "A place code can run, such as inside a client's network. Scripts name it with " +
            "`worker`, and credentials made for it let workers there serve it.",
          tags: ["workers"],
          params: TenantParams,
          body: Type.Object({
            name: PoolName,
            description: Type.Optional(Type.String({ maxLength: 300 })),
          }),
          response: {
            201: Type.Object({ id: Id, name: Type.String(), description: Type.String() }),
          },
        },
      },
      async ({ ctx, params, body }, reply) => {
        assertPoolNameFree(body.name);
        const made = await ctx.mutate(async (trx, audit) => {
          const taken = await trx
            .selectFrom("worker_pool")
            .select("id")
            .where("tenant_id", "=", params.t)
            .where("name", "=", body.name)
            .executeTakeFirst();
          if (taken) throw conflict(`There is a pool called ${body.name} already.`);
          const row = await trx
            .insertInto("worker_pool")
            .values({
              id: newId(),
              tenant_id: params.t,
              name: body.name,
              description: body.description?.trim() ?? "",
            })
            .returningAll()
            .executeTakeFirstOrThrow();
          await audit({
            action: "worker_pool.created",
            targetType: "worker_pool",
            targetId: row.id,
            tenantId: params.t,
            details: { name: row.name },
          });
          return row;
        });
        return reply
          .code(201)
          .send({ id: made.id, name: made.name, description: made.description });
      },
    );

    app.delete(
      "/tenants/:t/worker-pools/:id",
      {
        config: { access: access.tenant("worker:write") },
        schema: {
          summary: "Remove a worker pool",
          description: "Refused while a credential not revoked still serves it.",
          tags: ["workers"],
          params: Type.Object({ t: Id, id: Id }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          const pool = await trx
            .selectFrom("worker_pool")
            .selectAll()
            .where("id", "=", params.id)
            .where("tenant_id", "=", params.t)
            .executeTakeFirst();
          if (!pool) throw notFound("The pool");
          const serving = await trx
            .selectFrom("worker_credential")
            .select("id")
            .where("tenant_id", "=", params.t)
            .where("pool", "=", pool.name)
            .where("revoked_at", "is", null)
            .executeTakeFirst();
          if (serving) throw conflict("Revoke the credentials that serve this pool first.");
          await trx.deleteFrom("worker_pool").where("id", "=", pool.id).execute();
          await audit({
            action: "worker_pool.deleted",
            targetType: "worker_pool",
            targetId: pool.id,
            tenantId: params.t,
            details: { name: pool.name },
          });
        });
        return reply.code(204).send(null);
      },
    );
  };
}
