/**
 * The words of a step's Options (board 8 rule 7, board 10): the quiet row that names only what
 * differs from the defaults, and what a step's run says it was held to. Pure, so the row, the run
 * page and their tests read the same sentences.
 */

/** The kinds of step that have Options: those that run something. */
export type OptionsKind = "script" | "foreach";

/** A step's own settings that its Options hold. Left out, the default. */
export interface StepOptionsSettings {
  retries?: { limit: number; delaySeconds?: number; backoff?: boolean } | undefined;
  timeoutSeconds?: number | undefined;
  /** For each: how many items run at once. Left out, one. */
  concurrency?: number | undefined;
  /** For each: whether a failed item lets the others carry on. */
  continueOnError?: boolean | undefined;
}

/** The script's own retries and time limit: what holds where the step sets nothing. */
export interface ScriptLimits {
  retries: number;
  timeoutSeconds: number;
}

/** "no retries", "1 retry", "3 retries". */
export const retriesWords = (count: number): string =>
  count === 0 ? "no retries" : count === 1 ? "1 retry" : `${count} retries`;

/** A time limit as it is said in the row: "5 min" for whole minutes, else "45 s". */
export const limitWords = (seconds: number): string =>
  seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}\u00a0min` : `${seconds}\u00a0s`;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the Options row says: what differs from the defaults, or the defaults. */
export function optionsSummary(
  kind: OptionsKind,
  node: StepOptionsSettings,
  /** The script's own, when the step runs a known script. */
  script: ScriptLimits | undefined,
  /** Whether the step runs a script: a For each that runs a flow has no retries or limit. */
  runsScript = true,
): string {
  const differs: string[] = [];
  if (runsScript && node.retries !== undefined) differs.push(retriesWords(node.retries.limit));
  if (runsScript && node.timeoutSeconds !== undefined) {
    differs.push(`${limitWords(node.timeoutSeconds)} limit`);
  }
  // A For each always says how its items go, as board 10 does: "One at a time · stops at the
  // first failure", then whatever else differs.
  if (kind === "foreach") {
    const atOnce =
      node.concurrency !== undefined && node.concurrency !== 1
        ? `${node.concurrency} at once`
        : "one at a time";
    const fails =
      node.continueOnError === true
        ? "keeps going past a failed item"
        : "stops at the first failure";
    return capital([atOnce, fails, ...differs].join(" · "));
  }
  if (differs.length > 0) return capital(differs.join(" · "));
  const defaults: string[] = [];
  if (runsScript) {
    if (script) {
      defaults.push(retriesWords(script.retries), `${limitWords(script.timeoutSeconds)} limit`);
    } else if (kind === "script") {
      defaults.push("the script's own retries and limit");
    }
  }
  return `Defaults · ${defaults.join(", ")}`;
}

/** What a step's run records of the limits it was queued with. */
export interface RunLimits {
  retries: number;
  timeoutSeconds: number;
  retriesFrom: "step" | "script";
  timeoutFrom: "step" | "script";
}

/** Whether a run's trigger carries the limits its step queued it with. */
export const isRunLimits = (value: unknown): value is RunLimits => {
  const one = value as Partial<RunLimits> | null | undefined;
  return (
    typeof one?.retries === "number" &&
    typeof one.timeoutSeconds === "number" &&
    (one.retriesFrom === "step" || one.retriesFrom === "script") &&
    (one.timeoutFrom === "step" || one.timeoutFrom === "script")
  );
};

/**
 * The fact a run's details give of its limits, on the run page and in the runs list's panel alike
 * (POLISH-013): a step's run says what it was held to and where that came from; any other run, its
 * time limit.
 */
export function limitsFact(
  trigger: { [detail: string]: unknown },
  timeoutSeconds: number | null | undefined,
): { label: string; value: string } {
  return isRunLimits(trigger.limits)
    ? { label: "Retries and limit", value: runLimitsWords(trigger.limits) }
    : { label: "Time limit", value: timeoutSeconds ? `${timeoutSeconds}\u00a0s` : "—" };
}

const FROM = { step: "set on the step", script: "the script's own" } as const;

/**
 * What the run page says a step's run was held to: "3 retries, 120 s (set on the step)", or each
 * with its own source when they came from different places.
 */
export function runLimitsWords(limits: RunLimits): string {
  const retries = capital(retriesWords(limits.retries));
  const time = `${limits.timeoutSeconds}\u00a0s`;
  return limits.retriesFrom === limits.timeoutFrom
    ? `${retries}, ${time} (${FROM[limits.retriesFrom]})`
    : `${retries} (${FROM[limits.retriesFrom]}), ${time} (${FROM[limits.timeoutFrom]})`;
}
