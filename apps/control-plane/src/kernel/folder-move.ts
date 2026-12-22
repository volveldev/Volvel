/**
 * Moving or renaming a folder (decision 0031, sections 8 and 9; #765). Every resource whose path is
 * in the folder moves, of every kind, folder files included, each keeping its key, in one batch of
 * drafts that is deployed as one. What names a moved path is rewritten in the same batch: a field
 * that names a resource, a table in a model's or a query's SQL, a link in a page of documentation.
 * A resource the repository defines moves too, with a draft that keeps it the repository's, and
 * the review says what to change in the repository.
 *
 * The review (`planFolderMove`) and the move (`saveFolderMove`) are worked out by one function,
 * so the move does what the review said, or is refused when the workspace changed since.
 */

import { type Change, type PageSource, planMove, planRename } from "@volvel/docs-engine";
import {
  CORE_PREFIX,
  DOC_KIND,
  FOLDER_NAME,
  movedFile,
  PATH_PATTERN,
  PIPELINE_KIND,
  type RewrittenReference,
  rewriteReferences,
} from "@volvel/manifest";
import { QueryRefused, renameTables } from "@volvel/sql";
import type { Audit, Db, Principal, Trx } from "./audit.js";
import { activeBundle, saveDraft } from "./authoring.js";
import { keepInHistory, nextRevision } from "./draft-history.js";
import { badRequest, HttpError } from "./errors.js";
import type { WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { keepsRepository, marked, repositoryMarkOf, withoutMark } from "./repository-draft.js";
import { holdWorkspace } from "./workspace-lock.js";

/** The most drafts one move saves: what one `POST …/drafts/batch` takes (decision 0031 §8). */
export const MOVE_LIMIT = 500;

/** The most lines of the repository's TypeScript a review lists. */
const MOST_LINES = 200;

/** A place in a resource where a moved path is named, and what it says once moved. */
export interface MovePlace {
  /** A JSON pointer into its body, `SQL line 3, column 8`, or `a link`. */
  where: string;
  from: string;
  to: string;
}

/** A resource that moves with the folder. */
export interface MovedResource {
  kind: string;
  key: string;
  path: string;
  to: string;
  title: string | null;
  ownership: "ui" | "code";
  /** The file in the repository that defines it, when the repository does. */
  file: string | null;
  /** What in it names another moved path, and is rewritten. */
  places: MovePlace[];
}

/** A resource outside the folder that names a moved path, and is rewritten. */
export interface RewrittenResource {
  kind: string;
  path: string;
  title: string | null;
  ownership: "ui" | "code";
  file: string | null;
  places: MovePlace[];
}

/** What a developer writes in the repository for a resource of the repository that moves. */
export interface CodeChange {
  kind: string;
  path: string;
  to: string;
  key: string;
  /** The file that defines it. */
  file: string | null;
  /** Whether the file is TypeScript, which says the path in the code, or a YAML file, which says it by its name. */
  code: boolean;
  /** For a YAML file: where it goes, so that its name says the new path. */
  moveTo: string | null;
  /** What to write: `path: "stock/check", key: "inventory/check"`, or `key: inventory/check`. */
  write: string;
}

/** A line of the repository's TypeScript that says a moved path. */
export interface CodeLine {
  file: string;
  line: number;
  text: string;
  from: string;
  to: string;
}

/** Something that stops the move, said before anything is saved. */
export interface MoveBlock {
  path: string;
  kind: string;
  reason: string;
}

/** The review of a folder's move: what it moves, rewrites and cannot change, and what stops it. */
export interface MoveReview {
  from: string;
  to: string;
  /** Each resource that moves, deployed or drafted, folder files included. */
  moves: MovedResource[];
  /** How many of each kind move. */
  kinds: Record<string, number>;
  /** Each resource outside the folder whose reference to a moved path is rewritten. */
  rewrites: RewrittenResource[];
  /** For each resource of the repository that moves, the `path:` and `key:` to write. */
  code: CodeChange[];
  /**
   * References the move cannot change: lines of the repository's TypeScript and of code written
   * in the console. They keep working through the old paths while those answer (90 days).
   */
  lines: CodeLine[];
  /** How many more lines there are than are listed. */
  moreLines: number;
  /** What is at the folder's own path: it is beside the folder, not in it, and stays. */
  beside: { kind: string; path: string; title: string | null }[];
  /** Drafts and resources in the way, and drafts that delete what would move. Each stops the move. */
  blocked: MoveBlock[];
  /** How many drafts the move saves. */
  changes: number;
  limit: number;
  /** Why the move cannot be made, when it cannot: in words for the person moving. */
  problem: string | null;
}

/** One draft the move saves. */
interface PlannedDraft {
  mode: "console" | "repository";
  key: string;
  kind: string;
  schemaVersion: number;
  /** Where the draft, or else the deployed resource, is now. */
  path: string;
  /** Where it goes, when it moves. */
  to: string;
  body: Record<string, unknown>;
  /** The path the deployed resource has, for a draft that keeps it the repository's. */
  deployedPath: string | null;
}

interface Entity {
  key: string;
  kind: string;
  path: string;
  title: string | null;
  deployed:
    | {
        path: string;
        kind: string;
        schema_version: number;
        ownership: string;
        body: Record<string, unknown>;
        meta: { source?: { file: string; generated: boolean } };
      }
    | undefined;
  draft:
    | {
        path: string;
        kind: string;
        schema_version: number;
        body: Record<string, unknown>;
        deleted: boolean;
        title: string | null;
      }
    | undefined;
}

const pathPattern = new RegExp(PATH_PATTERN);
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const lastOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const article = (kind: string) => (/^[aeiou]/.test(kind) ? "an" : "a");
const kindWords = (kind: string) => kind.replaceAll("_", " ");

/** Why a move from one folder to a path cannot be made, before anything is read. */
export function moveTargetProblem(from: string, to: string): string | undefined {
  if (!pathPattern.test(from) || from.length > 255) return "The folder's path is not valid.";
  if (to === "") return "Write the folder's new path.";
  if (!pathPattern.test(to) || to.length > 255) {
    return "A folder's path is lowercase letters, digits, - and _, with / between its parts.";
  }
  if (to === from) return "That is the folder's path now.";
  if (to.startsWith(`${from}/`)) return "A folder cannot go inside itself.";
  if (`${to}/`.startsWith(CORE_PREFIX) || from.startsWith(CORE_PREFIX)) {
    return `Paths under ${CORE_PREFIX} are kept for Volvel's own nodes.`;
  }
  if (lastOf(to) === FOLDER_NAME) {
    return `"${FOLDER_NAME}" is the name of a folder's own file, so a folder cannot have it.`;
  }
  return undefined;
}

/** The path a path in `from` has in `to`. */
const movedPath = (from: string, to: string, path: string) => `${to}${path.slice(from.length)}`;

async function entitiesOf(db: Db | Trx, workspaceId: string): Promise<Entity[]> {
  const deployed = await db
    .selectFrom("resource")
    .select(["key", "path", "kind", "schema_version", "title", "ownership", "body", "meta"])
    .where("workspace_id", "=", workspaceId)
    .where("path", "not like", `${CORE_PREFIX}%`)
    .execute();
  const drafts = await db
    .selectFrom("resource_draft")
    .select(["key", "path", "kind", "schema_version", "title", "body", "deleted"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  const byKey = new Map<string, Entity>();
  for (const row of deployed) {
    byKey.set(row.key, {
      key: row.key,
      kind: row.kind,
      path: row.path,
      title: row.title,
      deployed: {
        path: row.path,
        kind: row.kind,
        schema_version: row.schema_version,
        ownership: row.ownership,
        body: row.body as Record<string, unknown>,
        meta: row.meta as { source?: { file: string; generated: boolean } },
      },
      draft: undefined,
    });
  }
  for (const row of drafts) {
    const was = byKey.get(row.key);
    byKey.set(row.key, {
      key: row.key,
      kind: row.kind,
      path: row.path,
      title: row.title ?? was?.title ?? null,
      deployed: was?.deployed,
      draft: {
        path: row.path,
        kind: row.kind,
        schema_version: row.schema_version,
        body: row.body as Record<string, unknown>,
        deleted: row.deleted,
        title: row.title,
      },
    });
  }
  return [...byKey.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Whether an entity is kept by the repository: deployed from it, and with no draft of the
 * console's over it. A draft that already keeps it the repository's (an earlier move) counts.
 */
const ofRepository = (entity: Entity) =>
  entity.deployed?.ownership === "code" && (!entity.draft || keepsRepository(entity.draft.body));

/** The body an entity has now: its draft's, or else what is deployed. */
const bodyOf = (entity: Entity): Record<string, unknown> =>
  withoutMark(entity.draft?.body ?? entity.deployed?.body ?? {});

/** A page's path among the pages, and its source, for the docs engine. */
function pagesOf(entities: readonly Entity[]): PageSource[] {
  return entities
    .filter((entity) => entity.kind === DOC_KIND && !entity.draft?.deleted)
    .map((entity) => ({
      path: entity.path,
      source: String((bodyOf(entity) as { source?: unknown }).source ?? ""),
    }));
}

/** Pages with a plan's changes made: where each page is now, and its source. */
function applied(pages: readonly PageSource[], changes: readonly Change[]): PageSource[] {
  const out = new Map(pages.map((page) => [page.path, page.source]));
  for (const change of changes) {
    if (change.deleted) {
      out.delete(change.path);
      continue;
    }
    const source = change.source ?? out.get(change.path) ?? "";
    if (change.to !== undefined && change.to !== change.path) out.delete(change.path);
    out.set(change.to ?? change.path, source);
  }
  return [...out].map(([path, source]) => ({ path, source }));
}

/**
 * The source each page has once the folder has moved, by the path it has now: links into and out
 * of what moved are rewritten, and a parent's list of its pages follows, as the docs tree's move
 * does (`planMove`, `planRename`). Nothing when no page moves.
 */
function movedPages(
  pages: readonly PageSource[],
  from: string,
  to: string,
): Map<string, string> | undefined {
  if (!pages.some((page) => page.path.startsWith(`${from}/`))) return undefined;
  const original = new Map(pages.map((page) => [page.path, page.source]));
  // Where each page of the folder ends up, so its final source is found again by its first path.
  let now: PageSource[] = [...pages];
  const where = new Map(pages.map((page) => [page.path, page.path]));
  const step = (changes: readonly Change[]) => {
    for (const [first, at] of where) {
      const change = changes.find((one) => one.path === at && one.to !== undefined);
      if (change?.to) where.set(first, change.to);
    }
    now = applied(now, changes);
  };
  let at = from;
  if (parentOf(from) !== parentOf(to)) {
    const plan = planMove(now, from, { folder: parentOf(to) });
    if ("problem" in plan) return undefined;
    step(plan.changes);
    at = `${parentOf(to) === "" ? "" : `${parentOf(to)}/`}${lastOf(from)}`;
  }
  if (lastOf(at) !== lastOf(to)) {
    const plan = planRename(now, at, { name: lastOf(to) });
    if ("problem" in plan) return undefined;
    step(plan.changes);
  }
  const finals = new Map(now.map((page) => [page.path, page.source]));
  const out = new Map<string, string>();
  for (const [first, at] of where) {
    const source = finals.get(at);
    if (source !== undefined && source !== original.get(first)) out.set(first, source);
  }
  return out;
}

/**
 * A page's names of what moved, rewritten: what its front matter is `about` (`- flow: billing/chase`)
 * and a directive's attributes (`{flow=billing/chase}`). Only a whole value is changed, after
 * `name:` or `name=`: prose that says a path is left as it is.
 */
export function pageNames(
  source: string,
  moved: ReadonlyMap<string, string>,
): { source: string; places: MovePlace[] } {
  const places: MovePlace[] = [];
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let out = source;
  for (const [was, now] of moved) {
    const pattern = new RegExp(
      `(?<=(?:^|[\\s{,\\[-])[a-z][a-z_-]*(?::[ \\t]*|=)["']?)${escaped(was)}(?=["']?(?:[\\s},\\]]|$))`,
      "gm",
    );
    out = out.replace(pattern, () => {
      places.push({ where: "the page", from: was, to: now });
      return now;
    });
  }
  return { source: out, places };
}

/** Finds each line of TypeScript that says a moved path in quotes. */
function linesNaming(
  files: readonly { path: string; content: string }[],
  moved: ReadonlyMap<string, string>,
): CodeLine[] {
  if (moved.size === 0) return [];
  const names = [...moved.keys()]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(["'\`])(${names.join("|")})\\1`, "g");
  const found: CodeLine[] = [];
  for (const file of files) {
    const lines = file.content.split("\n");
    lines.forEach((text, index) => {
      for (const match of text.matchAll(pattern)) {
        const from = match[2] as string;
        found.push({
          file: file.path,
          line: index + 1,
          text: text.trim().slice(0, 200),
          from,
          to: moved.get(from) as string,
        });
      }
    });
  }
  return found;
}

/** The SQL of a model or a query, when it has SQL that names tables. */
function sqlOf(kind: string, body: Record<string, unknown>): string | undefined {
  if (kind !== "model" && kind !== "query") return undefined;
  if (kind === "model" && body.language === "typescript") return undefined;
  return typeof body.sql === "string" ? body.sql : undefined;
}

const fromReference = (one: RewrittenReference): MovePlace => ({
  where: one.where,
  from: one.from,
  to: one.to,
});

/**
 * The review and the drafts of a move: worked out once, so the move does what the review said.
 * `drafts` is empty when the move cannot be made.
 */
async function planOf(
  kernel: Kernel,
  db: Db | Trx,
  workspace: WorkspaceRef,
  from: string,
  to: string,
): Promise<{ review: MoveReview; drafts: PlannedDraft[] }> {
  const review: MoveReview = {
    from,
    to,
    moves: [],
    kinds: {},
    rewrites: [],
    code: [],
    lines: [],
    moreLines: 0,
    beside: [],
    blocked: [],
    changes: 0,
    limit: MOVE_LIMIT,
    problem: moveTargetProblem(from, to) ?? null,
  };
  if (review.problem) return { review, drafts: [] };

  const entities = await entitiesOf(db, workspace.id);
  const inFolder = (path: string) => path.startsWith(`${from}/`);
  const moving = entities.filter((entity) => inFolder(entity.path));
  if (moving.length === 0) {
    review.problem = `Nothing is in the folder ${from}.`;
    return { review, drafts: [] };
  }
  // What a path names now, and the path it moves to.
  const moved = new Map(moving.map((entity) => [entity.path, movedPath(from, to, entity.path)]));
  // A reference written before a draft moved a resource inside the folder names its deployed path.
  for (const entity of moving) {
    const was = entity.deployed?.path;
    if (was !== undefined && was !== entity.path && inFolder(was) && !moved.has(was)) {
      moved.set(was, movedPath(from, to, entity.path));
    }
  }

  for (const entity of entities) {
    // A pipeline's file from before 0.13 is at its folder's path, and is no resource beside it.
    if (entity.path === from && entity.kind !== PIPELINE_KIND) {
      review.beside.push({ kind: entity.kind, path: entity.path, title: entity.title });
    }
  }

  // What is in the way: anything else at a new path, deployed or drafted. A draft that deletes
  // something in the folder would move a removal, which says nothing: it is deployed or deleted first.
  const holders = new Map<string, Entity>();
  for (const entity of entities) {
    holders.set(entity.path, entity);
    if (entity.deployed && !holders.has(entity.deployed.path)) {
      holders.set(entity.deployed.path, entity);
    }
  }
  for (const entity of moving) {
    const next = moved.get(entity.path) as string;
    const there = holders.get(next);
    if (there && there.key !== entity.key) {
      const drafted = there.draft !== undefined && there.draft.path === next;
      review.blocked.push({
        path: next,
        kind: there.kind,
        reason: drafted
          ? `There is a draft of ${article(kindWords(there.kind))} ${kindWords(there.kind)} at ${next}. Deploy or delete that draft, then move the folder.`
          : `${next} is the path of ${article(kindWords(there.kind))} ${kindWords(there.kind)}. Move or rename it first, or choose another path.`,
      });
    }
    if (entity.draft?.deleted) {
      review.blocked.push({
        path: entity.path,
        kind: entity.kind,
        reason: `A draft deletes ${entity.path}. Deploy it, or delete that draft, then move the folder.`,
      });
    }
  }

  // The pages of documentation, with their links rewritten.
  const pages = movedPages(pagesOf(entities), from, to);

  const drafts: PlannedDraft[] = [];
  for (const entity of entities) {
    if (entity.draft?.deleted) continue;
    const moves = inFolder(entity.path);
    const before = bodyOf(entity);
    const places: MovePlace[] = [];
    let { body, rewritten } = rewriteReferences(before, moved, { from, to });
    places.push(...rewritten.map(fromReference));
    const text = sqlOf(entity.kind, body);
    if (text !== undefined) {
      try {
        const renamed = await renameTables(text, moved);
        if (renamed.renamed.length > 0) {
          body = { ...body, sql: renamed.sql };
          places.push(
            ...renamed.renamed.map((one) => ({
              where: `SQL line ${one.line}, column ${one.column}`,
              from: one.from,
              to: one.to,
            })),
          );
        }
      } catch (error) {
        // SQL that cannot be read names no table to rewrite: its own check says what is wrong.
        if (!(error instanceof QueryRefused)) throw error;
      }
    }
    const page = entity.kind === DOC_KIND ? pages?.get(entity.path) : undefined;
    if (page !== undefined) {
      body = { ...body, source: page };
      places.push({ where: "a link", from, to });
    }
    if (entity.kind === DOC_KIND && typeof body.source === "string") {
      const named = pageNames(body.source, moved);
      if (named.places.length > 0) {
        body = { ...body, source: named.source };
        places.push(...named.places);
      }
    }
    if (!moves && places.length === 0) continue;

    const repository = ofRepository(entity);
    const ownership = entity.deployed?.ownership === "code" && repository ? "code" : "ui";
    const file = entity.deployed?.meta.source?.file ?? null;
    const next = moves ? (moved.get(entity.path) as string) : entity.path;
    drafts.push({
      mode: repository ? "repository" : "console",
      key: entity.key,
      kind: entity.kind,
      schemaVersion: entity.draft?.schema_version ?? entity.deployed?.schema_version ?? 1,
      path: entity.path,
      to: next,
      body,
      deployedPath: repository ? (entity.deployed?.path ?? null) : null,
    });
    if (moves) {
      review.moves.push({
        kind: entity.kind,
        key: entity.key,
        path: entity.path,
        to: next,
        title: entity.title,
        ownership,
        file,
        places: places.filter((place) => place.where !== "a link"),
      });
      review.kinds[entity.kind] = (review.kinds[entity.kind] ?? 0) + 1;
    } else {
      review.rewrites.push({
        kind: entity.kind,
        path: entity.path,
        title: entity.title,
        ownership,
        file,
        places,
      });
    }
    if (repository) {
      if (moves) {
        const generated = entity.deployed?.meta.source?.generated !== false;
        const moveTo = !generated && file ? movedFile(file, entity.kind, entity.path, next) : null;
        review.code.push({
          kind: entity.kind,
          path: entity.deployed?.path ?? entity.path,
          to: next,
          key: entity.key,
          file,
          code: generated,
          moveTo: moveTo && moveTo !== file ? moveTo : null,
          write: generated ? `path: "${next}", key: "${entity.key}"` : `key: ${entity.key}`,
        });
      }
    }
  }

  // What the repository's TypeScript says, which no draft can change.
  const active = await activeBundle(kernel, db, workspace.id);
  const files = [
    ...(active?.content.sources?.files ?? []),
    // Code written in the console: its draft, or what is deployed.
    ...entities
      .filter((entity) => !ofRepository(entity) && !entity.draft?.deleted)
      .flatMap((entity) => {
        const source = (bodyOf(entity) as { source?: unknown }).source;
        return entity.kind !== DOC_KIND && typeof source === "string"
          ? [{ path: `${entity.path}.${entity.kind}.ts`, content: source }]
          : [];
      }),
  ];
  // A path the code says is the one deployed, or the key it was made with.
  const named = new Map(moved);
  for (const entity of moving) {
    if (!moved.has(entity.key) && ofRepository(entity)) {
      named.set(entity.key, moved.get(entity.path) as string);
    }
  }
  const lines = linesNaming(files, named);
  review.lines = lines.slice(0, MOST_LINES);
  review.moreLines = Math.max(0, lines.length - MOST_LINES);

  review.changes = drafts.length;
  if (review.blocked.length > 0) {
    review.problem =
      review.blocked.length === 1
        ? (review.blocked[0]?.reason ?? null)
        : `${review.blocked.length} things are in the way. Each is listed.`;
  } else if (drafts.length > MOVE_LIMIT) {
    review.problem = `This move needs ${drafts.length} changes, and one move makes at most ${MOVE_LIMIT}. Move the folders inside it one at a time.`;
  }
  return { review, drafts: review.problem ? [] : drafts };
}

/** The review of a folder's move, before anything is saved. Changes nothing. */
export async function planFolderMove(
  kernel: Kernel,
  db: Db | Trx,
  workspace: WorkspaceRef,
  from: string,
  to: string,
): Promise<MoveReview> {
  return (await planOf(kernel, db, workspace, from, to)).review;
}

/** The kinds whose drafts a move saves, for the caller's permission checks. */
export async function plannedChanges(
  kernel: Kernel,
  db: Db | Trx,
  workspace: WorkspaceRef,
  from: string,
  to: string,
) {
  const { review, drafts } = await planOf(kernel, db, workspace, from, to);
  return {
    review,
    changes: drafts.map((draft) => ({
      kind: draft.kind,
      path: draft.path,
      to: draft.to,
      body: draft.body,
      repository: draft.mode === "repository",
    })),
  };
}

/**
 * Saves a draft that keeps a resource the repository's: its path and the references in its body
 * change, nothing else. Over a draft of the same kind from an earlier move, it is replaced, and
 * what it held is kept in the draft's history.
 */
export async function saveRepositoryDraft(
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  draft: Omit<PlannedDraft, "mode">,
) {
  const existing = await trx
    .selectFrom("resource_draft")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .where("key", "=", draft.key)
    .forUpdate()
    .executeTakeFirst();
  const mark = repositoryMarkOf(existing?.body) ?? { from: draft.deployedPath ?? draft.path };
  const values = {
    kind: draft.kind,
    schema_version: draft.schemaVersion,
    path: draft.to,
    body: JSON.stringify(marked(draft.body, mark)),
    deleted: false,
    updated_by_type: principal.type,
    updated_by_id: principal.id,
    updated_at: new Date(),
  };
  const revision =
    existing && existing.path === draft.to
      ? existing.revision + 1
      : await nextRevision(trx, workspace.id, {
          key: draft.key,
          path: draft.to,
          after: existing?.revision,
        });
  let saved: typeof existing;
  if (existing) {
    await keepInHistory(trx, [existing], "replaced");
    saved = await trx
      .updateTable("resource_draft")
      .set({ ...values, revision })
      .where("workspace_id", "=", workspace.id)
      .where("key", "=", draft.key)
      .returningAll()
      .executeTakeFirstOrThrow();
  } else {
    saved = await trx
      .insertInto("resource_draft")
      .values({
        tenant_id: workspace.tenantId,
        workspace_id: workspace.id,
        key: draft.key,
        ...values,
        revision,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }
  await audit({
    action: "resource.draft_saved",
    targetType: "resource",
    targetId: draft.to,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    details: {
      kind: draft.kind,
      keptInRepository: true,
      ...(draft.to !== draft.path ? { renamedFrom: draft.path } : {}),
    },
  });
  return saved;
}

/**
 * Moves a folder: one draft for each resource in it and for each that names a moved path, in the
 * caller's transaction. The plan is worked out again here, under the workspace's drafts, so a
 * change made since the review is never moved unseen: what stops the move then refuses it.
 */
export async function saveFolderMove(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  from: string,
  to: string,
): Promise<{ review: MoveReview; paths: string[] }> {
  await holdWorkspace(trx, workspace.id);
  const { review, drafts } = await planOf(kernel, trx, workspace, from, to);
  if (review.problem) {
    const tooMany = review.changes > MOVE_LIMIT && review.blocked.length === 0;
    throw new HttpError(
      tooMany ? 413 : review.blocked.length > 0 ? 409 : 400,
      tooMany ? "payload_too_large" : review.blocked.length > 0 ? "conflict" : "bad_request",
      review.problem,
      review.blocked.map((one) => ({ path: one.path, message: one.reason })),
    );
  }
  if (drafts.length === 0) throw badRequest(`Nothing is in the folder ${from}.`);
  const paths: string[] = [];
  for (const draft of drafts) {
    if (draft.mode === "repository") {
      await saveRepositoryDraft(trx, audit, workspace, principal, draft);
    } else {
      await saveDraft(kernel, trx, audit, workspace, principal, {
        kind: draft.kind,
        schemaVersion: draft.schemaVersion,
        body: draft.body,
        path: draft.path,
        ...(draft.to !== draft.path ? { moveTo: draft.to } : {}),
        replace: true,
      });
    }
    paths.push(draft.to);
  }
  await audit({
    action: "resource.folder_moved",
    targetType: "resource",
    targetId: from,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    details: { to, drafts: paths.length },
  });
  return { review, paths };
}

/**
 * The folder move a rename belongs to: the folders its old and new paths are in, once the parts
 * they end with alike are taken off. `inventory/sub/quote` to `stock/sub/quote` is the move of
 * `inventory` to `stock`. Nothing for a rename of a resource inside one folder.
 */
export function folderMoveOf(from: string, to: string): { from: string; to: string } | undefined {
  const a = from.split("/");
  const b = to.split("/");
  while (a.length > 1 && b.length > 1 && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  if (a.length === from.split("/").length) return undefined;
  return { from: a.join("/"), to: b.join("/") };
}
