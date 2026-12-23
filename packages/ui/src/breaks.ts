/** Whether a text has a line break, which a box of one line drops without a word. */
export const hasBreaks = (text: string | undefined): boolean => /[\r\n]/.test(text ?? "");

/** A text box gives every line break as `\n`: a text that held `\r\n` gets its own back. */
export function withItsBreaks(text: string, held: unknown): string {
  const own = typeof held === "string" && /\r\n/.test(held) && !/(^|[^\r])\n/.test(held);
  return own ? text.replace(/\r?\n/g, "\r\n") : text;
}
