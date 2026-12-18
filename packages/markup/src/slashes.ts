/**
 * Slashes at the ends of a path or an address, taken off with a loop: linear in the length of
 * the text.
 */

const SLASH = 47; // "/"

/** The text without the slashes at its end: `a/b//` is `a/b`. */
export function trimTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === SLASH) end--;
  return end === text.length ? text : text.slice(0, end);
}

/** The text without the slashes at either end: `//a/b/` is `a/b`. */
export function trimSlashes(text: string): string {
  let start = 0;
  while (start < text.length && text.charCodeAt(start) === SLASH) start++;
  let end = text.length;
  while (end > start && text.charCodeAt(end - 1) === SLASH) end--;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}
