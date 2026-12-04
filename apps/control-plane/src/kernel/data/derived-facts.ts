import type { ModelBody, ModelTest, ModelWriteMode } from "@volvel/manifest";
import type { Kernel } from "../kernel.js";

/**
 * What a derived table's page says about the model that builds it (#408): how it writes, the
 * tests its runs hold the rows to, and the runs that wrote it. Read beside the table's detail,
 * so the page needs one request for its header and its tabs.
 */

/** One of a run's tests, as the runner records it (decision 0014, section 1). */
export interface DerivedTestResult {
  /** The test as the model declared it when the run started. */
  test: ModelTest;
  passed: boolean;
  /** How many rows failed it. */
  failing: number;
  /** A few of the rows that failed it, as they were written. */
  sample: Record<string, unknown>[];
}

/** One run of the model, as the table's history lists it (decision 0014, section 1). */
export interface DerivedRun {
  id: string;
  pipelineRunId: string;
  /** `waiting`, `queued`, `running`, `succeeded`, `failed`, `tests_failed`, `blocked`, `skipped`, `cancelled`. */
  status: string;
  /** `manual`, `schedule`, `inputs` or `retry`. */
  trigger: string;
  /** `console`, `cli`, `api` or `assistant`, when known. */
  from: string | null;
  writeMode: ModelWriteMode;
  /** What it wrote, by kind. Null for a run that wrote nothing. */
  rows: { inserted: number; updated: number; deleted: number } | null;
  tests: DerivedTestResult[];
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface DerivedTableFacts {
  writeMode: ModelWriteMode;
  mergeKey: string[];
  tests: ModelTest[];
  /** The newest runs of the model, newest first: at most `RUNS_SHOWN`. */
  runs: DerivedRun[];
}

/** How many runs a table's page lists. The run log has every one. */
export const RUNS_SHOWN = 20;

/**
 * The runs of a model, newest first. The runner's records (`model_run`, decision 0014) arrive
 * with #400 and #401: until then no model has run, and a derived table's history is empty. This
 * is the one place its page reads them from.
 */
export async function modelRunsOf(
  _kernel: Kernel,
  _workspaceId: string,
  _model: string,
  _limit = RUNS_SHOWN,
): Promise<DerivedRun[]> {
  return [];
}

/** The facts of the model at `model`, from its deployed body. */
export async function derivedTableFacts(
  kernel: Kernel,
  workspaceId: string,
  model: string,
  body: unknown,
): Promise<DerivedTableFacts> {
  const defined = (body ?? {}) as Partial<ModelBody>;
  const writeMode = defined.writeMode ?? "replace";
  return {
    writeMode,
    mergeKey: writeMode === "merge" ? (defined.mergeKey ?? []) : [],
    tests: defined.tests ?? [],
    runs: await modelRunsOf(kernel, workspaceId, model),
  };
}
