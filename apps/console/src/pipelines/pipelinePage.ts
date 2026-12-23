/**
 * A pipeline's page (#676, decision 0028): what feeds it, its models in run order, and what uses
 * it, as three fixed columns. What the page draws is worked out here from the graph (`graph.ts`)
 * and who reads each table (`GET …/references`), so the screen draws plain cards and the rules are
 * tested without one.
 *
 * Each card outside the pipeline sits in the row of the first model, in run order, that it is
 * joined to: a table beside the first model that reads it, a reader beside the first model it
 * reads. Nothing is laid out by a pass that could move a card when something opens (F8).
 */

import * as fuzzy from "@volvel/markup/fuzzy";
import { counted, hm } from "../kit/format.ts";
import { kindName, objectHref } from "../kit/objects.tsx";
import type { Reference } from "../kit/references.tsx";
import { rowsWritten } from "./DerivedTable.tsx";
import type { Pipeline, PipelineNode } from "./graph.ts";
import { pipelineHref } from "./pipelineRows.ts";

/** A card outside the pipeline: a table or a data source's table it reads, or something that reads it. */
export interface OutsideCard {
  /** Unique on the page: `from:<node id>` or `by:<kind>:<path>`. */
  key: string;
  /** What it is, as its icon and its second line say. */
  kind: "table" | "source" | "model" | string;
  /** Its name, in the code face. */
  name: string;
  /** Its second line: "old-records", "Table · 3,207 rows", "Model in revenue", "App". */
  about: string;
  /** Where it opens, or none for a table the workspace does not have. */
  href: string | undefined;
  /** The models of this pipeline it is joined to: what reads it, or what it reads. */
  joins: string[];
  /** Only a draft has it. */
  draft: boolean;
  /** A model reads it, but the workspace has no table of that name. */
  missing: boolean;
}

/** One row of the page: a model in run order, with the outside cards beside it. */
export interface PageRow {
  model: PipelineNode;
  from: OutsideCard[];
  usedBy: OutsideCard[];
  /** Nothing reads its table, in this pipeline or outside it. */
  unread: boolean;
}

/**
 * The models of one pipeline, in run order: its own and its sub-pipelines', every model in its
 * folder or under it (decision 0031 §7).
 */
export function modelsOf(pipeline: Pipeline, path: string): PipelineNode[] {
  return pipeline.order
    .map((id) => pipeline.nodes.get(id))
    .filter(
      (node): node is PipelineNode =>
        node?.kind === "model" && (node.folder === path || node.folder.startsWith(`${path}/`)),
    );
}

/**
 * The page's rows: each model of the pipeline and its sub-pipelines in run order, with the tables
 * it is the first to read beside it on the left, and the readers it is the first to be read by on
 * the right. A sub-pipeline's model is inside: what joins it to its parent is no outside card.
 */
export function pageRows(
  pipeline: Pipeline,
  path: string,
  link: string,
  readersOf: (table: string) => readonly Reference[],
): PageRow[] {
  const models = modelsOf(pipeline, path);
  const inside = new Set(models.map((one) => one.id));
  const placed = new Set<string>();
  const from = new Map<string, OutsideCard>();
  const by = new Map<string, OutsideCard>();
  const rows: PageRow[] = models.map((model) => ({ model, from: [], usedBy: [], unread: false }));
  rows.forEach((row) => {
    for (const read of row.model.reads) {
      if (inside.has(read)) continue;
      const node = pipeline.nodes.get(read);
      const key = `from:${read}`;
      const card = from.get(key);
      if (card) {
        card.joins.push(row.model.id);
        continue;
      }
      const made = fromCard(node, read, link, key, row.model.id);
      from.set(key, made);
      row.from.push(made);
      placed.add(key);
    }
  });
  rows.forEach((row) => {
    const readers: { kind: string; path: string; draft: boolean }[] = [
      ...row.model.readBy
        .filter((id) => !inside.has(id))
        .map((id) => ({
          kind: "model",
          path: id,
          draft: pipeline.nodes.get(id)?.draft === "new",
        })),
      ...readersOf(row.model.id)
        .filter((one) => one.by.kind !== "model")
        .map((one) => ({ kind: one.by.kind, path: one.by.path, draft: one.draft === true })),
    ];
    for (const reader of readers) {
      const key = `by:${reader.kind}:${reader.path}`;
      const card = by.get(key);
      if (card) {
        if (!card.joins.includes(row.model.id)) card.joins.push(row.model.id);
        continue;
      }
      const node = reader.kind === "model" ? pipeline.nodes.get(reader.path) : undefined;
      const made: OutsideCard = {
        key,
        kind: reader.kind,
        name: reader.path,
        about: node ? `Model in ${node.folder || "no pipeline"}` : kindName(reader.kind),
        href:
          reader.kind === "model" && node
            ? pipelineHref(link, node.folder, node.id)
            : objectHref(link, reader.kind, reader.path),
        joins: [row.model.id],
        draft: reader.draft,
        missing: false,
      };
      by.set(key, made);
      row.usedBy.push(made);
    }
    row.unread = row.model.readBy.length === 0 && readers.length === 0;
  });
  return rows;
}

