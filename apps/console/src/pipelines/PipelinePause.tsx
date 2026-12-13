import { Switch } from "@volvel/ui";
import { permissionTo } from "../kit/Can.tsx";
import { Link } from "../router.tsx";

/**
 * Pause this pipeline (#677, decision 8 of #687): one switch and one line on what it holds. It was
 * the folder's pause in the folder drawer of the old graph; a pipeline is the only noun now. The
 * API keeps its word, `…/models/pauses/<folder>` (#687, settled default 7). The pipeline page's
 * Settings tab and its ⋯ menu (#676) take this piece.
 *
 * A pause of a pipeline holds its sub-pipelines (decision 0031 §7). A sub-pipeline whose parent
 * is paused shows its switch on, and says which parent holds it, with a link to it (#763). Its own
 * pause is apart: resuming the parent leaves it.
 */
export function PipelinePause({
  path,
  paused,
  mayPause,
  onChange,
  parent,
}: {
  path: string;
  /** Its own pause. */
  paused: boolean;
  mayPause: boolean;
  onChange: (paused: boolean) => void;
  /** The paused pipeline above it that holds it: its name and its page. */
  parent?: { name: string; href: string } | undefined;
}) {
  const hint = !mayPause
    ? `Pausing a pipeline takes ${permissionTo("trigger:write")} in this workspace. Ask whoever manages roles in this tenant.`
    : parent && !paused
      ? `Its parent is paused, so its schedules and inputs-changed starts wait. Resume ${parent.name} to start them again.`
      : parent
        ? `Its own pause. Its parent, ${parent.name}, is paused too: resuming one leaves the other.`
        : "Its schedules and inputs-changed starts wait. Run still runs.";
  return (
    <div data-pipeline-pause={path} className="flex max-w-measure flex-col gap-1">
      <Switch
        name="pipeline-paused"
        label="Pause this pipeline"
        hint={hint}
        checked={paused || parent !== undefined}
        // Held by its parent, it has no pause of its own to change until the parent resumes.
        disabled={!mayPause || (parent !== undefined && !paused)}
        onChange={onChange}
      />
      {parent ? (
        <span className="text-meta text-ink-muted" data-paused-with={path}>
          Paused with its parent, <Link to={parent.href}>{parent.name}</Link>.
        </span>
      ) : null}
    </div>
  );
}
