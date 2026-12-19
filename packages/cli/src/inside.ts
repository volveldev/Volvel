import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRepositoryPath } from "@volvel/manifest";

/**
 * Where a path really is on disk, links followed: as much of it as
 * is there, and the rest as written. Undefined for a link that leads to nothing, since a file
 * written through it could be anywhere.
 */
async function onDisk(path: string): Promise<string | undefined> {
  const rest: string[] = [];
  let probe = path;
  for (;;) {
    const found = await realpath(probe).catch(() => undefined);
    if (found !== undefined) return join(found, ...rest.reverse());
    // Something is there that leads nowhere: a link to a file not made yet.
    if ((await lstat(probe).catch(() => undefined)) !== undefined) return undefined;
    const up = dirname(probe);
    if (up === probe) return path;
    rest.push(basename(probe));
    probe = up;
  }
}

/** Whether a file, where it leads on disk through any link, is inside each of the folders. */
export async function onDiskInside(file: string, ...folders: string[]): Promise<boolean> {
  const real = await onDisk(resolve(file));
  if (real === undefined) return false;
  for (const folder of folders) {
    const root = await onDisk(resolve(folder));
    if (root === undefined) return false;
    const from = relative(root, real);
    if (from === "" || from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from)) {
      return false;
    }
  }
  return true;
}

/**
 * The file a path from `folder` names, when it is a path inside a repository (`isRepositoryPath`)
 * and where it leads on disk, through any link, is inside `folder` and inside `repository`, the
 * repository's root. Undefined for any other: nothing is written there.
 */
export async function insideFolder(
  folder: string,
  path: string,
  repository: string = folder,
): Promise<string | undefined> {
  if (!isRepositoryPath(path)) return undefined;
  const target = resolve(folder, ...path.split("/"));
  return (await onDiskInside(target, folder, repository)) ? target : undefined;
}
