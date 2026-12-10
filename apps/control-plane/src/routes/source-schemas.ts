import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import {
  type AnyDescribedTable,
  changeWords,
  describedCopyFacts,
  isExtractModel,
  MODEL_KIND,
  type ModelBody,
  platformTyped,
  type SchemaChange,
} from "@volvel/manifest";
import { Type } from "typebox";
import { readSourceTables } from "../kernel/data/source-descriptions.js";
import { openFindings } from "../kernel/data/source-versions.js";
import { badRequest } from "../kernel/errors.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { listOf } from "../pagination.js";
import { CopyFactsFields } from "./copy-facts.js";
import { WildParams, wildPath } from "./data.js";
import { Id, NullableTime } from "./shared.js";

const Time = Type.String({ format: "date-time" });
const Asked = Type.Union(
  [Type.Literal("deploy"), Type.Literal("run"), Type.Literal("schedule"), Type.Literal("person")],
  {
    description:
      "What asked a worker to read it: a deploy, an extract's run, the schedule, a person.",
  },
);

const Change = Type.Object({
  column: Type.Optional(Type.String()),
  change: Type.String({
    description:
      "`first read`, `added`, `dropped`, `retyped`, `nullable`, `not null`, `key`, `gone` or `back`.",
  }),
  from: Type.Optional(Type.String({ description: "As written in the source, before." })),
  to: Type.Optional(Type.String({ description: "As written in the source, after." })),
  fromType: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  toType: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  weight: Type.String({
    description:
      "For a column an extract copies: `breaks` the extract, a `note`, `offered` (a column to copy), or `none`.",
  }),
  said: Type.String({ description: "The change, in words." }),
});

const Version = Type.Object({
  id: Id,
  firstSeenAt: Time,
  lastSeenAt: Time,
  asked: Asked,
  askedBy: Type.Union([Id, Type.Null()], { description: "The member, when a person asked." }),
  gone: Type.Boolean({ description: "The table was not there." }),
  changes: Type.Array(Change, { description: "What differs from the version before." }),
});

const Finding = Type.Object({
  id: Id,
  extract: Type.String({ description: "The extract the change breaks." }),
  source: Type.String(),
  table: Type.String(),
  foundAt: Time,
  changes: Type.Array(Change, {
    description: "The changes against the version the extract's table was built from.",
  }),
  breaks: Type.Array(
    Type.Object({
      model: Type.String(),
      error: Type.String({ description: "Postgres's words." }),
    }),
    { description: "The SQL models downstream that break, checked against the changed table." },
  ),
  unchecked: Type.Array(
    Type.Object({
      model: Type.String(),
      why: Type.String(),
      via: Type.Optional(Type.String()),
    }),
    { description: "The models downstream not checked: they read one that breaks, or are code." },
  ),
  alerted: Type.Boolean({ description: "Whether the workspace's failure alert was sent." }),
  words: Type.Object(
    {
      headline: Type.String(),
      changes: Type.Array(Type.String()),
      consequence: Type.String(),
      action: Type.String(),
      text: Type.String({ description: "All of it in one paragraph, as the alert says it." }),
    },
    { description: "As every place says it: the source page, the editors, the graph, the CLI." },
  ),
});

const Column = Type.Object({
  name: Type.String(),
  sourceType: Type.String({
    description: "As the source writes it: `varchar(40)`, `int unsigned`.",
  }),
  type: Type.Union([Type.String(), Type.Null()], {
    description: "The column type it becomes through its connector's type map; null when left out.",
  }),
  nullable: Type.Boolean(),
});

const SchemaTable = Type.Object({
  name: Type.String(),
  gone: Type.Boolean({ description: "Read before, and not found at the last read." }),
  readAt: Time,
  here: Type.Boolean({
    description:
      "Read for this workspace. False when it is borrowed from another of the tenant's, as a clone's is until its first read.",
  }),
  key: Type.Union([Type.String(), Type.Null()]),
  columns: Type.Array(Column),
  rows: CopyFactsFields.rows,
  changes: Type.Optional(CopyFactsFields.changes),
  suggestion: Type.Optional(CopyFactsFields.suggestion),
  copiedBy: Type.Array(Type.String(), { description: "The extracts deployed here that copy it." }),
  versions: Type.Array(Version, { description: "Newest first." }),
  moreVersions: Type.Boolean({
    description: "Older versions there are: ask with `table` and `before`.",
  }),
});

