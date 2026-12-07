/** The platform's column types: a column of another type is read as text (`selected`). */
export const PLATFORM_TYPES = new Set([
  "text",
  "integer",
  "number",
  "boolean",
  "timestamp",
  "date",
  "json",
  "uuid",
  "reference",
  "file",
  "enum",
  "enum_list",
]);
