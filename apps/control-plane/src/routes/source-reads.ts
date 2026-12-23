import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import {
  type DescribedSourceTable,
  describedCopyFacts,
  isSourceConnectorName,
  noSourceReaderWords,
  PATH_PATTERN,
  type SourceConfig,
  sourceColumnType,
  sourceSchema,
} from "@volvel/manifest";
import { extractShape } from "@volvel/sql";
import { Type } from "typebox";
import { schemaReadParts, schemaReadRequest } from "../kernel/data/schema-reads.js";
import {
  editorReadWait,
  lastDescriptions,
  noWorkerForSource,
  poolOf,
  readSourceTables,
  refKey,
} from "../kernel/data/source-descriptions.js";
import { badRequest, conflict, notFound } from "../kernel/errors.js";
import {
  connectorOf,
  endTask,
  noReaderFor,
  queueTask,
  type TaskRow,
} from "../kernel/execution/tasks.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { CopyFactsFields } from "./copy-facts.js";
import { WildParams, wildPath } from "./data.js";
import { Id, NullableTime } from "./shared.js";

/** The most rows the extract editor's preview asks a worker for. */
const PREVIEW_ROWS = { default: 20, most: 100 } as const;

const SourceName = Type.String({ minLength: 1, maxLength: 128 });

/** A task's state as the extract editor follows it. */
const Reading = Type.Object(
  {
    taskId: Id,
    status: Type.Union([
      Type.Literal("queued"),
      Type.Literal("running"),
      Type.Literal("succeeded"),
      Type.Literal("failed"),
    ]),
    error: Type.Union([Type.String(), Type.Null()], {
      description: "Why it failed, in the source's words, or that no worker answered.",
    }),
    noWorker: Type.Boolean({
      description:
        "It failed because no worker of the source's pool took it in 30 seconds, or none that " +
        "reads the source's connector.",
    }),
  },
  {
    description:
      "The latest read of the source's tables asked by the editor, while it is news. A whole schema is read in parts (#607): while they go, `taskId` is the part to follow; once they have all ended, the read's own task.",
  },
);

/**
 * What the extract editor (#527) asks of a data source through the tenant's worker (decision
 * 0018 §5): the tables of the source as a worker last read them, a new read of them, and a few
 * rows of one table, read with the extract's columns and conversions, for its preview. The rows
 * of a source are read, as its own pages read them, with `data_source:read`.
 */
