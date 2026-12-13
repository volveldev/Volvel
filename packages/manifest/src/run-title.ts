/**
 * What a pipeline run is titled by (#812). The one rule every place that names a run follows: the
 * run's page and breadcrumb, Operate › Runs, a pipeline's own runs, the run's alert, the
 * assistant's card and `volvel run`.
 *
 * - A run asked for a whole pipeline (a run, a backfill, a scheduled run, from the CLI or the
 *   assistant) is titled by the pipeline: the title its `folder.yaml` gave when the run started,
 *   with its path beside it. A pipeline with no title is titled by its path.
 * - A run of one model, or of models chosen, is titled by the first model asked for, as before.
 *
 * The run keeps the pipeline's path and title as they were when it started, so a later rename of
 * the folder or of its title does not change what an earlier run is called.
 */

/** What a run's title is read from: a pipeline run as the API answers it. */
export interface RunTitleOf {
  /** The first model asked for. */
  model: string;
  /** A run of a whole pipeline: its folder. */
  pipeline?: string | null | undefined;
  /** That pipeline's title from its `folder.yaml`, when the run started. */
  pipelineTitle?: string | null | undefined;
}

/**
 * A run's title in two parts: `title`, words when the pipeline has a title, and `path`, the
 * pipeline's or the model's path. With no `title`, the path is the whole title.
 */
export interface RunTitle {
  title: string | null;
  path: string;
  /** Whether it is a run of a whole pipeline. */
  pipeline: boolean;
}

/** A run's title, as every place shows it (#812). */
export function runTitle(run: RunTitleOf): RunTitle {
  if (run.pipeline) {
    const title = run.pipelineTitle?.trim();
    return {
      title: title && title !== run.pipeline ? title : null,
      path: run.pipeline,
      pipeline: true,
    };
  }
  return { title: null, path: run.model, pipeline: false };
}

/** A run's title on one line of text: "Sales (sales)", or the path alone. */
export function runTitleText(run: RunTitleOf): string {
  const named = runTitle(run);
  return named.title ? `${named.title} (${named.path})` : named.path;
}

/** A run's name in few words, for a breadcrumb or a tab: the pipeline's title, or the path. */
export function runShortTitle(run: RunTitleOf): string {
  const named = runTitle(run);
  return named.title ?? named.path;
}
