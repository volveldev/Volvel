import { frontmatterOf, setFrontmatter } from "@volvel/docs-engine";
import { PATH_PATTERN } from "@volvel/manifest";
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
  const resources = await trx
    .selectFrom("resource")
    .select(["key", "path"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  const drafts = await trx
    .selectFrom("resource_draft")
    .select(["key", "path"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  // A promotion matches by key too. Production may still have, at another path, a resource that
  // is gone here: the new one is not that one there either.
  const inProduction = await trx
    .selectFrom("workspace")
    .innerJoin("resource", "resource.workspace_id", "workspace.linked_workspace_id")
    .select(["resource.key", "resource.path"])
    .where("workspace.id", "=", workspaceId)
    .where("resource.path", "<>", path)
    .execute();
  const taken = new Set(resources.map((row) => row.key));
  // A resource written straight to the workspace where there is a draft of a new one is that one.
  const drafted = drafts.find((row) => row.path === path)?.key;
  if (drafted !== undefined && !taken.has(drafted)) return drafted;
  for (const row of [...drafts, ...inProduction]) taken.add(row.key);
  for (const key of wanted === undefined ? [path] : [wanted, path]) {
    if (!taken.has(key)) return key;
  }
  // A numbered key is not a path in use either, which would only confuse whoever reads it.
  for (const row of [...resources, ...drafts]) taken.add(row.path);
  for (let n = 2; ; n += 1) {
    const end = `-${n}`;
    const key = `${path.slice(0, MAX_KEY - end.length)}${end}`;
    if (!taken.has(key)) return key;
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
  if (!other) return source;
  // What is there cannot be read: the page is refused for that when it is deployed.
  return setFrontmatter(source, { key: page.key }) ?? source;
}
