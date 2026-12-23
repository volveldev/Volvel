import { frontmatterOf, setFrontmatter } from "@volvel/docs-engine";
import { DOC_KIND, entryFor, PATH_PATTERN } from "@volvel/manifest";
import type { Db, Trx } from "./audit.js";

/**
 * The key of a new resource (decision 0002). A key is the path a resource was made with, and stays
 * when the resource is renamed. So a free path says nothing of a free key: the path may be the key
 * of a resource that was renamed away from it, and a new resource given that key would be taken
 * for that one and replace it (#1078). Everything that makes a resource without being told its key
 * asks here.
 */

/** The longest key and path there is, as the envelope of a manifest says. */
const MAX_KEY = 255;

/**
 * The key a new resource at `path` gets: the path, or, when that is another resource's key, the
 * path with the first free number after it (`orders-2`). `wanted` is a key it had before, for a
 * draft that comes back from its history: it is taken when nothing else has it by now. Whoever
 * writes the key takes `lockNewKeys` before this, or somebody else can be given it too.
 */
export async function keyForNew(
  trx: Db | Trx,
  workspaceId: string,
  path: string,
  wanted?: string,
): Promise<string> {
  const used = await inUse(trx, workspaceId);
  // A resource written straight to the workspace where there is a draft of a new one is that one.
  const drafted = used.drafts.find((row) => row.path === path)?.key;
  if (drafted !== undefined && !used.resources.some((row) => row.key === drafted)) return drafted;
  const taken = takenFor(used);
  for (const key of wanted === undefined ? [path] : [wanted, path]) {
    if (!taken.key(key, path)) return key;
  }
  for (const key of numbered(path)) {
    if (taken.number(key, path)) continue;
    if ((await onceResources(trx, workspaceId, [key])).size === 0) return key;
  }
  throw new Error("There is always another number.");
}

/**
 * Keys for drafts that must stay apart from everything else: none that a draft has, nor the history
 * of one, not even at the same path. What is taken is read once, for however many are asked.
 */
async function keysApart(trx: Trx, workspaceId: string): Promise<(path: string) => string> {
  const taken = takenFor(await inUse(trx, workspaceId));
  const keysIn = async (table: "resource_draft_history" | "resource_version") =>
    new Set(
      (
        await trx
          .selectFrom(table)
          .select("key")
          .distinct()
          .where("workspace_id", "=", workspaceId)
          .execute()
      ).map((row) => row.key),
    );
  const past = await keysIn("resource_draft_history");
  const once = await keysIn("resource_version");
  const free = (path: string) => {
    if (!past.has(path) && !taken.key(path, path)) return path;
    for (const key of numbered(path)) {
      if (!past.has(key) && !once.has(key) && !taken.number(key, path)) return key;
    }
    throw new Error("There is always another number.");
  };
  return (path) => {
    const key = free(path);
    past.add(key);
    return key;
  };
}

type Used = Awaited<ReturnType<typeof inUse>>;

/** What has a key now: here, and in the workspace that this one promotes to. */
async function inUse(trx: Db | Trx, workspaceId: string) {
  const find = (table: "resource" | "resource_draft") =>
    trx.selectFrom(table).select(["key", "path"]).where("workspace_id", "=", workspaceId).execute();
  const inProduction = await trx
    .selectFrom("workspace")
    .innerJoin("resource", "resource.workspace_id", "workspace.linked_workspace_id")
    .select(["resource.key", "resource.path"])
    .where("workspace.id", "=", workspaceId)
    .execute();
  return { resources: await find("resource"), drafts: await find("resource_draft"), inProduction };
}

/** Whether a key, or a numbered one, is taken for something new at a path. */
function takenFor({ resources, drafts, inProduction }: Used) {
  const here = [...resources, ...drafts];
  const keys = new Set(here.map((row) => row.key));
  const paths = new Set(here.map((row) => row.path));
  // A promotion matches by key too. Production may still have, at another path, a resource that
  // is gone here: the new one is not that one there either.
  const there = new Map(inProduction.map((row) => [row.key, row.path]));
  const key = (one: string, path: string) =>
    keys.has(one) || (there.has(one) && there.get(one) !== path);
  // A numbered key is not a path in use either, which would only confuse whoever reads it. Nor is
  // it the key of a resource that was deleted, which can come back: who asks looks for that.
  return { key, number: (one: string, path: string) => key(one, path) || paths.has(one) };
}

