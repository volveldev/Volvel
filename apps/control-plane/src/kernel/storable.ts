/**
 * Text as Postgres can hold it. Postgres refuses a NUL in any text, and half of a character (a
 * lone surrogate, as `text.slice(0, n)` leaves it) in JSON. Such text is ordinary: binary data, a
 * fixed-width file, another system's reply quoted in an error, a text cut to a length.
 *
 * - Text a script, a worker, a data source or another system gives is cleaned before it is stored
 *   (`storable`): the record of what happened is never lost for one odd character in it.
 * - Text that is masked and then stored goes through `storedText` or `storedFields`, which keep
 *   the order right.
 * - What a caller asks for is refused, with where the character is (`unstorable`).
 */
import { joinKnown, type Known, maskFor, redact, redactText } from "./execution/redact.js";

const NUL = "\u0000";

/** What stands where a character could not be kept. */
const REPLACEMENT = "\ufffd";

const isBad = (text: string) => text.includes(NUL) || !text.isWellFormed();

/** Where a value has text that the database cannot hold: a NUL, or half of a character. */
export function unstorable(value: unknown, path = ""): string | undefined {
  if (typeof value === "string") return isBad(value) ? path || "the value" : undefined;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = unstorable(item, `${path}[${index}]`);
      if (found) return found;
    }
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const at = path ? `${path}.${key}` : key;
      // The place is said back and kept, so the key's own odd character is not repeated in it.
      if (isBad(key)) return storable(at, REPLACEMENT);
      const found = unstorable(item, at);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * The value as the database can hold it: half a character becomes U+FFFD, and a NUL is left out,
 * or becomes `nul`. A step whose expression cuts text in the middle of a character gives such text.
 */
export function storable<T>(value: T, nul = ""): T {
  const clean = (text: string) => text.toWellFormed().replaceAll(NUL, nul);
  const walk = (one: unknown): unknown => {
    if (typeof one === "string") return clean(one);
    if (Array.isArray(one)) return one.map(walk);
    if (typeof one === "object" && one !== null) {
      return Object.fromEntries(Object.entries(one).map(([key, item]) => [clean(key), walk(item)]));
    }
    return one;
  };
  return walk(value) as T;
}

/** How `JSON.stringify` writes a NUL or half of a character: it writes a whole one as it is. */
const ODD_IN_JSON = /\\u(0000|d[89a-f])/;

/**
 * A record as JSON the database can hold, for one that nothing masks after (an audit entry, a kept
 * reply). A NUL is replaced, not left out, so that what stood on its two sides is never joined
 * into a text that was not there.
 */
export function storableJson(value: object | null): string {
  const text = JSON.stringify(value);
  return ODD_IN_JSON.test(text) ? JSON.stringify(storable(JSON.parse(text), REPLACEMENT)) : text;
}

/** What to mask in a text once cleaned: the known values, and each that holds a NUL without it. */
function knownCleaned(known: Known | undefined): Known | undefined {
  const odd = known?.filter((value) => value.includes(NUL)).map((value) => storable(value));
  return odd && odd.length > 0 ? joinKnown(known, maskFor(odd)) : known;
}

/**
 * A text masked, cleaned and cut to `max` characters, in the one order that is safe:
 *
 * 1. Masked as it came, so a known value that itself holds an odd character is found.
 * 2. Cleaned, and masked again: leaving a NUL out can join the parts of a known value that was
 *    written with one inside it.
 * 3. Cut last, so a value across the cut is masked whole. The cut can split a character, so the
 *    end is cleaned.
 */
export function storedText(text: string, known: Known | undefined, max: number): string {
  const masked = redactText(text, known);
  const kept = isBad(masked) ? redactText(storable(masked), knownCleaned(known)) : masked;
  return kept.slice(0, max).toWellFormed();
}

/** A log line's fields, masked and cleaned as `storedText` does. A key once cleaned can name a secret. */
export function storedFields(fields: unknown, known: Known | undefined): unknown {
  const masked = redact(fields, undefined, known);
  if (unstorable(masked) === undefined) return masked;
  return redact(storable(masked), undefined, knownCleaned(known));
}
