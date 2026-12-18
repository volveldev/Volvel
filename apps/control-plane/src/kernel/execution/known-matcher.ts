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
}

/** A matcher for `values`, which must not be empty strings. */
export function knownMatcher(values: Iterable<string>): KnownMatcher {
  const sorted = [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let size = 1;
  for (const value of sorted) size += value.length;
  const first = new Int32Array(size);
  const count = new Int32Array(size);
  const char = new Uint16Array(size);
  const fail = new Int32Array(size);
  const longest = new Int32Array(size);
  let nodes = 1;
  // Each entry: a node, the values under it (sorted[lo..hi)), and its depth.
  const stack: number[] = [0, 0, sorted.length, 0];
  while (stack.length > 0) {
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
      stack.push(child, at, end, depth + 1);
      at = end;
    }
    count[node] = nodes - (first[node] as number);
  }
  const matcher = { first, count, char, fail, longest };
  const queue = new Int32Array(nodes);
  let head = 0;
  let tail = 1;
  while (head < tail) {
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
  // The masked spans, start and end (exclusive), in order and apart.
  const spans: number[] = [];
  let node = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    let to = step(matcher, node, code);
    while (to === -1 && node !== 0) {
      node = matcher.fail[node] as number;
      to = step(matcher, node, code);
    }
    node = to === -1 ? 0 : to;
    const length = matcher.longest[node] as number;
    if (length === 0) continue;
    let start = index + 1 - length;
    while (spans.length > 0 && (spans[spans.length - 1] as number) > start) {
      spans.pop();
      start = Math.min(start, spans.pop() as number);
    }
    spans.push(start, index + 1);
  }
  if (spans.length === 0) return text;
  let out = "";
  let kept = 0;
  for (let at = 0; at < spans.length; at += 2) {
    out += text.slice(kept, spans[at]) + mask;
    kept = spans[at + 1] as number;
  }
  return out + text.slice(kept);
}