/** The path with each number after it, from 2. */
function* numbered(path: string) {
  for (let n = 2; ; n += 1) {
    const end = `-${n}`;
    yield `${path.slice(0, MAX_KEY - end.length)}${end}`;
  }
}

/**
 * Which of these keys a resource of the workspace ever had: its versions stay when it goes. No index
 * serves this, so it reads every version there is, and is asked once and only when it matters.
 */
async function onceResources(
  trx: Db | Trx,
  workspaceId: string,
  keys: readonly string[],
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const versions = await trx
    .selectFrom("resource_version")
    .select("key")
    .distinct()
    .where("workspace_id", "=", workspaceId)
    .where("key", "in", keys)
    .execute();
  return new Set(versions.map((row) => row.key));
}

/**
 * Of the keys a deploy is about to give to new resources, those that a draft at another path has,
 * though no resource had them before. Such a draft was made as new: it is not a rename of what the
 * deploy brings, whatever their keys say. Asked before the resources are written.
 */
export async function draftsToKeepApart(
  trx: Trx,
  workspaceId: string,
  keys: readonly string[],
): Promise<string[]> {
  if (keys.length === 0) return [];
  const drafts = await trx
    .selectFrom("resource_draft")
    .select(["key", "path"])
    .where("workspace_id", "=", workspaceId)
    .where("key", "in", keys)
    .execute();
  const elsewhere = drafts.filter((draft) => draft.path !== draft.key).map((draft) => draft.key);
  const once = await onceResources(trx, workspaceId, elsewhere);
  return elsewhere.filter((key) => !once.has(key));
}

/**
 * Gives each of these drafts the next free key, and its history with it, so that it stays what it
 * was made as: a new resource. Done by a deploy, which has the workspace alone, once the resources
 * that took the keys are there.
 */
export async function keepDraftsApart(trx: Trx, workspaceId: string, keys: readonly string[]) {
  if (keys.length === 0) return;
  const next = await keysApart(trx, workspaceId);
  for (const was of keys) {
    const draft = await trx
      .selectFrom("resource_draft")
      .select(["path", "kind", "body"])
      .where("workspace_id", "=", workspaceId)
      .where("key", "=", was)
      .forUpdate()
      .executeTakeFirst();
    if (!draft) continue;
    const { path } = draft;
    const key = next(path);
    let body = draft.body;
    // What says the key in the draft itself: a page's source, and the name of a script's code.
    if (draft.kind === DOC_KIND && typeof body.source === "string") {
      const source = await sourceWithKey(trx, workspaceId, body.source, { key, path });
      body = { ...body, source };
    }
    if (body.entry === entryFor(draft.kind, was)) {
      body = { ...body, entry: entryFor(draft.kind, key) };
    }
    await trx
      .updateTable("resource_draft")
      .set({ key, body: JSON.stringify(body) })
      .where("workspace_id", "=", workspaceId)
      .where("key", "=", was)
      .execute();
    await trx
      .updateTable("resource_draft_history")
      .set({ key })
      .where("workspace_id", "=", workspaceId)
      .where("key", "=", was)
      .execute();
  }
}

const KEY = new RegExp(PATH_PATTERN);

/**
 * A page's source, saying the page's key when its file would otherwise be read as another
 * resource's. A page is its file, and nothing is written around it as around a YAML file: one that
 * says no `key:` is read back as the page whose key is its path. That is right for every page but
 * one at a path that is another's key. Every other page is left as it was written.
 */
export async function sourceWithKey(
  trx: Trx,
  workspaceId: string,
  source: string,
  page: { key: string; path: string },
): Promise<string> {
  const said = frontmatterOf(source)?.key;
  const readAs = typeof said === "string" && KEY.test(said) ? said : page.path;
  if (readAs === page.key) return source;
  const other =
    (await trx
      .selectFrom("resource")
      .select("key")
      .where("workspace_id", "=", workspaceId)
      .where("key", "=", readAs)
      .executeTakeFirst()) ??
    (await trx
      .selectFrom("resource_draft")
      .select("key")
      .where("workspace_id", "=", workspaceId)
      .where("key", "=", readAs)
      .executeTakeFirst());
  // A key it says itself can be of a resource that is gone: an editor was open while a deploy gave
  // the draft another key (`keepDraftsApart`), and what had the old one was removed since.
  const gone =
    !other && readAs === said && (await onceResources(trx, workspaceId, [readAs])).size > 0;
  if (!other && !gone) return source;
  // What is there cannot be read: the page is refused for that when it is deployed.
  return setFrontmatter(source, { key: page.key }) ?? source;
}
