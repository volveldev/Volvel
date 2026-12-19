/**
 * Masks values that look secret wherever a run's payload is shown: its input and
 * output, a flow's, a step's, and the short summary in run lists. What is stored is
 * never changed; scripts and server-side re-runs use the real values.
 *
 * A value is masked when its schema property is marked `writeOnly`, `format:
 * "password"` or `x-secret`, or when its key names a secret, whatever the schema.
 */

import { own, put } from "@volvel/manifest/own";
import {
  type KnownMatcher,
  knownDepth,
  knownMatcher,
  knownMatcherAsync,
  knownSpans,
  maskKnown,
} from "./known-matcher.js";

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

/** Below this many characters, a part of an encoded value is not looked for on its own. */
const ENCODED_PART = 12;

/**
 * The strings to look for in a text for one secret: the value, how it reads in a URL, in JSON and
 * in base64, its trimmed form, and each long line of a multi-line one (a private key is quoted by
 * line). Only one of the forms is needed to find it, and all are masked.
 *
 * With `encoded` (the values a workspace holds, `heldKnown`), also: inside a longer text's base64
 * and base64url, at each of the three places it can start; in hex, lower and upper case, and as
 * Node prints a Buffer of it (`<Buffer 74 6f …>`, its first 50 bytes); JSON-escaped twice; and in
 * upper case.
 *
 * Known limits:
 * - A value split over two texts (two log lines) is not found in either, nor one in an encoding
 *   not listed here (UTF-16, a cipher, reversed).
 * - A value that is also a common word of eight characters or more (`password`, `postgres`) is
 *   masked wherever that word is written.
 * - A value is masked while the workspace holds it: once a secret is changed, its old value is
 *   no longer masked in what was stored while it was current (a run's output, a kept message).
 * - A value longer than `FORMS_LIMIT` is looked for as it is and by its lines of 32 characters
 *   or more, not in its encoded forms. A part of it that is not a whole line is not found: a
 *   slice of a long value written on one line is not masked.
 * - The fields of a value that is a JSON object are looked for as they are, escaped and by their
 *   lines, not in their encoded forms. A field of 8 characters or more that is also a common
 *   word or address (`service_account`) is masked wherever it is written.
 */
function forms(value: string, encoded: boolean): string[] {
  const out = new Set<string>();
  const add = (form: string) => {
    if (form.length > 0) out.add(form);
  };
  add(value);
  add(value.trim());
  const long = value.length > FORMS_LIMIT;
  // A run's own long value (not `encoded`) is looked for only as it is.
  if (long && !encoded) return [...out];
  if (value.includes("\n")) {
    // As it is written with either line end.
    const lf = value.replaceAll("\r\n", "\n");
    add(lf);
    add(lf.replaceAll("\n", "\r\n"));
    // A private key, or a bundle of keys, is quoted by line.
    const shortest = long ? 32 : 8;
    for (const line of value.split(/\r?\n/)) if (line.trim().length >= shortest) add(line.trim());
  }
  // A held value that is a JSON object (a service account's key file): a script uses its fields.
  if (encoded)
    for (const field of jsonFields(value)) for (const form of fieldForms(field)) add(form);
  // A value this long is no credential that is encoded on its own: it is not looked for in other
  // forms.
  if (long) return [...out];
  add(encodeURIComponent(value));
  const escaped = JSON.stringify(value).slice(1, -1);
  add(escaped);
  const bytes = Buffer.from(value);
  add(bytes.toString("base64"));
  if (encoded) {
    // Inside a longer text's base64, the value's own characters are those only its bytes decide,
    // for each of the three places it can start in a group of three bytes; in base64url too.
    for (let offset = 0; offset < 3; offset++) {
      const whole = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
      const middle = whole.slice(
        Math.ceil((offset * 4) / 3),
        Math.floor((offset + bytes.length) / 3) * 4,
      );
      if (middle.length < ENCODED_PART) continue;
      add(middle);
      add(middle.replaceAll("+", "-").replaceAll("/", "_"));
    }
    const hex = bytes.toString("hex");
    add(hex);
    add(hex.toUpperCase());
    add([...bytes.subarray(0, 50)].map((byte) => byte.toString(16).padStart(2, "0")).join(" "));
    add(JSON.stringify(escaped).slice(1, -1));
    add(value.toUpperCase());
  }
  // A "Bearer x" or "Basic x" credential is often quoted without its scheme.
  const credential = withoutScheme(value.trim());
  if (credential) add(credential);
  return [...out];
}

