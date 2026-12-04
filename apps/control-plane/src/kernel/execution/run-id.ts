import { isId, sql } from "@volvel/db";

type RawBuilder<T> = ReturnType<typeof sql<T>>;

/** The lowest and highest UUIDs that start with these hex digits, for a range on the key. */
function idRange(prefix: string): [string, string] | undefined {
  const hex = prefix.toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{8,32}$/.test(hex)) return undefined;
  const form = (digits: string) =>
    `${digits.slice(0, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}-${digits.slice(20, 32)}`;
  return [form(hex.padEnd(32, "0")), form(hex.padEnd(32, "f"))];
}

/** Whether what was typed could be some of a run's ID: hex digits and dashes, 8 or more. */
export function looksLikeRunId(typed: string): boolean {
  const q = typed.trim().toLowerCase();
  return isId(q) || idRange(q) !== undefined || /^[0-9a-f]{8}$/.test(q);
}

/**
 * A run found by what people see of its ID, in every search that takes one: the whole ID, its
 * first 8 or more characters, or the last 8 that the list of runs shows. Undefined when what was
 * typed cannot be any of these. `column` is the run's `id`, qualified as the query needs it.
 * The palette's search, Runs' search and cancelling what Runs' search shows all use it, so a run
 * found by one is found by the others.
 */
export function runIdMatch(column: string, typed: string): RawBuilder<boolean> | undefined {
  const q = typed.trim().toLowerCase();
  const id = sql.ref(column);
  if (isId(q)) return sql<boolean>`${id} = ${q}::uuid`;
  const options: RawBuilder<boolean>[] = [];
  const range = idRange(q);
  if (range) options.push(sql<boolean>`${id} between ${range[0]}::uuid and ${range[1]}::uuid`);
  if (/^[0-9a-f]{8}$/.test(q)) options.push(sql<boolean>`right(${id}::text, 8) = ${q}`);
  if (options.length === 0) return undefined;
  return sql<boolean>`(${sql.join(options, sql` or `)})`;
}
