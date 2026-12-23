import type { IncomingMessage } from "node:http";
import type {
  FastifyPluginAsyncTypebox,
  TypeBoxTypeProvider,
} from "@fastify/type-provider-typebox";
import type { SourceConnectorName } from "@volvel/manifest";
import type { FastifyReply } from "fastify";
import { type Static, Type } from "typebox";
import { CredentialSet, credentialSetters } from "../kernel/credentials.js";
import { MAX_CERTIFICATE_BYTES } from "../kernel/data/entra.js";
import { keepBodies, keptNumbers, refuseRounded, sayRounded } from "../kernel/data/exact-json.js";
import {
  MAX_FILE_BYTES,
  mayReadFile,
  namedFiles,
  namingOf,
  readFile,
  storeFile,
  toStoredFile,
} from "../kernel/data/files.js";
import { forgetHealth } from "../kernel/data/health.js";
import {
  deleteRow,
  findRows,
  getRow,
  insertRows,
  refuseChangedSince,
  updateRow,
} from "../kernel/data/rows.js";
import { bindSourceAs, checkSourceAs } from "../kernel/data/source-binding.js";
import { poolSaid } from "../kernel/data/source-descriptions.js";
import {
  poolPresence,
  refuseWriteThroughWorkers,
  tablesReadByWorkers,
} from "../kernel/data/source-reach.js";
import { closeUnboundFindings } from "../kernel/data/source-versions.js";
import {
  boundConnector,
  checkSourceConfig,
  closeSource,
  declaredConnector,
  POOL_NAME,
  onSource as runOnSource,
  type SourceConfig,
  setUpAgainWords,
  sourceConfigIssues,
  sourceCopyFacts,
  sourceTable,
  sourceTableCounts,
  sourceTables,
  type TableCounts,
} from "../kernel/data/sources.js";
import { sqlserverReadNote } from "../kernel/data/sources-sqlserver.js";
import { badRequest, conflict, notFound } from "../kernel/errors.js";
import { arrivingManifests } from "../kernel/execution/arriving.js";
import { access, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { UUID } from "../kernel/pages/locate.js";
import {
  nearSearch,
  pageOf,
  SEARCH_CANDIDATES,
  SearchPageQuery,
  searchPage,
} from "../pagination.js";
import { CopyFactsFields } from "./copy-facts.js";
import { parseRowsQuery, RowsPage, RowsQuery, toRowsPage, WildParams, wildPath } from "./data.js";
import {
  AnyObject,
  Id,
  isoOrNull,
  NoContent,
  NullableTime,
  pageArgs,
  ROW_CHANGE_BYTES,
  RowChange,
  Time,
  toPage,
  WorkspaceParams,
} from "./shared.js";

/** The kinds of database a data source can be: `SOURCE_CONNECTOR_NAMES` (@volvel/manifest). */
const SourceConnectorType = Type.Union([
  Type.Literal("postgres"),
  Type.Literal("mysql"),
  Type.Literal("sqlserver"),
]);
// The list above is the manifest's, word for word: a fourth kind fails to compile here.
const sameKinds: [SourceConnectorName] extends [Static<typeof SourceConnectorType>]
  ? [Static<typeof SourceConnectorType>] extends [SourceConnectorName]
    ? true
    : never
  : never = true;
void sameKinds;

/** Who reaches a data source (decision 0024 §1). */
const SourceReachType = Type.Union([Type.Literal("instance"), Type.Literal("workers")]);

/** A pool a binding may name (decision 0024 §1): as a worker's pool is named, not `default`. */
const PoolName = Type.String({ pattern: POOL_NAME.source, minLength: 1, maxLength: 63 });

/** A table of the source as the source names it: it is looked up in the source's own list before it is used. */
const TableName = Type.String({ minLength: 1, maxLength: 63 });
const SourceRowsParams = Type.Object({ t: Id, w: Id, table: TableName, "*": Type.String() });
const SourceRowParams = Type.Object({
  t: Id,
  w: Id,
  table: TableName,
  key: Type.String({ maxLength: 200 }),
  "*": Type.String(),
});

const StoredFile = Type.Object({
  id: Id,
  name: Type.String(),
  contentType: Type.String(),
  sizeBytes: Type.Integer(),
  createdAt: Time,
});

/** A file as the list gives it: with the tables whose rows hold it. */
const ListedFile = Type.Object({
  ...StoredFile.properties,
  namedBy: Type.Array(
    Type.Object({
      table: Type.String(),
      column: Type.String(),
      rows: Type.Union([Type.Integer(), Type.Null()], {
        description: "How many rows hold it. Null when the table could not be read just now.",
      }),
    }),
    { description: "The tables whose rows name the file. Empty when no row does." },
  ),
});

export function sourceRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    keepBodies(app);
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";

    /** Runs something against a bound source, turning its refusals into answers the caller can act on. */
    const onSource = <T>(
      params: { t: string; w: string },
      path: string,
      run: Parameters<typeof runOnSource<T>>[4],
      /** For a source only workers reach: a person who went away leaves no read behind. */
      raw?: { socket: { destroyed: boolean } },
    ) =>
      runOnSource(
        kernel,
        db,
        { tenantId: params.t, workspaceId: params.w },
        path,
        run,
        raw ? { gone: () => raw.socket.destroyed } : {},
      );

    /** What the definition at `path` declares: deployed, else arriving with the next promotion. */
    const connectorDeclared = async (workspaceId: string, path: string) => {
      // The definition at the binding's own exact path: a binding is kept by its path, and is
      // checked against what is declared at that path now, never a former one.
      const deployed = await db
        .selectFrom("resource")
        .select("body")
        .where("workspace_id", "=", workspaceId)
        .where("kind", "=", "data_source")
        .where("path", "=", path)
        .executeTakeFirst();
      if (deployed) return declaredConnector(deployed.body);
      const coming = (await arrivingManifests(kernel, db, workspaceId)).find(
        (one) => one.kind === "data_source" && one.path === path,
      );
      return coming ? declaredConnector(coming.body) : undefined;
    };

    // ----- Bindings -----

    app.post(
      `${base}/data-source-checks/*`,
      {
        config: { access: access.workspace("data_source:read") },
        schema: {
          summary: "Reach a bound data source now, and keep how it went",
          description:
            "Asks the source the smallest question there is. An unreachable source is an " +
            "answer with `ok` false, not an error. A source reached only by workers is asked by " +
            "a worker of its pool, and the request waits for it, up to 30 seconds (decision " +
            "0024): with no worker of the pool online, it is answered at once with `503 no_worker`.",
          tags: ["data sources"],
          params: WildParams,
          response: {
            200: Type.Object({
              ok: Type.Boolean(),
              problem: Type.Union([Type.String(), Type.Null()]),
              latencyMs: Type.Union([Type.Integer(), Type.Null()]),
              checkedAt: Time,
            }),
          },
        },
      },
      async ({ ctx, params, raw }) => {
        const path = wildPath(params);
        const bound = await db
          .selectFrom("data_source_binding")
          .select("id")
          .where("workspace_id", "=", params.w)
          .where("path", "=", path)
          .executeTakeFirst();
        if (!bound) throw notFound("A binding for the data source");
        const result = await checkSourceAs(
          kernel,
          (change) => ctx.mutate(change),
          { tenantId: params.t, workspaceId: params.w, path },
          // A person who went away while a worker was asked leaves no task behind.
          { gone: () => raw.socket.destroyed },
        );
        return result;
      },
    );

    app.get(
      `${base}/data-source-bindings`,
      {
        config: { access: access.workspace("data_source:read") },
        schema: {
          summary: "External data sources in a workspace and where each one points",
          description: "A password is never returned, only whether one is set.",
          tags: ["data sources"],
          params: WorkspaceParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  path: Type.String(),
                  description: Type.String(),
                  defined: Type.Boolean(),
                  arrives: Type.Boolean({
                    description:
                      "Declared by a workspace linked to this one, and not deployed here yet: it " +
                      "arrives with the next promotion, and can be set up here before.",
                  }),
                  bound: Type.Boolean(),
                  connector: Type.Union([SourceConnectorType, Type.Null()], {
                    description:
                      "The kind of database its binding here was set up for. Null when it is not bound.",
                  }),
                  declaredConnector: Type.Union([SourceConnectorType, Type.Null()], {
                    description:
                      "The kind of database its definition declares, deployed or arriving. Null when nothing declares it.",
                  }),
                  setUpAgain: Type.Union([Type.String(), Type.Null()], {
                    description:
                      "Why its binding is not used until it is set up again: it was made for another kind of database than the definition now declares. Null when it is usable.",
                  }),
                  config: Type.Union([AnyObject, Type.Null()]),
                  hasPassword: Type.Boolean(),
                  ...CredentialSet,
                  updatedAt: NullableTime,
                  reach: Type.Union([SourceReachType, Type.Null()], {
                    description:
                      "Who reaches it here: `instance`, Volvel itself, or `workers`, only a worker of its pool, through tasks, read-only (decision 0024). Null when it is not bound.",
                  }),
                  pool: Type.Union([Type.String(), Type.Null()], {
                    description:
                      "The pool its binding here names. Null: its definition's `worker:`, else the default pool.",
                  }),
                  readBy: Type.Object(
                    {
                      pool: Type.Union([Type.String(), Type.Null()], {
                        description: "Null for the default pool.",
                      }),
                      by: Type.Union([
                        Type.Literal("binding"),
                        Type.Literal("definition"),
                        Type.Literal("default"),
                      ]),
                    },
                    {
                      description:
                        "The pool of workers that reads it here, and who names that pool: its binding, its definition's `worker:`, or neither.",
                    },
                  ),
                  workers: Type.Union(
                    [
                      Type.Object({
                        online: Type.Boolean({
                          description:
                            "A worker of its pool was seen in the last minute, or the instance starts the default pool's.",
                        }),
                        lastSeenAt: NullableTime,
                        count: Type.Integer({
                          description: "How many workers of its pool were seen in the last minute.",
                        }),
                        managed: Type.Boolean({
                          description:
                            "Its pool is the default one, and the instance starts its workers when there is work.",
                        }),
                      }),
                      Type.Null(),
                    ],
                    {
                      description:
                        "For a source reached by workers: whether a worker of its pool is online to read it. Null otherwise.",
                    },
                  ),
                  health: Type.Union([
                    Type.Object(
                      {
                        ok: Type.Boolean(),
                        state: Type.Union(
                          [Type.Literal("ok"), Type.Literal("failing"), Type.Literal("unknown")],
                          {
                            description:
                              "`unknown`: the last check was not made, as no worker took it. `ok` and `problem` are then what the check before found.",
                          },
                        ),
                        problem: Type.Union([Type.String(), Type.Null()]),
                        latencyMs: Type.Union([Type.Integer(), Type.Null()]),
                        checkedAt: Time,
                      },
                      { description: "The last time it was reached, on a schedule or on request." },
                    ),
                    Type.Null(),
                  ]),
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const definitions = await db
          .selectFrom("resource")
          .select(["path", "body"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "data_source")
          .execute();
        const bindings = await db
          .selectFrom("data_source_binding")
          .selectAll()
          .where("workspace_id", "=", params.w)
          .execute();
        const setBy = await credentialSetters(db, bindings);
        // What the next promotion brings, which production is set up for before it arrives.
        const arrives = (await arrivingManifests(kernel, db, params.w)).filter(
          (one) => one.kind === "data_source" && !definitions.some((row) => row.path === one.path),
        );
        const paths = [
          ...new Set([...definitions, ...bindings, ...arrives].map((row) => row.path)),
        ].sort();
        const checks = await db
          .selectFrom("health_check")
          .selectAll()
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "data_source")
          .execute();
        const at = { tenantId: params.t, workspaceId: params.w };
        const pools = new Map(
          await Promise.all(
            paths.map(async (path) => [path, await poolSaid(db, params.w, path)] as const),
          ),
        );
        // Whether a worker is online to read each source only workers reach, by its pool.
        const presence = new Map<string | null, Awaited<ReturnType<typeof poolPresence>>>();
        for (const binding of bindings) {
          if (binding.reach !== "workers") continue;
          const pool = pools.get(binding.path)?.pool ?? null;
          if (!presence.has(pool)) presence.set(pool, await poolPresence(kernel, at, pool));
        }
        return {
          items: paths.map((path) => {
            const coming = arrives.find((row) => row.path === path);
            const deployed = definitions.find((row) => row.path === path);
            const definition = (deployed?.body ?? coming?.body) as
              | { description?: string }
              | undefined;
            const binding = bindings.find((row) => row.path === path);
            const check = binding ? checks.find((row) => row.path === path) : undefined;
            const declared = definition ? declaredConnector(definition) : null;
            const bound = binding ? boundConnector(binding) : null;
            const readBy = pools.get(path) ?? { pool: null, by: "default" as const };
            const online = binding?.reach === "workers" ? presence.get(readBy.pool) : undefined;
            return {
              path,
              description: definition?.description ?? "",
              defined: deployed !== undefined,
              arrives: coming !== undefined,
              bound: binding !== undefined,
              connector: bound,
              declaredConnector: declared,
              // Only the deployed definition refuses a binding; an arriving one is said on promotion.
              setUpAgain:
                bound && deployed && declared && bound !== declared
                  ? setUpAgainWords(path, bound, declared)
                  : null,
              config: binding?.config ?? null,
              hasPassword: Boolean(binding?.credential),
              ...setBy(binding),
              updatedAt: isoOrNull(binding?.updated_at ?? null),
              reach: binding?.reach ?? null,
              pool: binding?.pool ?? null,
              readBy: { pool: readBy.pool, by: readBy.by },
              workers: online
                ? {
                    online: online.online,
                    lastSeenAt: isoOrNull(online.lastSeenAt),
                    count: online.count,
                    managed: online.managed,
                  }
                : null,
              health: check
                ? {
                    ok: check.ok,
                    state: check.state ?? (check.ok ? ("ok" as const) : ("failing" as const)),
                    problem: check.problem,
                    latencyMs: check.latency_ms,
                    checkedAt: check.checked_at.toISOString(),
                  }
                : null,
            };
          }),
        };
      },
    );

    app.put(
      `${base}/data-source-bindings/*`,
      {
        config: { access: access.workspace("data_source:write") },
        schema: {
          summary: "Bind an external database in this workspace",
          description:
            "`config` is checked against the settings of the kind of database it is for: `connector`, else what the data source's definition declares, else `postgres`. A `postgres` binding takes host, port, database, user, schema and ssl; `mysql` host, port, database, user and tls; `sqlserver` host, port, database, schema, signIn and tls. The port is stored written out. A SQL Server's `signIn` is a SQL login (`sql-login`, with `user`), a Microsoft Entra service principal (`entra-secret` or `entra-certificate`, with `tenantId` and `clientId`; a certificate's thumbprint and end date are read from it), or the worker's own Azure identity (`azure-identity`, with the `clientId` of a user-assigned one), which only a binding reached by workers takes (decision 0025). Leave `password` out to keep the stored one, when the kind of database, host, port, user, way of signing in and Entra tenant are the same and encryption is not weakened; otherwise the stored one is dropped, and `hasPassword` is then false. Send null to remove it. " +
            "`reach` and `pool` say who reaches it (decision 0024): left out, they stay as they are (a new binding: `instance`, and its definition's pool). With `reach: workers`, Volvel never connects to it: its Test, health and tables go through a worker of the pool, and it is read-only. Changing either closes Volvel's connection to it and forgets its health; turning `workers` on asks a worker to read its tables.",
          tags: ["data sources"],
          params: WildParams,
          body: Type.Object({
            connector: Type.Optional(
              Type.Union(SourceConnectorType.anyOf, {
                description:
                  "The kind of database it is. Left out: what the definition declares, deployed or arriving with the next promotion.",
              }),
            ),
            config: AnyObject,
            password: Type.Optional(
              Type.Union(
                [Type.String({ minLength: 1, maxLength: MAX_CERTIFICATE_BYTES }), Type.Null()],
                {
                  description:
                    "The sign-in's one secret: a password (at most 1,000 characters); for a SQL Server signed in to as a Microsoft Entra service principal, its client secret, or its certificate and unencrypted private key as PEM (at most 16 KB). Never for the worker's Azure identity.",
                },
              ),
            ),
            reach: Type.Optional(
              Type.Union(SourceReachType.anyOf, {
                description:
                  "Who reaches it: `instance` (Volvel itself) or `workers` (only a worker of its pool, read-only).",
              }),
            ),
            pool: Type.Optional(
              Type.Union([PoolName, Type.Null()], {
                description:
                  "The pool of workers that reads it in this workspace, over its definition's `worker:`. Null: the definition's, else the default pool.",
              }),
            ),
          }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath(params);
        const connector: SourceConnectorName =
          body.connector ?? (await connectorDeclared(params.w, path)) ?? "postgres";
        checkSourceConfig(sourceConfigIssues(connector, body.config, "/body/config"));
        const config = body.config as unknown as SourceConfig;
        if (body.pool === "default") {
          throw badRequest(
            'The default pool is the one a binding names by leaving `pool` out or null: "default" is not a pool of its own.',
          );
        }
        await bindSourceAs(
          kernel,
          (change) => ctx.mutate(change),
          { tenantId: params.t, workspaceId: params.w, path },
          config,
          body.password,
          connector,
          {
            reach: body.reach,
            pool: body.pool,
            askedBy: ctx.principal.type === "member" ? ctx.principal.id : null,
          },
        );
        return reply.code(204).send(null);
      },
    );

    app.delete(
      `${base}/data-source-bindings/*`,
      {
        config: { access: access.workspace("data_source:write") },
        schema: {
          summary: "Remove a data source's binding",
          description: "The data source is no longer bound in this workspace. Audited.",
          tags: ["data sources"],
          params: WildParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const path = wildPath(params);
        const removed = await ctx.mutate(async (trx, audit) => {
          const row = await trx
            .deleteFrom("data_source_binding")
            .where("workspace_id", "=", params.w)
            .where("path", "=", path)
            .returning("id")
            .executeTakeFirst();
          if (!row) throw notFound("The data source binding");
          await forgetHealth(trx, params.w, path, "data_source");
          // What was found of its tables no longer stands: nothing reads it here (decision 0026 §6).
          await closeUnboundFindings(trx, params.w, path);
          await audit({
            action: "data_source.unbound",
            targetType: "data_source",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
          });
          return row.id;
        });
        await closeSource(removed);
        return reply.code(204).send(null);
      },
    );

    // ----- A source's tables and rows -----

    app.get(
      `${base}/data-source-tables/*`,
      {
        config: { access: access.workspace("data_source:read") },
        schema: {
          summary: "The tables of a bound data source",
          description:
            "The tables the data source lists, read from the source itself. For a source reached only by workers (decision 0024), the tables as a worker of its pool last read them, with `describedAt`: nothing is read from the source by this call, and every table is read-only. Ask for them to be read again with `POST …/data-source-reads/*`.",
          tags: ["data sources"],
          params: WildParams,
          response: {
            200: Type.Object({
              reach: SourceReachType,
              pool: Type.Union([Type.String(), Type.Null()], {
                description: "The pool of workers that reads it here. Null for the default pool.",
              }),
              describedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()], {
                description:
                  "For a source reached only by workers: when a worker last read its tables. Null when none has, and for a source Volvel reads itself, whose tables are read now.",
              }),
              note: Type.Optional(
                Type.String({
                  description:
                    "What the source's page says of how its copies are read, when there is something to say: a SQL Server database that allows no snapshot read, whose copies may mix rows changed during them.",
                }),
              ),
              items: Type.Array(
                Type.Object({
                  name: Type.String(),
                  key: Type.Union([Type.String(), Type.Null()], {
                    description:
                      "The column that identifies a row: the primary key's, or a unique column that is never empty. Without one, rows cannot be changed.",
                  }),
                  writes: Type.Object(
                    {
                      insert: Type.Boolean(),
                      update: Type.Boolean(),
                      delete: Type.Boolean(),
                    },
                    {
                      description:
                        "What the data source's user may do to the table's rows, as the source grants it. A read-only session may do none.",
                    },
                  ),
                  readOnly: Type.Optional(
                    Type.String({
                      description: "Why its rows cannot be written, when none may be.",
                    }),
                  ),
                  columns: Type.Array(
                    Type.Object({
                      name: Type.String(),
                      type: Type.String(),
                      required: Type.Boolean(),
                      hasDefault: Type.Boolean({
                        description:
                          "The database fills the column in when a row is added without it (a default, a sequence, an identity).",
                      }),
                      writable: Type.Boolean(),
                    }),
                  ),
                  ...CopyFactsFields,
                }),
              ),
            }),
          },
        },
      },
      async ({ params }) => {
        const path = wildPath(params);
        const at = { tenantId: params.t, workspaceId: params.w };
        const binding = await db
          .selectFrom("data_source_binding")
          .select("reach")
          .where("workspace_id", "=", params.w)
          .where("path", "=", path)
          .executeTakeFirst();
        const { pool } = await poolSaid(db, params.w, path);
        // Never opened here: what a worker last read, kept until read again (decision 0024 §5).
        if (binding?.reach === "workers") {
          const read = await tablesReadByWorkers(db, at, path);
          return {
            reach: "workers" as const,
            pool,
            describedAt: read.describedAt?.toISOString() ?? null,
            items: read.items,
          };
        }
        const { tables, counts, note } = await onSource(params, path, async (source) => ({
          tables: await sourceTables(source.db, source.schema),
          // How many rows each holds, from the catalog, and its time columns (#672). A catalog
          // that will not say leaves the tables listed, uncounted.
          counts: await sourceTableCounts(source.db, source.schema).catch(
            () => new Map<string, TableCounts>(),
          ),
          // A SQL Server that allows no snapshot read: its copies may mix rows (decision 0023 §5).
          note: source.connector === "sqlserver" ? await sqlserverReadNote(source.db) : undefined,
        }));
        return {
          ...(note ? { note } : {}),
          reach: "instance" as const,
          pool,
          describedAt: null,
          items: tables.map((table) => ({
            name: table.name,
            key: table.key,
            writes: table.writes ?? { insert: false, update: false, delete: false },
            ...(table.readOnly ? { readOnly: table.readOnly } : {}),
            columns: table.columns.map(({ name, type, required, hasDefault, writable }) => ({
              name,
              type,
              required,
              hasDefault,
              writable,
            })),
            ...sourceCopyFacts(table, counts.get(table.name)),
          })),
        };
      },
    );

    app.get(
      `${base}/source-rows/:table/*`,
      {
        config: { access: access.workspace("data_source:read") },
        schema: {
          summary: "Rows of a table in a data source",
          description:
            "Rows read from the source system, a page at a time. For a source only workers reach, each page is read by a worker of its pool, read-only, and shared for 30 seconds with identical reads: `503 no_worker` at once when no worker of the pool is online, else after 30 seconds untaken; `409 source_changed` when a table or column is gone since its tables were read. Such a page holds at most 200 rows and 256 KB, and may end early: `nextCursor` carries on.",
          tags: ["data sources"],
          params: SourceRowsParams,
          querystring: RowsQuery,
          response: { 200: RowsPage },
        },
      },
      async ({ params, query, raw }) => {
        const path = wildPath(params);
        const asked = parseRowsQuery(query);
        return toRowsPage(
          await onSource(
            params,
            path,
            async (source) =>
              findRows(
                source.db,
                await sourceTable(source.db, source.schema, path, params.table),
                asked,
              ),
            raw,
          ),
        );
      },
    );

    app.post(
      `${base}/source-rows/:table/*`,
      {
        config: { access: access.workspace("data_source:write") },
        schema: {
          summary: "Insert rows into a table in a data source",
          description:
            "Writes to the source system, if the binding lets it. Not written to the audit log: the rows are the source system's, not Volvel's.",
          tags: ["data sources"],
          params: SourceRowsParams,
          body: AnyObject,
          response: { 201: Type.Object({ items: Type.Array(AnyObject) }) },
        },
      },
      async ({ ctx, params, body, raw }, reply) => {
        const path = wildPath(params);
        const batch = Array.isArray(body.rows) && Object.keys(body).length === 1;
        const rows = batch ? (body.rows as unknown[]) : [body];
        if (rows.length === 0 || rows.length > 1000)
          throw badRequest("Send between 1 and 1,000 rows.");
        await refuseWriteThroughWorkers(db, { tenantId: params.t, workspaceId: params.w }, path);
        const items = await onSource(params, path, async (source) => {
          const target = await sourceTable(source.db, source.schema, path, params.table);
          refuseRounded(raw, target, batch ? "rows" : "row");
          return insertRows(source.db, target, rows, { principalId: null, all: true });
        });
        ctx.mutated = true;
        return reply.code(201).send({ items });
      },
    );

    app.get(
      `${base}/source-row/:table/:key/*`,
      {
        config: { access: access.workspace("data_source:read") },
        schema: {
          summary: "One row of a table in a data source",
          description: "The row with the given key, read from the source system.",
          tags: ["data sources"],
          params: SourceRowParams,
          response: { 200: AnyObject },
        },
      },
      async ({ params, raw }, reply) => {
        const path = wildPath(params);
        const row = await onSource(
          params,
          path,
          async (source) =>
            getRow(
              source.db,
              await sourceTable(source.db, source.schema, path, params.table),
              params.key,
            ),
          raw,
        );
        sayRounded(reply, row);
        return row;
      },
    );

    /** Changes a row of a source. With `from`, only if it still holds what the change was made from. */
    const changeSourceRow = async (
      raw: IncomingMessage,
      reply: FastifyReply,
      params: { t: string; w: string; table: string; key: string; "*": string },
      values: Record<string, unknown>,
      from?: Record<string, unknown>,
    ) => {
      const path = wildPath(params);
      // Not updateRowKeepingFiles: a source table has no file column. `platformType`
      // (kernel/data/sources.ts) maps a source's column types to text, number, json and the
      // like, never "file", and the files Volvel stores are named only by a workspace table's
      // file column. A source's own file reference is plain text to Volvel, not a file it keeps.
      await refuseWriteThroughWorkers(db, { tenantId: params.t, workspaceId: params.w }, path);
      const numbers = keptNumbers();
      const row = await onSource(params, path, async (source) => {
        const target = await sourceTable(source.db, source.schema, path, params.table);
        refuseRounded(raw, target, from ? "values" : "row");
        if (!from) return updateRow(source.db, target, params.key, values, numbers.onNumbers);
        // One transaction: the row that was compared is the row that is changed.
        return source.db.transaction().execute(async (trx) => {
          await refuseChangedSince(trx, target, params.key, values, from, raw);
          return updateRow(trx, target, params.key, values, numbers.onNumbers);
        });
      });
      sayRounded(reply, row);
      numbers.say(reply);
      return row;
    };

    app.patch(
      `${base}/source-row/:table/:key/*`,
      {
        config: { access: access.workspace("data_source:write") },
        schema: {
          summary: "Change a row in a data source",
          description:
            "Writes to the source system, if the binding lets it. Not written to the audit log: the rows are the source system's, not Volvel's.",
          tags: ["data sources"],
          params: SourceRowParams,
          body: AnyObject,
          response: { 200: AnyObject },
        },
      },
      async ({ ctx, params, body, raw }, reply) => {
        const row = await changeSourceRow(raw, reply, params, body);
        ctx.mutated = true;
        return row;
      },
    );

    app.post(
      `${base}/source-row-changes/:table/:key/*`,
      {
        bodyLimit: ROW_CHANGE_BYTES,
        config: { access: access.workspace("data_source:write") },
        schema: {
          summary: "Change a row in a data source, unless someone else changed the same values",
          description:
            "As the change of a source's row, and it says in `from` the value that each column had " +
            "when it was read. If one of them holds another value now, nothing is saved, and the " +
            "answer is 409 `row_changed`, whose `errors` name the columns.",
          tags: ["data sources"],
          params: SourceRowParams,
          body: RowChange,
          response: { 200: AnyObject },
        },
      },
      async ({ ctx, params, body, raw }, reply) => {
        const row = await changeSourceRow(raw, reply, params, body.values, body.from);
        ctx.mutated = true;
        return row;
      },
    );

    app.delete(
      `${base}/source-row/:table/:key/*`,
      {
        config: { access: access.workspace("data_source:write") },
        schema: {
          summary: "Delete a row in a data source",
          description:
            "Deletes in the source system, if the binding lets it. Not written to the audit log: the rows are the source system's, not Volvel's.",
          tags: ["data sources"],
          params: SourceRowParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        const path = wildPath(params);
        await refuseWriteThroughWorkers(db, { tenantId: params.t, workspaceId: params.w }, path);
        await onSource(params, path, async (source) =>
          deleteRow(
            source.db,
            await sourceTable(source.db, source.schema, path, params.table),
            params.key,
          ),
        );
        ctx.mutated = true;
        return reply.code(204).send(null);
      },
    );

    // ----- Files -----

    app.get(
      `${base}/files`,
      {
        config: { access: access.workspace("file:read") },
        schema: {
          summary: "Files stored in a workspace, newest first",
          description:
            "Every file of the workspace, so it also needs `data_all:read`. A person who only has `file:read` gets a file by its ID, through a row they may read or because they uploaded it. " +
            "Each file says which tables name it (`namedBy`): a file that a row names cannot be deleted. " +
            "`nextCursor` is given while there are more: send it back as `cursor`. `search` finds a name as typed or spelled nearly so, the best matches first.",
          tags: ["files"],
          params: WorkspaceParams,
          querystring: SearchPageQuery,
          response: { 200: pageOf(ListedFile) },
        },
      },
      async ({ ctx, params, query }) => {
        await ctx.authorize("data_all:read", { tenantId: params.t, workspaceId: params.w });
        const args = pageArgs(query);
        if (args.after !== undefined && !UUID.test(args.after) && !query.search) {
          throw badRequest("The cursor is not valid.");
        }
        let found = db.selectFrom("file").selectAll().where("workspace_id", "=", params.w);
        // A search is narrowed in SQL, then ranked as the console matches (#733).
        let searched:
          | { rows: Awaited<ReturnType<typeof found.execute>>; key: () => string }
          | undefined;
        if (query.search) {
          const near = nearSearch(query.search, ["name"]);
          const candidates = await found
            .where(near.where)
            .orderBy(near.closeness, "desc")
            .orderBy("id", "desc")
            .limit(SEARCH_CANDIDATES)
            .execute();
          searched = searchPage(candidates, query.search, ["name"], args);
        } else if (args.after) found = found.where("id", "<", args.after);
        const rows =
          searched?.rows ??
          (await found
            .orderBy("id", "desc")
            .limit(args.limit + 1)
            .execute());
        const naming = await namingOf(
          kernel,
          params.t,
          rows.slice(0, args.limit).map((row) => row.id),
          params.w,
        );
        return toPage(rows, args, searched?.key ?? ((row) => row.id), (row) => ({
          ...toStoredFile(row),
          namedBy: naming.get(row.id) ?? [],
        }));
      },
    );

    // Uploads are the file's bytes as they are, whatever their type.
    await app.register(async (upload) => {
      upload.removeAllContentTypeParsers();
      upload.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) =>
        done(null, body),
      );
      upload.withTypeProvider<TypeBoxTypeProvider>().post(
        `${base}/files`,
        {
          bodyLimit: MAX_FILE_BYTES,
          config: { access: access.workspace("file:write") },
          schema: {
            summary: "Upload a file",
            description:
              "The request body is the file. Its type comes from the Content-Type header, its name from `name`.",
            tags: ["files"],
            consumes: ["application/octet-stream"],
            // Read as bytes, as sent: the schema says only that a body is taken.
            body: Type.Unknown(),
            params: WorkspaceParams,
            querystring: Type.Object({ name: Type.String({ minLength: 1, maxLength: 255 }) }),
            response: { 201: StoredFile },
          },
        },
        async ({ ctx, params, query, body, headers }, reply) => {
          const content = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
          if (content.length === 0)
            throw badRequest("The request has no body. Send the file's bytes.");
          const workspace = ctx.workspace as WorkspaceRef;
          const file = await ctx.mutate(async (trx, audit) => {
            const stored = await storeFile(kernel, trx, workspace, ctx.principal, {
              name: query.name,
              contentType: headers["content-type"] ?? "application/octet-stream",
              content,
            });
            await audit({
              action: "file.uploaded",
              targetType: "file",
              targetId: stored.id,
              tenantId: params.t,
              workspaceId: params.w,
              details: { name: stored.name, sizeBytes: stored.sizeBytes },
            });
            return stored;
          });
          return reply.code(201).send(file);
        },
      );
    });

    const FileParams = Type.Object({ t: Id, w: Id, id: Id });

    async function mayReadOrNotFound(
      ctx: RequestContext,
      params: { t: string; w: string },
      found: Awaited<ReturnType<typeof readFile>>,
    ) {
      const allowed = await mayReadFile(
        kernel,
        ctx,
        { tenantId: params.t, id: params.w },
        { id: found.file.id, createdBy: found.createdBy },
      );
      if (!allowed) throw notFound("The file");
    }

    app.get(
      `${base}/files/:id`,
      {
        config: { access: access.workspace("file:read") },
        schema: {
          summary: "A file's details",
          description:
            "A file the caller uploaded, or one that a row they may read names. Any other file is answered as not found. `data_all:read` gives every file.",
          tags: ["files"],
          params: FileParams,
          response: { 200: StoredFile },
        },
      },
      async ({ ctx, params }) => {
        const found = await readFile(kernel, db, params.w, params.id);
        await mayReadOrNotFound(ctx, params, found);
        return found.file;
      },
    );

    app.get(
      `${base}/files/:id/content`,
      {
        config: { access: access.workspace("file:read") },
        schema: {
          summary: "Download a file",
          description:
            "A file the caller uploaded, or one that a row they may read names. Any other file is answered as not found. `data_all:read` gives every file.",
          tags: ["files"],
          params: FileParams,
          response: { 200: Type.Unsafe<Buffer>({ type: "string", format: "binary" }) },
        },
      },
      async ({ ctx, params }, reply) => {
        const found = await readFile(kernel, db, params.w, params.id);
        await mayReadOrNotFound(ctx, params, found);
        const { file, content } = found;
        return (
          reply
            .header("content-type", file.contentType)
            // Never let a stored file be rendered as a page from the platform's own address.
            .header(
              "content-disposition",
              `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            )
            .header("x-content-type-options", "nosniff")
            // Opened on its own all the same, it has no origin and runs nothing.
            .header("content-security-policy", "default-src 'none'; sandbox")
            .send(content)
        );
      },
    );

    app.delete(
      `${base}/files/:id`,
      {
        config: { access: access.workspace("file:write") },
        schema: {
          summary: "Delete a file",
          description:
            "Needs `file:write` and `data_all:write`. Refused while a row names the file: change or delete the row first. A file that rows named before is kept for the audit log's period and goes with its history.",
          tags: ["files"],
          params: FileParams,
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await ctx.authorize("data_all:write", { tenantId: params.t, workspaceId: params.w });
        const naming = await namedFiles(kernel, params.t, [params.id], params.w);
        if (naming.has(params.id)) {
          throw conflict(
            "A row still names this file. Change the row to another file or none, or delete the row, and then delete the file.",
          );
        }
        const key = await ctx.mutate(async (trx, audit) => {
          const row = await trx
            .deleteFrom("file")
            .where("id", "=", params.id)
            .where("workspace_id", "=", params.w)
            .returning(["storage_key", "name"])
            .executeTakeFirst();
          if (!row) throw notFound("The file");
          await audit({
            action: "file.deleted",
            targetType: "file",
            targetId: params.id,
            tenantId: params.t,
            workspaceId: params.w,
            details: { name: row.name },
          });
          return row.storage_key;
        });
        await kernel.storage
          .remove(key)
          .catch((error) =>
            kernel.log.warn({ err: error, key }, "a deleted file's bytes could not be removed"),
          );
        return reply.code(204).send(null);
      },
    );
  };
}
