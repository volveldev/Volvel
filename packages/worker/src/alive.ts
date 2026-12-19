import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";

/** Open for writing, made if it is not there, emptied, and never through a link. */
const WRITE_HERE =
  constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);

/**
 * Writes the time now into a health check's file. A link where the file should be is not
 * followed, so the time goes into that file or nowhere. With `mode`, the file is set to it.
 */
export async function touchAlive(file: string, mode?: number): Promise<void> {
  const handle = await open(file, WRITE_HERE, mode ?? 0o666);
  try {
    if (mode !== undefined) await handle.chmod(mode);
    await handle.writeFile(`${new Date().toISOString()}\n`);
  } finally {
    await handle.close();
  }
}

/**
 * Makes a folder that only this user may read, and checks that what is there is that folder:
 * a folder, not a link, and this user's. `fresh` asks for a new folder: one that is already
 * there is refused.
 */
export async function ownFolder(folder: string, fresh: boolean): Promise<void> {
  await mkdir(folder, { recursive: !fresh, mode: 0o700 });
  const found = await lstat(folder);
  const user = process.getuid?.();
  if (
    found.isSymbolicLink() ||
    !found.isDirectory() ||
    (user !== undefined && found.uid !== user)
  ) {
    throw new Error(
      `${folder} is not a folder that belongs to this worker, so the worker keeps no bundle there.`,
    );
  }
}
