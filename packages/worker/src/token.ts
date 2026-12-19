import { accessSync, constants, readFileSync } from "node:fs";

/**
 * The credential in a file, such as a Compose or Docker secret: the first line, without
 * its ends. A file is not in the process's environment or command line, so it does not
 * show in `docker inspect` or in `/proc/<pid>/environ`.
 */
export function readTokenFile(path: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `The worker credential file ${path} cannot be read: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}.`,
    );
  }
  const token = text.split("\n")[0]?.trim() ?? "";
  if (token === "") throw new Error(`The worker credential file ${path} is empty.`);
  return token;
}

/**
 * What to do once the worker is the user its scripts run as, and its credential came from a
 * file: nothing when that user cannot read the file, and otherwise a message. The worker reads
 * its credential before it gives up root, and its scripts read no file it keeps for itself.
 * `refuse` is true when the worker was started as root: the file can then be kept from the user
 * it becomes, and the worker does not start until it is. Started as an ordinary user, the file is
 * that user's, and the message is a warning.
 */
export function tokenFileAfterStart(
  path: string,
  startedAsRoot: boolean,
): { refuse: boolean; message: string } | undefined {
  try {
    accessSync(path, constants.R_OK);
  } catch {
    return undefined;
  }
  return startedAsRoot
    ? {
        refuse: true,
        message: `The worker credential file ${path} can be read by the user the worker runs scripts as. Make it readable by its owner alone (chmod 600), owned by a user other than uid ${process.getuid?.() ?? "of the worker"}, or give the credential with --token-stdin.`,
      }
    : {
        refuse: false,
        message: `The scripts this worker runs can read the worker credential file ${path}, because they run as the same user. Give the credential with --token-stdin instead.`,
      };
}

/**
 * Why a worker that was started as root and has become its user must not go on, or undefined when
 * it may: it must hold no root user id, no capability, and its own files in /proc must belong to
 * root, as they do for a process that changed its user. `status` is /proc/self/status, and
 * `environOwner` the user id that owns /proc/self/environ.
 */
export function userProblem(status: string, environOwner: number): string | undefined {
  const field = (name: string) =>
    new RegExp(`^${name}:\\s*(.*)$`, "m").exec(status)?.[1]?.trim().split(/\s+/);
  const uids = field("Uid");
  const gids = field("Gid");
  const capabilities = field("CapEff")?.[0];
  if (!uids || uids.length === 0 || uids.some((id) => id === "0")) {
    return "it still holds the root user";
  }
  if (!gids || gids.length === 0 || gids.some((id) => id === "0")) {
    return "it still holds the root group";
  }
  if (capabilities === undefined || !/^0+$/.test(capabilities)) {
    return "it still holds capabilities";
  }
  if (environOwner !== 0) return "its files in /proc belong to its own user";
  return undefined;
}
