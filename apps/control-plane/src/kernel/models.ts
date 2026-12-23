import {
  asFolderFile,
  FOLDER_KIND,
  folderOfFilePath,
  isExtractModel,
  MODEL_KIND,
  type ModelBody,
  type ModelWriteMode,
  PIPELINE_KIND,
} from "@volvel/manifest";
import {
  checkModels,
  type ExtractColumn,
  extractShape,
  type ModelCheck,
  type ModelInput,
  type ModelProblem,
  type ModelRead,
  type ModelScope,
  modelProblemText,
} from "@volvel/sql";
import type { ProblemIssue } from "../problem.js";
import type { Db, Trx } from "./audit.js";
import { type LastDescription, lastDescriptions, refKey } from "./data/source-descriptions.js";
import { badRequest } from "./errors.js";
import type { KindHook } from "./kinds.js";
import { workspaceReferences } from "./references.js";
import { keptInOf } from "./resources.js";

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
    ...(problem.verbatim ? { verbatim: true } : {}),
  };
}

/**
 * Where each model comes in the order their derived tables are built (#399): a model after the
 * models it reads, as the graph orders them. A model in a circle, which a deploy refuses, last.
 */
export async function modelRanks(
  models: readonly { kind: string; path: string; body: unknown }[],
): Promise<Map<string, number>> {
  const inputs = models
    .filter((one) => one.kind === MODEL_KIND)
    .map((one) => ({ path: one.path, body: one.body as ModelBody }));
  if (inputs.length === 0) return new Map();
  const { graph } = await checkModels(inputs, { tables: new Set(), anyTable: true });
  const ranks = new Map(graph.order.map((path, index) => [path, index]));
  for (const one of inputs) if (!ranks.has(one.path)) ranks.set(one.path, ranks.size);
  return ranks;
}

/**
 * Makes every deployed model's derived table what its SELECT gives now, in the graph's order:
 * one whose model did not change may read a table that did (#399). Run once a deploy has put
 * everything else in place, and before it looks at the references. A table that is already right
 * is left as it is.
 */
export async function refreshDerivedTables(
  hooks: Map<string, KindHook>,
  trx: Trx,
  workspace: { id: string; tenantId: string },
): Promise<void> {
  const rows = await trx
    .selectFrom("resource")
    .select(["id", "kind", "path", "body"])
    .where("workspace_id", "=", workspace.id)
    .where("kind", "=", MODEL_KIND)
    .execute();
  if (rows.length === 0) return;
  const ranks = await modelRanks(rows);
  rows.sort((a, b) => (ranks.get(a.path) ?? 0) - (ranks.get(b.path) ?? 0));
  for (const row of rows) {
    await hooks.get(MODEL_KIND)?.apply(trx, {
      id: row.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      path: row.path,
      body: row.body,
      referencesLater: true,
    });
  }
}

/**
 * The paths of the workspace's custom tables and of its models, as they are deployed, that a
 * bundle may leave out and keep: those made in the console. One kept in the repository that a
 * bundle leaves out is removed by its deploy, so it is not beside the bundle (#399: a model
 * renamed in a bundle names its old path, which the deploy removes).
 */
