/**
 * The assistant's `run` runs a deployed model too (#409), kept apart from the tools of
 * `workspace-tools.ts` it extends: a model run is a pipeline run (decision 0014), started as the
 * person through `runModels`, as the console's Run and `POST …/models/run` start one.
 */
import { MODEL_KIND } from "@volvel/manifest";
import type { Needs } from "../assistant/may.js";
import {
  type BackfillRange,
  backfillWords,
  pipelineNamed,
  SLICE_GRAINS,
  type SliceGrain,
  skipWords,
} from "../backfill.js";
import { HttpError } from "../errors.js";
import { folderTitles } from "../folders.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { treeOrder, workspaceModelGraph } from "../models.js";
import {
  type BackfillPlan,
  backfillPlan,
  notRunIn,
  pipelineModels,
  runModels,
  selection,
} from "../pipelines.js";
import { pipelineRunTitleText } from "../run-title.js";
import type { Tool } from "./tool.js";
import type { Caller } from "./workspace-tools.js";

/** A pipeline run that ended so: the card says it failed. */
const endedBadly = (answer: unknown) =>
  ["failed", "cancelled"].includes(String((answer as { status?: unknown }).status));

/** The words of a list: `a`, `a` and `b`, `a`, `b` and `c`. */
const listed = (names: readonly string[]) => {
  const coded = names.map((one) => `\`${one}\``);
  return coded.length > 1 ? `${coded.slice(0, -1).join(", ")} and ${coded.at(-1)}` : coded[0];
};

/**
 * A backfill's range as `run` is given it (#531): its first and last days, and a slice of a day
 * unless it says a week or a month. Undefined when the call asks for no backfill.
 */
function rangeOfCall(path: string, call: Record<string, unknown>): BackfillRange | undefined {
  if (call.range === undefined) return undefined;
  const given = (call.range ?? {}) as { from?: unknown; to?: unknown; slice?: unknown };
  const slice = (given.slice ?? "day") as SliceGrain;
  if (
    typeof given.from !== "string" ||
    typeof given.to !== "string" ||
    !SLICE_GRAINS.includes(slice)
  ) {
    throw new HttpError(
      400,
      "validation_failed",
      `A backfill of \`${path}\` gives range.from and range.to, days written YYYY-MM-DD, and range.slice: day, week or month.`,
    );
  }
  if (Array.isArray(call.to)) {
    throw new HttpError(
      400,
      "validation_failed",
      "A backfill runs the model alone or with every model that reads it: give downstream, not to.",
    );
  }
  return { from: given.from, to: given.to, slice };
}

/**
 * A pipeline's models by pipeline and sub-pipeline (decision 0031 §7): "By pipeline, its own:
 * `revenue/daily`; `revenue/forecast`: `revenue/forecast/next`." The card of a run and of a
 * backfill of a pipeline say it the same way (#763, #797). Undefined when every model of it is
 * its own: no sub-pipeline to tell apart.
 */
