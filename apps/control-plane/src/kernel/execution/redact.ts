/**
 * Masks values that look secret wherever a run's payload is shown: its input and
 * output, a flow's, a step's, and the short summary in run lists. What is stored is
 * never changed; scripts and server-side re-runs use the real values.
 *
 * A value is masked when its schema property is marked `writeOnly`, `format:
 * "password"` or `x-secret`, or when its key names a secret, whatever the schema.
 */

import { type KnownMatcher, knownMatcher, maskKnown } from "./known-matcher.js";

export const REDACTED = "[redacted]";

const SECRET_KEY =
  /^(password|passwd|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|client[-_]?secret|access[-_]?token|refresh[-_]?token)$/i;
/** Keys ending this way are secret too: `dbPassword`, `github_token`, `stripeApiKey`. */
const SECRET_SUFFIX = /(password|secret|token|api[-_]?key|private[-_]?key)$/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key) || SECRET_SUFFIX.test(key);
}

type Schema = Record<string, unknown> | undefined;

/**
 * Values the run was given (secrets, credentials), masked wherever they turn up in a text,
 * whatever key they sit under. Built by `maskFor`.
 */
export type Known = readonly string[];

/**
 * The longest value looked for in the forms it can take as well as in its own. A key, a token or
 * a private key is far shorter.
 */
export const FORMS_LIMIT = 16 * 1024;

/** Below this many characters a value is masked only as a whole word: a 2-character secret would wreck every text. */
const SHORT_VALUE = 4;
export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The strings to look for in a text for one secret: the value, how it reads in a URL and in
 * JSON, its trimmed form, and each long line of a multi-line one (a private key is quoted
 * by line). Only one of the forms is needed to find it, and all are masked.
 */
function forms(value: string): string[] {
  const out = new Set<string>();
  const add = (form: string) => {
    if (form.length > 0) out.add(form);
  };
  add(value);
  add(value.trim());
  // A value this long is no credential: it is masked as it is, and not looked for in other forms.
  if (value.length > FORMS_LIMIT) return [...out];
  add(encodeURIComponent(value));
  add(JSON.stringify(value).slice(1, -1));
  add(Buffer.from(value).toString("base64"));
  if (value.includes("\n")) {
    for (const line of value.split(/\r?\n/)) if (line.trim().length >= 8) add(line.trim());
  }
  // A "Bearer x" or "Basic x" credential is often quoted without its scheme.
  const credential = withoutScheme(value.trim());
  if (credential) add(credential);
  return [...out];
}

/**
 * What follows `Bearer`, `Basic` or `Token` and the white space after it, when that is one line.
 * Found with a loop, linear in the length of the text.
 */
export function withoutScheme(text: string): string | undefined {
  const scheme = /^(bearer|basic|token)/i.exec(text)?.[0];
  if (!scheme) return undefined;
  let start = scheme.length;
  while (start < text.length && /\s/.test(text[start] as string)) start++;
  if (start === scheme.length || start === text.length) return undefined;
  const rest = text.slice(start);
  return /[\n\r\u2028\u2029]/.test(rest) ? undefined : rest;
}

/** Known values prepared once: longest first, so a value that holds another is masked whole. */
export function maskFor(values: Iterable<string | null | undefined>): Known {
  const all = new Set<string>();
  for (const value of values) {
    if (typeof value === "string" && value.length > 0)
      for (const form of forms(value)) all.add(form);
  }
  return [...all].sort((a, b) => b.length - a.length);
}

/**
 * The most characters the long known values of one text hold together. Past it, the values are
 * not looked for one by one: the whole text is masked. Real secrets, with their forms, are far
 * fewer.
 */
export const KNOWN_CHARS_LIMIT = 2 * 1024 * 1024;

interface Prepared {
  /** The long values, ready to find in one pass; `all` when they are too many to look for. */
  long: KnownMatcher | "all" | undefined;
  short: ReadonlySet<string>;
}

/** Known values prepared once for every text they mask. */
const prepared = new WeakMap<Known, Prepared>();

function prepare(known: Known): Prepared {
  const kept = prepared.get(known);
  if (kept) return kept;
  const long: string[] = [];
  const short = new Set<string>();
  let chars = 0;
  for (const value of known) {
    if (value.length >= SHORT_VALUE) {
      long.push(value);
      chars += value.length;
    } else if (value.length > 0) short.add(value);
  }
  const made: Prepared = {
    long: long.length === 0 ? undefined : chars > KNOWN_CHARS_LIMIT ? "all" : knownMatcher(long),
    short,
  };
  prepared.set(known, made);
  return made;
}

/**
 * The text with every known value replaced. The long values are found in one pass: where two
 * overlap, they are masked as one. Then the short values are masked where they stand as whole
 * words.
 */
export function redactText(text: string, known: Known | undefined): string {
  if (!known || known.length === 0 || text.length === 0) return text;
  const { long, short } = prepare(known);
  if (long === "all") return REDACTED;
  const out = long ? maskKnown(text, long, REDACTED) : text;
  return short.size === 0 ? out : maskWords(out, short);
}