export async function workspaceTablePaths(
  db: Db | Trx,
  workspaceId: string,
): Promise<{ tables: string[]; models: string[] }> {
  const rows = await db
    .selectFrom("resource")
    .select(["kind", "path"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "in", ["table", MODEL_KIND])
    .where("ownership", "!=", "code")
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
  models: (Omit<ModelCheck["graph"]["models"][number], "source"> & {
    /** For an extract: its source table, and whether the source is set up here (#574). */
    source?: { path: string; table: string; setUp: boolean };
    draft: boolean;
  })[];
  edges: (ModelCheck["graph"]["edges"][number] & { draft: boolean })[];
  order: string[];
}

/** An extract a model waits on: its data source is not set up here (#574). */
export interface UnsetSource {
  /** The extract. */
  extract: string;
  /** Its data source. */
  source: string;
  /** The model the waiting one reads it through, when it does not read it itself. */
  via?: string;
}

/**
 * The extract whose data source is not set up here that a model reads, itself or through other
 * models, and so has no rows to give it (#574). Models in `passing` are neither named nor looked
 * past: in a pipeline run, they are its own, and one that fails blocks what reads it.
 */
export function unsetSourceAbove(
  graph: Pick<WorkspaceModelGraph, "models" | "edges">,
  path: string,
  passing: ReadonlySet<string> = new Set(),
): UnsetSource | undefined {
  const byPath = new Map(graph.models.map((node) => [node.path, node]));
  const seen = new Set<string>([path]);
  // Breadth first, so that the nearest is named; each with the model it is reached through.
  let level = graph.edges
    .filter((edge) => edge.to === path)
    .map((edge) => ({ at: edge.from, via: undefined as string | undefined }));
  while (level.length > 0) {
    const next: typeof level = [];
    for (const { at, via } of level) {
      if (seen.has(at)) continue;
      seen.add(at);
      if (passing.has(at)) continue;
      const node = byPath.get(at);
      if (node?.source && !node.source.setUp) {
        return { extract: at, source: node.source.path, ...(via ? { via } : {}) };
      }
      for (const edge of graph.edges) {
        if (edge.to === at) next.push({ at: edge.from, via: via ?? at });
      }
    }
    level = next;
  }
  return undefined;
}

/** Why a model's run was not run: what it reads waits for its data source to be set up (#574). */
export const unsetSourceBlock = (unset: UnsetSource) =>
  `"${unset.extract}", which it reads${unset.via ? ` through "${unset.via}"` : ""}, copies the data source "${unset.source}", which is not set up in this workspace, so it was not run. Its table keeps the rows it had.`;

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
  // Whether each extract's source is set up here: where it is not, its runs fail and what reads it
  // is not run (#574).
  const bound = graph.models.some((node) => node.source)
    ? new Set(
        (
          await db
            .selectFrom("data_source_binding")
            .select("path")
            .where("workspace_id", "=", workspaceId)
            .execute()
        ).map((row) => row.path),
      )
    : new Set<string>();
  return {
    models: graph.models.map(({ source, ...node }) => ({
      ...node,
      ...(source ? { source: { ...source, setUp: bound.has(source.path) } } : {}),
      draft: drafted.has(node.path),
    })),
    edges: graph.edges.map((edge) => ({
      ...edge,
      draft: !!options.drafts && !was.includes(`${edge.from}>${edge.to}`),
    })),
    order: graph.order,
  };
}

/** A pipeline as the graph and the status answers carry it (decisions 0027 and 0031). */
export interface WorkspacePipeline {
  /** Its folder, which is its path. */
  path: string;
  /** The title its `folder.yaml` gives it. Null when it has no file, or the file gives none. */
  title: string | null;
  /** What its `folder.yaml` says it is for. Null when it has no file, or the file says nothing. */
  description: string | null;
  /** Whether it has a `folder.yaml`. */
  file: boolean;
  /** Where its file is kept, as a model's place is said (#485). Null when it has no file. */
  keptIn: "console" | "repository" | null;
  /** Whether a draft changes its file. Only with `drafts`. */
  draft: boolean;
  /** The pipeline it is a sub-pipeline of: the folder above it. Null at the top. */
  parent: string | null;
  /** Its sub-pipelines: the pipelines directly under it, in the order of their paths. */
  children: string[];
}

/**
 * The workspace's pipelines: each folder with a model in it or in a folder under it, with what
 * its `folder.yaml` says, its parent and its sub-pipelines (decisions 0027 and 0031), in the order
 * of the tree. The models at the top of the workspace are in no pipeline. With
 * `drafts`, as they will be once the drafts are deployed, and `folders` are the graph's with
 * drafts; a folder file drafted over a folder with nothing in it yet is a new pipeline's, and is
 * one too (New pipeline).
 */