export function byPipelineWords(
  pipeline: string,
  order: readonly string[],
): { words: string; subs: number } | undefined {
  const byPipeline = new Map<string, string[]>();
  for (const one of order.filter((path) => path.startsWith(`${pipeline}/`))) {
    const folder = one.slice(0, one.lastIndexOf("/"));
    byPipeline.set(folder, [...(byPipeline.get(folder) ?? []), one]);
  }
  if (byPipeline.size <= 1 && (byPipeline.has(pipeline) || byPipeline.size === 0)) {
    return undefined;
  }
  const subs = [...byPipeline.keys()].filter((one) => one !== pipeline).sort(treeOrder);
  const groups = [pipeline, ...subs]
    .filter((one) => byPipeline.has(one))
    .map((one) => {
      const models = byPipeline.get(one) as string[];
      return `${one === pipeline ? "its own" : `\`${one}\``}: ${listed(models)}`;
    });
  return { words: `By pipeline, ${groups.join("; ")}.`, subs: subs.length };
}

/**
 * What a run will do, in the words of the console's Run menu (#673, #686): "Run what it reads, then
 * it" says what runs first, and "Run the pipeline" says its models in run order. The card says
 * the same, so a person reads one thing in both places (POLISH-002).
 */
export function runWords(
  all: readonly string[],
  ask: {
    model?: string;
    pipeline?: string;
    downstream?: boolean;
    upstream?: boolean;
    to?: boolean;
    /** The pipeline's title, which names it (#812). */
    title?: string | null;
    /** The models that do not run: those a pause holds, and those left out (#1340). */
    not?: { paused: readonly string[]; filled: readonly string[] };
  },
): string {
  const { not, ...rest } = ask;
  if (not && not.paused.length + not.filled.length > 0) {
    const order = all.filter((one) => !not.paused.includes(one) && !not.filled.includes(one));
    const said = order.length > 0 ? runWords(order, rest) : "Nothing runs.";
    return [said, ...skipWords("run", all, not)].join(" ");
  }
  const order = all;
  if (ask.pipeline !== undefined) {
    const pipeline = ask.pipeline;
    const named = pipelineNamed(pipeline, ask.title);
    const outside = order.filter((one) => !one.startsWith(`${pipeline}/`));
    const mine = order.filter((one) => one.startsWith(`${pipeline}/`));
    // A pause can hold each model of the pipeline, and not what reads them.
    if (mine.length === 0) {
      return `Run what reads the pipeline ${named}: ${listed(outside)}. Each writes its table again.`;
    }
    const then = outside.length > 0 ? `, then what reads them: ${listed(outside)}` : "";
    // A run of a pipeline runs its sub-pipelines too (decision 0031 §7): the card says each.
    const grouped = byPipelineWords(pipeline, order);
    if (!grouped) {
      return `Run the pipeline ${named}: each of its models, in run order, ${listed(mine)}${then}. Each writes its table again.`;
    }
    return `Run the pipeline ${named} and its ${grouped.subs === 1 ? "sub-pipeline" : `${grouped.subs} sub-pipelines`}, ${mine.length} models in run order, ${listed(mine)}${then}. ${grouped.words} Each writes its table again.`;
  }
  const path = ask.model as string;
  const at = order.indexOf(path);
  const before = order.slice(0, Math.max(at, 0));
  const after = order.slice(at + 1);
  if (ask.upstream) {
    const first =
      before.length === 0
        ? `\`${path}\` reads no other model, so it runs alone`
        : `${listed(before)} first, then \`${path}\``;
    return `Run what \`${path}\` reads, then it: ${first}${after.length > 0 ? `, then what reads it: ${listed(after)}` : ""}. Each writes its table again.`;
  }
  return after.length === 0
    ? `Run the model \`${path}\`: it writes its table again.`
    : `Run the model \`${path}\`, then ${after.length === 1 ? "the model" : `the ${after.length} models`} ${ask.downstream ? (after.length === 1 ? "that reads it" : "that read it") : "on the way to the models named"}: ${listed(after)}. Each writes its table again.`;
}

/**
 * A backfill's model runs as its answer gives them: one line for each model, with how many slices
 * it runs, so that a year by day is not hundreds of lines. Its status is the one its slices
 * share; otherwise running while any is, then waiting, then the first that did not succeed.
 */
export function byModel(runs: readonly { model_path: string; status: string }[]) {
  const grouped = new Map<string, string[]>();
  for (const one of runs) {
    grouped.set(one.model_path, [...(grouped.get(one.model_path) ?? []), one.status]);
  }
  return [...grouped].map(([model, statuses]) => ({
    model,
    status: statuses.every((one) => one === statuses[0])
      ? (statuses[0] as string)
      : statuses.some((one) => one === "running" || one === "queued")
        ? "running"
        : statuses.includes("waiting")
          ? "waiting"
          : (statuses.find((one) => one !== "succeeded") as string),
    slices: statuses.length,
  }));
}

/** What a model run answers: its pipeline run, and each model's run in it, in their order. */
const MODEL_ANSWER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    pipelineRunId: { type: "string" },
    // A run of a whole pipeline: its title and path, "Sales (sales)". Else the model's path.
    title: { type: "string" },
    status: { type: "string", enum: ["running", "succeeded", "failed", "cancelled"] },
    models: {
      type: "array",
      items: {
        type: "object",
        properties: {
          model: { type: "string" },
          status: { type: "string" },
          // In a backfill, how many slices of the range it runs.
          slices: { type: "integer" },
        },
      },
    },
    range: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" }, slice: { type: "string" } },
    },
    link: { type: "string" },
    note: { type: "string" },
  },
  required: ["pipelineRunId", "status", "models"],
};

/**
 * How the assistant's `run` runs a model (#409): a pipeline run of the model, with every model
 * that reads it (`downstream`) or only those on a path to the models named (`to`), started as
 * the person through `runModels`, as the console's Run does (decision 0014). Its effect is
 * `operate`, as a script's run is: it asks on a card, and in Auto it runs by itself only when a
 * tenant admin listed each model it runs, by its resource id or a folder it is in (#497). Nothing for someone who may not run models,
 * or in a workspace with none deployed.
 */
