/**
 * Whether the last line of `text` holds `head`, then at least `between` characters, and ends with
 * `tail`: what `/head.{between,}tail$/` tests. Found with `indexOf` in one pass, so a long text
 * costs its length.
 */
export function lastLineHas(text: string, head: string, tail: string, between = 0): boolean {
  if (!text.endsWith(tail)) return false;
  const lineStart =
    Math.max(
      text.lastIndexOf("\n"),
      text.lastIndexOf("\r"),
      text.lastIndexOf("\u2028"),
      text.lastIndexOf("\u2029"),
    ) + 1;
  const at = text.indexOf(head, lineStart);
  return at !== -1 && at + head.length + between <= text.length - tail.length;
}