/** How deep in a JSON value fields are looked for, and how many: past them, the rest are not. */
const JSON_DEPTH = 64;
const JSON_FIELDS = 1000;

/**
 * Fields of a key file that are the same in every one, and public: not looked for, so the texts
 * that name them stay readable.
 */
const PUBLIC_FIELDS = new Set([
  "type",
  "auth_uri",
  "token_uri",
  "auth_provider_x509_cert_url",
  "client_x509_cert_url",
  "universe_domain",
]);

/**
 * The string fields of 8 characters or more of a value that is a JSON object, nested ones too, to
 * `JSON_DEPTH` deep and at most `JSON_FIELDS`. Walked with a stack of its own, not by calling
 * itself, so a value nested deep is no harm. Never throws: a value it cannot read gives none.
 */
function jsonFields(value: string): string[] {
  const out: string[] = [];
  try {
    const text = value.trim();
    if (!text.startsWith("{")) return out;
    const stack: [unknown, number][] = [[JSON.parse(text), 0]];
    while (stack.length > 0 && out.length < JSON_FIELDS) {
      const [one, depth] = stack.pop() as [unknown, number];
      if (typeof one === "string") {
        if (one.trim().length >= 8) out.push(one);
      } else if (depth < JSON_DEPTH && Array.isArray(one)) {
        for (const item of one) stack.push([item, depth + 1]);
      } else if (depth < JSON_DEPTH && typeof one === "object" && one !== null) {
        for (const [key, item] of Object.entries(one)) {
          if (!PUBLIC_FIELDS.has(key)) stack.push([item, depth + 1]);
        }
      }
    }
  } catch {
    // Not JSON, or not one that can be read: what was found so far.
  }
  return out;
}

