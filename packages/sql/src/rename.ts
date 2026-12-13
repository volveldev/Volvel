import { checkQuery } from "./parse.js";

/** One table name `renameTables` changed, where it was in the text (from 1). */
export interface RenamedTable {
  line: number;
  column: number;
  from: string;
  to: string;
}

/** The offset in `text` of a line and a column, both counted from 1, in characters. */
function offsetOf(text: string, line: number, column: number): number {
  let offset = 0;
  for (let at = 1; at < line; at += 1) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return -1;
    offset = next + 1;
  }
  return offset + column - 1;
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
  for (const read of checked.reads) {
    const to = moved.get(read.name);
    if (to === undefined) continue;
    const at = offsetOf(text, read.line, read.column);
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
  let sql = text;
  for (const edit of edits.sort((a, b) => b.at - a.at)) {
    sql = sql.slice(0, edit.at) + edit.to + sql.slice(edit.at + edit.length);
  }
  return { sql, renamed };
}
