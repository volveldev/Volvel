import { Button, SideSheet } from "@volvel/ui";
import { api, useLoad } from "../api.ts";
import { notify } from "../ask.tsx";
import { ago } from "./format.ts";
import { ErrorState, Loading } from "./LoadState.tsx";
import { Mono, Tag } from "./status.tsx";

/**
 * The earlier versions of one draft, newest first, each of which can be made the draft again.
 * Every kind's: the release screen's "Earlier", and the table screen's "Earlier versions".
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
      title={`Earlier versions of ${path ?? ""}`}
      description="Each save keeps what it replaced. Bringing one back makes it the draft again."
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
                  {one.reason === "set_aside" ? <Tag tone="neutral">Set aside</Tag> : null}
                </span>
                <span className="text-meta text-ink-subtle">saved {ago(one.savedAt)}</span>
              </span>
              <Button
                size="small"
                onClick={async () => {
                  try {
                    await api.post(`${root}/draft-history/${one.id}/restore`, {});
                    notify.success(`The draft saved ${ago(one.savedAt)} is back.`);
                    onRestored();
                    onClose();
                  } catch (caught) {
                    notify.error(caught);
                  }
                }}
              >
                Bring back
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SideSheet>
  );
}
