import { Button, Dialog, Notice } from "@volvel/ui";
import { Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { useLoad } from "../../api.ts";
import { Loading } from "../../kit/LoadState.tsx";
import { Link, navigate } from "../../router.tsx";

/** The flows a script can be put on, deployed or only drafted, by path. */
function useFlowChoices(root: string, on: boolean) {
  const flows = useLoad<{ items: { path: string; description: string }[] }>(
    on ? `${root}/flows` : null,
  );
  const drafts = useLoad<{ items: { path: string; kind: string; deleted: boolean }[] }>(
    on ? `${root}/drafts` : null,
  );
  const choices = useMemo(() => {
    const known = new Map((flows.data?.items ?? []).map((one) => [one.path, one.description]));
    for (const one of drafts.data?.items ?? []) {
      if (one.kind === "flow" && !one.deleted && !known.has(one.path)) {
        known.set(one.path, "A draft, not yet deployed.");
      }
    }
    return [...known]
      .map(([path, hint]) => ({ path, hint }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [flows.data, drafts.data]);
  return {
    choices,
    loading: on && (flows.data === undefined || drafts.data === undefined) && !flows.error,
    error: flows.error ?? drafts.error,
    retry: () => {
      flows.reload();
      drafts.reload();
    },
  };
}

/**
 * "Add to a flow…" for a script: choose a flow, and it opens on the canvas with the script's step
 * added after its last step (or the chosen one). The flow editor is a route of its own, so the
 * script cannot be dragged across; this is the way a script is put on a flow from where scripts
 * are listed, and the picker's own list is the other.
 */
export const AddToFlow = (props: Parameters<typeof AddTo>[0]) => (
  // Open for one script, it does not stay open for the next.
  <AddTo key={props.script} {...props} />
);

function AddTo({
  root,
  link,
  script,
  disabledReason,
}: {
  root: string;
  link: string;
  script: string;
  /** Why it cannot be used, when it cannot. */
  disabledReason?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const { choices, loading, error, retry } = useFlowChoices(root, open);
  return (
    <>
      <Button
        variant="secondary"
        disabled={disabledReason !== undefined}
        title={disabledReason}
        onClick={() => setOpen(true)}
      >
        <Workflow aria-hidden="true" size={14} /> Add to a flow…
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Add to a flow"
        description={`Choose the flow that gets a step running ${script}. It opens on the canvas with the step after its last step.`}
      >
        {error ? (
          <Notice tone="danger">
            The flows could not be listed.{" "}
            <button type="button" className="underline" onClick={retry}>
              Try again
            </button>
          </Notice>
        ) : loading ? (
          <Loading />
        ) : choices.length === 0 ? (
          <p className="m-0 text-ink-muted">
            This workspace has no flows yet. <Link to={`${link}/flows/new`}>Make one</Link>, then
            add the script from its Add step.
          </p>
        ) : (
          <ul className="m-0 flex max-h-[50vh] list-none flex-col gap-1 overflow-y-auto p-0">
            {choices.map((one) => (
              <li key={one.path}>
                <button
                  type="button"
                  className="flex min-h-11 w-full flex-col justify-center rounded-control border border-line-control bg-raised px-3 py-1.5 text-left text-ink hover:bg-selected"
                  onClick={() => {
                    setOpen(false);
                    navigate(`${link}/flows/edit/${one.path}?add=${encodeURIComponent(script)}`);
                  }}
                >
                  <span className="font-mono text-code">{one.path}</span>
                  {one.hint ? (
                    <span className="truncate text-meta text-ink-muted">{one.hint}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </>
  );
}
