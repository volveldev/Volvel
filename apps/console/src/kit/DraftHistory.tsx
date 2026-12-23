import { Button, SideSheet } from "@volvel/ui";
import { api, useLoad } from "../api.ts";
import { notify } from "../ask.tsx";
import { ago } from "./format.ts";
import { ErrorState, Loading } from "./LoadState.tsx";
import { Mono, Tag } from "./status.tsx";

/**
 * The earlier versions of one draft, newest first, each of which can be made the draft again.
 * Every kind's: the release screen's and the table screen's "History".
 */
export function DraftHistory({
  root,
  path,
  onClose,
  onRestored,
}: {
  root: string;
  path: string | undefined;
  onClose: () => void;
  onRestored: () => void;
}) {
  const history = useLoad<{
    items: {
      id: string;
      /** The path it had then: restoring it gives the resource that path again. */
      path: string;
      revision: number;
      reason: string;
      savedAt: string;
      keptAt: string;
      deleted: boolean;
    }[];
  }>(path ? `${root}/draft-history/${path}` : null);
  return (
    <SideSheet
      open={path !== undefined}
      onClose={onClose}
      title={`History of ${path ?? ""}`}
      description="Each save keeps what it replaced. Restoring one makes it the draft again."
    >
      {history.error ? (
        <ErrorState error={history.error} onRetry={history.reload} />
      ) : !history.data ? (
        <Loading />
      ) : history.data.items.length === 0 ? (
        <p className="m-0 text-ink-muted">No earlier versions yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {history.data.items.map((one) => (
            <li
              key={one.id}
              className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
            >
              <span className="flex flex-col">
                <span>
                  Revision <Mono>{one.revision}</Mono>{" "}
                  {one.reason === "set_aside" ? <Tag tone="neutral">Deleted</Tag> : null}
                </span>
                <span className="text-meta text-ink-subtle">saved {ago(one.savedAt)}</span>
                {one.path !== path ? (
                  <span className="text-meta text-ink-subtle [overflow-wrap:anywhere]">
                    Its path was <Mono>{one.path}</Mono>
                  </span>
                ) : null}
              </span>
              <Button
                size="small"
                onClick={async () => {
                  try {
                    await api.post(`${root}/draft-history/${one.id}/restore`, {});
                    notify.success(`The draft saved ${ago(one.savedAt)} is restored.`);
                    onRestored();
                    onClose();
                  } catch (caught) {
                    notify.error(caught);
                  }
                }}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SideSheet>
  );
}
