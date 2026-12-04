import { MODEL_KIND, type ModelBody } from "@volvel/manifest";
import {
  checkModels,
  type ModelCheck,
  type ModelInput,
  type ModelProblem,
  type ModelRead,
  modelProblemText,
} from "@volvel/sql";
import type { ProblemIssue } from "../problem.js";
import type { Db, Trx } from "./audit.js";
import { badRequest } from "./errors.js";

/**
 * The control plane's side of the one model check (`checkModels` in
 * `@volvel/sql`, #398): where it finds the workspace's tables and models, and
 * how a problem is said in a response.
 *
 * - A bundle's models are checked together when it is stored (`storeBundle`),
 *   whoever deploys it: the CLI, the console's drafts, a pull, a promotion.
 * - A model saved alone (`PUT …/resources/…`) is checked here against what the
 *   workspace has, with it among them.
 * - A draft is held as it is, unfinished, as a saved query's is; an editor asks
 *   `checkWorkspaceModel` what is wrong with it, against the workspace with
 *   every draft in place.
 */

/** A problem as a response's issue: the line the CLI prints, and where it is for an editor to mark. */
export function modelIssue(problem: ModelProblem): ProblemIssue {
  const [where, ...rest] = modelProblemText(problem).split(": ");
  return {
    path: where ?? problem.model,
    message: rest.join(": "),
    model: problem.model,
    field: problem.field,
    sentence: problem.message,
    ...(problem.sql ? { line: problem.sql.line, column: problem.sql.column } : {}),
  };
}

/** The paths of the workspace's custom tables and of its models, as they are deployed. */
export async function workspaceTablePaths(
  db: Db | Trx,
  workspaceId: string,
): Promise<{ tables: string[]; models: string[] }> {
  const rows = await db
    .selectFrom("resource")
    .select(["kind", "path"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "in", ["table", MODEL_KIND])
    .execute();
  return {
    tables: rows.filter((row) => row.kind === "table").map((row) => row.path),
    models: rows.filter((row) => row.kind === MODEL_KIND).map((row) => row.path),
  };
}

/** The workspace's custom tables and models, as deployed, or as they are with its drafts in place. */
async function workspaceModels(
  db: Db | Trx,
  workspaceId: string,
  drafts: boolean,
): Promise<{
  tables: Set<string>;
  models: (ModelInput & { draft: boolean })[];
  deployed: ModelInput[];
}> {
  const rows = await db
    .selectFrom("resource")
    .select(["key", "kind", "path", "body"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "in", ["table", MODEL_KIND])
    .execute();
  const byKey = new Map(
    rows.map((row) => [row.key, { kind: row.kind, path: row.path, body: row.body, draft: false }]),
  );
  if (drafts) {
    const held = await db
      .selectFrom("resource_draft")
      .select(["key", "kind", "path", "body", "deleted"])
      .where("workspace_id", "=", workspaceId)
      .where("kind", "in", ["table", MODEL_KIND])
      .execute();
    for (const draft of held) {
      if (draft.deleted) byKey.delete(draft.key);
      else
        byKey.set(draft.key, { kind: draft.kind, path: draft.path, body: draft.body, draft: true });
    }
  }
  const all = [...byKey.values()];
  return {
    tables: new Set(all.filter((one) => one.kind === "table").map((one) => one.path)),
    models: all
      .filter((one) => one.kind === MODEL_KIND)
      .map((one) => ({
        path: one.path,
        body: one.body as unknown as ModelBody,
        draft: one.draft,
      })),
    deployed: rows
      .filter((row) => row.kind === MODEL_KIND)
      .map((row) => ({ path: row.path, body: row.body as unknown as ModelBody })),
  };
}

/** A node of the graph, saying whether a draft changes it, and an edge, whether only a draft has it. */
export interface WorkspaceModelGraph {
  models: (ModelCheck["graph"]["models"][number] & { draft: boolean })[];
  edges: (ModelCheck["graph"]["edges"][number] & { draft: boolean })[];
  order: string[];
}

/**
 * The graph of the workspace's models: what each reads, the folder it is in, and the order they
 * run in. With `drafts`, as it will be when the drafts are deployed: a model a draft changes, and
 * an edge only a draft makes, are marked (decision 0015 draws such an edge dashed).
 */
export async function workspaceModelGraph(
  db: Db | Trx,
  workspaceId: string,
  options: { drafts?: boolean } = {},
): Promise<WorkspaceModelGraph> {
  const { tables, models, deployed } = await workspaceModels(db, workspaceId, !!options.drafts);
  const { graph } = await checkModels(models, { tables });
  const was = options.drafts
    ? (await checkModels(deployed, { tables })).graph.edges.map((edge) => `${edge.from}>${edge.to}`)
    : [];
  const drafted = new Set(models.filter((one) => one.draft).map((one) => one.path));
  return {
    models: graph.models.map((node) => ({ ...node, draft: drafted.has(node.path) })),
    edges: graph.edges.map((edge) => ({
      ...edge,
      draft: !!options.drafts && !was.includes(`${edge.from}>${edge.to}`),
    })),
    order: graph.order,
  };
}

/**
 * What is wrong with one model, put among the workspace's tables and models with its drafts in
 * place, as its deploy will check it. For an editor, which shows each problem where it is.
 */
export async function checkWorkspaceModel(
  db: Db | Trx,
  workspaceId: string,
  model: { path: string; body: ModelBody; renamedFrom?: string },
): Promise<{ problems: ProblemIssue[]; inputs: ModelRead[]; columns: string[] | null }> {
  const { tables, models } = await workspaceModels(db, workspaceId, true);
  const others = models.filter((one) => one.path !== model.path && one.path !== model.renamedFrom);
  const { problems, graph } = await checkModels(
    [...others, { path: model.path, body: model.body }],
    { tables },
  );
  const node = graph.models.find((one) => one.path === model.path);
  return {
    problems: problems.filter((problem) => problem.model === model.path).map(modelIssue),
    inputs: node?.inputs ?? [],
    columns: node?.columns ?? null,
  };
}

/**
 * Checks the workspace's models as they are now, with one just saved among them, and refuses
 * the save with what is wrong with that one. A circle it closes is said on it too.
 */
export async function refuseWorkspaceModelProblems(
  db: Db | Trx,
  workspaceId: string,
  path: string,
): Promise<void> {
  const { tables, models } = await workspaceModels(db, workspaceId, false);
  const { problems } = await checkModels(models, { tables });
  const own = problems.filter((problem) => problem.model === path);
  if (own.length > 0) throw badRequest("The model is not valid.", own.map(modelIssue));
}