/** A field of a JSON value as it is looked for: as it is, escaped, and by its long lines. */
function fieldForms(field: string): string[] {
  const out = [field, field.trim(), JSON.stringify(field).slice(1, -1)];
  if (field.includes("\n")) {
    for (const line of field.split(/\r?\n/)) if (line.trim().length >= 32) out.push(line.trim());
  }
  return out;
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

/**
 * Known values prepared once: longest first, so a value that holds another is masked whole. With
 * `encoded`, each is also looked for in the forms `forms` lists for it.
 */
export function maskFor(
  values: Iterable<string | null | undefined>,
  options: { encoded?: boolean } = {},
): Known {
  const all = new Set<string>();
  for (const value of values) {
    if (typeof value === "string" && value.length > 0)
      for (const form of forms(value, options.encoded === true)) all.add(form);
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
  /** The longest value, in characters. */
  longest: number;
}

/** Known values prepared once for every text they mask. */
const prepared = new WeakMap<Known, Prepared>();
/** Known values made of others (`joinKnown`): each is prepared, and kept, on its own. */
const joined = new WeakMap<Known, readonly Known[]>();
/** Known values that are never too many to look for: their maker kept them within the limit. */
const bounded = new WeakSet<Known>();
/**
 * Marks known values as kept within `KNOWN_CHARS_LIMIT` by their maker (`heldKnown`), which
 * leaves out the largest values past it rather than masking every text whole.
 */
export function boundedKnown(known: Known): Known {
  bounded.add(known);
  return known;
}

/**
 * Several sets of known values as one. Each is prepared once and kept on its own, so a set read
 * again (a workspace's, from its cache) is not prepared again.
 */
export function joinKnown(...knowns: (Known | undefined)[]): Known {
  const parts = knowns.flatMap((known) =>
    !known || known.length === 0 ? [] : (joined.get(known) ?? [known]),
  );
  if (parts.length === 0) return [];
  if (parts.length === 1) return parts[0] as Known;
  const all: string[] = [];
  for (const part of parts) for (const value of part) all.push(value);
  joined.set(all, parts);
  return all;
}

/** What `prepare` makes of a set, but for its matcher. */
function sorted(known: Known) {
  const long: string[] = [];
  const short = new Set<string>();
  let chars = 0;
  let longest = 0;
  for (const value of known) {
    longest = Math.max(longest, value.length);
    if (value.length >= SHORT_VALUE) {
      long.push(value);
      chars += value.length;
    } else if (value.length > 0) short.add(value);
  }
  const all = long.length > 0 && chars > KNOWN_CHARS_LIMIT && !bounded.has(known);
  return { long, short, longest, all };
}

function prepare(known: Known): Prepared {
  const kept = prepared.get(known);
  if (kept) return kept;
  const { long, short, longest, all } = sorted(known);
  const made: Prepared = {
    long: long.length === 0 ? undefined : all ? "all" : knownMatcher(long),
    short,
    longest,
  };
  prepared.set(known, made);
  return made;
}

/**
 * Makes known values ready to mask with, as the first text masked with them would, but without
 * holding the event loop for long (`knownMatcherAsync`): for a workspace's values, before they are
 * used.
 */
export async function prepareKnown(known: Known): Promise<void> {
  for (const part of joined.get(known) ?? [known]) {
    if (prepared.has(part)) continue;
    const { long, short, longest, all } = sorted(part);
    const matcher =
      long.length === 0 ? undefined : all ? ("all" as const) : await knownMatcherAsync(long);
    if (!prepared.has(part)) prepared.set(part, { long: matcher, short, longest });
  }
}

/** One set of known values masked in a text, as `redactText` says. */
function redactOne(text: string, known: Known): string {
  const { long, short } = prepare(known);
  if (long === "all") return REDACTED;
  const out = long ? maskKnown(text, long, REDACTED) : text;
  return short.size === 0 ? out : maskWords(out, short);
}

/**
 * The text with every known value replaced. The long values are found in one pass: where two
 * overlap, they are masked as one. Then the short values are masked where they stand as whole
 * words. Known values joined from several sets are masked set by set.
 */
export function redactText(text: string, known: Known | undefined): string {
  if (!known || known.length === 0 || text.length === 0) return text;
  const parts = joined.get(known);
  if (!parts) return redactOne(text, known);
  let out = text;
  for (const part of parts) out = redactOne(out, part);
  return out;
}

/**
 * Several texts that are read as one (the text parts of one message) masked as one text: a value
 * written across two of them is masked too, the mask in the text where it starts and the rest of
 * it taken out of the next. Each text is otherwise masked as `redactText` masks it.
 */
export function redactJoined(texts: readonly string[], known: Known | undefined): string[] {
  const alone = () => texts.map((text) => redactText(text, known));
  if (!known || known.length === 0 || texts.length < 2) return alone();
  const ready = (joined.get(known) ?? [known]).map(prepare);
  if (ready.some((one) => one.long === "all")) return alone();
  const whole = texts.join("");
  const ends: number[] = [];
  let at = 0;
  for (const text of texts) {
    at += text.length;
    ends.push(at);
  }
  const spans: [number, number][] = [];
  for (const one of ready) {
    if (!one.long || one.long === "all") continue;
    const found = knownSpans(whole, one.long);
    for (let index = 0; index < found.length; index += 2)
      spans.push([found[index] as number, found[index + 1] as number]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of spans) {
    const last = merged[merged.length - 1];
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const across = merged.filter(([start, end]) => ends.some((edge) => edge > start && edge < end));
  if (across.length === 0) return alone();
  const out: string[] = [];
  let begin = 0;
  for (const end of ends) {
    let text = "";
    let from = begin;
    for (const [start, stop] of across) {
      if (stop <= begin || start >= end) continue;
      if (start > from) text += redactText(whole.slice(from, start), known);
      if (start >= begin) text += REDACTED;
      from = Math.min(stop, end);
    }
    if (from < end) text += redactText(whole.slice(from, end), known);
    out.push(text);
    begin = end;
  }
  return out;
}

/**
 * Masks a text that arrives in pieces (a reply as the model writes it) as `redactText` masks it
 * whole. Each piece gives back what can be shown now. Held back until the next piece, or `end`,
 * is only the end that could still be the start of a known value (as far as the text so far
 * matches one), a value found across it, and the word it ends in where short values are masked
 * as words. A long value in the set does not hold back text that does not begin it.
 */
export function streamMasker(known: Known | undefined) {
  const parts = !known || known.length === 0 ? [] : (joined.get(known) ?? [known]);
  const ready = parts.map(prepare);
  const all = ready.some((one) => one.long === "all");
  const shortest = Math.max(0, ...ready.map((one) => (one.short.size > 0 ? SHORT_VALUE - 1 : 0)));
  let pending = "";
  /** Where the text can be cut: nothing after it is shown yet. */
  const cutOf = (text: string) => {
    let at = text.length;
    for (const one of ready) {
      if (!one.long || one.long === "all") continue;
      at = Math.min(at, text.length - knownDepth(text, one.long));
    }
    if (shortest > 0) {
      at = Math.min(at, text.length - shortest);
      // Not inside a word: a short value is masked only as a whole word.
      while (at > 0 && WORD.test(charBefore(text, at)) && WORD.test(charAt(text, at)))
        at -= charBefore(text, at).length;
    }
    for (const one of ready) {
      if (!one.long || one.long === "all") continue;
      const spans = knownSpans(text, one.long);
      for (let index = spans.length - 2; index >= 0; index -= 2) {
        const start = spans[index] as number;
        const end = spans[index + 1] as number;
        if (start < at && end > at) at = start;
      }
    }
    return at;
  };
  return {
    push(piece: string): string {
      if (ready.length === 0) return piece;
      pending += piece;
      if (all) return "";
      const cut = cutOf(pending);
      if (cut <= 0) return "";
      const shown = redactText(pending.slice(0, cut), known);
      pending = pending.slice(cut);
      return shown;
    },
    end(): string {
      const shown = redactText(pending, known);
      pending = "";
      return shown;
    },
  };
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
    // A key such as `constructor` or `__proto__` is one the payload holds, never one inherited.
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (isSecretKey(key) && inner !== null && inner !== undefined && inner !== "") {
        put(out, key, REDACTED);
        continue;
      }
      put(out, key, redact(inner, own(properties, key) ?? extra, known));
    }
    return out;
  }
  return value;
}

/**
 * The value with every known value masked in each of its strings, whatever key they sit under.
 * Keys are never changed (two keys masked alike would be one), and the shape is kept: a schema's `password` property stays a schema. For what is read
 * where no schema says which fields are secret, such as what the assistant is given.
 */
export function redactKnown<T>(value: T, known: Known | undefined): T {
  if (!known || known.length === 0) return value;
  const walk = (inner: unknown): unknown => {
    if (typeof inner === "string") return redactText(inner, known);
    if (Array.isArray(inner)) return inner.map(walk);
    if (isObject(inner)) {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(inner)) put(out, key, walk(item));
      return out;
    }
    return inner;
  };
  return walk(value) as T;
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
  // With a stack of its own, as `redact` decides, to 64 levels deep and 100,000 values: a payload
  // nested deep is no harm.
  const stack: [unknown, Schema | undefined, number][] = [[value, schema, 0]];
  let nodes = 0;
  while (stack.length > 0 && ++nodes <= 100_000) {
    const [inner, within, depth] = stack.pop() as [unknown, Schema | undefined, number];
    if (marksSecret(within)) {
      if (typeof inner === "string") found.push(inner);
      continue;
    }
    if (depth >= 64) continue;
    if (Array.isArray(inner)) {
      const items = isObject(within?.items) ? (within.items as Schema) : undefined;
      for (const item of inner) stack.push([item, items, depth + 1]);
    } else if (isObject(inner)) {
      if (Object.keys(inner).length === 1 && typeof inner.stored === "string") continue;
      const properties = isObject(within?.properties)
        ? (within.properties as Record<string, Schema>)
        : {};
      const extra = isObject(within?.additionalProperties)
        ? (within.additionalProperties as Schema)
        : undefined;
      for (const [key, item] of Object.entries(inner)) {
        if (isSecretKey(key) && item !== null && item !== undefined && item !== "") {
          if (typeof item === "string") found.push(item);
          continue;
        }
        stack.push([item, own(properties, key) ?? extra, depth + 1]);
      }
    }
  }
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