export function sourceReadRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";
    const reads = access.workspace("data_source:read");

    /** The binding of a source in the workspace, or a refusal that says to set it up. */
    const mustBeBound = async (workspaceId: string, path: string) => {
      const bound = await db
        .selectFrom("data_source_binding")
        .select("id")
        .where("workspace_id", "=", workspaceId)
        .where("path", "=", path)
        .executeTakeFirst();
      if (!bound) {
        throw conflict(
          `The data source "${path}" is not set up in this workspace, so a worker has nothing to read. Set up its connection under Data, Data sources.`,
        );
      }
    };

    /**
     * A task no worker took in the editor's wait is ended, saying so: the editor waits for a
     * person, not the ten minutes a deploy's read may wait.
     */
    const givenUp = async (task: TaskRow, source: string): Promise<TaskRow> => {
      if (task.status !== "queued") return task;
      if (Date.now() - task.created_at.getTime() < editorReadWait.ms) return task;
      const pool = await poolOf(db, task.workspace_id, source);
      // Workers of the pool are there and none reads the source's connector: that is said.
      const unread = await noReaderFor(db, task);
      await endTask(kernel, undefined, task.id, {
        error: { message: unread ?? noWorkerForSource(source, pool) },
      });
      return (await db
        .selectFrom("task")
        .selectAll()
        .where("id", "=", task.id)
        .executeTakeFirstOrThrow()) as TaskRow;
    };

    const readingOf = async (task: TaskRow, source: string) => {
      const now = await givenUp(task, source);
      const pool = await poolOf(db, now.workspace_id, source);
      const error = now.error?.message ?? null;
      return {
        taskId: now.id,
        status: now.status,
        error,
        noWorker:
          error === noWorkerForSource(source, pool) ||
          (now.connector !== null && error === noSourceReaderWords(now.pool, now.connector)),
      };
    };

    /**
     * A whole schema's read, as its parts have gone (#607): the first part that failed, else the
     * first still going, else the read's own task. Each part not taken in the editor's wait is
     * given up, as the read's own task is.
     */
    const schemaReadOf = async (head: TaskRow, source: string) => {
      const first = await givenUp(head, source);
      if (first.status !== "succeeded") return first;
      const parts = await Promise.all(
        (await schemaReadParts(db, first)).map((part) => givenUp(part, source)),
      );
      return (
        parts.find((part) => part.status === "failed") ??
        parts.find((part) => part.status === "queued" || part.status === "running") ??
        first
      );
    };

    app.get(
      `${base}/data-source-reads/*`,
      {
        config: { access: reads },
        schema: {
          summary: "A data source's tables, as a worker last read them",
          description:
            "For the extract editor: the tables of a bound data source with their columns, and " +
            "the type each column becomes, as a worker of the tenant last read them (decision " +
            "0018). A table read before and gone since is listed in `gone`. Nothing is read " +
            "from the source by this call.",
          tags: ["data sources"],
          params: WildParams,
          response: {
            200: Type.Object(
              {
                bound: Type.Boolean({ description: "Whether the source is set up here." }),
                pool: Type.Union([Type.String(), Type.Null()], {
                  description: "The worker pool that reads it. Null for the default pool.",
                }),
                schema: Type.String({ description: "The schema its tables are in." }),
                describedAt: NullableTime,
                items: Type.Array(
                  Type.Object({
                    name: Type.String(),
                    key: Type.Union([Type.String(), Type.Null()], {
                      description: "Its primary key, when that is one column.",
                    }),
                    describedAt: Type.String({ format: "date-time" }),
                    columns: Type.Array(
                      Type.Object({
                        name: Type.String(),
                        sourceType: Type.String({
                          description:
                            "As the source names it: Postgres's, MySQL's or SQL Server's own name.",
                        }),
                        type: Type.Union([Type.String(), Type.Null()], {
                          description:
                            "The column type it becomes through the one type map. Null for one a table cannot hold, which an extract leaves out.",
                        }),
                        zone: Type.Boolean({
                          description:
                            "Whether it is a time without a time zone (Postgres's `timestamp`, MySQL's `datetime`, SQL Server's `datetime2`, `datetime` or `smalldatetime`): read as UTC unless the extract names its zone under `zones`.",
                        }),
                        nullable: Type.Boolean(),
                      }),
                    ),
                    ...CopyFactsFields,
                  }),
                ),
                gone: Type.Array(Type.String(), {
                  description: "Tables a worker read before and did not find at its last read.",
                }),
                reading: Type.Union([Reading, Type.Null()]),
                noReader: Type.Union([Type.String(), Type.Null()], {
                  description:
                    "Said when workers of the source's pool are online and none reads its " +
                    "connector (decision 0023 §9): a read of it waits until one does. Null otherwise.",
                }),
              },
              {
                description:
                  "Every table of the source a worker last read, by name. The list has no cursor.",
              },
            ),
          },
        },
      },
      async ({ params }) => {
        const path = wildPath(params);
        const binding = await db
          .selectFrom("data_source_binding")
          .select(["config", "tenant_id"])
          .where("workspace_id", "=", params.w)
          .where("path", "=", path)
          .executeTakeFirst();
        const at = { tenantId: params.t, workspaceId: params.w };
        const asked = (await db
          .selectFrom("task")
          .selectAll()
          .where("tenant_id", "=", params.t)
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "describe-source")
          .where("subject", "=", path)
          // The whole schema's reads: a deploy's and a preview's name their tables, and the
          // parts of a whole schema's read name the read they are part of (#607).
          .where(sql<boolean>`not (request ? 'tables') and not (request ? 'part')`)
          .orderBy("created_at", "desc")
          .limit(1)
          .executeTakeFirst()) as TaskRow | undefined;
        const latest = asked ? await schemaReadOf(asked, path) : undefined;
        // The tables are read after the read's state, never before (#624): a part that ends
        // between the two is then in the list, not missing from a read said to have ended.
        const tables = await readSourceTables(db, at, path);
        const newest = tables.reduce<Date | null>(
          (most, one) => (most === null || one.at > most ? one.at : most),
          null,
        );
        // A read is news while it goes, and when it failed after the last good one.
        const news =
          latest &&
          (latest.status === "queued" ||
            latest.status === "running" ||
            (latest.status === "failed" &&
              (newest === null ||
                (latest.finished_at ?? latest.created_at).getTime() > newest.getTime())));
        const pool = await poolOf(db, params.w, path);
        const connector = await connectorOf(db, params.w, path);
        const noReader =
          (await noReaderFor(db, {
            tenant_id: params.t,
            workspace_id: params.w,
            pool,
            connector,
            kind: "describe-source",
          })) ?? null;
        // The name its tables are qualified by: a MySQL source's database, which is its schema.
        const schema = isSourceConnectorName(connector)
          ? sourceSchema(connector, (binding?.config ?? {}) as unknown as SourceConfig)
          : undefined;
        return {
          bound: binding !== undefined,
          pool,
          noReader,
          schema: schema || "public",
          describedAt: newest ? newest.toISOString() : null,
          items: tables.flatMap((one) =>
            one.table
              ? [
                  {
                    name: one.name,
                    key: one.table.key,
                    describedAt: one.at.toISOString(),
                    columns: one.table.columns.map((column) => ({
                      name: column.name,
                      sourceType: column.domain ?? column.columnType ?? column.type,
                      type: sourceColumnType(column, one.table?.connector).type,
                      zone: sourceColumnType(column, one.table?.connector).conversion === "zone",
                      nullable: column.nullable,
                    })),
                    // As of the worker's read; no count from a worker that does not say (#672).
                    ...describedCopyFacts(one.table),
                  },
                ]
              : [],
          ),
          gone: tables.filter((one) => one.table === null).map((one) => one.name),
          reading: news && latest ? await readingOf(latest, path) : null,
        };
      },
    );

    app.post(
      `${base}/data-source-reads/*`,
      {
        config: { access: reads },
        schema: {
          summary: "Ask a worker to read a data source's tables again",
          description:
            "Queues a task for a worker of the source's pool to read the columns of every table " +
            "in the schema the source is bound to (decision 0018 §5), or of the one `table` named. " +
            "The worker lists the schema's tables by name, then their columns are read in parts " +
            "of at most 200 tables (#607). Follow the read with `GET …/data-source-reads/*`: its " +
            "`reading` says the part to follow while they go. With no worker to take a part in " +
            "30 seconds, the read fails, saying so. What it finds is kept in the source's schema " +
            "history as asked by a person (decision 0026). Audited as `data_source.described`.",
          tags: ["data sources"],
          params: WildParams,
          body: Type.Optional(
            Type.Object({
              table: Type.Optional(SourceName),
            }),
          ),
          response: { 202: Type.Object({ taskId: Id }) },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const path = wildPath(params);
        await mustBeBound(params.w, path);
        const pool = await poolOf(db, params.w, path);
        const askedBy = ctx.principal.type === "member" ? ctx.principal.id : null;
        const table = body?.table;
        const task = await ctx.mutate(async (trx, audit) => {
          const queued = await queueTask(trx, {
            tenantId: params.t,
            workspaceId: params.w,
            pool,
            kind: "describe-source",
            subject: path,
            request: table
              ? { source: path, tables: [table], asked: "person", ...(askedBy ? { askedBy } : {}) }
              : schemaReadRequest(path, askedBy),
          });
          await audit({
            action: "data_source.described",
            targetType: "data_source",
            targetId: null,
            tenantId: params.t,
            workspaceId: params.w,
            details: { path, taskId: queued.id, ...(table ? { table } : {}) },
          });
          return queued;
        });
        return reply.code(202).send({ taskId: task.id });
      },
    );

    const Extract = Type.Object(
      {
        source: Type.String({ pattern: PATH_PATTERN, maxLength: 255 }),
        table: SourceName,
        columns: Type.Optional(Type.Array(SourceName, { minItems: 1, maxItems: 200 })),
        rename: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 63 }))),
        zones: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 64 }))),
      },
      { description: "The extract as the model has it: `extract: { source, table, … }`." },
    );

    const PreviewColumn = Type.Object({
      name: Type.String({ description: "The derived table's column." }),
      source: Type.String({ description: "The source's column it copies." }),
      type: Type.String({ description: "The column type it becomes." }),
    });

    app.post(
      `${base}/extract-previews`,
      {
        config: { access: reads },
        schema: {
          summary: "Ask a worker for a few rows of an extract's source table",
          description:
            "For the extract editor's preview (#527): a worker of the source's pool reads the " +
            "table's columns again, and a few of its rows with the extract's columns and " +
            "conversions, in a read-only transaction. Nothing is landed or written. Follow it " +
            "with `GET …/extract-previews/:id`. Audited as `data_source.sampled`.",
          tags: ["data sources"],
          params: Type.Object({ t: Id, w: Id }),
          body: Type.Object({
            extract: Extract,
            rows: Type.Optional(Type.Integer({ minimum: 1, maximum: PREVIEW_ROWS.most })),
          }),
          response: { 202: Type.Object({ taskId: Id }) },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const { extract } = body;
        await mustBeBound(params.w, extract.source);
        const at = { tenantId: params.t, workspaceId: params.w };
        const described = (await lastDescriptions(db, at, [extract])).get(refKey(extract))?.table;
        if (!described) {
          throw conflict(
            `No worker has read the table ${extract.source}.${extract.table} yet. Read the source's tables, then preview.`,
          );
        }
        const shape = extractShape(extract, described);
        if (shape.columns.length === 0) {
          throw badRequest(
            shape.problems[0]?.message ?? "The extract copies no column a table can hold.",
          );
        }
        const pool = await poolOf(db, params.w, extract.source);
        const task = await ctx.mutate(async (trx, audit) => {
          const queued = await queueTask(trx, {
            tenantId: params.t,
            workspaceId: params.w,
            pool,
            kind: "describe-source",
            subject: extract.source,
            request: {
              source: extract.source,
              tables: [extract.table],
              asked: "person",
              ...(ctx.principal.type === "member" ? { askedBy: ctx.principal.id } : {}),
              sample: {
                table: extract.table,
                rows: body.rows ?? PREVIEW_ROWS.default,
                columns: shape.columns.map((column) => ({
                  name: column.source,
                  ...(column.conversion === "zone"
                    ? { conversion: { zone: column.zone ?? "UTC" } }
                    : column.conversion
                      ? { conversion: column.conversion }
                      : {}),
                })),
              },
              // What the editor shows the rows as: the derived table's columns, in order.
              shown: shape.columns.map((column) => ({
                name: column.name,
                source: column.source,
                type: column.type,
              })),
            },
          });
          await audit({
            action: "data_source.sampled",
            targetType: "data_source",
            targetId: null,
            tenantId: params.t,
            workspaceId: params.w,
            details: { path: extract.source, table: extract.table, taskId: queued.id },
          });
          return queued;
        });
        return reply.code(202).send({ taskId: task.id });
      },
    );

    app.get(
      `${base}/extract-previews/:id`,
      {
        config: { access: reads },
        schema: {
          summary: "A few rows of an extract's source table, as a worker read them",
          description:
            "Ask again while `status` is `queued` or `running`. A preview no worker took in 30 " +
            "seconds fails, saying so. The values are the source's own text, as an extract " +
            "lands them.",
          tags: ["data sources"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: {
            200: Type.Object({
              status: Reading.properties.status,
              columns: Type.Array(PreviewColumn),
              rows: Type.Union([
                Type.Array(Type.Array(Type.Union([Type.String(), Type.Null()]))),
                Type.Null(),
              ]),
              error: Type.Union([Type.String(), Type.Null()]),
              noWorker: Type.Boolean(),
              readAt: NullableTime,
            }),
          },
        },
      },
      async ({ params }) => {
        const found = (await db
          .selectFrom("task")
          .selectAll()
          .where("id", "=", params.id)
          .where("workspace_id", "=", params.w)
          .where("kind", "=", "describe-source")
          .executeTakeFirst()) as TaskRow | undefined;
        const request = found?.request as
          | {
              source?: string;
              sample?: unknown;
              shown?: { name: string; source: string; type: string }[];
            }
          | undefined;
        if (!found || !request?.sample || typeof request.source !== "string") {
          throw notFound("The preview");
        }
        const reading = await readingOf(found, request.source);
        const task =
          reading.status === found.status
            ? found
            : ((await db
                .selectFrom("task")
                .selectAll()
                .where("id", "=", found.id)
                .executeTakeFirstOrThrow()) as TaskRow);
        const result = task.result as {
          at?: string;
          tables?: DescribedSourceTable[];
          sample?: { rows?: (string | null)[][]; error?: string };
        } | null;
        const sampleError = result?.sample?.error ?? null;
        return {
          status: sampleError ? "failed" : task.status,
          columns: request.shown ?? [],
          rows: task.status === "succeeded" && !sampleError ? (result?.sample?.rows ?? []) : null,
          error: sampleError ?? reading.error,
          noWorker: reading.noWorker,
          readAt: result?.at ?? null,
        };
      },
    );
  };
}