const WORD = /[\p{L}\p{N}_]/u;
const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The character (a whole code point) that ends just before `index`. */
function charBefore(text: string, index: number): string {
  if (index <= 0) return "";
  const last = text.charCodeAt(index - 1);
  return index >= 2 && isLow(last) && isHigh(text.charCodeAt(index - 2))
    ? text.slice(index - 2, index)
    : text.charAt(index - 1);
}

/** The character (a whole code point) that starts at `index`. */
function charAt(text: string, index: number): string {
  const point = text.codePointAt(index);
  return point === undefined ? "" : String.fromCodePoint(point);
}

/**
 * The text with each of the short values masked where it stands as a whole word: no letter, digit
 * or `_` just before or after it. One pass over the text, longest value first at each place, so
 * the time does not grow with the number of values.
 */
function maskWords(text: string, values: ReadonlySet<string>): string {
  let out = "";
  let kept = 0;
  let index = 0;
  while (index < text.length) {
    let found = 0;
    // A match does not start or end inside a pair of surrogates, as a `u` pattern sees them.
    const splitsBefore =
      isLow(text.charCodeAt(index)) && index > 0 && isHigh(text.charCodeAt(index - 1));
    if (!splitsBefore && !WORD.test(charBefore(text, index))) {
      for (let length = SHORT_VALUE - 1; length >= 1; length--) {
        const end = index + length;
        if (end > text.length || !values.has(text.slice(index, end))) continue;
        if (isHigh(text.charCodeAt(end - 1)) && isLow(text.charCodeAt(end))) continue;
        if (WORD.test(charAt(text, end))) continue;
        found = length;
        break;
      }
    }
    if (found === 0) {
      index++;
      continue;
    }
    out += text.slice(kept, index) + REDACTED;
    index += found;
    kept = index;
  }
  return kept === 0 ? text : out + text.slice(kept);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function marksSecret(schema: Schema): boolean {
  if (!schema) return false;
  return schema.writeOnly === true || schema.format === "password" || schema["x-secret"] === true;
}

/** The value with every secret-looking part replaced, following `schema` where given. */
export function redact(value: unknown, schema?: Schema, known?: Known): unknown {
  if (marksSecret(schema)) return value === undefined || value === null ? value : REDACTED;
  if (typeof value === "string") return redactText(value, known);
  if (Array.isArray(value)) {
    const items = isObject(schema?.items) ? (schema.items as Schema) : undefined;
    return value.map((item) => redact(item, items, known));
  }
  if (isObject(value)) {
    // A stored payload is a pointer, not the value: nothing to mask.
    if (Object.keys(value).length === 1 && typeof value.stored === "string") return value;
    const properties = isObject(schema?.properties)
      ? (schema.properties as Record<string, Schema>)
      : {};
    const extra = isObject(schema?.additionalProperties)
      ? (schema.additionalProperties as Schema)
      : undefined;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (isSecretKey(key) && inner !== null && inner !== undefined && inner !== "") {
        out[key] = REDACTED;
        continue;
      }
      out[key] = redact(inner, properties[key] ?? extra, known);
    }
    return out;
  }
  return value;
}

/** A run's error as shown: its message and stack with known values masked. */
export function redactError<T extends { message: string; stack?: string }>(
  error: T,
  known: Known | undefined,
): T {
  return {
    ...error,
    message: redactText(error.message, known),
    ...(error.stack ? { stack: redactText(error.stack, known) } : {}),
  };
}

/** One short line of a payload, masked, for lists. Nothing for a run without output. */
export function summarize(
  value: unknown,
  schema?: Schema,
  max = 200,
  known?: Known,
): string | null {
  if (value === undefined || value === null) return null;
  const text = JSON.stringify(redact(value, schema, known));
  if (text === undefined) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The strings of `value` that `redact` would mask by their key or schema. A text built from one
 * (an approval's detail, a log of it) holds the same characters, so these join the run's known
 * values.
 */
export function secretStrings(value: unknown, schema?: Schema): string[] {
  const found: string[] = [];
  const walk = (original: unknown, masked: unknown) => {
    if (masked === REDACTED && typeof original === "string") found.push(original);
    else if (Array.isArray(original) && Array.isArray(masked))
      for (const [index, item] of original.entries()) walk(item, masked[index]);
    else if (isObject(original) && isObject(masked))
      for (const [key, inner] of Object.entries(original)) walk(inner, masked[key]);
  };
  walk(value, redact(value, schema));
  return found;
}

/**
 * The key names under which `redact` changed something in `value`, the nearest named one for a
 * list's items. An expression that mentions one of them would be computed on the mask, not on
 * the value, so a preview says it cannot be shown.
 */
export function maskedNames(
  value: unknown,
  masked: unknown,
  within = "",
  out: Set<string> = new Set(),
): Set<string> {
  if (Array.isArray(value) && Array.isArray(masked)) {
    for (const [index, item] of value.entries()) maskedNames(item, masked[index], within, out);
  } else if (isObject(value) && isObject(masked)) {
    for (const [key, inner] of Object.entries(value)) maskedNames(inner, masked[key], key, out);
  } else if (JSON.stringify(value) !== JSON.stringify(masked) && within) out.add(within);
  return out;
}
