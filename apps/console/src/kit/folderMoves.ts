/**
 * A folder's move as the console shows it (decision 0031 §8): many renames that share one folder,
 * drawn as one moved folder with its resources under it, each as a rename. Used by the deploy
 * review, the deploy and promotion summaries and Old paths, so they say a move alike (POLISH-013).
 */

/**
 * The folder move a rename belongs to: the folders its old and new paths are in, once the parts
 * they end with alike are taken off. `inventory/sub/quote` to `stock/sub/quote` is the move of
 * `inventory` to `stock`. Nothing for a rename inside one folder. The control plane's
 * `folderMoveOf` (`kernel/folder-move.ts`) says the same.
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

export interface FolderMoveGroup<T> {
  from: string;
  to: string;
  rows: T[];
}

/**
 * Splits rows into folder moves and the rest. A move is two renames or more from one folder to
 * one new folder: a single rename stays a rename. `renamed` gives a row's old and new path, or
 * nothing for a row that is no rename. The groups keep the order their first row came in.
 */
export function groupFolderMoves<T>(
  rows: readonly T[],
  renamed: (row: T) => { from: string; to: string } | undefined,
): { moves: FolderMoveGroup<T>[]; rest: T[] } {
  const groups = new Map<string, FolderMoveGroup<T>>();
  const of = new Map<T, string>();
  for (const row of rows) {
    const rename = renamed(row);
    const move = rename ? folderMoveOf(rename.from, rename.to) : undefined;
    if (!move) continue;
    const id = `${move.from}\u0000${move.to}`;
    let group = groups.get(id);
    if (!group) {
      group = { ...move, rows: [] };
      groups.set(id, group);
    }
    group.rows.push(row);
    of.set(row, id);
  }
  const moves = [...groups.values()].filter((group) => group.rows.length > 1);
  const kept = new Set(moves.flatMap((group) => group.rows));
  return { moves, rest: rows.filter((row) => !kept.has(row)) };
}

/**
 * What a folder's move does to a resource that the repository's code defines, and what to write in
 * the code (decision 0031 §9). One rule for the move's review (`MoveFolder.tsx`) and the deploy
 * review (`Release.tsx`), #830. A resource in the folder moves. One outside the folder keeps its
 * path: the move changes only the paths in it that name what moves.
 *
 * `what` names the resource or resources: "script" for one, or a count for many.
 */
export function repositoryMoveWords(what: string | number, moves: boolean): string {
  const one = typeof what === "string";
  if (moves) {
    return one
      ? `The repository's code defines this ${what}. It moves with its folder, and stays the repository's. Write its new path and its key in the code. Until then, a deploy from the repository is refused.`
      : `The repository's code defines ${what} ${what === 1 ? "resource" : "resources"} in this folder. ${what === 1 ? "It moves" : "They move"} with the folder, and ${what === 1 ? "stays" : "stay"} the repository's. Write ${what === 1 ? "its new path and its key" : "their new paths and their keys"} in the code. Until then, a deploy from the repository is refused.`;
  }
  return one
    ? `The repository's code defines this ${what}. It keeps its path, and stays the repository's. The move changes only the paths in it that name what moves. Write the new paths in the code too.`
    : `The repository's code defines ${what} ${what === 1 ? "resource" : "resources"} outside this folder that ${what === 1 ? "names" : "name"} what moves. ${what === 1 ? "It keeps its path" : "They keep their paths"}, and ${what === 1 ? "stays" : "stay"} the repository's. The move changes only those paths in ${what === 1 ? "it" : "them"}. Write the new paths in the code too.`;
}
