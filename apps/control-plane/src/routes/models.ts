import { createHash } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import {
  MODEL_KIND,
  type ModelBody,
  type ModelTest,
  modelKind,
  PATH_PATTERN,
  SYSTEM_COLUMNS,
  type TablePolicy,
} from "@volvel/manifest";
import {
  describedColumnProblems,
  holdQuery,
  QueryRefused,
  type ToCheckAgain,
  writtenAgain,
} from "@volvel/sql";
import { Type } from "typebox";
import type { Db } from "../kernel/audit.js";
import { loadCatalog, rulePathProblems } from "../kernel/data/apply.js";
import { countSeenRows } from "../kernel/data/check-as.js";
import { seenAs } from "../kernel/data/enter.js";
import { RoundedValues, roundedInResult } from "../kernel/data/exact-json.js";
import { previewTests, testLabel } from "../kernel/data/query/preview-tests.js";
import { reader } from "../kernel/data/query/reader.js";
import { refusal, runQuery } from "../kernel/data/query/run.js";
import { describeTable, scopeFor } from "../kernel/data/rows.js";
import { findingMarks } from "../kernel/data/source-versions.js";
import { badRequest, HttpError, notFound } from "../kernel/errors.js";
import { access, findWorkspace } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import {
  checkWorkspaceModel,
  modelIssue,
  workspaceModelGraph,
  workspacePipelines,
} from "../kernel/models.js";
import { resolveResource } from "../kernel/resolve.js";
import { ProblemIssue } from "../problem.js";
import { AnyObject, WorkspaceParams, WriteMode } from "./shared.js";

const base = "/tenants/:t/workspaces/:w/models";

/** The most rows a preview returns. */
const PREVIEW_ROWS = { default: 100, most: 1000 } as const;
/** How many repeated key values a preview names. */
const KEY_EXAMPLES = 5;

/** The SQL as a subquery can hold it: without the semicolons and space a statement ends in. */
function asSubquery(text: string): string {
  // Walked back from the end, not matched with a pattern: a pattern anchored at the end is
  // slow on a long run of spaces that does not end the text.
  let end = text.length;
  while (end > 0 && /[\s;]/.test(text[end - 1] as string)) end--;
  return text.slice(0, end);
}
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** What one test found on a model's preview (#669). */
const PreviewTest = Type.Object({
  index: Type.Integer({ description: "Where the test is in the `tests` given." }),
  type: Type.String({ description: "The test's type." }),
  name: Type.Optional(Type.String({ description: "An SQL test's name." })),
  passed: Type.Boolean({ description: "It ran, and no row breaks it." }),
  broke: Type.Integer({
    description:
      "How many rows break it; for `unique`, how many values more than one row holds. 0 when it did not run.",
  }),
  examples: Type.Array(AnyObject, {
    description:
      "Up to 20 of them, each by its columns. For `unique`, each value with `rows`, how many rows hold it.",
  }),
  error: Type.Union([Type.String(), Type.Null()], {
    description:
      "Why it has no answer: the deploy's refusal of the test, in its words; Postgres's words when " +
      "its SQL fails; or that the preview reached the SQL time limit before it ran. Null when it ran.",
  }),
  ran: Type.Boolean({ description: "Whether it ran." }),
});

const Read = Type.Object({
  name: Type.String({ description: "The table's path, as the SQL names it." }),
  line: Type.Integer({ description: "The line of the SQL that names it first, from 1." }),
  column: Type.Integer({ description: "The column, from 1." }),
  kind: Type.Union([Type.Literal("model"), Type.Literal("table"), Type.Literal("unknown")], {
    description:
      "`model` for a derived table, which another model builds; `table` for a custom table; `unknown` for neither.",
  }),
});

