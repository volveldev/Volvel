import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { newId, sql } from "@volvel/db";
import { type FlowBody, type FlowNode, validateJson } from "@volvel/manifest";
import { Type } from "typebox";
import type { Target } from "../kernel/authorize.js";
import { badRequest, conflict, notFound } from "../kernel/errors.js";
import { redact } from "../kernel/execution/redact.js";
import { readPayload } from "../kernel/execution/runs.js";
import { flowKnown } from "../kernel/flows/known.js";
import { access, findWorkspace } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { resolveResource } from "../kernel/resolve.js";
import { listOf } from "../pagination.js";
import { Id, iso, NoContent, Time, WorkspaceParams } from "./shared.js";

/** The most samples one start keeps: the editor lists them all, to suggest and to preview from. */
export const MAX_SAMPLES_PER_START = 20;
/**
 * The largest input a sample keeps, as JSON. A sample is read by the editor as it is opened, so a
 * larger one is refused and not stored apart, as a run's input is.
 */
export const MAX_SAMPLE_BYTES = 256 * 1024;

const Sample = Type.Object({
  id: Id,
  flow: Type.String({ description: "The flow, by the path it has now." }),
  start: Type.String({ description: "The start, by the name it has now." }),
  name: Type.String(),
  input: Type.Unknown({ description: "The input, with what looks secret masked." }),
  flowRunId: Type.Union([Id, Type.Null()], { description: "The run it was saved from." }),
  createdBy: Type.Object({
    type: Type.Union([Type.String(), Type.Null()]),
    id: Type.Union([Type.String(), Type.Null()]),
  }),
  createdAt: Time,
});

const FlowPath = Type.String({ minLength: 1, maxLength: 255, description: "The flow's path." });
const StartName = Type.String({
  minLength: 1,
  maxLength: 200,
  description: "The start's name in the flow, or its key.",
});

/** A start as the flow says it, by the key that survives renaming it. */
interface Start {
  /** The flow's resource key. */
  flowKey: string;
  resourceId: string | null;
  startKey: string;
  /** The step's name now. */
  node: string;
  schema: Record<string, unknown> | undefined;
}

