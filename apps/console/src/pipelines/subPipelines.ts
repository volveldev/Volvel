/**
 * Sub-pipelines (#763, decision 0031 §7): a folder of models inside a pipeline's folder is a
 * sub-pipeline. A run of the parent runs it, and a pause of the parent holds it. What the
 * parent's page, its list view, the run's confirmation, the run's page and lineage group by is
 * worked out here, apart from React, so each screen groups the same way (POLISH-002) and the rules
 * are tested without one.
 */

import { counted } from "../kit/format.ts";
import { type ModelStatus, pipelineStatusOf } from "../kit/pipelines.tsx";
import { FRAME, framedPipelines, parentOf, runPipelines, treeOrder } from "./frames.ts";
import type { PipelineNode } from "./graph.ts";
import type { OutsideCard, PageRow } from "./pipelinePage.ts";
import type { PipelineRow } from "./pipelineRows.ts";

// The run's tree is worked out with the layout, apart from React: the same in a Web Worker (#810).
export { isUnder, parentOf, treeOrder } from "./frames.ts";

/** A pipeline as the graph, the status and the run's check say it: its title and its parent. */
export interface TitledPipeline {
  path: string;
  title?: string | null | undefined;
  parent?: string | null | undefined;
}

/** The sub-pipeline of `pipeline` that holds `folder`: the next part of its path. */
export function childOf(folder: string, pipeline: string): string | undefined {
  if (!folder.startsWith(`${pipeline}/`)) return undefined;
  const rest = folder.slice(pipeline.length + 1);
  return `${pipeline}/${rest.split("/")[0]}`;
}

/** A pipeline's name: its title when its `folder.yaml` gives one, else its path. */
export function pipelineName(path: string, pipelines: readonly TitledPipeline[] = []): string {
  const title = pipelines.find((one) => one.path === path)?.title?.trim();
  return title || path;
}

/**
 * A pipeline's name with the names of the pipelines above it first: "Revenue › Forecast". For a
 * lane of lineage, whose lanes are in the order of the tree.
 */
export function pipelineTrail(path: string, pipelines: readonly TitledPipeline[] = []): string {
  if (!path) return path;
  const parts = path.split("/");
  const known = new Set(pipelines.map((one) => one.path));
  const names: string[] = [];
  for (let at = 1; at <= parts.length; at += 1) {
    const here = parts.slice(0, at).join("/");
    // Only the folders that are pipelines; the path is named whole when none above it is one.
    if (at < parts.length && !known.has(here)) continue;
    const title = pipelines.find((one) => one.path === here)?.title?.trim();
    names.push(title || (names.length === 0 ? here : (parts[at - 1] as string)));
  }
  return names.join(" › ");
}

/**
 * What a group of a pipeline holds, as every screen that groups by pipeline says it (#817): its own
 * models, with its sub-pipelines counted apart, so the groups of a run add up to the run.
 * "3 models and 1 sub-pipeline", "1 model", "2 sub-pipelines". A sub-pipeline's models are said on
 * its own group.
 */
export function heldWords(models: number, subPipelines: number): string {
  const parts = [
    models > 0 || subPipelines === 0 ? counted(models, "model") : null,
    subPipelines > 0 ? counted(subPipelines, "sub-pipeline") : null,
  ].filter(Boolean);
  return parts.join(" and ");
}

// ----- A parent's page -----

/** A sub-pipeline on its parent's page: a group that opens (decision 0031 §7). */
export interface PageGroup {
  kind: "group";
  /** The sub-pipeline's path. */
  path: string;
  /** Its name: its title, or its path. */
  name: string;
  /** Every model in it and under it, in run order. */
  models: PipelineNode[];
  /** Its own models and its sub-pipelines, in run order, as the parent's are. */
  entries: PageEntry[];
  /** The outside cards of the models in it, merged: what a closed group shows beside it. */
  from: OutsideCard[];
  usedBy: OutsideCard[];
  /** The worst status of its models, and how many have it. */
  status: { status: ModelStatus; count: number } | undefined;
  /** How deep it is under the page's pipeline: 1 for a sub-pipeline of it. */
  depth: number;
}

/** One entry of the models' column: a model, or a sub-pipeline. */
export type PageEntry = { kind: "model"; row: PageRow } | PageGroup;

/**
 * The models' column of a pipeline's page: its own models in run order, and each sub-pipeline as
 * a group at the place of its first model in run order. `rows` are every model under the
 * pipeline, in run order (`pageRows`).
 */