/** What the check knows of an extract's source table, from what a worker last read of it. */
const ExtractCheck = Type.Object(
  {
    describedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()], {
      description: "When a worker last read the table. Null when none has.",
    }),
    columns: Type.Array(
      Type.Object({
        name: Type.String({ description: "The derived table's column." }),
        source: Type.String({ description: "The source's column it copies." }),
        type: Type.String({ description: "The column type it becomes." }),
        sourceType: Type.String({ description: "Its type in the source, as Postgres names it." }),
        conversion: Type.Optional(
          Type.String({ description: "How its value is converted: text, numeric, json or zone." }),
        ),
        zone: Type.Optional(
          Type.String({ description: "For a time without a time zone: the zone it is read in." }),
        ),
      }),
      { description: "The columns it copies, in order, through the one type map." },
    ),
    lines: Type.Array(Type.String(), {
      description:
        "What the deploy review will say of its types: a numeric's digits, a zone, a type kept as text, a column left out.",
    }),
  },
  { description: "For an extract (decision 0018): its source table as a worker last read it." },
);

/** A change in a data source that marks a model (decision 0026 §6). */
export const FindingMarkSchema = Type.Object(
  {
    id: Type.String({ description: "The finding." }),
    source: Type.String({ description: "The data source that changed." }),
    table: Type.String({ description: "Its table." }),
    extract: Type.String({ description: "The extract the change breaks." }),
    is: Type.Union([Type.Literal("extract"), Type.Literal("breaks")], {
      description:
        "`extract`: this is the extract the change breaks. `breaks`: a SQL model downstream that Postgres refuses against the changed table.",
    }),
    headline: Type.String({ description: "The finding in one sentence." }),
    text: Type.String({ description: "What to say on this model, as every place says it." }),
  },
  {
    description:
      "An open finding of the data source's schema history that names this model: read `GET …/data-source-schemas/*` for the whole of it.",
  },
);

/** A pipeline, with what its folder's optional file says (decisions 0027 and 0031). */
export const PipelineSchema = Type.Object(
  {
    path: Type.String({ description: "Its folder, which is its path." }),
    title: Type.Union([Type.String(), Type.Null()], {
      description:
        "The title its folder's `folder.yaml` gives it. Null when it has no file, or the file gives none.",
    }),
    description: Type.Union([Type.String(), Type.Null()], {
      description:
        "What its folder's `folder.yaml` says it is for. Null when it has no file, or the file says nothing.",
    }),
    file: Type.Boolean({
      description:
        "Whether its folder has a `folder.yaml`, the resource `<path>/folder`. Before 0.13 this was its `pipeline.yaml`.",
    }),
    keptIn: Type.Union([Type.Literal("console"), Type.Literal("repository"), Type.Null()], {
      description:
        "Where its file is kept: `repository` when it was last deployed from the repository's files, `console` otherwise. Null when it has no file. Its models each say their own.",
    }),
    draft: Type.Boolean({ description: "Whether a draft changes its file. Only with `drafts`." }),
    parent: Type.Union([Type.String(), Type.Null()], {
      description:
        "The pipeline it is a sub-pipeline of: the folder above it. Null for a pipeline at the top.",
    }),
    children: Type.Array(Type.String(), {
      description:
        "Its sub-pipelines: the pipelines directly under it, by path. A run or a pause of it runs or holds them too.",
    }),
  },
  {
    description:
      "A pipeline: a folder with a model in it or in a folder under it, and the folder's optional `folder.yaml`. Its own models are the models directly in its folder; its sub-pipelines are the pipelines directly under it.",
  },
);

