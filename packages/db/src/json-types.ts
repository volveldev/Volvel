import pg from "pg";

/** Makes a value of the JSON text a database sent. Left out where it is an option: `JSON.parse`. */
export type JsonReader = (text: string) => unknown;

/** Postgres's `json` and `jsonb`. */
const JSON_TYPES = new Set([114, 3802]);

/**
 * How a pool reads what Postgres sends: as `pg` does, with JSON read by `readJson`. A caller that
 * must see the text of a row's JSON (#1160) sees it here, and not by `::text` in its statement:
 * that has Postgres write out and sort the text of every row to give one page.
 */
export function typesWith(readJson: JsonReader = JSON.parse): pg.CustomTypesConfig {
  return {
    getTypeParser: ((type: number, format?: "text" | "binary") =>
      JSON_TYPES.has(type) && format !== "binary"
        ? readJson
        : pg.types.getTypeParser(type, format as "text")) as typeof pg.types.getTypeParser,
  };
}
