/**
 * A tool call's input in words, for the card a person confirms (#265, decision 0010, 3): "with
 * sku SKU-118, quantity 40". No raw JSON (POLISH-009); a value under a secret-named key shows as
 * `[redacted]`, and a long one is shortened in the sentence. The whole input is kept on the pending
 * action, and the card lists each value whole (`valueWords`).
 *
 * A card's sentence is drawn as Markdown, for its code spans. What a call is given comes from the
 * model, which may have read it anywhere, so every value put in a sentence is escaped (`literal`,
 * `codeSpan`): it is shown as it is, and draws no link, emphasis or line of its own.
 */
import { codeSpan, literal } from "@volvel/manifest";
import { isSecretKey, REDACTED } from "../execution/redact.js";

export { codeSpan, literal };

/** The longest a value is shown in a summary. */
export const SHOWN_MAX = 80;

/** A text cut to `SHOWN_MAX` characters, with an ellipsis when it was cut. */
export const shortened = (text: string): string =>
  [...text].length <= SHOWN_MAX ? text : `${[...text].slice(0, SHOWN_MAX - 1).join("")}…`;

/** One value in words: a list and an object in brackets, their secret-named keys hidden. */
function said(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return value;
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return `(${value.map(said).join(", ")})`;
  return `(${Object.entries(value)
    .map(([key, one]) => `${key} ${isSecretKey(key) ? REDACTED : said(one)}`)
    .join(", ")})`;
}

/**
 * A value as a card lists it under its name: in words, whole, and hidden under a secret-named
 * key. It is drawn as text, never as Markdown.
 */
export const valueWords = (key: string, value: unknown): string =>
  isSecretKey(key) ? REDACTED : said(value);

/** A value as a summary's sentence holds it: at most `SHOWN_MAX` characters, escaped. */
export const summaryWords = (key: string, value: unknown): string =>
  isSecretKey(key) ? REDACTED : literal(shortened(said(value)));

/** " with sku SKU-118, quantity 40", or nothing for an empty input. */
export function inputWords(input: Record<string, unknown>): string {
  const given = Object.entries(input).map(
    ([key, value]) => `${literal(key)} ${summaryWords(key, value)}`,
  );
  return given.length > 0 ? ` with ${given.join(", ")}` : "";
}

/**
 * A call's inputs in the order the card's sentence says them (#931). The action keeps its input as
 * JSON the database puts in an order of its own, so the order is read from the sentence: where it
 * says the name with its value, else the name, else the value in code, as a tool's own words do.
 * An input the sentence does not name comes last. What a value holds is put in the sentence's order
 * the same way, as far as the sentence shows it: a long value is shortened there.
 */
export function inSentenceOrder(
  inputs: readonly [string, unknown][],
  summary: string,
): [string, unknown][] {
  const placeOf = ([name, value]: [string, unknown]): number => {
    const said = [`${literal(name)} ${summaryWords(name, value)}`, `${literal(name)} `].flatMap(
      (words) => [` with ${words}`, `, ${words}`],
    );
    for (const words of [...said, ...(typeof value === "string" ? [codeSpan(value)] : [])]) {
      const at = summary.indexOf(words);
      if (at >= 0) return at;
    }
    return summary.length;
  };
  return inputs
    .map((input) => ({ input, place: placeOf(input) }))
    .sort((a, b) => a.place - b.place)
    .map(({ input: [name, value], place }) => [name, orderedAs(value, summary, place)]);
}

/** A value with the keys of each object in it in the order the sentence says them, from `from` on. */
function orderedAs(value: unknown, summary: string, from: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let at = from;
    return value.map((one) => {
      const ordered = orderedAs(one, summary, at);
      const words = literal(said(ordered));
      const found = summary.indexOf(words, at);
      if (found >= 0) at = found + words.length;
      return ordered;
    });
  }
  const placed = Object.entries(value).map(([key, one]) => {
    const whole = `${literal(key)} ${literal(isSecretKey(key) ? REDACTED : said(one))}`;
    const place = [whole, `${literal(key)} `]
      .map((words) =>
        [`(${words}`, `, ${words}`]
          .map((text) => summary.indexOf(text, from))
          .filter((at) => at >= 0),
      )
      .find((found) => found.length > 0);
    return { key, one, place: place ? Math.min(...place) : summary.length };
  });
  return Object.fromEntries(
    placed
      .sort((a, b) => a.place - b.place)
      .map(({ key, one, place }) => [key, orderedAs(one, summary, place)]),
  );
}
