import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import { FOLDER_KIND, folderOfFilePath, PIPELINE_KIND } from "@volvel/manifest";
import { matcher, rank, rankPlaced } from "@volvel/markup/fuzzy";
import { Type } from "typebox";
import type { Db } from "../kernel/audit.js";
import { runIdMatch } from "../kernel/execution/run-id.js";
import { TAG_PATTERN } from "../kernel/execution/runs.js";
import { folderOf, READ_PERMISSION } from "../kernel/folders.js";
import type { RequestContext } from "../kernel/http.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { keptInOf } from "../kernel/resources.js";
import { pipelineRunTitleText } from "../kernel/run-title.js";
import { escapeLike, listOf, nearSearch, SEARCH_CANDIDATES } from "../pagination.js";
import { Id, NoContent, NullableString } from "./shared.js";

/** What each kind of resource is read with, as the folder tree reads it (#761). */
const READ = READ_PERMISSION;
const KINDS = Object.keys(READ);
/** A folder's file names a folder and is found as the folder, not as an item (decision 0031). */
const isFolderFileKind = (kind: string) => kind === FOLDER_KIND || kind === PIPELINE_KIND;
const ITEM_KINDS = KINDS.filter((kind) => !isFolderFileKind(kind));
/** How many of what is in a recent folder are looked at to see whether the member reads one. */
const RECENT_FOLDER_LOOK = 50;
/** How many folders found by title have what is in them found by that title too. */
const FOLDERS_BY_TITLE = 20;
const RUN_KINDS = ["run", "flow_run", "pipeline_run"];

/** A folder, as search finds it: from its file when it has one. */
interface Place {
  workspaceId: string;
  path: string;
  /** Its file's ID. */
  id: string | null;
  title: string | null;
  description: string | null;
  keptIn: "repository" | "console" | null;
}

const placeKey = (workspaceId: string, path: string) => `${workspaceId}\n${path}`;

/** Every folder a path is in, from the top: `a`, `a/b` for `a/b/c`. */
function foldersAbove(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * The folders of a tenant that have a file, by workspace and path, with what the file says. A
 * pipeline's file deployed before 0.13 is at the folder's own path.
 */
async function folderPlaces(
  db: Db,
  tenantId: string,
  workspaceId?: string,
): Promise<Map<string, Place>> {
  const files = await db
    .selectFrom("resource")
    .select([
      "id",
      "workspace_id",
      "kind",
      "path",
      "title",
      "ownership",
      "meta",
      sql<string | null>`body->>'description'`.as("description"),
    ])
    .where("tenant_id", "=", tenantId)
    .where("kind", "in", [FOLDER_KIND, PIPELINE_KIND])
    .$if(workspaceId !== undefined, (select) =>
      select.where("workspace_id", "=", workspaceId as string),
    )
    .execute();
  const places = new Map<string, Place>();
  for (const file of files) {
    const path = file.kind === PIPELINE_KIND ? file.path : folderOfFilePath(file.path);
    if (!path || path.startsWith("core/")) continue;
    places.set(placeKey(file.workspace_id, path), {
      workspaceId: file.workspace_id,
      path,
      id: file.id,
      title: file.title || null,
      description: file.description || null,
      keptIn: keptInOf({
        ownership: file.ownership,
        meta: file.meta as { keptIn?: string } | null,
      }),
    });
  }
  return places;
}

/** Whether `test` holds for any of `items`, asked one at a time. */
async function someAsync<T>(items: readonly T[], test: (item: T) => Promise<boolean>) {
  for (const item of items) if (await test(item)) return true;
  return false;
}
/** What each kind of run is read with, by its table, with the column its path is in. */
const RUN_READ: Record<string, { permission: string; path: string }> = {
  run: { permission: "run:read", path: "script_path" },
  flow_run: { permission: "flow_run:read", path: "flow_path" },
  pipeline_run: { permission: "model_run:read", path: "model_path" },
};

const Result = Type.Object({
  kind: Type.String({
    description:
      "A resource's kind, `folder` for a folder (decision 0031), `run`, `flow_run`, `pipeline_run`, `member` or `end_user`.",
  }),
  id: Type.String(),
  ref: Type.String({
    description: "A resource's or a folder's path, or a run's or a person's ID.",
  }),
  workspaceId: Type.Union([Id, Type.Null()]),
  workspaceSlug: NullableString,
  title: Type.String({
    description: "What people read: a resource's or a folder's title, else its path.",
  }),
  hint: Type.Union([Type.String(), Type.Null()], {
    description:
      "More about it: a run's status, a person's email address, or for a resource or a folder, the folder it is in by its title (`In Inventory`) and its description.",
  }),
  path: Type.Optional(
    Type.String({ description: "A resource's path, or a folder's own path (`inventory`)." }),
  ),
  folder: Type.Optional(
    Type.String({ description: 'The folder a resource or a folder is in, `""` at the top.' }),
  ),
  folderTitle: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description: "The title of that folder's `folder.yaml`, when it has one.",
    }),
  ),
  keptIn: Type.Optional(
    Type.Union([Type.Literal("repository"), Type.Literal("console")], {
      description:
        "For a model or a folder: where it, or the folder's file, is kept, in the repository when it was last deployed from there (#485).",
    }),
  ),
});

