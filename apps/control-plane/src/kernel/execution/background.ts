import { sweepDueAppFiles } from "../apps/assets.js";
import { removeExpiredAppSessions } from "../apps/sessions.js";
import { endLeftModelRuns, failUntakenModelRuns, tellOfWaits } from "../code-models.js";
import { checkDueSources, HEALTH_EVERY_MS } from "../data/health.js";
import { sweepLanding } from "../data/landing.js";
import { foldAllChanges } from "../data/marks.js";
import { checkDueWorkerSources } from "../data/source-reach.js";
import { readDueSchemas } from "../data/source-versions.js";
import { eraseReadRows } from "../data/source-worker-rows.js";
import { sampleWaiting } from "../figures.js";
import { removeOldLinks } from "../flows/approval-links.js";
import { advanceDueFlows } from "../flows/engine.js";
import type { Kernel } from "../kernel.js";
import { removeDueObjects } from "../object-removal.js";
import {
  askUnansweredModelRuns,
  checkFreshness,
  runModelJobs,
  startChangedModels,
} from "../pipelines.js";
import { pruneRateLimits } from "../ratelimit.js";
import { rekeyIfRotating } from "../rekey.js";
import { removeExpiredAliases } from "../resolve.js";
import { pruneOnce } from "../retention.js";
import { removeExpiredSso } from "../sso/flow.js";
import { endLostClones } from "../tenancy/clone-end.js";
import { removeExpiredImports } from "../tenancy/staging.js";
import { removeOldPreviews } from "./bundles.js";
import { removeExpiredAuthorizations } from "./oauth.js";
import { tellOwedFailures } from "./owed-alerts.js";
import { endRunsWithoutJob, passOnAnswers, reapDeadRuns, requeueLostRuns } from "./runs.js";
import type { WorkerSupervisor } from "./supervisor.js";
import { sweepTasks } from "./tasks.js";
import { fireDueSchedules } from "./triggers.js";

/**
 * The control plane's recurring work: fire schedules that are due, put back in
 * line the runs whose worker went silent, close runs whose retries ran out,
 * and keep managed workers running where there is work.
 * Every replica runs this. Each step is safe to run concurrently.
 */
/** How often the retention job runs. */
const RETENTION_EVERY_MS = 10 * 60_000;

