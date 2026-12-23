/** A build that failed for a reason the developer can fix. */
export class BuildError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.name = "BuildError";
    this.problems = problems;
  }
}

/** A failure with a message meant for the person at the terminal. */
export class CliError extends Error {}

/** A command written wrong: a flag it does not take, or one missing. Exits 2, as a flag parseArgs refuses does. */
export class UsageError extends CliError {}

/**
 * The command stopped and does not know how what it started or followed ends: the connection was
 * lost, and the instance goes on without it. Exits 6, which is never how a run ended.
 */
export class Unfinished extends CliError {}

/** What a command exits with when it stopped before what it started or followed ended. */
export const UNFINISHED_EXIT = 6;

/** Following was stopped, by Ctrl+C: the run goes on. Exits 130. */
export class Stopped extends CliError {
  /** `again` is the whole command that follows it again. */
  constructor(again: string) {
    super(`Stopped following. The run goes on: ${again} to follow it again.`);
  }
}

/** No answer of the instance came: nothing was reached, the connection ended, or a proxy answered for it. */
export class NoAnswer extends CliError {
  /** What happened, in a few words: "Could not reach http://…". */
  readonly happened: string;
  constructor(happened: string, advice: string) {
    super(`${happened}. ${advice}`);
    this.happened = happened;
  }
}

/**
 * The first line of a check's refusal. One that gave way to another change found nothing wrong with
 * what was asked, so it says only that.
 */
export const whyNot = (said: string, why: { code: string; detail: string }) =>
  why.code === "busy" ? why.detail : `${said} ${why.detail}`;