/** Ranked rows with those of the current workspace first, each part in its ranked order. */
const hereFirst = <Row extends { workspace_id: string }>(rows: Row[], current: string) => [
  ...rows.filter((row) => row.workspace_id === current),
  ...rows.filter((row) => row.workspace_id !== current),
];

/** Whether a member may read a kind in a workspace: once per workspace and kind, not per row. */
function allowance(ctx: RequestContext, tenantId: string) {
  const known = new Map<string, Promise<boolean>>();
  return (permission: string, workspaceId: string, resourceId?: string) => {
    const key = `${permission}:${workspaceId}:${resourceId ?? ""}`;
    let answer = known.get(key);
    if (!answer) {
      answer = ctx.allowed(permission, {
        tenantId,
        workspaceId,
        ...(resourceId ? { resourceId } : {}),
      });
      known.set(key, answer);
    }
    return answer;
  };
}

/** Finding things by name, from the command palette, and what a member opened last. */
export function searchRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;

    app.get(
      "/tenants/:t/search",
      {
        config: {
          access: access.custom(
            "Needs a signed-in member or a service account's key. It finds only what the caller may read.",
          ),
        },
        schema: {
          summary: "Find resources, runs and people by name",
          description:
            "Resources and folders by title, path or the title of a folder they are in (`#`), runs, flow runs and model runs by ID, an ID's first 8 or " +
            "more characters, its last 8 (as Runs shows it) or a tag (`>`), and with `people`, members and end users by name or email (`@`). " +
            "Only what the caller may read; the current workspace first.",
          tags: ["identity"],
          params: Type.Object({ t: Id }),
          querystring: Type.Object({
            q: Type.String({ maxLength: 200 }),
            workspace: Type.Optional(Id),
            only: Type.Optional(
              Type.Union([Type.Literal("resources"), Type.Literal("runs"), Type.Literal("people")]),
            ),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, default: 20 })),
          }),
          response: { 200: Type.Object({ items: Type.Array(Result) }) },
        },
      },
      async ({ ctx, params, query }) => {
        const principal = ctx.principal;
        if (principal.type !== "member" && principal.type !== "service_account") {
          return { items: [] };
        }
        const q = query.q.trim();
        const limit = query.limit ?? 20;
        if (q === "") return { items: [] };
        const may = allowance(ctx, params.t);
        const workspaces = await db
          .selectFrom("workspace")
          .select(["id", "slug"])
          .where("tenant_id", "=", params.t)
          .execute();
        const slugOf = new Map(workspaces.map((one) => [one.id, one.slug]));
        const items: {
          kind: string;
          id: string;
          ref: string;
          workspaceId: string | null;
          workspaceSlug: string | null;
          title: string;
          hint: string | null;
          path?: string;
          folder?: string;
          folderTitle?: string | null;
          keptIn?: "repository" | "console";
        }[] = [];

        if (query.only === "people") {
          // People by name or email: narrowed in SQL, then ranked as the console matches (#733).
          const people = nearSearch(q, ["name", "email"]);
          if (await ctx.allowed("member:read", { tenantId: params.t })) {
            const byMember = nearSearch(q, ["member.name", "member.email"]);
            const candidates = await db
              .selectFrom("tenant_member")
              .innerJoin("member", "member.id", "tenant_member.member_id")
              .select(["member.id", "member.name", "member.email"])
              .where("tenant_member.tenant_id", "=", params.t)
              .where(byMember.where)
              .orderBy(byMember.closeness, "desc")
              .orderBy("member.name")
              .limit(SEARCH_CANDIDATES)
              .execute();
            const members = rank(q, candidates, ["name", "email"]).slice(0, limit);
            for (const one of members) {
              items.push({
                kind: "member",
                id: one.id,
                ref: one.id,
                workspaceId: null,
                workspaceSlug: null,
                title: one.name ?? one.email,
                hint: one.email,
              });
            }
          }
          if (await ctx.allowed("end_user:read", { tenantId: params.t })) {
            const candidates = await db
              .selectFrom("end_user")
              .select(["id", "name", "email"])
              .where("tenant_id", "=", params.t)
              .where(people.where)
              .orderBy(people.closeness, "desc")
              .orderBy("name")
              .limit(SEARCH_CANDIDATES)
              .execute();
            for (const one of rank(q, candidates, ["name", "email"]).slice(0, limit)) {
              items.push({
                kind: "end_user",
                id: one.id,
                ref: one.id,
                workspaceId: null,
                workspaceSlug: null,
                title: one.name ?? one.email,
                hint: one.email,
              });
            }
          }
          // Of the two lists, the closer matches first.
          const closeness = matcher<(typeof items)[number]>(q, ["title", "hint"]);
          return {
            items: items
              .map((item, at) => ({ item, at, score: closeness(item) }))
              .sort((a, b) => b.score - a.score || a.at - b.at)
              .slice(0, limit)
              .map((one) => one.item),
          };
        }

        if (query.only !== "resources") {
          // A run by its ID, its first 8 or more characters or the last 8 Runs shows, or a tag.
          const range = runIdMatch("id", q);
          const tag = TAG_PATTERN.test(q.replace(/^tag:/, "")) ? q.replace(/^tag:/, "") : undefined;
          if (range || (tag && q.startsWith("tag:"))) {
            const found = await sql<{
              kind: "run" | "flow_run" | "pipeline_run";
              id: string;
              workspace_id: string;
              name: string;
              pipeline: string | null;
              trigger_detail: Record<string, unknown> | null;
              status: string;
            }>`
              select * from (
                select 'run' as kind, id, workspace_id, script_path as name, null::text as pipeline,
                  null::jsonb as trigger_detail, status::text as status
                from run where tenant_id = ${params.t}
                  and ${range ?? sql`tags @> array[${tag}]::text[]`}
                union all
                select 'flow_run' as kind, id, workspace_id, flow_path as name, null::text as pipeline,
                  null::jsonb as trigger_detail, status::text as status
                from flow_run where tenant_id = ${params.t}
                  and ${range ?? sql`tags @> array[${tag}]::text[]`}
                union all
                select 'pipeline_run' as kind, id, workspace_id, model_path as name, pipeline,
                  trigger_detail, status as status
                from pipeline_run where tenant_id = ${params.t}
                  and ${range ?? sql`tags @> array[${tag}]::text[]`}
              ) as found order by id desc limit ${limit}
            `.execute(db);
            for (const row of found.rows) {
              const read = RUN_READ[row.kind] as (typeof RUN_READ)[string];
              if (!(await may(read.permission, row.workspace_id))) continue;
              items.push({
                kind: row.kind,
                id: row.id,
                ref: row.id,
                workspaceId: row.workspace_id,
                workspaceSlug: slugOf.get(row.workspace_id) ?? null,
                // A run of a whole pipeline is titled by the pipeline (#812).
                title:
                  row.kind === "pipeline_run"
                    ? pipelineRunTitleText({ ...row, model_path: row.name })
                    : row.name,
                // Its status only: the kind is `kind`, which a client names as it names any kind (#494).
                hint: row.status === "cancelled" ? "canceled" : row.status.replaceAll("_", " "),
              });
            }
          }
          if (query.only === "runs") return { items: items.slice(0, limit) };
        }

        // Resources and folders by title, path and the titles of the folders they are in, as
        // typed or spelled nearly so (decision 0031, section 11): the database narrows them, and
        // they are ranked by the one rule of `@volvel/markup/fuzzy` (#733), this workspace first.
        const current = query.workspace ?? "00000000-0000-0000-0000-000000000000";
        const places = await folderPlaces(db, params.t);
        // The folders whose titles match: what is in them is found by those titles too.
        const titled = rankPlaced(
          q,
          [...places.values()].filter((one) => one.title),
          (one) => ({ title: one.title, path: "" }),
        ).slice(0, FOLDERS_BY_TITLE);
        const near = nearSearch(q, ["path", "title"]);
        const inTitled = titled.map(
          (one) =>
            sql<boolean>`(workspace_id = ${one.workspaceId}::uuid and path like ${`${escapeLike(one.path)}/%`})`,
        );
        const candidates = await sql<{
          id: string;
          workspace_id: string;
          kind: string;
          path: string;
          title: string | null;
          description: string | null;
          ownership: string;
          meta: { keptIn?: string } | null;
        }>`
          select id, workspace_id, kind, path, title, body->>'description' as description, ownership, meta
          from resource
          where tenant_id = ${params.t} and kind in (${sql.join(ITEM_KINDS)})
            and path not like 'core/%'
            and (${sql.join([near.where, ...inTitled], sql` or `)})
          order by ${near.closeness} desc, (workspace_id = ${current}::uuid) desc, length(path), path
          limit ${SEARCH_CANDIDATES}
        `.execute(db);
        type Row = (typeof candidates.rows)[number];
        const titleOf = (workspaceId: string, folder: string) =>
          places.get(placeKey(workspaceId, folder))?.title ?? null;
        const titlesAbove = (workspaceId: string, path: string) =>
          foldersAbove(path)
            .map((folder) => titleOf(workspaceId, folder))
            .filter(Boolean)
            .join(" ");
        // The folders: those with a file, and those the candidates are in. Listed before the
        // resources, so a folder and a resource at its path that match alike keep the folder first.
        const folders = new Map<string, Place>();
        for (const one of places.values()) folders.set(placeKey(one.workspaceId, one.path), one);
        for (const row of candidates.rows) {
          for (const folder of foldersAbove(row.path)) {
            const key = placeKey(row.workspace_id, folder);
            if (!folders.has(key)) {
              folders.set(key, {
                workspaceId: row.workspace_id,
                path: folder,
                id: null,
                title: null,
                description: null,
                keptIn: null,
              });
            }
          }
        }
        type Candidate = { folder: Place } | { resource: Row };
        const all: Candidate[] = [
          ...[...folders.values()].map((folder) => ({ folder })),
          ...candidates.rows.map((resource) => ({ resource })),
        ];
        const workspaceOf = (one: Candidate) =>
          "folder" in one ? one.folder.workspaceId : one.resource.workspace_id;
        const ranked = rankPlaced(q, all, (one) =>
          "folder" in one
            ? {
                title: one.folder.title,
                path: one.folder.path,
                folderTitles: titlesAbove(one.folder.workspaceId, one.folder.path),
              }
            : {
                title: one.resource.title,
                path: one.resource.path,
                folderTitles: titlesAbove(one.resource.workspace_id, one.resource.path),
              },
        );
        const ordered = [
          ...ranked.filter((one) => workspaceOf(one) === current),
          ...ranked.filter((one) => workspaceOf(one) !== current),
        ];
        const readableRow = async (row: Row) => {
          const permission = READ[row.kind] as string;
          return (
            (await may(permission, row.workspace_id)) ||
            (row.kind === "interface" && (await may("resource:read", row.workspace_id))) ||
            // Someone bound to the resource alone may still read it.
            (await may(permission, row.workspace_id, row.id))
          );
        };
        /** "In Inventory": the folder a path is in, by its title, as the hint's first words. */
        const placeWords = (workspaceId: string, path: string, more: string | null) => {
          const folder = folderOf(path);
          const words = [
            folder ? `In ${titleOf(workspaceId, folder) ?? folder}` : null,
            more || null,
          ].filter(Boolean);
          return words.length > 0 ? words.join(" · ") : null;
        };
        for (const one of ordered) {
          if (items.length >= limit) break;
          if ("folder" in one) {
            const folder = one.folder;
            // A folder is shown to whoever reads the workspace's resources, or reads a resource
            // in it that the search found.
            const readable =
              (await may("resource:read", folder.workspaceId)) ||
              (await someAsync(
                candidates.rows.filter(
                  (row) =>
                    row.workspace_id === folder.workspaceId &&
                    row.path.startsWith(`${folder.path}/`),
                ),
                readableRow,
              ));
            if (!readable) continue;
            const parent = folderOf(folder.path);
            items.push({
              kind: "folder",
              id: folder.id ?? `${folder.workspaceId}:${folder.path}`,
              ref: folder.path,
              path: folder.path,
              workspaceId: folder.workspaceId,
              workspaceSlug: slugOf.get(folder.workspaceId) ?? null,
              title: folder.title ?? folder.path,
              folder: parent,
              folderTitle: parent ? titleOf(folder.workspaceId, parent) : null,
              hint: placeWords(folder.workspaceId, folder.path, folder.description),
              ...(folder.keptIn ? { keptIn: folder.keptIn } : {}),
            });
            continue;
          }
          const row = one.resource;
          if (!(await readableRow(row))) continue;
          const folder = folderOf(row.path);
          items.push({
            kind: row.kind,
            id: row.id,
            ref: row.path,
            path: row.path,
            workspaceId: row.workspace_id,
            workspaceSlug: slugOf.get(row.workspace_id) ?? null,
            title: row.title || row.path,
            folder,
            folderTitle: folder ? titleOf(row.workspace_id, folder) : null,
            hint: placeWords(row.workspace_id, row.path, row.description),
            ...(row.kind === "model" ? { keptIn: keptInOf(row) } : {}),
          });
        }
        // Secrets are kept apart from resources, and only their names are found: the list that
        // shows them asks `secret:read`.
        if (items.length < limit) {
          const byName = nearSearch(q, ["name"]);
          const named = await sql<{ id: string; workspace_id: string; name: string }>`
            select id, workspace_id, name from secret
            where tenant_id = ${params.t} and ${byName.where}
            order by ${byName.closeness} desc, (workspace_id = ${current}::uuid) desc, length(name), name
            limit ${SEARCH_CANDIDATES}
          `.execute(db);
          for (const row of hereFirst(rank(q, named.rows, ["name"]), current)) {
            if (items.length >= limit) break;
            if (!(await may("secret:read", row.workspace_id))) continue;
            items.push({
              kind: "secret",
              id: row.id,
              ref: row.name,
              workspaceId: row.workspace_id,
              workspaceSlug: slugOf.get(row.workspace_id) ?? null,
              title: row.name,
              hint: null,
            });
          }
        }
        return { items: items.slice(0, limit) };
      },
    );

    const RecentItem = Type.Object({
      kind: Type.String(),
      ref: Type.String(),
      workspaceId: Id,
      workspaceSlug: Type.String(),
      title: Type.String({ description: "Its title, else its path or a run's name." }),
      path: Type.Optional(
        Type.String({ description: "A resource's path, or a folder's own path." }),
      ),
      visitedAt: Type.String(),
    });

    app.get(
      "/me/recent-items",
      {
        config: { access: access.signedIn },
        schema: {
          summary: "What the caller opened last in a tenant",
          description: "Newest first. What is gone, or no longer readable, is left out.",
          tags: ["identity"],
          querystring: Type.Object({ tenant: Id }),
          response: { 200: listOf(RecentItem, 20) },
        },
      },
      async ({ ctx, query }) => {
        if (ctx.principal.type !== "member" || !ctx.principal.id) return { items: [] };
        const may = allowance(ctx, query.tenant);
        const rows = await db
          .selectFrom("member_recent_item")
          .innerJoin("workspace", "workspace.id", "member_recent_item.workspace_id")
          .select([
            "member_recent_item.kind",
            "member_recent_item.ref",
            "member_recent_item.workspace_id",
            "member_recent_item.visited_at",
            "workspace.slug",
          ])
          .where("member_recent_item.member_id", "=", ctx.principal.id)
          .where("member_recent_item.tenant_id", "=", query.tenant)
          .orderBy("member_recent_item.visited_at", "desc")
          .limit(20)
          .execute();
        const items = [];
        for (const row of rows) {
          if (RUN_KINDS.includes(row.kind)) {
            const read = RUN_READ[row.kind] as (typeof RUN_READ)[string];
            const pipeline = row.kind === "pipeline_run";
            const run = await sql<{
              name: string;
              pipeline: string | null;
              trigger_detail: Record<string, unknown> | null;
            }>`
              select ${sql.ref(read.path)} as name,
                ${pipeline ? sql`pipeline, trigger_detail` : sql`null::text as pipeline, null::jsonb as trigger_detail`}
              from ${sql.table(row.kind)} where id = ${row.ref}::uuid and workspace_id = ${row.workspace_id}
            `.execute(db);
            const found = run.rows[0];
            if (!found?.name) continue;
            // A run of a whole pipeline is titled by the pipeline (#812).
            const name = pipeline
              ? pipelineRunTitleText({ ...found, model_path: found.name })
              : found.name;
            if (!(await may(read.permission, row.workspace_id))) continue;
            items.push({
              kind: row.kind,
              ref: row.ref,
              workspaceId: row.workspace_id,
              workspaceSlug: row.slug,
              title: name,
              visitedAt: row.visited_at.toISOString(),
            });
            continue;
          }
          if (row.kind === FOLDER_KIND) {
            // A folder is there while something is in it (decision 0031): kept by its path.
            const inside = await db
              .selectFrom("resource")
              .select(["id", "kind"])
              .where("workspace_id", "=", row.workspace_id)
              .where("path", "like", `${escapeLike(row.ref)}/%`)
              .limit(RECENT_FOLDER_LOOK)
              .execute();
            if (inside.length === 0) continue;
            const readable =
              (await may("resource:read", row.workspace_id)) ||
              (await someAsync(
                inside.filter((one) => !isFolderFileKind(one.kind)),
                async (one) => may(READ[one.kind] ?? "resource:read", row.workspace_id, one.id),
              ));
            if (!readable) continue;
            const file = (await folderPlaces(db, query.tenant, row.workspace_id)).get(
              placeKey(row.workspace_id, row.ref),
            );
            items.push({
              kind: row.kind,
              ref: row.ref,
              workspaceId: row.workspace_id,
              workspaceSlug: row.slug,
              title: file?.title ?? row.ref,
              path: row.ref,
              visitedAt: row.visited_at.toISOString(),
            });
            continue;
          }
          const resource = await db
            .selectFrom("resource")
            .select(["id", "title"])
            .where("workspace_id", "=", row.workspace_id)
            .where("kind", "=", row.kind)
            .where("path", "=", row.ref)
            .executeTakeFirst();
          if (!resource) continue;
          const permission = READ[row.kind] as string;
          if (
            !(await may(permission, row.workspace_id)) &&
            !(await may(permission, row.workspace_id, resource.id))
          ) {
            continue;
          }
          items.push({
            kind: row.kind,
            ref: row.ref,
            workspaceId: row.workspace_id,
            workspaceSlug: row.slug,
            // Its own title when it has one, with its path beside (decision 0031, section 11).
            title: resource.title || row.ref,
            path: row.ref,
            visitedAt: row.visited_at.toISOString(),
          });
        }
        return { items };
      },
    );

    app.put(
      "/me/recent-items",
      {
        config: { access: access.signedIn, preference: true },
        schema: {
          summary: "Remember something the caller opened",
          description: "For the command palette. A preference of the caller's own: no audit entry.",
          tags: ["identity"],
          body: Type.Object({
            tenantId: Id,
            workspaceId: Id,
            kind: Type.Union([...KINDS, ...RUN_KINDS].map((kind) => Type.Literal(kind))),
            ref: Type.String({ minLength: 1, maxLength: 255 }),
          }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, body }, reply) => {
        const memberId = ctx.principal.type === "member" ? ctx.principal.id : null;
        const workspace = memberId
          ? await db
              .selectFrom("workspace")
              .innerJoin("tenant_member", "tenant_member.tenant_id", "workspace.tenant_id")
              .select("workspace.id")
              .where("workspace.id", "=", body.workspaceId)
              .where("workspace.tenant_id", "=", body.tenantId)
              .where("tenant_member.member_id", "=", memberId)
              .executeTakeFirst()
          : undefined;
        if (!memberId || !workspace) {
          // Nothing is kept for someone who is not a member there: nothing changed.
          ctx.mutated = true;
          return reply.code(204).send(null);
        }
        await ctx.keepPreference(async (keep) => {
          await keep
            .insertInto("member_recent_item")
            .values({
              member_id: memberId,
              tenant_id: body.tenantId,
              workspace_id: body.workspaceId,
              kind: body.kind,
              ref: body.ref,
            })
            .onConflict((c) =>
              c
                .columns(["member_id", "tenant_id", "workspace_id", "kind", "ref"])
                .doUpdateSet({ visited_at: new Date() }),
            )
            .execute();
          // The newest twenty are kept.
          await sql`
            delete from member_recent_item where (member_id, tenant_id, workspace_id, kind, ref) in (
              select member_id, tenant_id, workspace_id, kind, ref from member_recent_item
              where member_id = ${memberId} and tenant_id = ${body.tenantId}
              order by visited_at desc offset 20
            )
          `.execute(keep);
        });
        return reply.code(204).send(null);
      },
    );
  };
}