export function pageEntries(
  rows: readonly PageRow[],
  pipeline: string,
  pipelines: readonly TitledPipeline[] = [],
  depth = 0,
): PageEntry[] {
  const entries: PageEntry[] = [];
  const groups = new Map<string, PageRow[]>();
  for (const row of rows) {
    const child = childOf(row.model.folder, pipeline);
    if (!child) {
      entries.push({ kind: "model", row });
      continue;
    }
    const held = groups.get(child);
    if (held) {
      held.push(row);
      continue;
    }
    const mine: PageRow[] = [row];
    groups.set(child, mine);
    // A placeholder, filled once every row of it is known: its place is its first model's.
    entries.push({ kind: "group", path: child } as PageGroup);
  }
  return entries.map((entry) => {
    if (entry.kind === "model") return entry;
    const mine = groups.get(entry.path) as PageRow[];
    const models = mine.map((one) => one.model);
    const live = models.filter((one) => one.draft !== "removed");
    const cards = (side: "from" | "usedBy") => {
      const seen = new Set<string>();
      return mine
        .flatMap((one) => one[side])
        .filter((card) => {
          if (seen.has(card.key)) return false;
          seen.add(card.key);
          return true;
        });
    };
    return {
      kind: "group",
      path: entry.path,
      name: pipelineName(entry.path, pipelines),
      models,
      entries: pageEntries(mine, entry.path, pipelines, depth + 1),
      from: cards("from"),
      usedBy: cards("usedBy"),
      status: pipelineStatusOf(
        (live.length > 0 ? live : models).map((one) => one.status ?? "fresh"),
      ),
      depth: depth + 1,
    };
  });
}

/** What a sub-pipeline's group on its parent's page holds: its own models and its sub-pipelines. */
export const pageGroupWords = (group: PageGroup): string =>
  heldWords(
    group.entries.filter((one) => one.kind === "model").length,
    group.entries.filter((one) => one.kind === "group").length,
  );

/** The id a group's card is found by on the page, as a model's card is found by its path. */
export const groupCardId = (path: string): string => `group:${path}`;

/**
 * Where each model is drawn: its own card, or the card of the outermost closed group that holds
 * it. Lines to a model in a closed group go to the group, merged (decision 0031 §7).
 */
export function anchorsOf(
  entries: readonly PageEntry[],
  opened: ReadonlySet<string>,
  into?: string,
  out = new Map<string, string>(),
): Map<string, string> {
  for (const entry of entries) {
    if (entry.kind === "model") {
      out.set(entry.row.model.id, into ?? entry.row.model.id);
      continue;
    }
    const closed = into ?? (opened.has(entry.path) ? undefined : groupCardId(entry.path));
    anchorsOf(entry.entries, opened, closed, out);
  }
  return out;
}

/** A row of the page's list view: a model, or a sub-pipeline's row that opens. */
export type ListEntry =
  | { kind: "model"; row: PageRow; depth: number }
  | { kind: "group"; group: PageGroup; open: boolean; depth: number };

/** The list view's rows: each group a row, with its entries under it while it is open. */
export function listEntries(
  entries: readonly PageEntry[],
  opened: ReadonlySet<string>,
  depth = 0,
): ListEntry[] {
  return entries.flatMap((entry): ListEntry[] => {
    if (entry.kind === "model") return [{ kind: "model", row: entry.row, depth }];
    const open = opened.has(entry.path);
    return [
      { kind: "group", group: entry, open, depth },
      ...(open ? listEntries(entry.entries, opened, depth + 1) : []),
    ];
  });
}

// ----- A run's confirmation and its page -----

/** A pipeline's models in a run: its own, then each sub-pipeline's, nested. */
export interface RunGroup<T> {
  /** The pipeline's path; empty for the models in no pipeline. */
  path: string;
  name: string;
  /** Its own models of the run, in run order. */
  items: T[];
  /** Its sub-pipelines that have models in the run, in the order of the tree. */
  groups: RunGroup<T>[];
  /** Every model of the run in it and under it: what the run's own total counts. */
  count: number;
  /** How deep it is: 0 at the top. */
  depth: number;
}

/**
 * What a group of a run holds (#817): its own models and its sub-pipelines, apart. `keyOf` names
 * a model, so a model that runs more than once in the run (a backfill's slices) counts once.
 */
export function runGroupWords<T>(group: RunGroup<T>, keyOf?: (item: T) => string): string {
  const own = keyOf ? new Set(group.items.map(keyOf)).size : group.items.length;
  return heldWords(own, group.groups.length);
}

/**
 * The models of a run, grouped by pipeline and sub-pipeline (decision 0031 §7). `pipelineOf` says
 * each item's pipeline (its folder). The groups at the top are the pipelines no pipeline of the run
 * holds, in the order of the tree; a sub-pipeline is under its parent's group, even when the
 * parent has none of the run's models of its own.
 */
