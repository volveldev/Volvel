import type { IncomingMessage } from "node:http";
import { type Found, foundIn, valueAt } from "@volvel/widgets/internal/json";
import { roundedInput } from "../data/exact-json.js";
import { isSecretKey } from "./redact.js";

/**
 * What a run is given is JSON that was read, and a double does not hold a number of more than about
 * 15 digits (#1185). The run gets another number, as it always did. Its trigger says so, with where
 * the numbers are and never which: an input can hold what is masked where it is shown.
 */
export interface RoundedInput {
  /** Where, as JSON Pointers into the input. */
  paths: string[];
  /** How many there are, named or not. */
  count: number;
  /** There are more than `count`: they were not all counted. */
  more?: true;
}

/** The sender chooses the input, so a note about it is short. */
const MOST = { paths: 20, path: 200 };

function noteOf({ numbers, more }: Found, inside: string): { roundedNumbers?: RoundedInput } {
  if (numbers.length === 0 && !more) return {};
  const paths = numbers
    .map(({ path }) => `${inside}${path}`)
    .filter((path) => path !== "" && path.length <= MOST.path && path.isWellFormed())
    .filter((path) => !path.includes("\0") && !path.split("/").some(isSecretKey))
    .slice(0, MOST.paths);
  return { roundedNumbers: { paths, count: numbers.length, ...(more ? { more } : {}) } };
}

/** For a run whose input is the `input` of a request's body, on a route that `keepBodies` keeps. */
export const roundedInRequest = (request: IncomingMessage) => noteOf(roundedInput(request), "");

/** For a run that is given a value as `readJson` read it, at `inside` in its input. */
export const roundedInValue = (value: unknown, inside = "") => noteOf(foundIn(value), inside);

/**
 * For a run that takes over the stored input of an earlier one as it is, whose trigger's detail this
 * is: the digits are not in what is stored, so what was said of the first run is true of this one.
 */
export function roundedBefore(detail: unknown): { roundedNumbers?: RoundedInput } {
  const { roundedNumbers } = (detail ?? {}) as { roundedNumbers?: RoundedInput };
  return roundedNumbers ? { roundedNumbers } : {};
}

/** For a run again: with the `input` of the request, or with none, the one of the earlier run. */
export const roundedAgain = (request: IncomingMessage, input: unknown, earlier: unknown) =>
  input === undefined ? roundedBefore(earlier) : roundedInRequest(request);

/**
 * A run's trigger for somebody who reads the run with its input: a path is there only when the input
 * they are shown has a number at it, so none is said of what is masked or kept apart.
 */
export function withShownPaths<T extends { type: string }>(
  trigger: T,
  detail: Record<string, unknown> | null,
  input: unknown,
): T {
  const note = detail?.roundedNumbers as RoundedInput | undefined;
  if (!note) return trigger;
  const paths = note.paths.filter((path) => typeof valueAt(input, path) === "number");
  return { ...trigger, roundedNumbers: { ...note, paths } };
}

/** What a run's trigger says without its input beside it, as in a list. */
export function withoutPaths(detail: Record<string, unknown> | null): Record<string, unknown> {
  const { roundedNumbers: _input, ...rest } = detail ?? {};
  return rest;
}