export const ModelGraphSchema = Type.Object({
  models: Type.Array(
    Type.Object({
      path: Type.String({ description: "The model's path, which is its derived table's too." }),
      folder: Type.String({
        description: "The folder it is in, which is its pipeline. Empty at the top.",
      }),
      writeMode: WriteMode,
      inputs: Type.Array(Read, { description: "The tables its SQL reads." }),
      language: Type.Optional(
        Type.Literal("typescript", {
          description:
            "`typescript` for a code model, whose inputs are its `reads`. Left out for SQL.",
        }),
      ),
      source: Type.Optional(
        Type.Object(
          {
            path: Type.String({ description: "The data source, by path." }),
            table: Type.String({ description: "Its table, by its name there." }),
            setUp: Type.Optional(
              Type.Boolean({
                description:
                  "Whether the data source is set up in this workspace. Where it is not, a dev workspace deploys the extract, its runs fail saying so, and what reads it is not run.",
              }),
            ),
          },
          {
            description:
              "For an extract: the data source's table it copies, its one input, drawn beside it.",
          },
        ),
      ),
      draft: Type.Boolean({ description: "Whether a draft changes it. Only with `drafts`." }),
      finding: Type.Optional(FindingMarkSchema),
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
  pipelines: Type.Array(PipelineSchema, {
    description:
      "Each pipeline: every folder with a model in it or under it, by path, in the order of the tree, with what its `folder.yaml` says, its parent and its sub-pipelines. The models at the top are in none.",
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
            "model that reads another's derived table, and each pipeline with what its `folder.yaml` " +
            "says. With `drafts`, the graph as it will be " +
            "when the workspace's drafts are deployed, with what only a draft changes marked.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          querystring: Type.Object({ drafts: Type.Optional(Type.Boolean()) }),
          response: { 200: ModelGraphSchema },
        },
      },
      async ({ params, query }) => {
        const drafts = query.drafts === true;
        const graph = await workspaceModelGraph(db, params.w, { drafts });
        // What a change in a data source breaks, marked on the extract and the models (#597).
        const marks = await findingMarks(db, params.w);
        const folders = graph.models.map((node) => node.folder);
        return {
          ...graph,
          pipelines: await workspacePipelines(db, params.w, folders, { drafts }),
          models: graph.models.map((node) => {
            const finding = marks.get(node.path);
            return finding ? { ...node, finding } : node;
          }),
        };
      },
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
              inputs: Type.Array(Read, {
                description:
                  "The tables its SQL reads, each where the SQL first names it. Empty when the body fails its schema.",
              }),
              columns: Type.Union([Type.Array(Type.String()), Type.Null()], {
                description:
                  "The columns its SELECT gives, in order. Null when they cannot be known without " +
                  "the database (a `*`), or the SQL could not be read.",
              }),
              extract: Type.Optional(ExtractCheck),
              finding: Type.Optional(FindingMarkSchema),
              preview: Type.Object(
                {
                  timeoutSeconds: Type.Integer({
                    description: "How long a preview runs before it is stopped.",
                  }),
                  mostRows: Type.Integer({ description: "The most rows a preview returns." }),
                },
                { description: "What a preview of the model allows." },
              ),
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
        const preview = {
          timeoutSeconds: Math.round(kernel.config.limits.sqlStatementTimeoutMs / 1000),
          mostRows: PREVIEW_ROWS.most,
        };
        // A body the schema refuses is said as its problems: an editor shows them as the rest.
        if (!shape.ok) {
          return {
            inputs: [],
            columns: null,
            preview,
            problems: shape.issues.map((issue) => ({
              path: `${body.path} (model)`,
              message: `${issue.path} ${issue.message}`,
              model: body.path,
              field: issue.path,
              sentence: issue.message,
            })),
          };
        }
        const checked = await checkWorkspaceModel(db, params.w, {
          path: body.path,
          body: body.body as unknown as ModelBody,
          ...(body.renamedFrom !== undefined ? { renamedFrom: body.renamedFrom } : {}),
        });
        const finding = (await findingMarks(db, params.w)).get(body.path);
        return { ...checked, ...(finding ? { finding } : {}), preview };
      },
    );

    app.post(
      `${base}/check-as`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` on the model and `data_all:read` on its table, as reading a table as someone does.",
          ),
        },
        schema: {
          summary: "Check a model's row rules as a person: which of its rows they would see",
          description:
            "Counts the rows of the model's derived table, as its last run built them, that a " +
            "person would see under the given rules (left out, the deployed ones), and with " +
            "`column` how many of that column's different values. The rules are compiled as a " +
            "deploy compiles them, and the person is read as `GET …/rows/<table>?as=` reads them: " +
            "an end user with their groups and attributes, or with `asGroup` someone in that group " +
            "who owns no row. Rules that are not valid for the table's columns are refused in the " +
            "deploy's words. Nothing is saved, and, as a read of rows as someone, nothing is " +
            "written to the audit log. A model that has never been built answers 409 " +
            "`not_built`: a preview is read with the caller's own rules, so its rows cannot be " +
            "counted for someone else.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          body: Type.Object({
            path: Type.String({
              pattern: PATH_PATTERN,
              maxLength: 255,
              description: "The model.",
            }),
            rules: Type.Optional(
              Type.Unsafe<Record<string, unknown>>({
                ...AnyObject,
                description:
                  "The rules to check, in the shape of the model's `rules`: `{type: open}` for " +
                  "anyone who can read data, `{type: rules, rules: [...]}` for rules that decide, " +
                  "and `{type: rules, rules: []}` for only the permission to read every row. Left " +
                  "out, the rules its table has now.",
              }),
            ),
            as: Type.Optional(
              Type.String({
                format: "uuid",
                description: "Check as this end user: the rows the rules give them.",
              }),
            ),
            asGroup: Type.Optional(
              Type.String({
                format: "uuid",
                description:
                  "Check as someone in this group, of members or of end users, who owns no row.",
              }),
            ),
            column: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 100,
                description:
                  "A column of the table, often the one a rule tests, to count its values too: " +
                  'the "1 of 3 clinics".',
              }),
            ),
          }),
          response: {
            200: Type.Object({
              seen: Type.Integer({ description: "The rows of the table the person would see." }),
              total: Type.Integer({ description: "The rows the table holds." }),
              column: Type.Optional(
                Type.Object(
                  {
                    name: Type.String(),
                    seen: Type.Integer({
                      description:
                        "The different values of the column in the rows the person would see. Empty values are not counted.",
                    }),
                    total: Type.Integer({
                      description:
                        "The different values of the column in all the table's rows. Empty values are not counted.",
                    }),
                  },
                  { description: "With `column`: its values, counted as `seen` and `total` are." },
                ),
              ),
              builtAt: Type.String({
                format: "date-time",
                description: "When the run that last built the table finished.",
              }),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        // A check changes nothing: nothing is written, and nothing is audited, as a read of a
        // table's rows as someone is not (`GET …/rows/<table>?as=`).
        ctx.mutated = true;
        await findWorkspace(kernel, params.t, params.w);
        if ((body.as === undefined) === (body.asGroup === undefined)) {
          throw badRequest("Say who to check as: `as`, an end user, or `asGroup`, a group.");
        }
        const at = { tenantId: params.t, workspaceId: params.w };
        // The model at the path, or the one renamed from it while its old path lasts.
        const model = (await resolveResource(db, params.w, body.path, { kind: MODEL_KIND }))
          ?.resource;
        const resourceAt = { ...at, ...(model ? { resourceId: model.id } : {}) };
        await ctx.authorize("resource:read", resourceAt);
        await ctx.authorize("data_all:read", resourceAt);
        const neverBuilt = (deployed: boolean) =>
          new HttpError(
            409,
            "not_built",
            `"${body.path}" has never been built. ${deployed ? "Run it" : "Deploy it, and run it"} once to check who sees which rows.`,
          );
        if (!model) {
          const draft = await db
            .selectFrom("resource_draft")
            .select("path")
            .where("workspace_id", "=", params.w)
            .where("kind", "=", MODEL_KIND)
            .where("path", "=", body.path)
            .where("deleted", "=", false)
            .executeTakeFirst();
          if (!draft) throw notFound(`The model "${body.path}"`);
          throw neverBuilt(false);
        }
        const store = await kernel.data.forTenant(params.t);
        const found = await store.owner
          .selectFrom("data_table")
          .select(["id", "name", "physical_name", "policy"])
          .where("workspace_id", "=", params.w)
          .where("resource_id", "=", model.id)
          .where("status", "=", "active")
          .executeTakeFirst();
        const built = await db
          .selectFrom("model_run")
          .select((eb) => eb.fn.max("finished_at").as("at"))
          .where("workspace_id", "=", params.w)
          .where("resource_id", "=", model.id)
          .where("status", "=", "succeeded")
          .executeTakeFirst();
        if (!found || !built?.at) throw neverBuilt(true);
        const table = await describeTable(store.owner, params.w, found.name);
        const policy = (body.rules ?? found.policy) as TablePolicy;
        // No rule at all is the Access tab's "Only the all-rows permission", which a model's
        // file holds as `rules: []` (#684): it is checked as any other rules are.
        if (body.rules !== undefined) {
          await refuseRules(
            { workspaceId: params.w, owner: store.owner },
            body.path,
            model.body as unknown as ModelBody,
            body.rules,
            {
              id: found.id,
              columns: table.columns.filter(
                (one) => !(SYSTEM_COLUMNS as readonly string[]).includes(one.name),
              ),
            },
          );
        }
        const column =
          body.column === undefined
            ? undefined
            : table.columns.find((one) => one.name === body.column);
        if (body.column !== undefined && !column) {
          throw badRequest(`"${body.column}" is not a column of ${table.name}.`);
        }
        const scope = await seenAs(
          kernel,
          params.t,
          { principalId: ctx.principal.id, all: true },
          body.as,
          body.asGroup,
        );
        const counted = await countSeenRows(
          kernel,
          at,
          { id: found.id, physicalName: found.physical_name },
          policy,
          scope,
          column ? { name: column.name, physicalName: column.physicalName } : undefined,
        );
        return { ...counted, builtAt: new Date(built.at).toISOString() };
      },
    );

    /**
     * Refuses rules a deploy of the model would refuse against the table it has now, in the
     * deploy's words: its shape, a rule that allows more than `read`, a column the table does
     * not have, and a path through references that does not lead to one it can compare.
     */
    async function refuseRules(
      at: { workspaceId: string; owner: Db },
      path: string,
      deployed: ModelBody,
      rules: Record<string, unknown>,
      table: { id: string; columns: readonly { name: string }[] },
    ) {
      const body = { ...deployed, rules } as unknown as ModelBody;
      const shape = kernel.kinds.validateManifest({
        kind: MODEL_KIND,
        schemaVersion: modelKind.schemaVersion,
        path,
        ownership: "ui",
        body: body as unknown as Record<string, unknown>,
      });
      const ofRules = (field: string | undefined) => field?.startsWith("/body/rules") === true;
      let issues: ProblemIssue[] = [];
      if (!shape.ok) {
        issues = shape.issues
          .filter((issue) => ofRules(issue.path))
          .map((issue) => ({
            path: `${path} (model)`,
            message: `${issue.path} ${issue.message}`,
            model: path,
            field: issue.path,
            sentence: issue.message,
          }));
      } else {
        // The check every deploy runs, then the one it runs on the columns Postgres describes:
        // the table's, which a SELECT with a `*` is known by only here.
        const checked = await checkWorkspaceModel(db, at.workspaceId, { path, body });
        const said = new Set<string>();
        const add = (issue: ProblemIssue) => {
          const key = `${issue.field} ${issue.sentence}`;
          if (said.has(key) || !ofRules(issue.field)) return;
          said.add(key);
          issues.push(issue);
        };
        for (const issue of checked.problems) add(issue);
        for (const problem of describedColumnProblems(
          { path, body },
          table.columns.map((one) => one.name),
        )) {
          add(modelIssue(problem));
        }
        // A path through references, as the deploy's `checkRulePaths` reads it.
        if (issues.length === 0) {
          const catalog = await loadCatalog(at.owner, at.workspaceId);
          const own = catalog.find((one) => one.id === table.id);
          for (const problem of own
            ? rulePathProblems(catalog, own, rules as unknown as TablePolicy)
            : []) {
            const field = `/body/rules/rules/${problem.index}/when/column`;
            add({
              path: `${path} (model)`,
              message: `${field} ${problem.message}`,
              model: path,
              field,
              sentence: problem.message,
            });
          }
        }
      }
      if (issues.length > 0) {
        throw badRequest(`The rules of "${path}" are not valid for its table.`, issues);
      }
    }

    app.post(
      `${base}/preview`,
      {
        config: { access: access.workspace("sql:read") },
        schema: {
          summary: "Run a model's SELECT, and read a sample of its rows",
          description:
            "Runs the model's SQL as `queries/run` runs a query: read-only, over the workspace's " +
            "tables, with the caller's row rules, and recorded in the audit log with its text and " +
            "not its result. Nothing is written. At most 1000 rows come back, and a run that takes " +
            "longer than the instance's SQL time limit is stopped, saying so. With `mergeKey`, " +
            "the whole result, not only the sample, is counted for key values that repeat. " +
            "With `tests`, the model's tests are tried on its rows before it is deployed: each over " +
            "the whole result of the SELECT, not only the sample, with `this` bound to that result, " +
            "counted as a run counts them, and nothing is written. The answer then says `scope` and " +
            "`readAs`: what the tests saw, which can differ from what a run's tests see. A preview " +
            "reads as the caller, with their row rules; a run reads every row. A run of an " +
            "incremental or partitioned model tests only its window; the preview tests the whole " +
            "result. The instance's SQL time limit covers the SELECT and every test together.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          body: Type.Object({
            sql: Type.String({ minLength: 1, maxLength: 20_000 }),
            limit: Type.Optional(
              Type.Integer({
                minimum: 1,
                maximum: PREVIEW_ROWS.most,
                default: PREVIEW_ROWS.default,
              }),
            ),
            mergeKey: Type.Optional(
              Type.Array(Type.String({ pattern: "^[a-z][a-z0-9_]*$" }), {
                minItems: 1,
                maxItems: 5,
                description: "The merge key's columns, to find key values that repeat.",
              }),
            ),
            tests: Type.Optional(
              Type.Array(AnyObject, {
                maxItems: 50,
                description:
                  "Tests to try on the preview, each in the shape a model's `tests` holds (`not_null`, " +
                  "`unique`, `accepted_values`, `references`, `sql`) and checked by the same schema. " +
                  "An SQL test is checked as the deploy checks it, and refused on that test in its words.",
              }),
            ),
            path: Type.Optional(
              Type.String({
                pattern: PATH_PATTERN,
                maxLength: 255,
                description: "The model's path, which the deploy's words about its tests name.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              columns: Type.Array(Type.Object({ name: Type.String(), type: Type.String() })),
              rows: Type.Array(Type.Array(Type.Unknown()), {
                description: "Each row's values, in the order of `columns`.",
              }),
              truncated: Type.Boolean({ description: "There were more rows than were returned." }),
              roundedNumbers: Type.Optional(RoundedValues),
              tables: Type.Array(Type.String(), { description: "The tables it read." }),
              tookMs: Type.Number({ description: "How long the sample took to run, in ms." }),
              timeoutSeconds: Type.Integer({
                description: "How long a preview runs before it is stopped.",
              }),
              keyRepeats: Type.Union(
                [
                  Type.Object({
                    count: Type.Integer({
                      description: "How many key values appear in more than one row.",
                    }),
                    examples: Type.Array(
                      Type.Object({
                        values: Type.Array(Type.Unknown(), {
                          description: "The key's values, in the order of `mergeKey`.",
                        }),
                        rows: Type.Integer({ description: "How many rows have them." }),
                      }),
                      { description: "Up to five of them, the most repeated first." },
                    ),
                  }),
                  Type.Null(),
                ],
                {
                  description:
                    "Key values that repeat in the whole result. Null with no `mergeKey`, or when " +
                    "a key column is not among the result's columns.",
                },
              ),
              tests: Type.Optional(
                Type.Array(PreviewTest, {
                  description: "With `tests`: what each test found, in the order they were given.",
                }),
              ),
              scope: Type.Optional(
                Type.Literal("whole_result", {
                  description:
                    "With `tests`: what the tests saw. `whole_result`: every row the SELECT gives, " +
                    "not only the sample. A run of an incremental or partitioned model tests only " +
                    "the rows of its window.",
                }),
              ),
              readAs: Type.Optional(
                Type.Literal("caller", {
                  description:
                    "With `tests`: whose rows. `caller`: the rows the caller may see, by the tables' " +
                    "row rules. A run reads every row, so its tests may find what the preview's do not.",
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        await findWorkspace(kernel, params.t, params.w);
        // Tests are checked by the schema a model's tests are, before anything runs.
        let tests: ModelTest[] | undefined;
        if (body.tests !== undefined) {
          const shape = kernel.kinds.validateManifest({
            kind: MODEL_KIND,
            schemaVersion: modelKind.schemaVersion,
            path: body.path ?? "preview",
            ownership: "ui",
            body: { sql: body.sql, tests: body.tests },
          });
          if (!shape.ok) {
            throw badRequest(
              "The tests are not valid.",
              shape.issues.map((issue) => ({
                path: issue.path.replace(/^\/body/, ""),
                message: issue.message,
              })),
            );
          }
          tests = body.tests as unknown as ModelTest[];
        }
        const at = { tenantId: params.t, workspaceId: params.w };
        const scope = await scopeFor(
          kernel,
          params.t,
          ctx.principal,
          await ctx.allowed("data_all:read", at),
        );
        const run = (text: string | ToCheckAgain, limit: number) =>
          runQuery(kernel, {
            tenantId: params.t,
            workspaceId: params.w,
            scope,
            text,
            limit,
            mayRead: reader(ctx, params),
          });
        const started = performance.now();
        const result = await run(asSubquery(body.sql), body.limit ?? PREVIEW_ROWS.default);
        const tookMs = Math.round(performance.now() - started);
        const tried = tests
          ? await previewTests(kernel, {
              tenantId: params.t,
              workspaceId: params.w,
              scope,
              path: body.path,
              text: body.sql,
              select: result.sql,
              columns: result.columns.map((one) => one.name),
              tests,
              mayRead: reader(ctx, params),
              deadline: started + kernel.config.limits.sqlStatementTimeoutMs,
            })
          : undefined;
        await ctx.mutate(async (_trx, audit) => {
          await audit({
            action: "sql.run",
            targetType: "workspace",
            targetId: params.w,
            tenantId: params.t,
            workspaceId: params.w,
            details: {
              sql: result.sql,
              hash: createHash("sha256").update(result.sql).digest("hex"),
              tables: result.tables,
              rows: result.rows.length,
              truncated: result.truncated,
              // That tests ran, by name: never their rows.
              ...(tests ? { tests: tests.map(testLabel) } : {}),
            },
          });
        });
        let keyRepeats: { count: number; examples: { values: unknown[]; rows: number }[] } | null =
          null;
        const key = body.mergeKey;
        if (key?.every((column) => result.columns.some((one) => one.name === column))) {
          const columns = key.map(quoted).join(", ");
          // Written again and held whole (`holdQuery`): the SQL's own end, such as a `-- note`,
          // ends with it.
          const held = await holdQuery(
            await writtenAgain(body.sql),
            (query) =>
              `select ${columns}, count(*) as vx_rows, count(*) over () as vx_keys from (${query}) as vx_model group by ${columns} having count(*) > 1 order by vx_rows desc`,
          ).catch((error) => {
            throw error instanceof QueryRefused ? refusal(error) : error;
          });
          const repeats = await run(held, KEY_EXAMPLES);
          const rows = repeats.rows as unknown[][];
          keyRepeats = {
            count: rows.length === 0 ? 0 : Number(rows[0]?.[key.length + 1]),
            examples: rows.map((row) => ({
              values: row.slice(0, key.length),
              rows: Number(row[key.length]),
            })),
          };
        }
        return {
          columns: result.columns,
          rows: result.rows,
          truncated: result.truncated,
          ...roundedInResult(result),
          tables: result.tables,
          tookMs,
          timeoutSeconds: Math.round(kernel.config.limits.sqlStatementTimeoutMs / 1000),
          keyRepeats,
          ...(tried
            ? { tests: tried, scope: "whole_result" as const, readAs: "caller" as const }
            : {}),
        };
      },
    );
  };