/** A change as the API gives it: with its words. */
const said = (change: SchemaChange, context: { source: string; table: string }) => ({
  ...change,
  said: changeWords(change, context),
});

/**
 * A data source's schema as the instance last saw it, kept as a history (decision 0026, #597):
 * each table's columns as last read, each version newest first, and the open findings with what
 * they break. Read with `data_source:read`, as the source's own pages are. Nothing here is in the
 * repository: it is the instance's record of a database the tenant does not own.
 */
export function sourceSchemaRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";
    const reads = access.workspace("data_source:read");

    app.get(
      `${base}/data-source-schemas`,
      {
        config: { access: reads },
        schema: {
          summary: "The workspace's data sources, with their schema's state",
          description:
            "Each data source declared in the workspace: whether it is set up here, how many of its tables a worker has read, when last, and how many changes found in them break an extract (decision 0026).",
          tags: ["data sources"],
          params: Type.Object({ t: Id, w: Id }),
          response: {
            200: listOf(
              Type.Object({
                path: Type.String(),
                bound: Type.Boolean(),
                tables: Type.Integer({ description: "Tables a worker has read here." }),
                readAt: NullableTime,
                findings: Type.Integer({
                  description: "Open findings: changes that break an extract.",
                }),
              }),
            ),
          },
        },
      },
      async ({ params }) => {
        const rows = await sql<{
          path: string;
          bound: boolean;
          tables: string;
          read_at: Date | null;
          findings: string;
        }>`
          select r.path,
            exists (select 1 from data_source_binding b where b.workspace_id = r.workspace_id and b.path = r.path) as bound,
            (select count(*) from data_source_description d
              where d.workspace_id = r.workspace_id and d.source = r.path and d.description is not null) as tables,
            (select max(described_at) from data_source_description d
              where d.workspace_id = r.workspace_id and d.source = r.path) as read_at,
            (select count(*) from data_source_finding f
              where f.workspace_id = r.workspace_id and f.source = r.path and f.closed_at is null) as findings
          from resource r
          where r.workspace_id = ${params.w} and r.tenant_id = ${params.t} and r.kind = 'data_source'
          order by r.path
        `.execute(db);
        return {
          items: rows.rows.map((row) => ({
            path: row.path,
            bound: row.bound,
            tables: Number(row.tables),
            readAt: row.read_at ? row.read_at.toISOString() : null,
            findings: Number(row.findings),
          })),
        };
      },
    );

    app.get(
      `${base}/data-source-schemas/*`,
      {
        config: { access: reads },
        schema: {
          summary: "A data source's schema as last seen, with its history and what a change breaks",
          description:
            "Each table a worker has read of the source: its columns as last read, with the column type each becomes; when it was last read; the extracts deployed here that copy it; and its versions, newest first (decision 0026 §1). A version is kept when a read finds the table changed. With `table`, that table alone, its versions paged by `before` (a version's id) and `limit`. `findings` are the changes that break an extract, with the SQL models downstream that break, in Postgres's words. Ask a worker to read again with `POST …/data-source-reads/*`.",
          tags: ["data sources"],
          params: WildParams,
          querystring: Type.Object({
            table: Type.Optional(Type.String({ minLength: 1, maxLength: 63 })),
            before: Type.Optional(Id),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
          }),
          response: {
            200: Type.Object({
              source: Type.String(),
              bound: Type.Boolean(),
              readEveryHours: Type.Integer({
                description:
                  "How often the tables extracts copy are read again (`SOURCE_SCHEMA_READ_HOURS`).",
              }),
              tables: Type.Array(SchemaTable),
              findings: Type.Array(Finding),
            }),
          },
        },
      },
      async ({ params, query }) => {
        const path = wildPath(params);
        const at = { tenantId: params.t, workspaceId: params.w };
        const bound = await db
          .selectFrom("data_source_binding")
          .select("id")
          .where("workspace_id", "=", params.w)
          .where("tenant_id", "=", params.t)
          .where("path", "=", path)
          .executeTakeFirst();
        let tables = await readSourceTables(db, at, path);
        if (query.table !== undefined) {
          tables = tables.filter((one) => one.name === query.table);
        }
        const here = new Set(
          (
            await db
              .selectFrom("data_source_description")
              .select("table_name")
              .where("workspace_id", "=", params.w)
              .where("source", "=", path)
              .execute()
          ).map((row) => row.table_name),
        );
        const copied = new Map<string, string[]>();
        for (const row of await db
          .selectFrom("resource")
          .select(["path", "body"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", MODEL_KIND)
          .where(sql<string>`body->'extract'->>'source'`, "=", path)
          .orderBy("path")
          .execute()) {
          const body = row.body as unknown as ModelBody;
          if (!isExtractModel(body)) continue;
          copied.set(body.extract.table, [...(copied.get(body.extract.table) ?? []), row.path]);
        }
        const one = query.table !== undefined;
        const most = query.limit ?? (one ? 20 : 5);
        let before: Date | undefined;
        if (query.before) {
          const cursor = await db
            .selectFrom("data_source_version")
            .select("first_seen_at")
            .where("id", "=", query.before)
            .where("workspace_id", "=", params.w)
            .executeTakeFirst();
          if (!cursor) throw badRequest("`before` is not a version of this workspace.");
          before = cursor.first_seen_at;
        }
        const items = [];
        for (const table of tables) {
          const versions = await db
            .selectFrom("data_source_version")
            .select([
              "id",
              "description",
              "changes",
              "first_seen_at",
              "last_seen_at",
              "asked",
              "asked_by",
            ])
            .where("workspace_id", "=", params.w)
            .where("source", "=", path)
            .where("table_name", "=", table.name)
            .$if(before !== undefined, (q) => q.where("first_seen_at", "<", before as Date))
            .orderBy("first_seen_at", "desc")
            .orderBy("id", "desc")
            .limit(most + 1)
            .execute();
          const described = table.table as AnyDescribedTable | null;
          const context = { source: path, table: table.name };
          items.push({
            name: table.name,
            gone: described === null,
            readAt: table.at.toISOString(),
            here: here.has(table.name),
            key: described?.key ?? null,
            columns: (described?.columns ?? []).map((column) => {
              const typed = platformTyped(described?.connector, column);
              return {
                name: column.name,
                sourceType: typed.shown,
                type: typed.type,
                nullable: column.nullable,
              };
            }),
            // How to copy it, as of the last read (#672): none for a table gone.
            ...(described ? describedCopyFacts(described) : {}),
            copiedBy: copied.get(table.name) ?? [],
            versions: versions.slice(0, most).map((version) => ({
              id: version.id,
              firstSeenAt: version.first_seen_at.toISOString(),
              lastSeenAt: version.last_seen_at.toISOString(),
              asked: version.asked,
              askedBy: version.asked_by,
              gone: version.description === null,
              changes: (version.changes as SchemaChange[]).map((change) => said(change, context)),
            })),
            moreVersions: versions.length > most,
          });
        }
        const findings = (await openFindings(db, params.w, path)).filter(
          (finding) => !one || finding.table === query.table,
        );
        return {
          source: path,
          bound: bound !== undefined,
          readEveryHours: kernel.config.limits.sourceSchemaReadHours,
          tables: items,
          findings: findings.map((finding) => ({
            id: finding.id,
            extract: finding.extract,
            source: finding.source,
            table: finding.table,
            foundAt: finding.foundAt,
            changes: finding.changes.map((change) =>
              said(change, { source: finding.source, table: finding.table }),
            ),
            breaks: finding.breaks,
            unchecked: finding.unchecked,
            alerted: !!finding.alert && "alertedAt" in finding.alert,
            words: finding.words,
          })),
        };
      },
    );
  };
}