export function runGroups<T>(
  items: readonly T[],
  pipelineOf: (item: T) => string,
  pipelines: readonly TitledPipeline[] = [],
  /** The pipeline the run was asked for: its group holds its sub-pipelines', even when empty. */
  top?: string,
): RunGroup<T>[] {
  // A folder between two of the run's is a group too, so each sub-pipeline is under its parent.
  const all = runPipelines(items.map(pipelineOf), top);
  const above = (path: string) => {
    for (let up = parentOf(path); up; up = parentOf(up)) if (all.has(up)) return up;
    return undefined;
  };
  const build = (path: string, depth: number): RunGroup<T> => {
    const kids = path
      ? [...all]
          .filter((one) => one && above(one) === path)
          .sort(treeOrder)
          .map((one) => build(one, depth + 1))
      : [];
    const own = items.filter((one) => pipelineOf(one) === path);
    return {
      path,
      name: path ? pipelineName(path, pipelines) : "Not in a pipeline",
      items: own,
      groups: kids,
      count: own.length + kids.reduce((sum, one) => sum + one.count, 0),
      depth,
    };
  };
  return [...all]
    .filter((one) => one === "" || above(one) === undefined)
    .sort((a, b) => (a === "" ? 1 : b === "" ? -1 : treeOrder(a, b)))
    .map((one) => build(one, 0));
}

/** A pipeline's frame on a run's canvas: around its models and its sub-pipelines' frames. */
export interface GroupBox {
  path: string;
  name: string;
  count: number;
  /** What its frame says it holds: its own models and its sub-pipelines (#817). */
  held: string;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The frames of a run's canvas (#763): one for each pipeline of the run, around its models and
 * its sub-pipelines' frames, outermost first so each is drawn behind what it holds. A run of
 * models in one pipeline has none: a frame is drawn only when the run spans a pipeline and its
 * sub-pipelines, or more than one pipeline. The layout (`framedLayout`) keeps each frame's room for
 * its own cards (#810).
 */
export function groupBoxes(
  cards: readonly {
    id: string;
    folder: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[],
  pipelines: readonly TitledPipeline[] = [],
  top?: string,
): GroupBox[] {
  // One pipeline, no sub-pipeline: nothing to tell apart.
  if (
    framedPipelines(
      cards.map((one) => one.folder),
      top,
    ).size === 0
  )
    return [];
  const groups = runGroups(cards, (one) => one.folder, pipelines, top);
  const out: GroupBox[] = [];
  const box = (group: RunGroup<(typeof cards)[number]>): GroupBox | undefined => {
    const inner = group.groups.map(box).filter((one): one is GroupBox => one !== undefined);
    const rects = [
      ...group.items.map((one) => ({ ...one })),
      ...inner.map((one) => ({ x: one.x, y: one.y, width: one.width, height: one.height })),
    ];
    if (rects.length === 0 || group.path === "") return undefined;
    const left = Math.min(...rects.map((one) => one.x)) - FRAME.side;
    const right = Math.max(...rects.map((one) => one.x + one.width)) + FRAME.side;
    const topAt = Math.min(...rects.map((one) => one.y)) - FRAME.top;
    const bottom = Math.max(...rects.map((one) => one.y + one.height)) + FRAME.bottom;
    const made = {
      path: group.path,
      name: group.name,
      count: group.count,
      held: runGroupWords(group),
      depth: group.depth,
      x: left,
      y: topAt,
      width: right - left,
      height: bottom - topAt,
    };
    out.push(made);
    return made;
  };
  for (const group of groups) box(group);
  return out.sort((a, b) => a.depth - b.depth);
}

/**
 * A pipeline's row as its page says it (#763): with its sub-pipelines' models counted in, as a run
 * of it runs them. Its status is the worst of every model under it; what starts it, its pause and
 * its description are its own. Undefined when nothing is under it.
 */
export function treeRow(rows: readonly PipelineRow[], path: string): PipelineRow | undefined {
  const own = rows.find((one) => one.folder === path);
  const subs = rows.filter((one) => one.folder !== "" && one.folder.startsWith(`${path}/`));
  if (subs.length === 0) return own;
  const all = [...(own ? [own] : []), ...subs];
  const models = all.flatMap((one) => one.models);
  const live = models.filter((one) => one.draft !== "removed");
  const places = {
    console: all.reduce((sum, one) => sum + one.places.console, 0),
    repository: all.reduce((sum, one) => sum + one.places.repository, 0),
  };
  const ended = all
    .map((one) => one.lastAt)
    .filter((at): at is string => typeof at === "string")
    .sort();
  const first = own ?? (subs[0] as PipelineRow);
  return {
    ...first,
    folder: path,
    description: own?.description ?? "",
    file: own?.file ?? false,
    fileDraft: own?.fileDraft ?? null,
    models,
    drafted: all.reduce((sum, one) => sum + one.drafted, 0),
    places,
    livesIn: places.repository === 0 ? "console" : places.console === 0 ? "repository" : "both",
    health: pipelineStatusOf((live.length > 0 ? live : models).map((one) => one.status)) ?? null,
    lastAt: ended.at(-1) ?? null,
    paused: own?.paused ?? false,
    starts: own && own.models.length > 0 ? own.starts : first.starts,
  };
}
