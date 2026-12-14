/**
 * The one way Volvel matches what a person types against names, paths and short texts: the
 * console's list searches, the command palette and the server's searches all use it, so the same
 * words find the same things everywhere. It imports nothing.
 *
 * A word is matched with Jaro-Winkler similarity on folded text (no case, no accents), so a typo
 * or a near spelling still finds: "invoce" finds `flows/invoice`. An exact part of the text always
 * ranks above a near spelling, so what was found before a typo was forgiven still comes first.
 *
 * - A text is matched whole and by its parts: the pieces between `/`, `.`, `_`, `-`, `:`, `@` and
 *   spaces, so `invoice` matches `flows/invoice` as well as `invoice` does.
 * - A query of several words needs every word to match, each in some field.
 * - A word shorter than {@link FUZZY_MIN_LENGTH} matches only as an exact part, and so does a word
 *   with a digit: `person250` does not find `person251`.
 */

/** How much a shared start raises the Jaro similarity (Winkler's `p`). */
export const PREFIX_SCALE = 0.1;
/** The most characters of a shared start that count (Winkler's `l`). */
export const PREFIX_LIMIT = 4;
/**
 * The least similarity a word needs to count as a match. Tuned on Fernhill's names: at 0.85
 * "invoce" finds `invoice`, "flws" finds `flows` and "custmer" finds `customers`, while "flow"
 * does not find `fold` (0.83) or "order" `other` (0.79).
 */
export const MATCH_THRESHOLD = 0.85;
/** The shortest word matched by similarity; a shorter one must appear as it is typed. */
export const FUZZY_MIN_LENGTH = 3;

/** What an exact part of the text scores at the least: above any near spelling, which is below 1. */
const EXACT = 1;

/** What splits a text into the parts a word is matched against: `·` as a path is shown, too. */
const PARTS = /[\s/._:@\\\u00b7-]+/;
/** A word of only separators, such as the `·` of `quote · lines`, asks for nothing. */
const ONLY_PARTS = /^[\s/._:@\\\u00b7-]+$/;

/**
 * Text without case or accents: "Café" and "cafe" are the same. Accents are dropped by splitting
 * each letter from its marks (NFD) and keeping the letter.
 */
export function fold(text: string): string {
  // Plain ASCII, the common case, needs no normalizing.
  return BEYOND_ASCII.test(text) ? foldWithMap(text).text : text.toLowerCase();
}

/** A character past plain printable ASCII, which may carry an accent. */
const BEYOND_ASCII = /[^\u0020-\u007e]/;

/** The folded text, and for each of its characters the index in the original it came from. */
function foldWithMap(text: string): { text: string; from: number[] } {
  let out = "";
  const from: number[] = [];
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    const code = char.charCodeAt(0);
    const folded =
      code < 128
        ? char.toLowerCase()
        : char.normalize("NFD").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    out += folded;
    for (let k = 0; k < folded.length; k++) from.push(at);
  }
  return { text: out, from };
}

/** The Jaro similarity of two texts, as they are (no folding): 1 the same, 0 nothing shared. */
export function jaro(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  return jaroOf(a, b);
}

// Which characters of each text matched, reused from one comparison to the next, so ranking a
// long list allocates nothing per pair.
let seenA = new Uint8Array(64);
let seenB = new Uint8Array(64);

/**
 * The Jaro similarity of `a` and the first `bLength` characters of `b`; afterwards `seenB` marks
 * the characters of `b` that matched.
 */
function jaroOf(a: string, b: string, bLength = b.length): number {
  if (seenA.length < a.length) seenA = new Uint8Array(a.length * 2);
  if (seenB.length < bLength) seenB = new Uint8Array(bLength * 2);
  seenA.fill(0, 0, a.length);
  seenB.fill(0, 0, bLength);
  const window = Math.max(0, Math.floor(Math.max(a.length, bLength) / 2) - 1);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - window);
    const end = Math.min(i + window + 1, bLength);
    const char = a.charCodeAt(i);
    for (let j = start; j < end; j++) {
      if (seenB[j] || b.charCodeAt(j) !== char) continue;
      seenA[i] = 1;
      seenB[j] = 1;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;
  let half = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!seenA[i]) continue;
    while (!seenB[k]) k++;
    if (a.charCodeAt(i) !== b.charCodeAt(k)) half++;
    k++;
  }
  return (matches / a.length + matches / bLength + (matches - half / 2) / matches) / 3;
}

