import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { MODEL_KIND, type ModelBody, modelKind, PATH_PATTERN } from "@volvel/manifest";
import { Type } from "typebox";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { checkWorkspaceModel, workspaceModelGraph } from "../kernel/models.js";
import { ProblemIssue } from "../problem.js";
import { AnyObject, WorkspaceParams } from "./shared.js";

const base = "/tenants/:t/workspaces/:w/models";

const Read = Type.Object({
  name: Type.String({ description: "The table's path, as the SQL names it." }),
  line: Type.Integer({ description: "The line of the SQL that names it first, from 1." }),
  column: Type.Integer({ description: "The column, from 1." }),
  kind: Type.Union([Type.Literal("model"), Type.Literal("table"), Type.Literal("unknown")], {
    description:
      "`model` for a derived table, which another model builds; `table` for a custom table; `unknown` for neither.",
  }),
});

export const ModelGraphSchema = Type.Object({
  models: Type.Array(
    Type.Object({
      path: Type.String({ description: "The model's path, which is its derived table's too." }),
      folder: Type.String({
        description: "The folder it is in, which is its pipeline. Empty at the top.",
      }),
      writeMode: Type.Union([
        Type.Literal("replace"),
        Type.Literal("append"),
        Type.Literal("merge"),
      ]),
      inputs: Type.Array(Read, { description: "The tables its SQL reads." }),
      draft: Type.Boolean({ description: "Whether a draft changes it. Only with `drafts`." }),
    }),
  ),
  edges: Type.Array(
    Type.Object({
      from: Type.String({ description: "A model whose derived table is read." }),
      to: Type.String({ description: "The model that reads it." }),
      draft: Type.Boolean({ description: "Whether only a draft makes it. Only with `drafts`." }),
    }),
  ),
  order: Type.Array(Type.String(), {
    description:
      "The models in the order they run: each after the models it reads. A model in a circle is left out.",
  }),
});

/**
 * The graph a workspace's models make (#398), and the one model check for an editor. The
 * graph is inferred from the tables each model's SELECT names, as `volvel build` infers it.
 */
export const modelRoutes =
  (kernel: Kernel): FastifyPluginAsyncTypebox =>
  async (app) => {
    const db = kernel.db;

    app.get(
      `${base}/graph`,
      {
        config: { access: access.workspace("resource:read") },
        schema: {
          summary: "What the workspace's models read, and the order they run in",
          description:
            "Each model with the folder it is in, the tables its SQL reads, and an edge for each " +
            "model that reads another's derived table. With `drafts`, the graph as it will be " +
            "when the workspace's drafts are deployed, with what only a draft changes marked.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          querystring: Type.Object({ drafts: Type.Optional(Type.Boolean()) }),
          response: { 200: ModelGraphSchema },
        },
      },
      async ({ params, query }) =>
        workspaceModelGraph(db, params.w, { drafts: query.drafts === true }),
    );

    app.post(
      `${base}/check`,
      {
        config: { access: access.workspace("resource:read") },
        schema: {
          summary: "Check a model as its deploy will",
          description:
            "Checks a model's body against the workspace's tables and models, with its drafts in " +
            "place, by the check `volvel build` and every deploy run. Nothing is saved. A problem " +
            "in the SQL says its line and column in the SQL.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          body: Type.Object({
            path: Type.String({ pattern: PATH_PATTERN, maxLength: 255 }),
            body: AnyObject,
            renamedFrom: Type.Optional(Type.String({ pattern: PATH_PATTERN, maxLength: 255 })),
          }),
          response: {
            200: Type.Object({
              problems: Type.Array(ProblemIssue, {
                description: "What is wrong with it. Empty when nothing is.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        // A check changes nothing: nothing is written, and nothing is audited.
        ctx.mutated = true;
        const shape = kernel.kinds.validateManifest({
          kind: MODEL_KIND,
          schemaVersion: modelKind.schemaVersion,
          path: body.path,
          ownership: "ui",
          body: body.body,
        });
        // A body the schema refuses is said as its problems: an editor shows them as the rest.
        if (!shape.ok) {
          return {
            problems: shape.issues.map((issue) => ({
              path: `${body.path} (model)`,
              message: `${issue.path} ${issue.message}`,
              model: body.path,
              field: issue.path,
              sentence: issue.message,
            })),
          };
        }
        return {
          problems: await checkWorkspaceModel(db, params.w, {
            path: body.path,
            body: body.body as unknown as ModelBody,
            ...(body.renamedFrom !== undefined ? { renamedFrom: body.renamedFrom } : {}),
          }),
        };
      },
    );
  };
