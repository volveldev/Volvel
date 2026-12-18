/**
 * Words put into Markdown that a person reads (a card of the assistant, a model's problems, the
 * deploy review's notes), made so a name or value in them is shown as it is: it draws no link,
 * emphasis, code or line of its own, whatever it holds. One place, so the control plane, the SQL
 * package and the console escape alike.
 */

/** Line breaks, tabs and other control characters, which a sentence on a card holds as spaces. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds
const BREAKS = /[\u0000-\u001f\u007f\u2028\u2029]+/g;

/** A letter or a digit: an underscore between two of them starts no emphasis. */
const WORD = /[\p{L}\p{N}]/u;

/**
 * Text as Markdown shows it, mark for mark: on one line, so it starts no heading, list, quote or
 * table, and with each mark escaped that could start something inline: code, emphasis, a link,
 * a picture or a component (each opens with `[`), an autolink, an entity or a strikethrough.
 */
export const literal = (text: string): string =>
  text
    .replace(BREAKS, " ")
    .replace(/[\\`*_[<&~]/g, (mark: string, at: number, all: string) =>
      mark === "_" && WORD.test(all[at - 1] ?? "") && WORD.test(all[at + 1] ?? "")
        ? mark
        : `\\${mark}`,
    );

/** A code span that holds `text` whole, on one line, whatever backticks it has. */
export function codeSpan(text: string): string {
  const one = text.replace(BREAKS, " ");
  const longest = Math.max(0, ...(one.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  // A space inside each fence keeps a backtick at either end apart from it; one space is taken
  // off each end when it is drawn.
  const pad = one.startsWith("`") || one.endsWith("`") || one.startsWith(" ") ? " " : "";
  return `${fence}${pad}${one}${pad}${fence}`;
}