export async function workspacePipelines(
  db: Db | Trx,
  workspaceId: string,
  folders: Iterable<string>,
  options: { drafts?: boolean } = {},
): Promise<WorkspacePipeline[]> {
  const rows = await db
    .selectFrom("resource")
    .select(["key", "path", "kind", "title", "body", "ownership", "meta"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "in", [FOLDER_KIND, PIPELINE_KIND])
    .execute();
  type File = Pick<WorkspacePipeline, "draft"> & {
    /** The folder it names. */
    folder: string;
    title: string | null;
    body: { description?: string };
    keptIn: "console" | "repository";
  };
  const byKey = new Map<string, File>();
  for (const row of rows) {
    // A pipeline's file deployed before 0.13 is read as the folder file it is now.
    const file = asFolderFile({
      kind: row.kind,
      schemaVersion: 1,
      path: row.path,
      key: row.key,
      ownership: row.ownership,
      body: {},
    });
    const folder = folderOfFilePath(file.path);
    if (folder === undefined) continue;
    byKey.set(file.key ?? file.path, {
      folder,
      title: row.title,
      body: row.body as { description?: string },
      keptIn: keptInOf({ ownership: row.ownership, meta: row.meta }),
      draft: false,
    });
  }
  if (options.drafts) {
    const held = await db
      .selectFrom("resource_draft")
      .select(["key", "path", "title", "body", "deleted"])
      .where("workspace_id", "=", workspaceId)
      .where("kind", "=", FOLDER_KIND)
      .execute();
    for (const draft of held) {
      const folder = folderOfFilePath(draft.path);
      if (draft.deleted || folder === undefined) byKey.delete(draft.key);
      else {
        // A file a draft changes is the console's once it is deployed.
        const body = draft.body as { description?: string };
        const title = draft.title ?? byKey.get(draft.key)?.title ?? null;
        byKey.set(draft.key, { folder, title, body, keptIn: "console", draft: true });
      }
    }
  }
  const files = new Map([...byKey.values()].map((one) => [one.folder, one]));
  const paths = new Set([...folders].filter((folder) => folder !== ""));
  // A folder file whose folder has no models is a pipeline's only while nothing is in it yet.
  const empty = [...files.values()].filter((one) => one.draft && !paths.has(one.folder));
  if (empty.length > 0) {
    const inside = (table: "resource" | "resource_draft") =>
      db
        .selectFrom(table)
        .select("path")
        .where("workspace_id", "=", workspaceId)
        .where("kind", "not in", [FOLDER_KIND, PIPELINE_KIND])
        .where((eb) =>
          eb.or(empty.map((one) => eb("path", "like", `${likeEscaped(one.folder)}/%`))),
        )
        .execute();
    const held = [...(await inside("resource")), ...(await inside("resource_draft"))];
    for (const one of empty) {
      if (!held.some((row) => row.path.startsWith(`${one.folder}/`))) paths.add(one.folder);
    }
  }
  // A folder is a pipeline when a model is in it or in a folder under it (decision 0031 §7): each
  // folder above a pipeline is one too, though it has no models of its own.
  for (const path of [...paths]) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      paths.add(path.slice(0, at));
    }
  }
  const parentOf = (path: string) =>
    path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null;
  return [...paths].sort(treeOrder).map((path) => {
    const file = files.get(path);
    const description = file?.body.description;
    return {
      path,
      title: file?.title?.trim() ? file.title : null,
      description: description?.trim() ? description : null,
      file: file !== undefined,
      keptIn: file?.keptIn ?? null,
      draft: file?.draft ?? false,
      parent: parentOf(path),
      children: [...paths].filter((one) => parentOf(one) === path).sort(treeOrder),
    };
  });
}

/**
 * Paths in the order of the tree: part by part, so a folder comes just before what is in it
 * (`revenue`, `revenue/forecast`, `revenue-eu`).
 */
