/**
 * Finds many known values in a text in one pass (Aho–Corasick). The values are put in a tree of
 * their characters once; the text is then read once, whatever the number of values. Masking each
 * value in turn instead costs the number of values times the length of the text.
 *
 * The tree is kept in typed arrays: a node's children are next to each other, sorted by their
 * character, so a step is a binary search.
 */
export interface KnownMatcher {
  readonly first: Int32Array;
  readonly count: Int32Array;
  readonly char: Uint16Array;
  readonly fail: Int32Array;
  /** The length of the longest value that ends at the node, 0 for none. */
  readonly longest: Int32Array;
  /** How many characters of a value the node stands for: 0 at the root. */
  readonly depth: Int32Array;
}

/** How many steps of a build are taken between two checks of the time (`knownMatcherAsync`). */
const STEPS = 4096;
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Makes a matcher, stopping (`yield`) every `STEPS` steps or so: sorting the values in parts and
 * merging them, putting them in the tree, and linking each node to where a match goes on.
 */
function* build(values: Iterable<string>): Generator<void, KnownMatcher> {
  // Sorted a part at a time, then the parts merged two by two.
  let runs: string[][] = [];
  let part: string[] = [];
  for (const value of new Set(values)) {
    part.push(value);
    if (part.length === STEPS) {
      runs.push(part.sort(byCode));
      part = [];
      yield;
    }
  }
  if (part.length > 0) runs.push(part.sort(byCode));
  while (runs.length > 1) {
    const merged: string[][] = [];
    for (let index = 0; index < runs.length; index += 2) {
      const a = runs[index] as string[];
      const b = runs[index + 1];
      if (!b) {
        merged.push(a);
        continue;
      }
      const out: string[] = [];
      let i = 0;
      let j = 0;
      while (i < a.length || j < b.length) {
        out.push(
          j >= b.length || (i < a.length && (a[i] as string) < (b[j] as string))
            ? (a[i++] as string)
            : (b[j++] as string),
        );
        if (out.length % STEPS === 0) yield;
      }
      merged.push(out);
    }
    runs = merged;
  }
  const sorted = runs[0] ?? [];
  let size = 1;
  for (const value of sorted) size += value.length;
  const first = new Int32Array(size);
  const count = new Int32Array(size);
  const char = new Uint16Array(size);
  const fail = new Int32Array(size);
  const longest = new Int32Array(size);
  const depthOf = new Int32Array(size);
  let nodes = 1;
  let steps = 0;
  // Each entry: a node, the values under it (sorted[lo..hi)), and its depth.
  const stack: number[] = [0, 0, sorted.length, 0];
  while (stack.length > 0) {
    if (++steps % STEPS === 0) yield;
    const depth = stack.pop() as number;
    const hi = stack.pop() as number;
    let lo = stack.pop() as number;
    const node = stack.pop() as number;
    while (lo < hi && (sorted[lo] as string).length === depth) {
      longest[node] = depth;
      lo++;
    }
    if (lo >= hi) continue;
    first[node] = nodes;
    for (let at = lo; at < hi; ) {
      const code = (sorted[at] as string).charCodeAt(depth);
      let end = at + 1;
      while (end < hi && (sorted[end] as string).charCodeAt(depth) === code) end++;
      const child = nodes++;
      char[child] = code;
      depthOf[child] = depth + 1;
      stack.push(child, at, end, depth + 1);
      at = end;
    }
    count[node] = nodes - (first[node] as number);
  }
  const matcher = { first, count, char, fail, longest, depth: depthOf };
  const queue = new Int32Array(nodes);
  let head = 0;
  let tail = 1;
  while (head < tail) {
    if (++steps % STEPS === 0) yield;
    const node = queue[head++] as number;
    const end = (first[node] as number) + (count[node] as number);
    for (let child = first[node] as number; child < end; child++) {
      if (node !== 0) {
        let back = fail[node] as number;
        let to = step(matcher, back, char[child] as number);
        while (to === -1 && back !== 0) {
          back = fail[back] as number;
          to = step(matcher, back, char[child] as number);
        }
        fail[child] = to === -1 ? 0 : to;
      }
      if (longest[child] === 0) longest[child] = longest[fail[child] as number] as number;
      queue[tail++] = child;
    }
  }
  return matcher;
}

/** A matcher for `values`, which must not be empty strings. */
export function knownMatcher(values: Iterable<string>): KnownMatcher {
  const steps = build(values);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** The longest the event loop is held at a time while a matcher is made. */
export const BUILD_SLICE_MS = 10;

/**
 * A matcher for `values`, made in slices of about `BUILD_SLICE_MS`, so a large one (a workspace
 * of thousands of secrets) never holds the event loop for long.
 */
export async function knownMatcherAsync(values: Iterable<string>): Promise<KnownMatcher> {
  const steps = build(values);
  let since = performance.now();
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    if (performance.now() - since >= BUILD_SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      since = performance.now();
    }
  }
}

function step(matcher: KnownMatcher, node: number, code: number): number {
  let lo = matcher.first[node] as number;
  let hi = lo + (matcher.count[node] as number) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = matcher.char[mid] as number;
    if (at === code) return mid;
    if (at < code) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * The text with every place a value covers replaced by `mask`. Values that overlap are masked
 * as one; values side by side are masked each on its own.
 */
export function maskKnown(text: string, matcher: KnownMatcher, mask: string): string {
  const spans = knownSpans(text, matcher);
  if (spans.length === 0) return text;
  let out = "";
  let kept = 0;
  for (let at = 0; at < spans.length; at += 2) {
    out += text.slice(kept, spans[at]) + mask;
    kept = spans[at + 1] as number;
  }
  return out + text.slice(kept);
}

/** Where the matcher goes from `node` on `code`, following fail links where it has no step. */
function advance(matcher: KnownMatcher, from: number, code: number): number {
  let node = from;
  let to = step(matcher, node, code);
  while (to === -1 && node !== 0) {
    node = matcher.fail[node] as number;
    to = step(matcher, node, code);
  }
  return to === -1 ? 0 : to;
}

/**
 * How many characters at the end of a text could still be the start of a value: the longest end
 * of it that begins some value. A value found later starts no earlier than this.
 */
export function knownDepth(text: string, matcher: KnownMatcher): number {
  let node = 0;
  for (let index = 0; index < text.length; index++) {
    node = advance(matcher, node, text.charCodeAt(index));
  }
  return matcher.depth[node] as number;
}

/**
 * The places values cover in a text: start and end (exclusive) of each, in order and apart.
 * Values that overlap are one place.
 */
export function knownSpans(text: string, matcher: KnownMatcher): number[] {
  const spans: number[] = [];
  let node = 0;
  for (let index = 0; index < text.length; index++) {
    node = advance(matcher, node, text.charCodeAt(index));
    const length = matcher.longest[node] as number;
    if (length === 0) continue;
    let start = index + 1 - length;
    while (spans.length > 0 && (spans[spans.length - 1] as number) > start) {
      spans.pop();
      start = Math.min(start, spans.pop() as number);
    }
    spans.push(start, index + 1);
  }
  return spans;
}
