import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { isCodeModel, MODEL_KIND, type ModelBody, PATH_PATTERN } from "@volvel/manifest";
import { Type } from "typebox";
import { composeDrafts } from "../kernel/authoring.js";
import { PREVIEW_SECONDS, previewEnding, startModelPreview } from "../kernel/code-models.js";
import { enterDrafts, mayWriteCode } from "../kernel/drafts.js";
import { conflict, forbidden, notFound } from "../kernel/errors.js";
import { storeBundle } from "../kernel/execution/bundles.js";
import { runLogLines } from "../kernel/execution/run-view.js";
import {
  announceCanceled,
  PREVIEW_CAPS,
  PREVIEW_TRIGGER,
  readPayload,
  takeCanceled,
} from "../kernel/execution/runs.js";
import { access, findWorkspace, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { Id, isoOrNull, NullableString, NullableTime, Time } from "./shared.js";

/**
 * A preview of a code model's draft (decision 0017 §8, the server side; the editor is #526): its
 * code run for real on a worker of the model's pool, from a preview bundle of the draft, its rows
 * checked as a run checks them and returned, at most 100 of them and 1 MB, in at most 60 seconds.
 * Nothing is landed or written, and no model run is made. One at a time per person per model.
 * Audited as `model.previewed` when it ends.
 */
export function modelPreviewRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";
    const custom = access.custom(
      "Needs `resource:write` in the workspace, as saving the model's draft does, and `code:write` with the tenant's console code on.",
    );

    /** Whoever may edit a code model's draft may preview it (decision 0017 §8). */
    const enter = async (ctx: RequestContext, params: { t: string; w: string }) => {
      const workspace = await findWorkspace(kernel, params.t, params.w);
      ctx.workspace = workspace;
      const { full } = await enterDrafts(ctx, workspace, "resource:write");
      // Someone held to pages or docs alone edits no model.
      if (!full) throw forbidden("resource:write");
      await mayWriteCode(kernel, ctx, workspace);
      return workspace;
    };

    const Preview = Type.Object({
      runId: Id,
      model: Type.String(),
      revision: Type.Integer({ description: "The draft's revision it ran." }),
      status: Type.String({
        description:
          "`queued` while no worker has taken it, `running`, `succeeded`, `failed` or `cancelled`.",
      }),
      rows: Type.Union([Type.Array(Type.Record(Type.String(), Type.Unknown())), Type.Null()], {
        description: `Up to ${PREVIEW_CAPS.rows} rows, as the code gave them and the output checked them. Null until it has succeeded.`,
      }),
      stopped: Type.Union([Type.Literal("rows"), Type.Literal("bytes"), Type.Null()], {
        description: `Why it stopped before the code ended: at ${PREVIEW_CAPS.rows} rows, or at ${PREVIEW_CAPS.bytes / 1024 / 1024} MB of them.`,
      }),
      error: NullableString,
      failure: Type.Union(
        [
          Type.Object({
            code: Type.String({
              description:
                "`no_worker` (no worker of the pool took it in 30 seconds), `replaced` (a newer preview of the model by the same person), `cancelled`, `timed_out`, `out_of_memory`, `output` (a row that does not match the output), `code_failed` or `lost`.",
            }),
            message: Type.String({ description: "What happened, in the editor's words." }),
            stack: Type.Optional(Type.String({ description: "The first lines of the stack." })),
            location: Type.Optional(
              Type.Object(
                { file: Type.String(), line: Type.Integer(), column: Type.Integer() },
                { description: "Where in the model's code it was thrown." },
              ),
            ),
          }),
          Type.Null(),
        ],
        {
          description: "Why it ended without its rows. Null while it goes, and once it succeeded.",
        },
      ),
      logs: Type.Array(
        Type.Object({
          seq: Type.Integer(),
          time: Time,
          level: Type.String(),
          message: Type.String(),
          fields: Type.Record(Type.String(), Type.Unknown()),
        }),
        { description: "The run's log, with what it was served masked." },
      ),
      createdAt: Time,
      startedAt: NullableTime,
      finishedAt: NullableTime,
    });

    app.post(
      `${base}/model-previews`,
      {
        config: { access: custom },
        schema: {
          summary: "Preview a code model's draft",
          description:
            "Runs the draft's code for real on a worker of the model's pool: its connections, " +
            "secrets and variables are the workspace's, and its calls to outside services are " +
            `made. At most ${PREVIEW_CAPS.rows} rows come back, checked against the draft's output, in at ` +
            `most ${PREVIEW_SECONDS} seconds (or the model's limit if lower), with no retries. ` +
            "Nothing is landed or written to any table, and no model run is made. A preview of " +
            "the same model you started before, still going, is canceled. With no worker of the " +
            "pool, it is canceled after 30 seconds. Audited as `model.previewed` when it ends.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id }),
          body: Type.Object({ model: Type.String({ pattern: PATH_PATTERN, maxLength: 255 }) }),
          response: { 201: Type.Object({ runId: Id, bundleId: Id }) },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const workspace = await enter(ctx, params);
        const draft = await db
          .selectFrom("resource_draft")
          .select(["path", "body", "revision", "deleted"])
          .where("workspace_id", "=", workspace.id)
          .where("kind", "=", MODEL_KIND)
          .where("path", "=", body.model)
          .executeTakeFirst();
        if (!draft || draft.deleted) throw notFound(`A draft of the model "${body.model}"`);
        if (!isCodeModel(draft.body)) {
          throw conflict("Only a code model is previewed: a SQL model's rows are its SELECT's.");
        }
        const { bundle } = await composeDrafts(kernel, db, workspace, [draft.path]);
        let canceled: ReturnType<typeof takeCanceled> = [];
        const started = await ctx.mutate(async (trx, audit) => {
          const stored = await storeBundle(
            kernel,
            trx,
            audit,
            workspace,
            ctx.principal,
            bundle,
            "preview",
          );
          const made = await startModelPreview(kernel, trx, {
            workspace,
            startedBy: { type: ctx.principal.type, id: ctx.principal.id },
            path: draft.path,
            revision: draft.revision,
            bundleId: stored.bundle.id,
            body: draft.body as unknown as ModelBody,
          });
          canceled = takeCanceled(trx);
          return { runId: made.runId, bundleId: stored.bundle.id };
        });
        // The last preview it replaced is audited as canceled, once this has committed.
        await announceCanceled(kernel, canceled);
        return reply.code(201).send(started);
      },
    );

    app.get(
      `${base}/model-previews/:id`,
      {
        config: { access: custom },
        schema: {
          summary: "A preview of a code model's draft: its rows and its log",
          description:
            "Ask again while `status` is `queued` or `running`. The rows are never stored " +
            "anywhere but the preview's own run, and are kept as long as a run's output is.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 200: Preview },
        },
      },
      async ({ ctx, params }) => {
        await enter(ctx, params);
        const run = await db
          .selectFrom("run")
          .innerJoin("bundle", "bundle.id", "run.bundle_id")
          .selectAll("run")
          .select("bundle.version as bundle_version")
          .where("run.id", "=", params.id)
          .where("run.workspace_id", "=", params.w)
          .where("run.trigger_type", "=", PREVIEW_TRIGGER)
          .executeTakeFirst();
        if (!run) throw notFound("The preview");
        const output =
          run.status === "succeeded"
            ? ((await readPayload(kernel, run.output, run.output_ref)) as {
                rows?: Record<string, unknown>[];
                stopped?: "rows" | "bytes" | null;
              } | null)
            : null;
        const logs = await runLogLines(kernel, run, { limit: 500 });
        const draft = (run.trigger_detail as { draft?: { revision?: number } }).draft;
        return {
          runId: run.id,
          model: run.script_path,
          revision: Number(draft?.revision ?? 0),
          status: run.status,
          rows: output?.rows ?? null,
          stopped: output?.stopped ?? null,
          error: run.error?.message ?? null,
          failure: await previewEnding(kernel, run),
          logs: logs.items.map(({ attempt: _attempt, ...line }) => line),
          createdAt: run.created_at.toISOString(),
          startedAt: isoOrNull(run.started_at),
          finishedAt: isoOrNull(run.finished_at),
        };
      },
    );
  };
}
