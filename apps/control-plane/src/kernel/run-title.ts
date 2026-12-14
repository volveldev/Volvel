/**
 * A pipeline run's title, read from its record (#812). The rule is `runTitle` in
 * `@volvel/manifest`, which the console and the CLI follow too: this reads what it needs from a
 * `pipeline_run` row.
 */
import { runTitleText } from "@volvel/manifest";

/** What a pipeline run's title is read from: its row, as stored. */
export interface PipelineRunTitled {
  model_path: string;
  pipeline: string | null;
  trigger_detail: Record<string, unknown> | null;
}

/**
 * The title a run of a whole pipeline keeps: its folder's title when it started, kept in its
 * `trigger_detail` (no column of its own). Null for a run of models, for a pipeline with no title,
 * and for a run started before 0.13.
 */
export function pipelineTitleOf(row: Omit<PipelineRunTitled, "model_path">): string | null {
  const title = row.trigger_detail?.pipelineTitle;
  return row.pipeline && typeof title === "string" && title.trim() ? title : null;
}

/** A pipeline run's title on one line: "Sales (sales)", the pipeline's path, or the model's. */
export const pipelineRunTitleText = (row: PipelineRunTitled): string =>
  runTitleText({
    model: row.model_path,
    pipeline: row.pipeline,
    pipelineTitle: pipelineTitleOf(row),
  });
