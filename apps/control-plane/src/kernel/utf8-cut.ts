/**
 * Text cut to at most `max` bytes of UTF-8, never inside a character. The cut is found on the
 * bytes before they are read back as text, so it costs the length of the text. A U+FFFD that
 * was in the text itself is kept.
 */
export function cutUtf8(text: string, max: number): { text: string; cut: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return { text, cut: false };
  let end = Math.max(max, 0);
  // A byte of the form 10xxxxxx continues a character: the cut goes back to that character's start.
  while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString("utf8"), cut: true };
}