/** How many characters two texts start with alike, up to {@link PREFIX_LIMIT}. */
function prefixOf(a: string, b: string, bLength = b.length): number {
  let prefix = 0;
  const most = Math.min(PREFIX_LIMIT, a.length, bLength);
  while (prefix < most && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
  return prefix;
}

const winkler = (similarity: number, prefix: number) =>
  similarity + prefix * PREFIX_SCALE * (1 - similarity);

/**
 * The Jaro-Winkler similarity of two texts, as they are (no folding): the Jaro similarity raised
 * for a shared start of up to {@link PREFIX_LIMIT} characters by {@link PREFIX_SCALE}.
 * MARTHA and MARHTA give 0.961; DIXON and DICKSONX 0.813.
 */
export function jaroWinkler(a: string, b: string): number {
  return winkler(jaro(a, b), prefixOf(a, b));
}

/**
 * The Jaro-Winkler similarity when it can reach {@link MATCH_THRESHOLD}, else 0. The lengths alone
 * cap it: at best every character of the shorter text matches, in order. A pair that cannot
 * reach the threshold is not compared, which keeps a long list fast.
 */
function nearness(word: string, text: string, length = text.length): number {
  if (word.length === 0 || length === 0) return 0;
  const prefix = prefixOf(word, text, length);
  const shorter = Math.min(word.length, length);
  const most = (shorter / word.length + shorter / length + 1) / 3;
  if (winkler(most, prefix) < MATCH_THRESHOLD) return 0;
  return winkler(jaroOf(word, text, length), prefix);
}

/** A text folded once, with its parts, so a long list is not folded again for every word. */
interface Prepared {
  text: string;
  /** The folded text's parts, each with where it starts in the folded text. */
  parts: { text: string; at: number }[];
}

// Texts prepared before, as a list is searched again with each key typed. Emptied when it grows
// past what a few long lists need.
const prepared = new Map<string, Prepared>();
const PREPARED_MOST = 50_000;

function prepare(text: string): Prepared {
  const known = prepared.get(text);
  if (known) return known;
  if (prepared.size >= PREPARED_MOST) prepared.clear();
  const made = prepareOnce(text);
  prepared.set(text, made);
  return made;
}

function prepareOnce(text: string): Prepared {
  const folded = fold(text);
  const parts: Prepared["parts"] = [];
  let at = 0;
  for (const piece of folded.split(PARTS)) {
    const where = folded.indexOf(piece, at);
    if (piece) parts.push({ text: piece, at: where });
    at = where + piece.length;
  }
  return { text: folded, parts };
}

/** The words of a query, folded. */
export function wordsOf(query: string): string[] {
  return fold(query)
    .split(/\s+/)
    .filter((word) => word !== "" && !ONLY_PARTS.test(word));
}

// A word's nearness to each part it met, as the same parts (folders, common words) come again and
// again down a list. Emptied when it grows past what a few long lists need.
const near = new Map<string, Map<string, number>>();
let nearSize = 0;
const NEAR_MOST = 200_000;

/** How near a word is to one part: as a whole, or as much of it as a word still being typed. */
function partNearness(word: string, part: string): number {
  let known = near.get(word);
  const found = known?.get(part);
  if (found !== undefined) return found;
  let value = nearness(word, part);
  // A word still being typed is compared with as much of a longer part.
  if (part.length > word.length + 1) value = Math.max(value, nearness(word, part, word.length + 1));
  if (nearSize >= NEAR_MOST) {
    near.clear();
    nearSize = 0;
    known = undefined;
  }
  if (!known) {
    known = new Map();
    near.set(word, known);
  }
  known.set(part, value);
  nearSize++;
  return value;
}

/**
 * How well one folded word matches a prepared text: 0 for no match, below 1 for a near spelling
 * (at least {@link MATCH_THRESHOLD}), and 1 or more for an exact part, more for a better place.
 */
const DIGIT = /\d/;

function wordScore(word: string, text: Prepared): number {
  if (text.text === "") return 0;
  const at = text.text.indexOf(word);
  if (at >= 0) {
    // Where the word is: the whole text, a whole part, the start of the text, a part's start.
    const whole = text.text === word;
    const part = text.parts.some((one) => one.text === word);
    const start = at === 0;
    const partStart = text.parts.some((one) => one.text.startsWith(word));
    const place = whole ? 0.9 : part ? 0.8 : start ? 0.7 : partStart ? 0.6 : 0.4;
    // Of two texts the word starts, the shorter is the closer match.
    return EXACT + place + 0.09 * (word.length / text.text.length);
  }
  // A word with separators is matched nearly by its own parts (`wordOrPartsScore`), not whole.
  // A word with a digit is a number or a name with one (`person250`, `v2`, `2026`): another
  // number is not a misspelling of it, so it matches only as typed.
  if (word.length < FUZZY_MIN_LENGTH || PARTS.test(word) || DIGIT.test(word)) return 0;
  // Matched by part only: a whole path compared at once is near any other with the same start.
  let best = 0;
  for (const part of text.parts) best = Math.max(best, partNearness(word, part.text));
  if (best < MATCH_THRESHOLD) return 0;
  // Of two near spellings as close, the shorter text first.
  return Math.min(best, 0.999) - 0.001 * (Math.min(text.text.length, 100) / 100);
}

/**
 * A word that holds separators, such as `flws/invoce`, also matches when each of its own parts
 * does: the mean of theirs, as for a query of several words.
 */
function wordOrPartsScore(word: string, text: Prepared): number {
  const own = wordScore(word, text);
  if (own >= EXACT || !PARTS.test(word)) return own;
  const pieces = word.split(PARTS).filter(Boolean);
  if (pieces.length < 2) return own;
  let total = 0;
  for (const piece of pieces) {
    const one = wordScore(piece, text);
    if (one === 0) return own;
    total += one;
  }
  // Below an exact match of the word as typed, whatever its parts scored.
  return Math.max(own, Math.min(total / pieces.length, 0.999));
}

/**
 * How well a query matches a text: 0 for no match; otherwise the mean of its words' scores, where a
 * word found exactly scores 1 or more and a near spelling less than 1. Every word must match.
 * An empty query matches everything with 1.
 */
export function score(query: string, text: string): number {
  return scoreWords(wordsOf(query), [prepare(text)]);
}

function scoreWords(
  words: string[],
  texts: Prepared[],
  weights?: readonly number[] | undefined,
): number {
  if (words.length === 0) return 1;
  let total = 0;
  for (const word of words) {
    let best = 0;
    texts.forEach((text, at) => {
      best = Math.max(best, wordOrPartsScore(word, text) * (weights?.[at] ?? 1));
    });
    if (best === 0) return 0;
    total += best;
  }
  return total / words.length;
}

/** What an item is searched by: its own keys, or functions that read a text from it. */
export type Field<T> = (T extends object ? keyof T : never) | ((item: T) => unknown);

const textOf = <T>(item: T, field: Field<T>): string => {
  const value =
    typeof field === "function"
      ? (field as (item: T) => unknown)(item)
      : (item as Record<PropertyKey, unknown>)[field as PropertyKey];
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.filter((one) => one != null).join(" ");
  return String(value);
};

/**
 * A matcher for one query, to be asked of many items: the query is folded once. Gives each item's
 * score, 0 for no match. `weights`, one for each field, scales what a match in that field scores
 * (1 when left out): a word counts for the field where it scores most once weighed.
 */
export function matcher<T>(
  query: string,
  fields: readonly Field<T>[],
  weights?: readonly number[],
): (item: T) => number {
  const words = wordsOf(query);
  if (words.length === 0) return () => 1;
  return (item) =>
    scoreWords(
      words,
      fields.map((field) => prepare(textOf(item, field))),
      weights,
    );
}

/**
 * The items that match a query, best first; of two that score the same, the one first in `items`
 * first. For a list shown as search results. An empty query gives every item in its order.
 */
export function rank<T>(
  query: string,
  items: readonly T[],
  fields: readonly Field<T>[],
  weights?: readonly number[],
): T[] {
  const scoreOf = matcher(query, fields, weights);
  if (wordsOf(query).length === 0) return [...items];
  const scored: { item: T; score: number; at: number }[] = [];
  items.forEach((item, at) => {
    const score = scoreOf(item);
    if (score > 0) scored.push({ item, score, at });
  });
  scored.sort((a, b) => b.score - a.score || a.at - b.at);
  return scored.map((one) => one.item);
}

/**
 * How much a match in the title of a folder that a thing is in counts, beside a match in the
 * thing's own title or its path, which count the same (decision 0031, section 11). Less, so that
 * "inventory" finds the folder titled Inventory first, then what is in it: the folder matches by
 * its own title and path (1.99), `inventory/reorder` by a part of its path (1.85), and a thing
 * found only by its folder's title scores at most 1.99 × 0.8 = 1.59.
 */
export const FOLDER_TITLE_WEIGHT = 0.8;

/** A thing in the workspace's folders, as search finds it (decision 0031, section 11). */
export interface Placed {
  /** Its own title, when it has one. */
  title?: string | null | undefined;
  /** Its path; a folder's own path for a folder. */
  path: string;
  /** The titles of the folders it is in, from the top, joined by spaces. */
  folderTitles?: string | null | undefined;
}

const PLACED_WEIGHTS = [1, 1, FOLDER_TITLE_WEIGHT];
const placedFields = <T>(place: (item: T) => Placed): Field<T>[] => [
  (item) => place(item).title,
  (item) => place(item).path,
  (item) => place(item).folderTitles,
];

/**
 * The one rule for finding things in folders, for every search that shows them (POLISH-002): a
 * title and a path weigh the same, and the titles of the folders it is in weigh
 * {@link FOLDER_TITLE_WEIGHT}. Gives a thing's score, 0 for no match.
 */
export function placedMatcher<T>(query: string, place: (item: T) => Placed): (item: T) => number {
  return matcher(query, placedFields(place), PLACED_WEIGHTS);
}

/** The things that match a query by {@link placedMatcher}, best first, as {@link rank} orders. */
export function rankPlaced<T>(query: string, items: readonly T[], place: (item: T) => Placed): T[] {
  return rank(query, items, placedFields(place), PLACED_WEIGHTS);
}

/**
 * The items that match a query, in their own order. For a list filtered in place, which keeps the
 * order it is sorted in and only drops what does not match.
 */
export function filter<T>(query: string, items: readonly T[], fields: readonly Field<T>[]): T[] {
  if (wordsOf(query).length === 0) return [...items];
  const scoreOf = matcher(query, fields);
  return items.filter((item) => scoreOf(item) > 0);
}

/** Whether a query matches a text: every word, exactly or nearly. */
export function matches(query: string, ...texts: (string | null | undefined)[]): boolean {
  return (
    scoreWords(
      wordsOf(query),
      texts.map((one) => prepare(one ?? "")),
    ) > 0
  );
}

/**
 * Where in a text a query matched, to mark it: ranges of the original text, `[start, end)`, in
 * order and not overlapping. An exact part is marked whole; for a near spelling, the characters
 * of the closest part that the word shares.
 */
export function matchRanges(query: string, text: string): [number, number][] {
  const words = wordsOf(query);
  if (words.length === 0 || text === "") return [];
  const { text: folded, from } = foldWithMap(text);
  const own = prepare(text);
  const marked = new Array<boolean>(folded.length).fill(false);
  // A word with separators not found as it is typed is marked by its parts.
  const pieces = words.flatMap((word) =>
    folded.includes(word) ? [word] : word.split(PARTS).filter(Boolean),
  );
  for (const word of pieces) {
    let at = folded.indexOf(word);
    if (at >= 0) {
      while (at >= 0) {
        for (let i = at; i < at + word.length; i++) marked[i] = true;
        at = folded.indexOf(word, at + word.length);
      }
      continue;
    }
    if (word.length < FUZZY_MIN_LENGTH) continue;
    let best: { score: number; part: { text: string; at: number } } | undefined;
    for (const part of own.parts) {
      const value = partNearness(word, part.text);
      if (value >= MATCH_THRESHOLD && (!best || value > best.score)) best = { score: value, part };
    }
    if (!best) continue;
    jaroOf(word, best.part.text);
    for (let i = 0; i < best.part.text.length; i++) {
      if (seenB[i]) marked[best.part.at + i] = true;
    }
  }
  const ranges: [number, number][] = [];
  for (let i = 0; i < folded.length; i++) {
    if (!marked[i]) continue;
    const start = from[i] as number;
    let j = i;
    while (j + 1 < folded.length && marked[j + 1]) j++;
    const end = (from[j] as number) + 1;
    const last = ranges.at(-1);
    if (last && last[1] >= start) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
    i = j;
  }
  return ranges;
}