export function treeOrder(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
    const order = (left[at] as string).localeCompare(right[at] as string);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/** A path as a `like` pattern matches it: its `%`, `_` and `\\` as themselves. */
const likeEscaped = (text: string) => text.replace(/[\\%_]/g, (one) => `\\${one}`);

/**
 * What is wrong with one model, put among the workspace's tables and models with its drafts in
 * place, as its deploy will check it. For an editor, which shows each problem where it is.
 */
export async function checkWorkspaceModel(
  db: Db | Trx,
  workspaceId: string,
  model: { path: string; body: ModelBody; renamedFrom?: string },
): Promise<{
  problems: ProblemIssue[];
  inputs: ModelRead[];
  columns: string[] | null;
  extract?: ExtractCheck;
}> {
  const { tables, models } = await workspaceModels(db, workspaceId, true);
  const others = models.filter((one) => one.path !== model.path && one.path !== model.renamedFrom);
  const all = [...others, { path: model.path, body: model.body }];
  const sources = await extractScope(db, workspaceId, all);
  const { problems, graph } = await checkModels(all, { tables, ...sources.scope });
  const node = graph.models.find((one) => one.path === model.path);
  let extract: ExtractCheck | undefined;
  if (isExtractModel(model.body)) {
    const last = sources.last.get(refKey(model.body.extract));
    const shape = last?.table ? extractShape(model.body.extract, last.table) : undefined;
    extract = {
      describedAt: last ? last.at.toISOString() : null,
      columns: shape?.columns ?? [],
      lines: shape?.lines ?? [],
    };
  }
  return {
    problems: problems.filter((problem) => problem.model === model.path).map(modelIssue),
    inputs: node?.inputs ?? [],
    columns: node?.columns ?? null,
    ...(extract ? { extract } : {}),
  };
}

/**
 * What the deploy's check says of a model's tests, by the test's index (#669): the same check
 * (`checkModels`), among the workspace's deployed tables and models, since a preview reads what
 * is deployed. Only the tests' own problems are kept: the SELECT is the preview's to refuse.
 */
export async function testProblems(
  db: Db | Trx,
  workspaceId: string,
  model: { path: string; body: ModelBody },
): Promise<Map<number, string[]>> {
  const { tables, deployed } = await workspaceModels(db, workspaceId, false);
  const models = new Set(deployed.map((one) => one.path).filter((one) => one !== model.path));
  const { problems } = await checkModels([model], { tables, models });
  const found = new Map<number, string[]>();
  for (const problem of problems) {
    const at = /^\/body\/tests\/(\d+)(\/|$)/.exec(problem.field);
    if (problem.model !== model.path || !at) continue;
    const index = Number(at[1]);
    found.set(index, [...(found.get(index) ?? []), problem.message]);
  }
  return found;
}

/** What the check says of an extract's source table (decision 0018), for its editor. */
export interface ExtractCheck {
  describedAt: string | null;
  columns: ExtractColumn[];
  lines: string[];
}

/**
 * What the check knows of the data sources the extracts among `models` name, with the drafts in
 * place: the sources declared, the ones bound, and what a worker last read of each table.
 */
async function extractScope(
  db: Db | Trx,
  workspaceId: string,
  models: readonly ModelInput[],
): Promise<{
  scope: Pick<ModelScope, "sources" | "bound" | "described">;
  last: Map<string, LastDescription>;
}> {
  const refs = models.flatMap((one) =>
    one.body.extract ? [{ source: one.body.extract.source, table: one.body.extract.table }] : [],
  );
  if (refs.length === 0) return { scope: {}, last: new Map() };
  const workspace = await db
    .selectFrom("workspace")
    .select(["tenant_id", "type"])
    .where("id", "=", workspaceId)
    .executeTakeFirstOrThrow();
  const declared = new Set(
    (
      await db
        .selectFrom("resource")
        .select("path")
        .where("workspace_id", "=", workspaceId)
        .where("kind", "=", "data_source")
        .execute()
    ).map((row) => row.path),
  );
  for (const draft of await db
    .selectFrom("resource_draft")
    .select(["path", "deleted"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", "data_source")
    .execute()) {
    if (draft.deleted) declared.delete(draft.path);
    else declared.add(draft.path);
  }
  const bound = new Set(
    (
      await db
        .selectFrom("data_source_binding")
        .select("path")
        .where("workspace_id", "=", workspaceId)
        .execute()
    ).map((row) => row.path),
  );
  const last = await lastDescriptions(db, { tenantId: workspace.tenant_id, workspaceId }, refs);
  return {
    scope: {
      sources: declared,
      // A dev workspace deploys an extract whose source is not set up, and says so; production
      // refuses it, as its check says (#574).
      ...(workspace.type === "dev" ? {} : { bound }),
      described: (source, table) => {
        const found = last.get(refKey({ source, table }));
        return found ? found.table : undefined;
      },
    },
    last,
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

/** Something that reads a table: a model, an app, a dashboard, a query, a script. */
export interface ReaderOfTable {
  kind: string;
  path: string;
  /** How it reads it, in a few words: "reads it in its SELECT", "shows it". */
  how: string;
  /** Only a draft reads it, not yet deployed. */
  draft?: boolean;
}

/**
 * What reads a table (#409): each resource that names it, as the references screen and the
 * deploy review find them, a model that reads it in its SQL first. With `drafts`, as it will be
 * when the drafts are deployed. `leaveOut` is the path of the model that builds it, which is not
 * its reader.
 */
export async function tableReaders(
  db: Db,
  workspaceId: string,
  table: string,
  options: { drafts?: boolean; leaveOut?: string } = {},
): Promise<ReaderOfTable[]> {
  const found = (await workspaceReferences(db, workspaceId, { drafts: !!options.drafts })).filter(
    (one) =>
      one.target.kind === "table" && one.target.name === table && one.by.path !== options.leaveOut,
  );
  const readers = new Map<string, ReaderOfTable>();
  for (const one of found) {
    const key = `${one.by.kind}:${one.by.path}`;
    if (!readers.has(key)) {
      readers.set(key, {
        kind: one.by.kind,
        path: one.by.path,
        how: one.how,
        ...(one.draft ? { draft: true } : {}),
      });
    }
  }
  const rank = (kind: string) => (kind === MODEL_KIND ? 0 : 1);
  return [...readers.values()].sort(
    (a, b) => rank(a.kind) - rank(b.kind) || a.path.localeCompare(b.path),
  );
}

/** Where a table's rows come from, and what reads them (#409): its lineage, as deployed. */
export interface TableLineage {
  /** The model that builds it, when it is a derived table: how it writes, and its SQL. */
  builtBy?: {
    model: string;
    writeMode: ModelWriteMode;
    mergeKey?: string[];
    /** A SQL model's SELECT. A code model and an extract have none. */
    sql?: string;
    /** `typescript` for a code model, whose rows come from its code and whose inputs are its `reads`. */
    language?: "typescript";
    /** For an extract: the data source's table it copies (decision 0018). */
    extract?: { source: string; table: string };
    /** For a code model: the connections and data sources its code reaches (#531). */
    uses?: { connections?: string[]; sources?: string[] };
    /** For an incremental model: the column it reads new rows by (decision 0019). */
    incremental?: { by: string; lookback?: string | number };
  };
  /** What the model's SQL, or a code model's `reads`, reads: a custom table, another model's derived table, or neither. */
  inputs?: { name: string; kind: "model" | "table" | "unknown" }[];
  /** What reads the table, models first. */
  readers: ReaderOfTable[];
}

/**
 * A table's lineage as it is deployed (#409), from the same graph the pipeline graph draws
 * (`workspaceModelGraph`) and the same references the deploy review reads: the model that builds
 * it, with its SQL and what that reads, and what reads the table. A derived table's inputs are
 * followed back by asking for each one's lineage in turn.
 */
export async function tableLineage(
  db: Db,
  workspaceId: string,
  table: string,
): Promise<TableLineage> {
  const [graph, readers, model] = await Promise.all([
    workspaceModelGraph(db, workspaceId),
    tableReaders(db, workspaceId, table, { leaveOut: table }),
    db
      .selectFrom("resource")
      .select("body")
      .where("workspace_id", "=", workspaceId)
      .where("kind", "=", MODEL_KIND)
      .where("path", "=", table)
      .executeTakeFirst(),
  ]);
  if (!model) return { readers };
  const body = model.body as unknown as ModelBody;
  const node = graph.models.find((one) => one.path === table);
  return {
    builtBy: {
      model: table,
      writeMode: body.writeMode ?? "replace",
      ...(body.mergeKey ? { mergeKey: [...body.mergeKey] } : {}),
      ...(body.sql !== undefined ? { sql: body.sql } : {}),
      ...(body.language === "typescript" ? { language: "typescript" as const } : {}),
      ...(body.extract
        ? { extract: { source: body.extract.source, table: body.extract.table } }
        : {}),
      // Where a code model's rows start, outside the workspace's tables (#531).
      ...(body.language === "typescript" &&
      (body.uses?.connections?.length || body.uses?.sources?.length)
        ? {
            uses: {
              ...(body.uses.connections?.length ? { connections: [...body.uses.connections] } : {}),
              ...(body.uses.sources?.length ? { sources: [...body.uses.sources] } : {}),
            },
          }
        : {}),
      ...(body.incremental ? { incremental: { ...body.incremental } } : {}),
    },
    inputs: (node?.inputs ?? []).map((one) => ({ name: one.name, kind: one.kind })),
    readers,
  };
}
