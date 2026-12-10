import { Switch } from "@volvel/ui";
import { permissionTo } from "../kit/Can.tsx";

/**
 * Pause this pipeline (#677, decision 8 of #687): one switch and one line on what it holds. It was
 * the folder's pause in the folder drawer of the old graph; a pipeline is the only noun now. The
 * API keeps its word, `…/models/pauses/<folder>` (#687, settled default 7). The pipeline page's
 * Settings tab and its ⋯ menu (#676) take this piece.
 */
export function PipelinePause({
  path,
  paused,
  mayPause,
  onChange,
}: {
  path: string;
  paused: boolean;
  mayPause: boolean;
  onChange: (paused: boolean) => void;
}) {
  return (
    <div data-pipeline-pause={path} className="max-w-measure">
      <Switch
        name="pipeline-paused"
        label="Pause this pipeline"
        hint={
          mayPause
            ? "Its schedules and inputs-changed starts wait. Run still runs."
            : `Pausing a pipeline takes ${permissionTo("trigger:write")} in this workspace. Ask whoever manages roles in this tenant.`
        }
        checked={paused}
        disabled={!mayPause}
        onChange={onChange}
      />
    </div>
  );
}
