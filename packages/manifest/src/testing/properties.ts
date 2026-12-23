import fc from "fast-check";

/**
 * How every property test runs (#657; CONTRIBUTING.md, "Property tests"). The seed is fixed, so
 * CI tries the same cases on every run, and each property names how many cases it tries. The
 * nightly run gives a random seed and tries more:
 *
 *   VOLVEL_PROPERTY_SEED   the seed: a whole number. Left out, the fixed one.
 *   VOLVEL_PROPERTY_TIMES  how many times as many cases each property tries. Left out, 1.
 *
 * A failure prints both, with the smallest case that fast-check could find.
 */
const FIXED_SEED = 657;

function whole(name: string, otherwise: number, least: number): number {
  const said = process.env[name];
  if (said === undefined || said === "") return otherwise;
  const value = Number(said);
  if (!Number.isSafeInteger(value) || value < least)
    throw new Error(`${name} is "${said}": give it a whole number, at least ${least}.`);
  return value;
}

export const SEED = whole("VOLVEL_PROPERTY_SEED", FIXED_SEED, -(2 ** 31));
const TIMES = whole("VOLVEL_PROPERTY_TIMES", 1, 1);

/** Throws what fast-check found, and how to run it again. */
function report<T>(details: fc.RunDetails<T>): void {
  if (!details.failed) return;
  const replay = `VOLVEL_PROPERTY_SEED=${details.seed} VOLVEL_PROPERTY_TIMES=${TIMES}`;
  throw new Error(
    `${fc.defaultReportMessage(details)}\n\nTo run it again: ${replay} pnpm vitest run <this file>`,
    { cause: details.errorInstance },
  );
}

fc.configureGlobal({ seed: SEED, reporter: report });

/** How many cases a property tries, and how long its test may take, for `test`'s third argument. */
export const runs = (cases: number) => ({ numRuns: cases * TIMES });
export const PROPERTY_TIMEOUT = 30_000 * TIMES;

export { fc };
