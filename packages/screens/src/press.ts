import { ActionError, NoAnswerError } from "./types.ts";

/** A press that got no answer: it can have been done or not. */
export const NOT_KNOWN =
  "The server could not be reached, so Volvel does not know if this was done. Check before you try again.";
/** Beside a refusal that comes after such a press. */
const CHECK_FIRST = "An earlier attempt may have been done, so check first.";
/** When a press with other values went through after such a press. */
export const MAYBE_TWICE =
  "An earlier attempt may have been saved too. Check that it is not there twice.";

/**
 * When the same press was sent again and the first one had done it. It is said, because the person
 * can have meant a second one: then the next press, which has a new key, makes it.
 */
export function doneBefore(at: string, made: boolean, now = new Date()): string {
  const then = new Date(at);
  const when =
    then.toDateString() === now.toDateString()
      ? `at ${then.toLocaleTimeString(undefined, { timeStyle: "short" })}`
      : `on ${then.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
  return made
    ? `This was already added ${when}, so it was not added again. To add another one, send it again.`
    : `This was already done ${when}, so it was not done again. To do it again, press again.`;
}

const DECISION_NOT_KNOWN =
  "The server could not be reached, so Volvel does not know if your decision was saved. Try again: the same decision is kept once.";

/** Whether no answer came from Volvel: the connection dropped, or something before it answered. */
export const isNoAnswer = (error: unknown) =>
  error instanceof TypeError || error instanceof NoAnswerError;

/** What a decision that failed says. */
export const decisionWords = (error: unknown): string =>
  isNoAnswer(error)
    ? DECISION_NOT_KNOWN
    : error instanceof Error && error.message
      ? error.message
      : "It could not be decided.";

/** A dropped connection comes in the browser's own words, such as "Failed to fetch": said plainly. */
export const inWords = (error: unknown): unknown =>
  isNoAnswer(error)
    ? new Error("The server could not be reached. Check your connection and try again.", {
        cause: error,
      })
    : error;

/** A refusal, after a press that can have been done. */
export const afterNoAnswer = (error: unknown): unknown =>
  error instanceof Error && error.message
    ? new ActionError(
        `${error.message} ${CHECK_FIRST}`,
        error instanceof ActionError ? error.status : undefined,
        error instanceof ActionError ? error.fields : undefined,
      )
    : new ActionError(CHECK_FIRST);

/** A row takes a key's time for a day: after that, a key does not name the same row. */
const KEY_MS = 23 * 60 * 60_000;

/** Whether the server still knows the press that has this key. */
export const isFresh = (key: string): boolean =>
  Date.now() - Number.parseInt(key.slice(0, 8) + key.slice(9, 13), 16) < KEY_MS;

/**
 * A new key for a press: a version 7 UUID, whose first 48 bits are the time, since a row that the
 * press makes takes its place among the others from it. `crypto.randomUUID` gives version 4, and is
 * not there on a page served without TLS.
 */
export function pressKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const random = [...bytes].map((one) => one.toString(16).padStart(2, "0")).join("");
  const time = Date.now().toString(16).padStart(12, "0");
  const variant = "89ab"[(bytes[9] as number) & 3];
  return `${time.slice(0, 8)}-${time.slice(8)}-7${random.slice(0, 3)}-${variant}${random.slice(3, 6)}-${random.slice(6, 18)}`;
}