export async function modelRunner(
  kernel: Kernel,
  ctx: Caller,
  workspace: WorkspaceRef,
  contextNow: () => Record<string, unknown>,
) {
  const target = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const [may, deployed] = await Promise.all([
    ctx.allowed("model_run:write", target),
    kernel.db
      .selectFrom("resource")
      .select(["id", "path"])
      .where("workspace_id", "=", workspace.id)
      .where("kind", "=", MODEL_KIND)
      .execute(),
  ]);
  if (!may || deployed.length === 0) return undefined;
  const byPath = new Map(deployed.map((one) => [one.path, one]));
  const link = (id: string) =>
    `/t/${workspace.tenantId}/workspaces/${workspace.id}/pipeline-runs/${id}`;
  return {
    has: (path: string) => byPath.has(path),
    /**
     * The model's own tool for a call of `run`, once what it runs is known: a refusal otherwise.
     * With `pipeline: true`, `path` is a pipeline's folder, and each of its models runs (#673).
     */
    async resolve(path: string, call: Record<string, unknown>) {
      const whole = call.pipeline === true;
      const model = whole ? undefined : (byPath.get(path) as { id: string; path: string });
      if (call.input !== undefined && Object.keys(call.input as object).length > 0) {
        throw new HttpError(
          400,
          "validation_failed",
          `\`${path}\` is a ${whole ? "pipeline" : "model"}: it takes no input.`,
        );
      }
      const downstream = call.downstream === true;
      const upstream = call.upstream === true;
      const range = rangeOfCall(path, call);
      const to = Array.isArray(call.to) ? (call.to as string[]) : undefined;
      // Refused here, before a card, in the route's words.
      if (whole && (upstream || to)) {
        throw new HttpError(
          400,
          "validation_failed",
          upstream
            ? "A pipeline's run reads the tables its models read outside it as they are, so it takes no `upstream`. Run one of its models with `upstream` instead."
            : "A pipeline runs whole, or with what reads it (`downstream`): it takes no `to`.",
        );
      }
      if (upstream && to) {
        throw new HttpError(
          400,
          "validation_failed",
          "A run with what the model reads runs up to the model, not past it: ask for `upstream` or for `to`, not both.",
        );
      }
      if (upstream && range) {
        throw new HttpError(
          400,
          "validation_failed",
          "A backfill runs the model alone or with every model that reads it, so it takes no `upstream`. Run what it reads first, then backfill it.",
        );
      }
      // A backfill (#531): its slices and the models run in them, checked as a start checks them
      // and refused in the route's words, before a card.
      const plan: BackfillPlan | undefined = range
        ? await backfillPlan(kernel, workspace, {
            // A pipeline's backfill covers its sub-pipelines, as its run does (#797).
            ...(whole ? { models: [], pipeline: path } : { models: [path] }),
            downstream,
            range,
          })
        : undefined;
      // What it runs, in order: refused here, before a card, for a model not deployed or one no
      // run from it reaches, in the route's words.
      const graph = plan ? undefined : await workspaceModelGraph(kernel.db, workspace.id);
      // A pipeline is named by its title, with its path beside it, as the run will be (#812).
      const title = whole
        ? ((await folderTitles(kernel.db, workspace.id)).get(path) ?? null)
        : null;
      const asked = whole && graph ? pipelineModels(graph, path) : [path];
      const order =
        plan?.order ??
        selection(graph as NonNullable<typeof graph>, asked, { downstream, upstream, to });
      // Said by the same plan that a start makes: a model that it skips is not said to run.
      const not = plan
        ? undefined
        : await notRunIn(kernel, workspace, {
            ...(whole ? { models: [], pipeline: path } : { models: [path] }),
            downstream,
            upstream,
            ...(to ? { to } : {}),
          });
      const input: Record<string, unknown> = {
        ...(whole ? { pipeline: true } : {}),
        ...(downstream ? { downstream: true } : {}),
        ...(upstream ? { upstream: true } : {}),
        ...(to ? { to } : {}),
        ...(range ? { range } : {}),
      };
      const tool: Tool = {
        name: "run",
        description: whole ? `Runs the pipeline ${path}.` : `Runs the model ${path}.`,
        inputSchema: { type: "object", additionalProperties: true },
        outputSchema: MODEL_ANSWER_SCHEMA,
        failed: endedBadly,
        effect: "operate",
        ...(model ? { resourceId: model.id } : {}),
        // Each model it runs, in order: in Auto it runs by itself only when every one is listed (#497).
        runs: order.map((one) => ({ resourceId: byPath.get(one)?.id ?? "", path: one })),
        permission: "model_run:write",
        describe: () => ({
          summary: plan
            ? whole
              ? [
                  backfillWords(path, plan.range, { ...plan, pipeline: true, title }),
                  byPipelineWords(path, plan.order)?.words,
                ]
                  .filter(Boolean)
                  .join(" ")
              : backfillWords(path, plan.range, plan)
            : runWords(order, {
                ...(whole ? { pipeline: path, title } : { model: path }),
                downstream,
                upstream,
                to: to !== undefined,
                ...(not ? { not } : {}),
              }),
        }),
        call: async (_args, options) => {
          await ctx.authorize("model_run:write", target);
          const key = options?.idempotencyKey;
          let id = "";
          await ctx.mutate(async (_trx, audit) => {
            const run = await runModels(kernel, {
              workspaceId: workspace.id,
              ...(whole ? { models: [], pipeline: path } : { models: [path] }),
              ...(downstream ? { downstream: true } : {}),
              ...(upstream ? { upstream: true } : {}),
              ...(to ? { to } : {}),
              ...(range ? { range } : {}),
              trigger: { type: "manual", detail: { via: "assistant", ...contextNow() } },
              startedBy: { type: ctx.principal.type, id: ctx.principal.id },
              from: "assistant",
              ...(key ? { idempotencyKey: `assistant:${ctx.principal.id}:${key}` } : {}),
            });
            id = run.id;
            await audit({
              action: "pipeline_run.started",
              targetType: "pipeline_run",
              targetId: id,
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              details: {
                ...(whole ? { pipeline: path } : { model: path }),
                ...(downstream ? { downstream: true } : {}),
                ...(upstream ? { upstream: true } : {}),
                ...(to ? { to } : {}),
                ...(range ? { range } : {}),
                from: "assistant",
                repeated: run.existing,
              },
            });
          });
          const [run, runs] = await Promise.all([
            kernel.db
              .selectFrom("pipeline_run")
              .select(["status", "model_path", "pipeline", "trigger_detail"])
              .where("id", "=", id)
              .executeTakeFirstOrThrow(),
            kernel.db
              .selectFrom("model_run")
              .select(["model_path", "status"])
              .where("pipeline_run_id", "=", id)
              .orderBy("position")
              .execute(),
          ]);
          return {
            pipelineRunId: id,
            // What the run is titled by, as every place titles it (#812).
            title: pipelineRunTitleText(run),
            status: run.status,
            models: range
              ? byModel(runs)
              : runs.map((one) => ({ model: one.model_path, status: one.status })),
            ...(range ? { range } : {}),
            link: link(id),
            ...(run.status === "running"
              ? {
                  note: "It runs in the background. describe_table gives a table's last run once it ends.",
                }
              : {}),
          };
        },
      };
      return { tool, input };
    },
    /** `run` as it takes a model too: its words and its schema. */
    extend(run: Tool & { needs: Needs }, scripts: boolean): Tool & { needs: Needs } {
      const schema = run.inputSchema as { properties: Record<string, unknown> };
      return {
        ...run,
        description: `${
          scripts
            ? "Runs a script or a model of this workspace by its path. A script's run is waited for a short while; call describe first unless you know what it takes."
            : "Runs a model of this workspace by its path."
        } A model runs in the background and writes its table. downstream adds the models that read it, upstream those it reads (first), to only those on the way to the models named. range backfills those days in slices. pipeline: true takes every model of the path and its sub-pipelines.`,
        inputSchema: {
          ...run.inputSchema,
          properties: {
            ...schema.properties,
            path: { type: "string", minLength: 1, maxLength: 300, description: "Its path." },
            input: { type: "object", description: "What a script takes. A model takes none." },
            downstream: { type: "boolean" },
            upstream: { type: "boolean" },
            pipeline: { type: "boolean" },
            to: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50 },
            range: {
              type: "object",
              properties: {
                from: { type: "string" },
                to: { type: "string" },
                slice: { enum: [...SLICE_GRAINS] },
              },
              required: ["from", "to"],
            },
          },
        },
      };
    },
  };
}
