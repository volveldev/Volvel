import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import { Type } from "typebox";
import type { Principal } from "../kernel/audit.js";
import { workspaceSchema } from "../kernel/data/apply.js";
import { badRequest, conflict, forbiddenBecause, notFound } from "../kernel/errors.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { listOf } from "../pagination.js";
import { iso, NoContent, Time } from "./shared.js";

const LocationName = Type.String({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 63 });
const Params = Type.Object({ name: LocationName });
const Location = Type.Object({
  name: Type.String(),
  description: Type.String(),
  host: Type.String(),
  database: Type.String(),
  tenants: Type.Integer({ description: "How many tenants keep their tables here." }),
  reachable: Type.Boolean(),
  problem: Type.Union([Type.String(), Type.Null()]),
  updatedAt: Time,
});

/** The parts of a connection string that are safe to show: never the user or the password. */
function shown(connectionString: string) {
  const address = new URL(connectionString);
  return {
    host: address.port ? `${address.hostname}:${address.port}` : address.hostname,
    database: decodeURIComponent(address.pathname.slice(1)),
  };
}

/** How long each server has to say which database it is, when a location's address changes. */
const PROOF_MS = 5_000;

/** The most a reason for moving a location to another database may say. */
export const REASON_MAX = 500;

/** Waits for a promise for at most `ms`; past that the answer is null. */
function within<T>(ms: number, promise: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** A person signed in to the console, not a key: the one who may change where a location points. */
function signedInOperator(principal: Principal): boolean {
  return (
    principal.type === "member" &&
    principal.id !== null &&
    principal.apiKeyId === undefined &&
    principal.appTenantId === undefined
  );
}

/**
 * The answer when tenants use a location and its new address is not shown to be the same
 * database: the move needs a reason, which each of those tenants sees.
 */
function reasonNeeded(name: string, tenants: number, compared: boolean) {
  const why = compared
    ? "The new address reaches another database."
    : "The database it points at now does not answer, so Volvel cannot compare the two.";
  const who = tenants === 1 ? "1 tenant keeps its" : `${tenants} tenants keep their`;
  return badRequest(
    `${why} ${who} tables in "${name}". Give a reason for the move: each tenant's admins see it in their audit log.`,
    [
      {
        path: "/body/reason",
        message: `${why} Give a reason. Each tenant's admins see it in their audit log.`,
      },
    ],
  );
}

/** Databases, other than the platform's own, where tenants' custom tables can live. Operators only. */
export function locationRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;

    app.get(
      "/instance/database-locations",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "Dedicated databases registered with this instance",
          description:
            "Says whether each one can be reached now. The user name and password are never returned.",
          tags: ["instance"],
          response: { 200: listOf(Location) },
        },
      },
      async () => {
        const rows = await db.selectFrom("database_location").selectAll().orderBy("name").execute();
        const used = await sql<{ name: string; n: string }>`
          select data_location ->> 'ref' as name, count(*) as n from tenant
          where data_location ->> 'kind' = 'dedicated' group by 1
        `.execute(db);
        // One row that cannot be read or reached is that row's problem, not the page's, and the
        // rows are asked together so that unreachable hosts are waited for once.
        const items = await Promise.all(
          rows.map(async (row) => {
            const tenants = Number(used.rows.find((entry) => entry.name === row.name)?.n ?? 0);
            let address: string;
            try {
              address = kernel.vault.openForInstance(
                `database-location:${row.name}`,
                row.connection_encrypted,
              );
            } catch {
              return {
                name: row.name,
                description: row.description,
                host: "",
                database: "",
                tenants,
                reachable: false,
                problem: "Its address cannot be opened with this instance's master key.",
                updatedAt: iso(row.updated_at),
              };
            }
            const problem = await kernel.data.probe(row.name, address).then(
              () => null,
              (error: Error) => error.message,
            );
            return {
              name: row.name,
              description: row.description,
              ...shown(address),
              tenants,
              reachable: problem === null,
              problem,
              updatedAt: iso(row.updated_at),
            };
          }),
        );
        return { items };
      },
    );

    app.get(
      "/instance/database-locations/names",
      {
        config: { access: access.instance("instance:read") },
        schema: {
          summary: "The names of the registered databases",
          description:
            "For a list to choose from. It does not open any database, so it answers at once, whatever state they are in.",
          tags: ["instance"],
          response: {
            200: listOf(Type.Object({ name: Type.String(), description: Type.String() })),
          },
        },
      },
      async () => ({
        items: await db
          .selectFrom("database_location")
          .select(["name", "description"])
          .orderBy("name")
          .execute(),
      }),
    );

    /**
     * Tenants that keep their tables under a name read them from whatever database the name
     * points at. Pointing it at another is a change of address, and the other must hold what
     * the tenants have: every table of their catalog and every workspace's schema. Otherwise
     * their tables answer "not found" and a table made then would exist in one database only.
     * When the database now registered cannot be reached there is nothing to compare, which is
     * the case a change of address is for.
     */
    const requireCatalogOfTenants = async (
      next: Awaited<ReturnType<Kernel["data"]["connect"]>>,
      name: string,
      ids: string[],
    ) => {
      if (ids.length === 0) return;
      const current = await kernel.data.location(name).catch(() => null);
      if (!current) return;
      // A store opened before its server stopped answering is still known here, and fails
      // only when it is asked: that too is nothing to compare.
      const held = await current.owner
        .selectFrom("data_table")
        .select(["id", "workspace_id"])
        .where("tenant_id", "in", ids)
        .execute()
        .catch(() => null);
      if (!held) return;
      const there = new Set(
        (
          await next.owner
            .selectFrom("data_table")
            .select("id")
            .where("tenant_id", "in", ids)
            .execute()
        ).map((row) => row.id),
      );
      const schemas = new Set(
        (
          await sql<{
            name: string;
          }>`select nspname as name from pg_namespace where nspname like 'ws\_%'`.execute(
            next.owner,
          )
        ).rows.map((row) => row.name),
      );
      const missingTables = held.filter((row) => !there.has(row.id)).length;
      const missingSchemas = new Set(
        held.map((row) => workspaceSchema(row.workspace_id)).filter((one) => !schemas.has(one)),
      ).size;
      if (missingTables > 0 || missingSchemas > 0) {
        throw conflict(
          `${ids.length === 1 ? "1 tenant keeps its" : `${ids.length} tenants keep their`} tables under "${name}", and that database does not hold them (${missingTables} tables and ${missingSchemas} workspaces missing). Restore a copy of the tenants' database there first, or move the tenants.`,
        );
      }
    };

    app.put(
      "/instance/database-locations/:name",
      {
        config: { access: access.instance("instance:write") },
        schema: {
          summary: "Register a dedicated database, change its address, or change its description",
          description:
            "Without `connectionString`, only the description of a database already registered is " +
            "changed, and nothing is connected to. " +
            "Volvel connects first, and prepares the database: a catalog of custom " +
            "tables and a restricted sign-in for row requests. The user given must own the " +
            "database and be allowed to create roles. The address is stored encrypted. " +
            "Changing the address of a registered name is for an operator signed in to the " +
            "console: an API key is refused with 403. When tenants use the name, a new address " +
            "that reaches the same database (the old and the new server both answer, with the " +
            "same Postgres system identifier and database name) is saved as it is. Any other " +
            "address needs a `reason`, and every tenant there gets an entry in its audit log. " +
            "Pointing the name at a database that does not hold each tenant's tables and " +
            "workspaces is refused with 409.",
          tags: ["instance"],
          params: Params,
          body: Type.Object({
            connectionString: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 2000,
                description:
                  "postgres://user:password@host:5432/database. Needed to register a name; left out, the address stays and only the description changes.",
              }),
            ),
            description: Type.Optional(Type.String({ maxLength: 500 })),
            reason: Type.Optional(
              Type.String({
                maxLength: REASON_MAX,
                description:
                  "Why tenants' tables are read from another database now. Needed when tenants use the name and the new address does not reach the same database. Each tenant's admins see it in their audit log.",
              }),
            ),
          }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        if (body.connectionString === undefined) {
          const known = await db
            .selectFrom("database_location")
            .select("name")
            .where("name", "=", params.name)
            .executeTakeFirst();
          if (!known) {
            throw badRequest(
              `"${params.name}" is not registered yet: give its connection string, postgres://user:password@host/database.`,
            );
          }
          if (body.description === undefined) {
            throw badRequest("Send a description, a connection string, or both.");
          }
          const description = body.description;
          await ctx.mutate(async (trx, audit) => {
            await trx
              .updateTable("database_location")
              .set({ description, updated_at: new Date() })
              .where("name", "=", params.name)
              .execute();
            await audit({
              action: "database_location.described",
              targetType: "database_location",
              targetId: null,
              details: { name: params.name, description },
            });
          });
          return reply.code(204).send(null);
        }
        const connectionString = body.connectionString;
        let address: ReturnType<typeof shown>;
        try {
          if (!/^postgres(ql)?:$/.test(new URL(connectionString).protocol)) throw new Error();
          address = shown(connectionString);
        } catch {
          throw badRequest(
            "The connection string must look like postgres://user:password@host/database.",
          );
        }
        // What the name points at now, when it is registered: a change of address is what
        // differs from it. The same address again changes nothing about where tenants are.
        const known = await db
          .selectFrom("database_location")
          .select("connection_encrypted")
          .where("name", "=", params.name)
          .executeTakeFirst();
        let before: string | null = null;
        if (known) {
          try {
            before = kernel.vault.openForInstance(
              `database-location:${params.name}`,
              known.connection_encrypted,
            );
          } catch {
            before = null;
          }
        }
        const moves = known !== undefined && before !== connectionString;
        if (moves && !signedInOperator(ctx.principal)) {
          throw forbiddenBecause(
            `Only an operator signed in to the console can change the address of "${params.name}". An API key can register a location, change its description or remove it.`,
          );
        }
        const tenantIds = moves
          ? (
              await sql<{ id: string }>`
                select id from tenant where data_location ->> 'ref' = ${params.name} order by id
              `.execute(db)
            ).rows.map((row) => row.id)
          : [];
        // The platform's own database is not a place for tables of their own, and one database
        // under two names would give its tenants two shares of one set of connections.
        const identity = await within(PROOF_MS, kernel.data.identify(connectionString));
        if (identity !== null) {
          const own = await sql<{ id: string }>`
            select (select system_identifier::text from pg_control_system()) || '/' || current_database() as id
          `.execute(kernel.db);
          if (own.rows[0]?.id === identity) {
            throw badRequest(
              "That is this instance's own database. Register a different database for tenants' tables.",
            );
          }
          const others = await db
            .selectFrom("database_location")
            .select(["name", "connection_encrypted"])
            .where("name", "!=", params.name)
            .execute();
          for (const other of others) {
            const reached = await Promise.resolve()
              .then(() =>
                kernel.data.identify(
                  kernel.vault.openForInstance(
                    `database-location:${other.name}`,
                    other.connection_encrypted,
                  ),
                ),
              )
              .catch(() => null);
            if (reached === identity) {
              throw badRequest(
                `That is the database "${other.name}" already reaches. Change "${other.name}" instead, or use another database.`,
              );
            }
          }
        }
        // Prove it works, and prepare it, before any tenant is pointed at it.
        const store = await kernel.data.connect(connectionString).catch((error: Error) => {
          throw badRequest(`That database could not be prepared. ${error.message}`);
        });
        // Tenants read their rows from wherever the name points. A new address keeps them in
        // place when both servers answer now and say they are one database: a new host name,
        // or a replica that took over. Anything else is said, with its reason, to every tenant.
        let reason: string | null = null;
        let sameDatabase = false;
        try {
          if (tenantIds.length > 0) {
            const old =
              before === null ? null : await within(PROOF_MS, kernel.data.identify(before));
            sameDatabase = identity !== null && old !== null && old === identity;
            if (!sameDatabase) {
              reason = body.reason?.trim() ?? "";
              if (reason === "") throw reasonNeeded(params.name, tenantIds.length, old !== null);
              await requireCatalogOfTenants(store, params.name, tenantIds);
            }
          }
        } finally {
          await store.close();
        }
        const from = before === null ? null : shown(before);
        await ctx.mutate(async (trx, audit) => {
          // A tenant placed on the name while this was checked is told too, or the change waits.
          const placed = moves
            ? (
                await sql<{ id: string }>`
                  select id from tenant where data_location ->> 'ref' = ${params.name} order by id
                `.execute(trx)
              ).rows.map((row) => row.id)
            : [];
          if (!sameDatabase && reason === null && placed.length > 0) {
            throw reasonNeeded(params.name, placed.length, false);
          }
          const sealed = kernel.data.seal(params.name, connectionString);
          await trx
            .insertInto("database_location")
            .values({
              name: params.name,
              description: body.description ?? "",
              connection_encrypted: sealed,
            })
            .onConflict((oc) =>
              oc.column("name").doUpdateSet({
                connection_encrypted: sealed,
                ...(body.description !== undefined ? { description: body.description } : {}),
                updated_at: new Date(),
              }),
            )
            .execute();
          await audit({
            action: "database_location.set",
            targetType: "database_location",
            targetId: null,
            details: {
              name: params.name,
              ...address,
              ...(moves && from ? { from } : {}),
              ...(placed.length > 0
                ? { tenants: placed.length, sameDatabase, ...(reason ? { reason } : {}) }
                : {}),
            },
          });
          // Each tenant on it is told in its own log: its rows are read from there now.
          if (reason !== null) {
            for (const tenantId of placed) {
              await audit({
                action: "database_location.address_changed",
                targetType: "database_location",
                targetId: null,
                tenantId,
                details: { name: params.name, ...address, ...(from ? { from } : {}), reason },
              });
            }
          }
        });
        await kernel.data.forget(params.name);
        return reply.code(204).send(null);
      },
    );

    app.delete(
      "/instance/database-locations/:name",
      {
        config: { access: access.instance("instance:write") },
        schema: {
          summary: "Remove a dedicated database from this instance",
          description:
            "Refused while a tenant keeps its tables there. Nothing in the database is touched.",
          tags: ["instance"],
          params: Params,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.mutate(async (trx, audit) => {
          const used = await sql`
            select 1 from tenant where data_location ->> 'ref' = ${params.name} limit 1
          `.execute(trx);
          if (used.rows.length > 0) {
            throw conflict(
              "A tenant keeps its tables in this database. Move or delete the tenant first.",
            );
          }
          const removed = await trx
            .deleteFrom("database_location")
            .where("name", "=", params.name)
            .executeTakeFirst();
          if (removed.numDeletedRows === 0n) throw notFound(`The database location ${params.name}`);
          await audit({
            action: "database_location.removed",
            targetType: "database_location",
            targetId: null,
            details: { name: params.name },
          });
        });
        await kernel.data.forget(params.name);
        return reply.code(204).send(null);
      },
    );
  };
}
