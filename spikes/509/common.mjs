// Shared settings for the #509 code model prototype. Never merged.
import { readFileSync } from "node:fs";

export const ADMIN = "postgres://platform:platform@localhost:54329/platform";
export const DB = "research0110_509";
export const OWNER = `postgres://platform:platform@localhost:54329/${DB}`;
export const DATA_ROLE = "r509_data";
export const DATA = `postgres://${DATA_ROLE}:r509pw@localhost:54329/${DB}`;
export const TABLE_ID = "00000000-0000-7000-8000-000000000509";
export const SCHEMA = "ws_spike";
export const TABLE = "t_orders_feed";

export const q = (name) => `"${name.replaceAll('"', '""')}"`;

/** The bundle `volvel build` wrote, and its one code model. */
export function built() {
  const bundle = JSON.parse(
    readFileSync(new URL("./repo/.platform/bundle.json", import.meta.url), "utf8"),
  );
  const model = bundle.manifests.find(
    (m) => m.kind === "model" && m.body.language === "typescript",
  );
  return { bundle, model };
}

/** The platform's column types (`apply.ts` SQL_TYPE), by what a column's JSON Schema says. */
const SQL_TYPE = {
  integer: "bigint",
  number: "double precision",
  text: "text",
  boolean: "boolean",
  timestamp: "timestamptz",
  date: "date",
  uuid: "uuid",
  json: "jsonb",
};

/**
 * The one way a code model's declared output becomes columns: each property's JSON Schema, with
 * `null` taken out (a column may always be empty; a not_null test says otherwise), to a column type.
 * `{}` (what zod writes for z.date(), z.bigint(), z.unknown()) is refused here; the SDK is to write
 * dates and bigints as a format of their own (see the findings).
 */
export function columnOf(name, schema) {
  let s = schema;
  if (Array.isArray(s.anyOf)) {
    const rest = s.anyOf.filter((one) => one.type !== "null");
    if (rest.length === 1) s = rest[0];
    else return { name, type: "json" };
  }
  let type = s.type;
  if (Array.isArray(type)) {
    const rest = type.filter((one) => one !== "null");
    if (rest.length !== 1) return { name, type: "json" };
    type = rest[0];
  }
  if (type === "integer") return { name, type: "integer" };
  if (type === "number") return { name, type: "number" };
  if (type === "boolean") return { name, type: "boolean" };
  if (type === "string") {
    if (s.format === "date-time") return { name, type: "timestamp" };
    if (s.format === "date") return { name, type: "date" };
    if (s.format === "uuid") return { name, type: "uuid" };
    return { name, type: "text" };
  }
  if (type === "object" || type === "array") return { name, type: "json" };
  throw new Error(
    `\`${name}\` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array.`,
  );
}

/** The columns of the derived table, in the declared order (`x-order`). */
export function columnsOf(output) {
  const order = output["x-order"] ?? Object.keys(output.properties);
  return order.map((name) => {
    const c = columnOf(name, output.properties[name]);
    return { ...c, physical: `c_${name}`, sql: SQL_TYPE[c.type] };
  });
}
