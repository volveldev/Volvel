/**
 * The words of a confirmation name the record's columns between braces: `{number}` is a column
 * of the record, `{clinic}` a reference column, written as the name of the row it points to, and
 * `{clinic.code}` a column of that row. The served app fills them, the builder previews them,
 * the server reads the columns they name through a reference, and a page's check refuses one its
 * table does not have. All of them read them here.
 */

/** One `{column}` or `{reference.column}` in a text. */
export interface Placeholder {
  /** A column of the record. */
  column: string;
  /** For `{reference.column}`: the column of the row the reference points to. */
  through?: string;
}

const PLACEHOLDER = /\{([a-z][a-z0-9_]*)(?:\.([a-z][a-z0-9_]*))?\}/g;

/** What a placeholder is called where one name stands for it: `clinic`, or `clinic.code`. */
export const placeholderName = (one: Placeholder): string =>
  one.through === undefined ? one.column : `${one.column}.${one.through}`;

/** The placeholders of a text, in order, as many times as they are written. */
export function placeholdersOf(text: string): Placeholder[] {
  return [...text.matchAll(PLACEHOLDER)].map((found) => ({
    column: found[1] as string,
    ...(found[2] !== undefined ? { through: found[2] } : {}),
  }));
}

/** The text with each placeholder replaced by what `fill` says for it. */
export function fillPlaceholders(text: string, fill: (one: Placeholder) => string): string {
  return text.replace(PLACEHOLDER, (_all, column: string, through: string | undefined) =>
    fill({ column, ...(through !== undefined ? { through } : {}) }),
  );
}

/** The text cut at its placeholders: the words between them, and each placeholder in its place. */
export function splitPlaceholders(text: string): ({ text: string } | { field: Placeholder })[] {
  const parts: ({ text: string } | { field: Placeholder })[] = [];
  let last = 0;
  for (const found of text.matchAll(PLACEHOLDER)) {
    const at = found.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({
      field: {
        column: found[1] as string,
        ...(found[2] !== undefined ? { through: found[2] } : {}),
      },
    });
    last = at + found[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/**
 * The columns that placeholders read through each reference, anywhere in what is given (a page's
 * widgets, as JSON): `{clinic.code}` gives `clinic` → `code`.
 */
export function placeholderPaths(within: unknown): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  const text = JSON.stringify(within ?? null);
  for (const one of placeholdersOf(text)) {
    if (one.through === undefined) continue;
    const columns = found.get(one.column) ?? new Set<string>();
    columns.add(one.through);
    found.set(one.column, columns);
  }
  return found;
}
