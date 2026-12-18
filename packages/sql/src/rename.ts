import { checkQuery } from "./parse.js";

/** One table name `renameTables` changed, where it was in the text (from 1). */
export interface RenamedTable {
  line: number;
  column: number;
  from: string;
  to: string;
}

/** Where each line of `text` starts, in characters: the first line's at 0. Found once. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
    starts.push(at + 1);
  }
  return starts;
}

/** The offset of a line and a column, both counted from 1, in characters. */
function offsetOf(starts: readonly number[], line: number, column: number): number {
  const start = starts[line - 1];
  return start === undefined ? -1 : start + column - 1;
}

/** A table's name as SQL writes it: in double quotes, with a quote in it doubled. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * A query with each table it reads by a moved path renamed to the path it moves to, changed at
 * the line and column the parser gives for each name (`TableRead`), so that the rest of the text,
 * its spacing and its comments, stays as it was typed. A name the query defines itself (WITH) is
 * not a table and is left alone. Throws `QueryRefused` when the text cannot be read as a query.
 */
export async function renameTables(
  text: string,
  moved: ReadonlyMap<string, string>,
  options: { defined?: ReadonlySet<string> } = {},
): Promise<{ sql: string; renamed: RenamedTable[] }> {
  const checked = await checkQuery(text, {
    schema: "q",
    tables: new Set(),
    anyTable: true,
    ...(options.defined ? { defined: options.defined } : {}),
  });
  const renamed: RenamedTable[] = [];
  const edits: { at: number; length: number; to: string }[] = [];
  const starts = lineStarts(text);
  for (const read of checked.reads) {
    const to = moved.get(read.name);
    if (to === undefined) continue;
    const at = offsetOf(starts, read.line, read.column);
    if (at < 0) continue;
    const written = text.startsWith(quoted(read.name), at)
      ? quoted(read.name)
      : text.startsWith(read.name, at)
        ? read.name
        : undefined;
    if (written === undefined) continue;
    edits.push({ at, length: written.length, to: quoted(to) });
    renamed.push({ line: read.line, column: read.column, from: read.name, to });
  }
  // The text between the edits and the edits themselves, joined once.
  const pieces: string[] = [];
  let from = 0;
  for (const edit of edits.sort((a, b) => a.at - b.at)) {
    if (edit.at < from) continue;
    pieces.push(text.slice(from, edit.at), edit.to);
    from = edit.at + edit.length;
  }
  pieces.push(text.slice(from));
  return { sql: pieces.join(""), renamed };
}