function fromCard(
  node: PipelineNode | undefined,
  id: string,
  link: string,
  key: string,
  model: string,
): OutsideCard {
  if (node?.dataSource && node.kind === "input") {
    return {
      key,
      kind: "source",
      name: node.dataSource.table,
      about: `${node.dataSource.path}${node.dataSource.setUp === false ? " · Not set up here" : ""}`,
      href: `${link}/sources/${node.dataSource.path}?item=${encodeURIComponent(node.dataSource.table)}`,
      joins: [model],
      draft: false,
      missing: false,
    };
  }
  if (node?.kind === "model") {
    return {
      key,
      kind: "model",
      name: id,
      about: `Model in ${node.folder || "no pipeline"}`,
      href: pipelineHref(link, node.folder, node.id),
      joins: [model],
      draft: node.draft === "new",
      missing: false,
    };
  }
  const missing = node?.missing === true;
  return {
    key,
    kind: "table",
    name: id,
    about: missing
      ? "Table · Not in this workspace"
      : `Table${typeof node?.rows === "number" ? ` · ${counted(node.rows, "row")}` : ""}`,
    href: missing ? undefined : objectHref(link, "table", id),
    joins: [model],
    draft: false,
    missing,
  };
}

/** Whether a card or a row matches what is being found: its name, or what it is about. */
export function found(words: string, ...texts: (string | undefined)[]): boolean {
  return fuzzy.matches(words, ...texts);
}

/** What a model is, under its name in the panel: "Model, in SQL · builds the table of the same name". */
export function modelKindWords(node: PipelineNode): string {
  if (node.dataSource)
    return `Extract · copies ${node.dataSource.path}.${node.dataSource.table} into the table of the same name`;
  if (node.code) return "Model, in TypeScript · builds the table of the same name";
  return "Model, in SQL · builds the table of the same name";
}

/** How its table is stored, as the panel's Stored row says it (decision 0021; UTC, decision 4). */
export function storedWords(partition: PipelineNode["partition"]): string {
  if (partition === "day") return "By day, in UTC";
  if (partition === "week") return "By week, in UTC";
  if (partition === "month") return "By month, in UTC";
  return "As one table";
}

/** What its tests say in the panel: "4 of 4 pass", "Tests failing", "4 tests", or "None". */
export function testsLine(node: PipelineNode): string {
  const tests = node.tests ?? 0;
  if (tests === 0) return "None";
  if (node.statusKnown === false) return counted(tests, "test");
  if (node.status === "tests_failing") return "Tests failing";
  if (node.facts?.last?.status === "succeeded") return `${tests} of ${tests} pass`;
  return counted(tests, "test");
}

/**
 * The status card's sentence: when its table was last built and what the run wrote. "Built at
 * 03:00. 4 new and 40 changed." Nothing when it never ran, or its runs are not known.
 */
