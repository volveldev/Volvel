import { sql } from "@volvel/db";
import { FOLDER_KIND, folderFilePath, PIPELINE_KIND } from "@volvel/manifest";
import type { Db } from "./audit.js";
import { contentHash } from "./execution/basis.js";

/**
 * Makes each deployed pipeline file (kind `pipeline` at the folder's path, before 0.13) the
 * folder file it now is (decision 0031): kind `folder` at `<folder>/folder`, its key the new
 * path unless it said another, the same id, title and body. Its history and its old paths go
 * with it. Run once at start, after the migrations, so that an instance upgraded from 0.12 works
 * before its first deploy: everything that reads a folder file by its path finds it.
 *
 * This is code and not migration 0143 because the basis hash is a SHA-256 of the content with its
 * path and key, which SQL cannot compute. A basis that was in step stays in step; one that was not
 * (changed in the console) stays not, as it was.
 *
 * A row whose new path or key another resource has is left as it is, and said in the log: the
 * readers that still take a `pipeline` row (`asFolderFile`, the deploy, the pipeline list) keep it
 * working, and the next deploy replaces it. Several instances starting at once each lock the rows
 * first, so a row is converted once. Returns how many were converted and how many were left.
 */
export async function convertPipelineFiles(
  db: Db,
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void },
): Promise<{ converted: number; left: number }> {
  return db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom("resource")
      .select(["id", "workspace_id", "path", "key", "title", "body", "basis_hash"])
      .where("kind", "=", PIPELINE_KIND)
      .orderBy("id")
      .forUpdate()
      .execute();
    let converted = 0;
    let left = 0;
    for (const row of rows) {
      const path = folderFilePath(row.path);
      const key = row.key === row.path ? path : row.key;
      const taken = await trx
        .selectFrom("resource")
        .select("id")
        .where("workspace_id", "=", row.workspace_id)
        .where("id", "<>", row.id)
        .where((eb) => eb.or([eb("path", "=", path), eb("key", "=", key)]))
        .executeTakeFirst();
      if (taken) {
        left += 1;
        log?.warn(
          { workspaceId: row.workspace_id, path: row.path },
          `${path} is another resource's, so ${row.path}'s pipeline file stays as it is until the next deploy`,
        );
        continue;
      }
      const before = contentHash(row);
      const basis =
        row.basis_hash !== null && row.basis_hash === before
          ? contentHash({ ...row, path, key })
          : row.basis_hash;
      await trx
        .updateTable("resource")
        .set({ kind: FOLDER_KIND, path, key, basis_hash: basis })
        .where("id", "=", row.id)
        .where("kind", "=", PIPELINE_KIND)
        .execute();
      // Each version keeps the path it had then, as a folder file's.
      await sql`
        update resource_version
        set kind = ${FOLDER_KIND},
          key = case when key = path then path || '/folder' else key end,
          path = path || '/folder'
        where resource_id = ${row.id} and kind = ${PIPELINE_KIND}`.execute(trx);
      converted += 1;
    }
    // An old path of a pipeline's file answers for the folder file it is now, at `<old>/folder`.
    await sql`
      update resource_alias as alias
      set kind = ${FOLDER_KIND}, path = alias.path || '/folder'
      where alias.kind = ${PIPELINE_KIND}
        and not exists (
          select 1 from resource_alias as other
          where other.workspace_id = alias.workspace_id and other.path = alias.path || '/folder'
        )`.execute(trx);
    if (converted > 0) {
      log?.info({ converted, left }, "pipeline files became folder files (decision 0031)");
    }
    return { converted, left };
  });
}