export function startBackground(kernel: Kernel, supervisor?: WorkerSupervisor, intervalMs = 2000) {
  let swept = 0;
  let checked = 0;
  /** Data sources are reached at most once a minute here; each is due every ten. */
  const health = async () => {
    if (Date.now() - checked < 60_000) return;
    checked = Date.now();
    await checkDueSources(kernel);
    // Beside the health check: the tables extracts copy, read again every few hours (decision 0026 §3).
    await readDueSchemas(kernel);
    // A source only workers reach: a task, queued while a worker of its pool is online.
    await checkDueWorkerSources(kernel, HEALTH_EVERY_MS);
  };
  /** Sign-ins and links that have run out are useless already. Clearing them can wait a minute. */
  const sweep = async () => {
    if (Date.now() - swept < 60_000) return;
    swept = Date.now();
    await removeExpiredAppSessions(kernel.db);
    await removeExpiredSso(kernel.db);
    await removeExpiredAuthorizations(kernel.db);
    await removeOldLinks(kernel.db);
    await removeExpiredAliases(kernel);
    await removeOldPreviews(kernel);
    await sweepDueAppFiles(kernel);
    await removeExpiredImports(kernel);
    await pruneRateLimits(kernel);
  };
  let pruned = 0;
  /** What is past each tenant's retention goes, every ten minutes, on one replica at a time. */
  const retention = async () => {
    if (Date.now() - pruned < RETENTION_EVERY_MS) return;
    pruned = Date.now();
    const result = await pruneOnce(kernel);
    if (result !== "busy") kernel.log.info({ pruned: result }, "retention pass");
  };
  let rekeyed = Date.now();
  /** During a rotation, what a replica still sealing with the old key wrote since is moved. */
  const masterKey = async () => {
    if (Date.now() - rekeyed < RETENTION_EVERY_MS) return;
    rekeyed = Date.now();
    await rekeyIfRotating(kernel);
  };
  let fresh = 0;
  /** Each minute: the tables past their freshness are told of (#401). */
  const freshness = async () => {
    if (Date.now() - fresh < 60_000) return;
    fresh = Date.now();
    await checkFreshness(kernel);
  };
  let landed = 0;
  /** Each minute: what landing sessions that are over staged is dropped (decision 0016 §7). */
  const landing = async () => {
    if (Date.now() - landed < 60_000) return;
    landed = Date.now();
    await sweepLanding(kernel);
  };
  let untaken = 0;
  /** Every 15 seconds: code models no worker took in time fail, saying so (decision 0017 §4). */
  const waitingForWorkers = async () => {
    if (Date.now() - untaken < 15_000) return;
    untaken = Date.now();
    await failUntakenModelRuns(kernel);
    await tellOfWaits(kernel);
  };
  let ended = 0;
  /** Each minute: model runs that the end of their work on a worker did not end (#1239). */
  const leftModelRuns = async () => {
    if (Date.now() - ended < 60_000) return;
    ended = Date.now();
    await endLeftModelRuns(kernel);
  };
  let passed = 0;
  /** Every 15 seconds: what trigger sources gave that could not be passed on at once (#1040). */
  const answers = async () => {
    if (Date.now() - passed < 15_000) return;
    passed = Date.now();
    await passOnAnswers(kernel);
  };
  let erased = 0;
  /** Every 5 seconds: the rows a read of a source got through a worker, 30 s after it (decision 0024 §5). */
  const sourceRows = async () => {
    if (Date.now() - erased < 5_000) return;
    erased = Date.now();
    await eraseReadRows(kernel);
  };
  let removed = 0;
  /** Every 15 seconds: files that could not be removed with their rows. */
  const files = async () => {
    if (Date.now() - removed < 15_000) return;
    removed = Date.now();
    await removeDueObjects(kernel);
  };
  let counted = 0;
  /** Each minute: what is waiting is looked at, and what this replica counted is written (#30). */
  const figures = async () => {
    if (Date.now() - counted < 60_000) return;
    counted = Date.now();
    await sampleWaiting(kernel.db, kernel.figures);
    await kernel.figures.flush();
  };
  let told = 0;
  /** Each minute: failures whose replica stopped before it told anyone (#1162). */
  const owedAlerts = async () => {
    if (Date.now() - told < 60_000) return;
    told = Date.now();
    await tellOwedFailures(kernel);
  };
  const steps: [string, () => Promise<unknown>][] = [
    ["schedules", () => fireDueSchedules(kernel)],
    ["lost runs", () => requeueLostRuns(kernel)],
    ["dead runs", () => reapDeadRuns(kernel)],
    ["owed alerts", owedAlerts],
    ["runs without a job", () => endRunsWithoutJob(kernel)],
    ["source answers", answers],
    ["tasks", () => sweepTasks(kernel)],
    ["flows", () => advanceDueFlows(kernel)],
    // Clones whose process is gone (#1220).
    ["lost clones", () => endLostClones(kernel)],
    // Each table's change log into its mark (#423): on one replica per database at a time.
    ["change marks", () => foldAllChanges(kernel)],
    // Model runs from the `models` queue, started without waiting for them (decision 0014 §3).
    ["models", () => runModelJobs(kernel)],
    // Runs whose database has not said yet if it kept their rows (decision 0014 §3).
    ["unanswered model runs", () => askUnansweredModelRuns(kernel)],
    // Models whose inputs changed and have been quiet for their wait (decision 0014 §5).
    ["inputs changed", () => startChangedModels(kernel)],
    // Landing sessions whose attempt is over, and the rows they staged (decision 0016 §7).
    ["landing", landing],
    // Code models no worker took (decision 0017 §4).
    ["waiting for workers", waitingForWorkers],
    // Model runs whose work is over, and that nothing ended with it.
    ["left model runs", leftModelRuns],
    ["freshness", freshness],
    ["source rows", sourceRows],
    ["files to remove", files],
    ["expired sign-ins", sweep],
    ["health", health],
    ["retention", retention],
    ["master key", masterKey],
    ["figures", figures],
    ...(supervisor
      ? ([["managed workers", () => supervisor.tick()]] as [string, () => Promise<unknown>][])
      : []),
  ];
  const loop = startStepLoops(steps, kernel.log, { intervalMs });
  return {
    async stop() {
      await loop.stop();
      await supervisor?.stop();
    },
  };
}

/** A step that runs longer than this is said to be late; it is still waited for, never run twice. */
export const STEP_LIMIT_MS = 60_000;

/** The steps that ran past their limit in this process, with when last and how many times. */
export const lateSteps = new Map<string, { at: Date; count: number; limitMs: number }>();

interface StepLog {
  error(object: object, message: string): void;
  warn(object: object, message: string): void;
}

/**
 * Each step has a loop of its own and its own "still going" flag, so a step that waits (a data
 * source that never answers, a store that is slow) delays only itself. A step past its limit is
 * logged once per run, with the time it has taken so far. `stop()` ends the timers and waits
 * for the steps in progress, for at most the limit, so the database is not closed under them.
 */
export function startStepLoops(
  steps: [string, () => Promise<unknown>][],
  log: StepLog,
  options: { intervalMs: number; limitMs?: number },
) {
  const limitMs = options.limitMs ?? STEP_LIMIT_MS;
  const going = new Map<string, Promise<unknown>>();
  /** Steps that ran past their limit since the loops began. */
  const late: Record<string, number> = {};
  const timers = steps.map(([name, step]) => {
    const tick = () => {
      if (going.has(name)) return;
      const started = Date.now();
      const warning = setTimeout(() => {
        late[name] = (late[name] ?? 0) + 1;
        lateSteps.set(name, { at: new Date(), count: late[name] as number, limitMs });
        log.warn(
          { step: name, limitMs, late: late[name] },
          "a background step is taking longer than its limit; the others go on",
        );
      }, limitMs);
      warning.unref();
      const run = step()
        .catch((error) =>
          log.error(
            { err: error, step: name, ms: Date.now() - started },
            "a background step failed",
          ),
        )
        .finally(() => {
          clearTimeout(warning);
          going.delete(name);
        });
      going.set(name, run);
    };
    return setInterval(tick, options.intervalMs);
  });
  return {
    late,
    async stop() {
      for (const timer of timers) clearInterval(timer);
      let give: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...going.values()]),
        new Promise<void>((resolve) => {
          give = setTimeout(resolve, limitMs);
        }),
      ]);
      clearTimeout(give);
    },
  };
}
