import { Button, Notice, Panel } from "@volvel/ui";
import { History } from "lucide-react";
import { useState } from "react";
import { ApiError, useLoad } from "../api.ts";
import { BusyNotice } from "../kit/BusyNotice.tsx";
import { DeployMenu } from "../kit/DeployMenu.tsx";
import { DraftHistory } from "../kit/DraftHistory.tsx";
import { type DraftRead, readDraft } from "../kit/draftApi.ts";
import { RefusalList } from "../kit/RefusalList.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { RetiredData } from "../kit/RetiredData.tsx";
import { Code, DraftMark } from "../kit/status.tsx";

/**
 * A table is changed as a script or a flow is (#272): every change to its definition is saved as
 * a draft, which changes nothing until it is deployed. This is what the table screen needs of it:
 * the draft there is, what it changes, and the notice that says so with Deploy and Discard.
 */

/** A draft of a table as the list of drafts gives it. */
export interface TableDraftRow {
  path: string;
  kind: string;
  deleted: boolean;
  revision: number;
  change: "create" | "update" | "delete" | "take_over" | "rename";
  /** The path the table has now, when the draft renames it. */
  renamedFrom?: string;
  about?: string[];
}

/**
 * The draft of the table that is `name` now: the one at its path, or the one that renames it.
 * `undefined` while it is read; `null` when there is none, or the caller may not read drafts.
 */
export function useTableDraft<B>(root: string, name: string) {
  const list = useLoad<{ items: TableDraftRow[] }>(`${root}/drafts`);
  const row = list.data?.items.find(
    (one) =>
      one.kind === "table" &&
      (one.renamedFrom === name || (one.path === name && one.renamedFrom === undefined)),
  );
  const full = useLoad<DraftRead<B>>(row && !row.deleted ? `${root}/drafts/${row.path}` : null);
  // Someone who may not read drafts sees the table as it is deployed.
  const unreadable =
    list.error instanceof ApiError && (list.error.status === 403 || list.error.status === 404);
  const settled = list.data !== undefined || unreadable;
  // The body is read after the list, so for a moment after a save it is the one before: it is
  // shown until the new one comes, so the editor is not taken down and put up again (and its
  // undo history kept).
  const body = row && !row.deleted && full.data?.path === row.path ? full.data.body : undefined;
  return {
    /** `undefined` until it is known, `null` for none. */
    row: !settled ? undefined : (row ?? null),
    /** The draft's definition, once read. A removal has none. */
    body,
    /** Whether the draft there is, if any, has been read. */
    ready: settled && (!row || row.deleted || body !== undefined),
    error: unreadable ? undefined : (list.error ?? full.error),
    reload: async () => {
      await list.reload();
      await full.reload();
    },
  };
}

/**
 * The definition to change and the draft to base the save on: the draft's, when there is one,
 * else what is deployed. Read at the moment of the change, so a save made after someone else's is
 * a clash and never takes their change back.
 */
export async function draftBase<B>(
  root: string,
  path: string,
  deployed: () => Promise<B>,
): Promise<{ body: B; base: { revision: number } | { first: true } }> {
  const now = await readDraft<B>(root, path);
  if (now && !now.deleted) return { body: now.body, base: { revision: now.revision } };
  if (now?.deleted) {
    throw new Error(
      "This table is removed in your drafts. Keep it first, then change its definition.",
    );
  }
  return { body: await deployed(), base: { first: true } };
}

/**
 * Says that a draft of this table is waiting, what it changes against the live table, and what
 * deploying it would do or why it cannot yet; with Deploy, Discard and the draft's earlier
 * versions. The same Deploy and Discard as a script's or a flow's (POLISH-013).
 */
export function TableDraftNotice({
  root,
  link,
  name,
  draft,
  onChanged,
  onDiscarded,
  onReview,
}: {
  root: string;
  link: string;
  /** The table's name now. */
  name: string;
  draft: TableDraftRow;
  /** After a deploy, or a version brought back: the screen reads the table again. */
  onChanged: () => void;
  /** After the draft is thrown away. A table that was only a draft is then gone. */
  onDiscarded: () => void;
  /**
   * Over the rows, where the room is the grid's: the notice is one line, and this opens the
   * definition, where the draft is shown whole with what deploying it does before it is deployed.
   */
  onReview?: (() => void) | undefined;
}) {
  const [history, setHistory] = useState(false);
  const change = draft.change === "create" ? "new" : draft.deleted ? "removed" : "changed";
  const pill = (
    <DraftMark draft={change}>{change === "changed" ? "Draft waiting" : undefined}</DraftMark>
  );
  const preview = useLoad<{
    possible: boolean;
    refusal: { code?: string; detail: string; errors: { path: string; message: string }[] } | null;
    summary: { cautions?: { path: string; message: string }[] } | null;
  }>(onReview ? null : `${root}/changes/preview?paths=${encodeURIComponent(draft.path)}`);
  if (onReview) {
    return (
      <Panel
        aria-label="Draft of this table"
        className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2"
      >
        {pill}
        <span className="min-w-0 flex-[1_1_14rem] text-meta text-ink-muted">
          The rows are as deployed. The draft changes the definition.
        </span>
        <Button size="small" onClick={onReview}>
          Review the draft
        </Button>
      </Panel>
    );
  }
  const lead =
    draft.change === "create"
      ? "This table is a draft, never deployed. It has no rows, and nothing can read or write it, until it is deployed."
      : draft.deleted
        ? "This table is retired in your drafts. Its rows are kept, and nothing changes until that draft is deployed."
        : "A draft of this table is waiting. The definition shown is the draft's. The rows, and everything that reads this table, use what is deployed until the draft is deployed.";
  return (
    <Panel aria-label="Draft of this table" className="flex shrink-0 flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {pill}
        {draft.renamedFrom ? (
          <span className="text-meta text-ink-muted">
            renames it to <Code>{draft.path}</Code>
          </span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="small" variant="quiet" onClick={() => setHistory(true)}>
            <History aria-hidden="true" size={14} /> History
          </Button>
          <RemoveDraftButton
            root={root}
            kind="table"
            path={draft.path}
            noun="table"
            size="small"
            state={draft.deleted ? "removed" : "draft"}
            onDone={onDiscarded}
          />
          <DeployMenu
            root={root}
            link={link}
            path={draft.path}
            draft={undefined}
            onDeployed={onChanged}
          />
        </span>
      </div>
      <p className="m-0 max-w-measure text-ink-muted">{lead}</p>
      {draft.about && draft.about.length > 0 && draft.change !== "create" ? (
        <ul className="m-0 pl-5" aria-label={`What the draft changes in ${name}`}>
          {draft.about.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {preview.error ? null : preview.data?.refusal?.code === "busy" ? (
        <BusyNotice detail={preview.data.refusal.detail} onRetry={() => void preview.reload()} />
      ) : preview.data?.refusal ? (
        <Notice tone="danger">
          <p className="m-0">
            <strong>It cannot be deployed yet.</strong> {preview.data.refusal.detail}
          </p>
          <RefusalList errors={preview.data.refusal.errors} link={link} />
        </Notice>
      ) : preview.data ? (
        <RetiredData cautions={preview.data.summary?.cautions} />
      ) : (
        <p className="m-0 text-meta text-ink-muted">Checking what deploying it would do…</p>
      )}
      <DraftHistory
        root={root}
        path={history ? draft.path : undefined}
        onClose={() => setHistory(false)}
        onRestored={onChanged}
      />
    </Panel>
  );
}
