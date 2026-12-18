/** Small readings of text, each linear in the length of the text. */

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/**
 * The parts of `export { a as b }` and `import { a as b }`: the text split at each `as` that has
 * white space before and after it, and that white space taken off. Linear in the length of the text.
 */
export function splitAs(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf("as", from);
    if (at === -1) break;
    from = at + 1;
    if (at - 1 < start || !isSpace(text[at - 1]) || !isSpace(text[at + 2])) continue;
    let before = at - 1;
    while (before > start && isSpace(text[before - 1])) before--;
    let after = at + 2;
    while (isSpace(text[after])) after++;
    pieces.push(text.slice(start, before));
    start = after;
    from = after;
  }
  pieces.push(text.slice(start));
  return pieces;
}

/**
 * A type checker's message without the ` (at 12-18)` at its end. Linear in the length of the
 * message.
 */
export function withoutRange(message: string): string {
  if (!message.endsWith(")")) return message;
  const at = message.lastIndexOf("(at ");
  if (at === -1 || !/^\d+-\d+$/.test(message.slice(at + "(at ".length, -1))) return message;
  return message.slice(0, at).trimEnd();
}
