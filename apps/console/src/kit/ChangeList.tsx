import { FolderInput } from "lucide-react";
import { groupFolderMoves } from "./folderMoves.ts";
import { Mono, Tag } from "./status.tsx";

/** One change a deploy or a promotion makes, as its summary lists it. */
export interface ListedChange {
  change: string;
  kind: string;
  path: string;
  from?: string | undefined;
}

const tone = (change: string) =>
  change === "deleted" ? "danger" : change === "created" ? "live" : "draft";

function Line({ one }: { one: ListedChange }) {
  return (
    <li className="flex flex-wrap items-center gap-2 text-meta">
      <Tag tone={tone(one.change)}>{one.change}</Tag>
      {one.from ? (
        <>
          <Mono>{one.from}</Mono>
          <span className="text-ink-subtle">to</span>
        </>
      ) : null}
      <Mono>{one.path}</Mono>
      <span className="text-ink-subtle">{one.kind.replaceAll("_", " ")}</span>
    </li>
  );
}

/**
 * The changes of a deploy or a promotion, one a line. A folder's move is one line, the folder,
 * with its resources under it, each as a rename (decision 0031 §8). Used by the deploy's versions
 * and by promotion, so both say a move alike.
 */
export function ChangeList({ changes }: { changes: readonly ListedChange[] }) {
  if (changes.length === 0) return null;
  const { moves, rest } = groupFolderMoves(changes, (one) =>
    one.from ? { from: one.from, to: one.path } : undefined,
  );
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="change-list">
      {moves.map((move) => (
        <li key={`${move.from}>${move.to}`} className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2 text-meta">
            <FolderInput aria-hidden="true" size={14} />
            <Tag tone="draft">moved folder</Tag>
            <Mono>{move.from}</Mono>
            <span className="text-ink-subtle">to</span>
            <Mono>{move.to}</Mono>
            <span className="text-ink-subtle">
              {move.rows.length} {move.rows.length === 1 ? "resource" : "resources"}
            </span>
          </span>
          <ul className="m-0 flex list-none flex-col gap-1 border-line border-s border-solid border-y-0 border-e-0 py-0 ps-3">
            {move.rows.map((one) => (
              <Line key={`${one.kind}-${one.path}`} one={one} />
            ))}
          </ul>
        </li>
      ))}
      {rest.map((one) => (
        <Line key={`${one.kind}-${one.path}`} one={one} />
      ))}
    </ul>
  );
}
