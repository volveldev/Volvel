/** Where a table, or a function that gives rows, comes next: after FROM, JOIN or LATERAL. */
export const TABLE_NEXT = /\b(from|join|lateral)\s+$/i;

/**
 * The functions a query may name that give rows, and so are written after FROM, JOIN or LATERAL:
 * `cross join lateral jsonb_to_recordset(o.payload -> 'lines') as l(sku text, quantity int)`.
 */
const ROW_FUNCTIONS = new Set([
  "jsonb_to_recordset",
  "jsonb_to_record",
  "json_to_recordset",
  "json_to_record",
  "jsonb_array_elements",
  "jsonb_array_elements_text",
  "json_array_elements",
  "json_array_elements_text",
  "jsonb_each",
  "jsonb_each_text",
  "json_each",
  "json_each_text",
  "jsonb_object_keys",
  "json_object_keys",
  "jsonb_path_query",
  "generate_series",
  "unnest",
  "regexp_split_to_table",
  "string_to_table",
]);

/**
 * The functions that give rows to offer at the end of `before`, the query up to the cursor: those
 * of the workspace's function list, after FROM, JOIN or LATERAL; elsewhere none.
 */
export function rowFunctionsAt(before: string, functions: readonly string[]): string[] {
  if (!TABLE_NEXT.test(before)) return [];
  return functions.filter((name) => ROW_FUNCTIONS.has(name));
}
