import { api, useLoad } from "../api.ts";
import { groupFolderMoves } from "../kit/folderMoves.ts";
import { RowStrip } from "../kit/rowActions.tsx";
import { Code } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { ListScreen, removeItem } from "../ListScreen.tsx";

interface Alias {
  path: string;
  kind: string;
  resourceId: string;
  now: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

/**
 * The paths renamed resources had and that still answer. Shown only while
 * there are any: most workspaces have none, and then there is nothing to say.
 */
export function OldPaths({ root, canEnd }: { root: string; canEnd: boolean }) {
  const aliases = useLoad<{ items: Alias[] }>(`${root}/aliases`);
  if (!aliases.data || aliases.data.items.length === 0) return null;
  // The old paths a folder's move left are one chip, so a move reads as one (decision 0031).
  const { moves } = groupFolderMoves(aliases.data.items, (row) => ({
    from: row.path,
    to: row.now,
  }));
  const moveOf = new Map(
    moves.flatMap((move) =>
      move.rows.map((row) => [row.path, `${move.from} → ${move.to}`] as const),
    ),
  );
  return (
    <ListScreen<Alias>
      title="Old paths"
      description="A renamed resource still answers at the path it had, for 90 days, and tells whoever calls it where it is now. End one sooner once nothing calls it."
      path={`${root}/aliases`}
      rowKey={(row) => row.path}
      {...(moves.length > 0
        ? {
            chips: {
              label: "Folder moved",
              param: "moved",
              of: (row: Alias) => moveOf.get(row.path) ?? "Renamed alone",
            },
          }
        : {})}
      columns={[
        { header: "Old path", cell: (row) => <Code>{row.path}</Code> },
        { header: "Now at", cell: (row) => <Code>{row.now}</Code> },
        { header: "Kind", priority: 3, cell: (row) => row.kind.replaceAll("_", " ") },
        {
          header: "Last called",
          priority: 3,
          cell: (row) => (row.lastUsedAt ? <Time value={row.lastUsedAt} mode="ago" /> : "Never"),
        },
        { header: "Answers until", priority: 2, cell: (row) => <Time value={row.expiresAt} /> },
      ]}
      empty={{ title: "No old paths", text: "No renamed resource still answers at an old path." }}
      {...(canEnd
        ? {
            rowActions: (row: Alias, reload: () => void) => (
              <RowStrip
                label={row.path}
                menu={[
                  removeItem({
                    label: "End now",
                    confirm: `Stop ${row.path} answering for ${row.now}? Whatever still calls the old path will fail.`,
                    run: () => api.delete(`${root}/aliases/${row.path}`),
                    onDone: () => {
                      reload();
                      aliases.reload();
                    },
                  }),
                ]}
              />
            ),
          }
        : {})}
    />
  );
}
