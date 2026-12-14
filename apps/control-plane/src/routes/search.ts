import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import { matcher, rank } from "@volvel/markup/fuzzy";
import { Type } from "typebox";
import { runIdMatch } from "../kernel/execution/run-id.js";
import { TAG_PATTERN } from "../kernel/execution/runs.js";
import { READ_PERMISSION } from "../kernel/folders.js";
import type { RequestContext } from "../kernel/http.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { keptInOf } from "../kernel/resources.js";
import { pipelineRunTitleText } from "../kernel/run-title.js";
import { listOf, nearSearch, SEARCH_CANDIDATES } from "../pagination.js";
import { Id, NoContent, NullableString } from "./shared.js";

/** What each kind of resource is read with, as the folder tree reads it (#761). */
const READ = READ_PERMISSION;
const KINDS = Object.keys(READ);
const RUN_KINDS = ["run", "flow_run", "pipeline_run"];
/** What each kind of run is read with, by its table, with the column its path is in. */
const RUN_READ: Record<string, { permission: string; path: string }> = {
  run: { permission: "run:read", path: "script_path" },
  flow_run: { permission: "flow_run:read", path: "flow_path" },
  pipeline_run: { permission: "model_run:read", path: "model_path" },
};

const Result = Type.Object({
  kind: Type.String({
    description: "A resource's kind, `run`, `flow_run`, `pipeline_run`, `member` or `end_user`.",
  }),
  id: Type.String(),
  ref: Type.String({ description: "A resource's path, or a run's or a person's ID." }),
  workspaceId: Type.Union([Id, Type.Null()]),
  workspaceSlug: NullableString,
  title: Type.String(),
  hint: Type.Union([Type.String(), Type.Null()], {
    description:
      "More about it: a run's status, a person's email address, a resource's description.",
  }),
  keptIn: Type.Optional(
    Type.Union([Type.Literal("repository"), Type.Literal("console")], {
      description:
        "For a model or a folder's file: where it is kept, in the repository when it was last deployed from there (#485).",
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
            "Resources by path (`#`), runs, flow runs and model runs by ID, an ID's first 8 or " +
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

        // Resources by path, as typed or spelled nearly so: the database narrows them, and they are
        // ranked as the console matches (#733), this workspace first.
        const current = query.workspace ?? "00000000-0000-0000-0000-000000000000";
        const near = nearSearch(q, ["path"]);
        const candidates = await sql<{
          id: string;
          workspace_id: string;
          kind: string;
          path: string;
          description: string | null;
          ownership: string;
          meta: { keptIn?: string } | null;
        }>`
          select id, workspace_id, kind, path, body->>'description' as description, ownership, meta from resource
          where tenant_id = ${params.t} and kind in (${sql.join(KINDS)}) and ${near.where}
          order by ${near.closeness} desc, (workspace_id = ${current}::uuid) desc, length(path), path
          limit ${SEARCH_CANDIDATES}
        `.execute(db);
        const rows = hereFirst(rank(q, candidates.rows, ["path"]), current);
        for (const row of rows) {
          if (items.length >= limit) break;
          const permission = READ[row.kind] as string;
          const readable =
            (await may(permission, row.workspace_id)) ||
            (row.kind === "interface" && (await may("resource:read", row.workspace_id))) ||
            // Someone bound to the resource alone may still read it.
            (await may(permission, row.workspace_id, row.id));
          if (!readable) continue;
          items.push({
            kind: row.kind,
            id: row.id,
            ref: row.path,
            workspaceId: row.workspace_id,
            workspaceSlug: slugOf.get(row.workspace_id) ?? null,
            title: row.path,
            hint: row.description,
            ...(row.kind === "model" || row.kind === "folder" || row.kind === "pipeline"
              ? { keptIn: keptInOf(row) }
              : {}),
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
      title: Type.String(),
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
          const resource = await db
            .selectFrom("resource")
            .select("id")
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
            title: row.ref,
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