export function builtWords(node: PipelineNode): string | undefined {
  const facts = node.facts;
  if (!facts?.lastFinishedAt) return undefined;
  const at = hm(facts.lastFinishedAt);
  if (facts.last?.status !== "succeeded") return `Its last run ended at ${at}.`;
  const rows = facts.lastRows;
  if (!rows) return `Built at ${at}.`;
  // By kind, as the table's history says it: a sum of them can be more rows than the table holds.
  return `Built at ${at}. ${rowsWritten({ ...rows, updated: rows.updated ?? 0, deleted: rows.deleted ?? 0 })}.`;
}

/**
 * What Delete… on a pipeline does, said before it is done, and after (#780). A model or a folder
 * file deployed at its path gets a draft that deletes it. One that is only here by a draft (new,
 * or renamed here from where it is deployed) has its draft deleted: a renamed one keeps the path
 * it is deployed at, and its table. A pipeline that is only renamed in a draft keeps all of it.
 */
export function deletePipelineWords({
  path,
  models,
  files,
  fileDeployed,
  renamedFrom,
}: {
  path: string;
  models: readonly Pick<PipelineNode, "id" | "folder" | "draft">[];
  /** Its folder.yaml and its sub-pipelines'. */
  files: readonly string[];
  /** Whether its own folder.yaml is deployed at its path. */
  fileDeployed: boolean;
  /** Where each one a draft renames is deployed, by the path the draft gives it. */
  renamedFrom: ReadonlyMap<string, string>;
}): { title: string; description: string; done: string } {
  const moved = models.filter((one) => renamedFrom.has(one.id));
  const movedFiles = files.filter((one) => renamedFrom.has(one));
  const here = models.filter((one) => !renamedFrom.has(one.id));
  const subs = new Set(here.map((one) => one.folder).filter((one) => one !== path)).size;
  const deployedHere = models.some((one) => one.draft !== "new") || fileDeployed;
  // The folder it is deployed as: its file's, or its own models' when they all say one.
  const ownFile = renamedFrom.get(`${path}/folder`);
  const olds = new Set(
    moved
      .filter((one) => one.folder === path)
      .map((one) => (renamedFrom.get(one.id) as string).split("/").slice(0, -1).join("/")),
  );
  const from = ownFile
    ? ownFile.slice(0, -"/folder".length)
    : olds.size === 1
      ? [...olds][0]
      : undefined;
  if (!deployedHere && moved.length + movedFiles.length > 0) {
    const drafts = models.length + files.length;
    return {
      title: `Delete the drafts of ${path}?`,
      description: `${path} is only renamed in a draft${from ? `, from ${from}` : ""}. This deletes its ${counted(drafts, "draft")}. What is deployed keeps its path, and no table is dropped. A copy of each draft stays in its history.`,
      done: `Deleted the drafts of ${path}. ${from ? `${from} stays` : "What is deployed stays"} as it is deployed.`,
    };
  }
  const ownFiles = files.length - movedFiles.length;
  const deletes =
    here.length === 0
      ? moved.length > 0
        ? "A draft deletes its folder.yaml."
        : "A draft deletes its folder.yaml. It has no model, so no table is dropped."
      : `A draft deletes its ${counted(here.length, "model")}${subs > 0 ? `, with those of its ${counted(subs, "sub-pipeline")}` : ""}${ownFiles === 0 ? "" : ownFiles === 1 ? ", and its folder.yaml" : `, and ${ownFiles} folder.yaml files`}. Once deployed, their tables are dropped.`;
  const renamedHere =
    moved.length === 0
      ? ""
      : ` ${moved.length === 1 ? "1 model is" : `${moved.length} models are`} only renamed into it in a draft. ${moved.length === 1 ? "Its draft is" : "Their drafts are"} deleted, and ${moved.length === 1 ? "it keeps its" : "they keep their"} deployed ${moved.length === 1 ? "path and table" : "paths and tables"}.`;
  const tables = here.some((one) => one.draft !== "new");
  return {
    title: `Delete ${path}?`,
    description: `${deletes}${renamedHere}`,
    done: tables
      ? `Deleted ${path} in a draft. Deploy it to drop its tables.`
      : fileDeployed
        ? `Deleted ${path} in a draft. Deploy it to delete its folder.yaml.`
        : `Deleted ${path}. It was only a draft, so nothing is left to deploy.`,
  };
}