export function flowSampleRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";

    /**
     * The flow and start a request names, as the editor sees them: the draft when there is one
     * (a flow being built has no other form), else the deployed flow. Both are kept by key.
     */
    const resolve = async (
      params: { t: string; w: string },
      ctx: { authorize: (permission: string, target: Target) => Promise<void> },
      permission: "flow:read" | "flow:write",
      flow: string,
      start: string,
    ): Promise<Start> => {
      await findWorkspace(kernel, params.t, params.w);
      const draft = await db
        .selectFrom("resource_draft")
        .select(["key", "body"])
        .where("workspace_id", "=", params.w)
        .where("kind", "=", "flow")
        .where("path", "=", flow)
        .where("deleted", "=", false)
        .executeTakeFirst();
      // Without a draft, the deployed flow, found as every path is: a former path still answers.
      const deployed = draft
        ? await db
            .selectFrom("resource")
            .select(["id", "key", "body"])
            .where("workspace_id", "=", params.w)
            .where("kind", "=", "flow")
            .where("key", "=", draft.key)
            .executeTakeFirst()
        : (await resolveResource(db, params.w, flow, { kind: "flow" }))?.resource;
      await ctx.authorize(permission, {
        tenantId: params.t,
        workspaceId: params.w,
        ...(deployed ? { resourceId: deployed.id } : {}),
      });
      const found = draft
        ? { key: draft.key, body: draft.body as unknown as FlowBody }
        : deployed
          ? { key: deployed.key, body: deployed.body as unknown as FlowBody }
          : undefined;
      if (!found) throw notFound(`The flow ${flow}`);
      const entries = Object.entries(found.body.nodes ?? {}).filter(
        (one): one is [string, Extract<FlowNode, { type: "trigger" }>] => one[1].type === "trigger",
      );
      const match =
        entries.find(([name]) => name === start) ??
        entries.find(([name, node]) => (node.key ?? name) === start);
      if (!match) {
        throw notFound(
          `The start "${start}" in ${flow}. It has ${
            entries.length > 0
              ? entries.map(([name]) => `"${name}"`).join(", ")
              : "no start yet; add one first"
          }`,
        );
      }
      const [node, trigger] = match;
      const schema = (trigger.trigger as { input?: unknown }).input;
      return {
        flowKey: found.key,
        resourceId: deployed?.id ?? null,
        startKey: trigger.key ?? node,
        node,
        schema:
          typeof schema === "object" && schema !== null
            ? (schema as Record<string, unknown>)
            : undefined,
      };
    };

    const shown = (
      row: {
        id: string;
        name: string;
        input: unknown;
        flow_run_id: string | null;
        created_by_type: string | null;
        created_by_id: string | null;
        created_at: Date;
      },
      at: { flow: string; start: string },
      schema: Record<string, unknown> | undefined,
    ) => ({
      id: row.id,
      flow: at.flow,
      start: at.start,
      name: row.name,
      // Stored masked; read masked again, by a schema that has since marked a field secret.
      input: redact(row.input, schema),
      flowRunId: row.flow_run_id,
      createdBy: { type: row.created_by_type, id: row.created_by_id },
      createdAt: iso(row.created_at),
    });

    app.get(
      `${base}/flow-samples`,
      {
        config: {
          access: access.custom("Needs `flow:read` at the workspace or at the flow itself."),
        },
        schema: {
          summary: "The samples kept for a start of a flow, newest first",
          description:
            "A sample is an input a person kept for a start, from a run or typed, so the editor can suggest and preview from it. " +
            "They are kept against the flow and the start by key, so they stay through a rename of either.",
          tags: ["flows"],
          params: WorkspaceParams,
          querystring: Type.Object({ flow: FlowPath, start: StartName }),
          response: { 200: listOf(Sample, MAX_SAMPLES_PER_START) },
        },
      },
      async ({ ctx, params, query }) => {
        const start = await resolve(params, ctx, "flow:read", query.flow, query.start);
        const rows = await db
          .selectFrom("flow_sample")
          .selectAll()
          .where("workspace_id", "=", params.w)
          .where("flow_key", "=", start.flowKey)
          .where("start_key", "=", start.startKey)
          .orderBy("created_at", "desc")
          .orderBy("id", "desc")
          .limit(MAX_SAMPLES_PER_START)
          .execute();
        return {
          items: rows.map((row) =>
            shown(row, { flow: query.flow, start: start.node }, start.schema),
          ),
        };
      },
    );

    app.post(
      `${base}/flow-samples`,
      {
        config: {
          access: access.custom("Needs `flow:write` at the workspace or at the flow itself."),
        },
        schema: {
          summary: "Keep an input as a named sample of a start",
          description:
            "Name a run (`flowRunId`) to keep the input it was started with, or give an `input` that was typed. " +
            "The input must be what the start's schema takes, and is kept with what looks secret masked, because " +
            "the editor shows it. A start keeps at most 20; a name already used for the start answers 409 and names " +
            "the sample that has it, so saving twice leaves one.",
          tags: ["flows"],
          params: WorkspaceParams,
          body: Type.Object({
            flow: FlowPath,
            start: StartName,
            name: Type.String({ minLength: 1, maxLength: 100 }),
            flowRunId: Type.Optional(Id),
            input: Type.Optional(Type.Unknown()),
          }),
          response: { 201: Sample },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const start = await resolve(params, ctx, "flow:write", body.flow, body.start);
        const name = body.name.trim();
        if (name.length === 0) {
          throw badRequest("Name the sample, so you can tell it from the others.", [
            { path: "/name", message: "is needed" },
          ]);
        }
        if ((body.flowRunId === undefined) === (body.input === undefined)) {
          throw badRequest(
            "Give the run to keep the input of (`flowRunId`), or the input itself (`input`), and not both.",
          );
        }
        let input: unknown = body.input;
        let known: Awaited<ReturnType<typeof flowKnown>> | undefined;
        if (body.flowRunId !== undefined) {
          const run = await db
            .selectFrom("flow_run")
            .select(["input", "input_ref", "trigger_node"])
            .where("id", "=", body.flowRunId)
            .where("workspace_id", "=", params.w)
            .executeTakeFirst();
          if (!run) throw notFound("The flow run");
          if (run.trigger_node !== start.node && run.trigger_node !== start.startKey) {
            throw conflict(
              `That run started at "${run.trigger_node}", not at "${start.node}". Keep the input of a run of this start, or pick the start it ran.`,
            );
          }
          input = await readPayload(kernel, run.input, run.input_ref);
          known = await flowKnown(kernel, db, body.flowRunId);
        }
        if (start.schema) {
          const issues = validateJson(start.schema, input ?? {}, "/input");
          if (issues.length > 0) {
            throw badRequest(
              "The input does not match what this start takes. Change it to fit, or change the start's schema.",
              issues,
            );
          }
        }
        const text = JSON.stringify(redact(input ?? {}, start.schema, known));
        if (Buffer.byteLength(text) > MAX_SAMPLE_BYTES) {
          throw badRequest(
            `The input is larger than a sample keeps (${MAX_SAMPLE_BYTES / 1024} KB). Keep a smaller one, or only the part the flow uses.`,
          );
        }
        const made = await ctx.mutate(async (trx, audit) => {
          // One save at a time per start, so the limit and the name hold for two at once.
          const lock = `${params.w}:${start.flowKey}:${start.startKey}`;
          await sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 7))`.execute(trx);
          const same = await trx
            .selectFrom("flow_sample")
            .select(["id", "created_at"])
            .where("workspace_id", "=", params.w)
            .where("flow_key", "=", start.flowKey)
            .where("start_key", "=", start.startKey)
            .where("name", "=", name)
            .executeTakeFirst();
          if (same) {
            throw conflict(
              `A sample named "${name}" is already kept for this start (id ${same.id}, saved ${iso(same.created_at)}). Delete it first to keep another under the name, or use a different name.`,
            );
          }
          const count = await trx
            .selectFrom("flow_sample")
            .select(sql<string>`count(*)`.as("n"))
            .where("workspace_id", "=", params.w)
            .where("flow_key", "=", start.flowKey)
            .where("start_key", "=", start.startKey)
            .executeTakeFirstOrThrow();
          if (Number(count.n) >= MAX_SAMPLES_PER_START) {
            throw conflict(
              `A start keeps at most ${MAX_SAMPLES_PER_START} samples, and this one has ${count.n}. Delete one you no longer use, then keep this one.`,
            );
          }
          const row = await trx
            .insertInto("flow_sample")
            .values({
              id: newId(),
              tenant_id: params.t,
              workspace_id: params.w,
              flow_key: start.flowKey,
              start_key: start.startKey,
              name,
              input: text,
              flow_run_id: body.flowRunId ?? null,
              created_by_type: ctx.principal.type,
              created_by_id: ctx.principal.id,
            })
            .returningAll()
            .executeTakeFirstOrThrow();
          await audit({
            action: "flow.sample_saved",
            targetType: "flow_sample",
            targetId: row.id,
            tenantId: params.t,
            workspaceId: params.w,
            details: {
              flow: body.flow,
              start: start.node,
              name,
              flowRunId: body.flowRunId ?? null,
            },
          });
          return row;
        });
        return reply
          .code(201)
          .send(shown(made, { flow: body.flow, start: start.node }, start.schema));
      },
    );

    app.delete(
      `${base}/flow-samples/:id`,
      {
        config: {
          access: access.custom("Needs `flow:write` at the workspace or at the flow itself."),
        },
        schema: {
          summary: "Delete a sample",
          description: "To rename a sample, delete it and keep the input again under the new name.",
          tags: ["flows"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await findWorkspace(kernel, params.t, params.w);
        const sample = await db
          .selectFrom("flow_sample")
          .select(["flow_key", "name"])
          .where("id", "=", params.id)
          .where("workspace_id", "=", params.w)
          .executeTakeFirst();
        const flow = sample
          ? await db
              .selectFrom("resource")
              .select("id")
              .where("workspace_id", "=", params.w)
              .where("kind", "=", "flow")
              .where("key", "=", sample.flow_key)
              .executeTakeFirst()
          : undefined;
        await ctx.authorize("flow:write", {
          tenantId: params.t,
          workspaceId: params.w,
          ...(flow ? { resourceId: flow.id } : {}),
        });
        if (!sample) throw notFound("The sample");
        await ctx.mutate(async (trx, audit) => {
          await trx
            .deleteFrom("flow_sample")
            .where("id", "=", params.id)
            .where("workspace_id", "=", params.w)
            .execute();
          await audit({
            action: "flow.sample_deleted",
            targetType: "flow_sample",
            targetId: params.id,
            tenantId: params.t,
            workspaceId: params.w,
            details: { name: sample.name },
          });
        });
        return reply.code(204).send(null);
      },
    );
  };
}
