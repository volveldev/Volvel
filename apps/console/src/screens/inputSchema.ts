/**
 * A manual start's input as a form of fields, and back. A schema is a form's rows when it is an
 * object of plainly typed properties. What the form does not edit (a pattern, `$schema`,
 * `exclusiveMinimum`) is kept on its property or at the top, so a round trip loses nothing;
 * a choice of shapes, a nested object or a reference is the JSON box's alone, and `fieldsOf`
 * says which part it could not show.
 *
 * The rows are in the schema's `x-order`, then any field it does not name: a deployed schema is
 * stored as jsonb, which keeps no order of keys. The schema the rows make says their order so.
 */

import { FIELD_ORDER, orderedNames } from "@volvel/widgets/schema-order";

export type FieldType = "string" | "number" | "integer" | "boolean";

export interface SchemaRow {
  name: string;
  type: FieldType;
  required: boolean;
  description: string;
  /** What the field is called on the Start form, when that is not its name. */
  title: string;
  /** The shortest text, or the smallest number. */
  min: number | undefined;
  /** The longest text, or the largest number. */
  max: number | undefined;
  /** What a text is: `date`, `email`, `uuid`. Only on text. */
  format: string | undefined;
  /** The values a text may take (`enum`), when it is a pick from a list. */
  options: string[] | undefined;
  /** What the form does not edit and keeps as it was: a pattern, a default, `exclusiveMinimum`. */
  extras: Record<string, unknown>;
}

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: "string", label: "Text" },
  { value: "number", label: "Number" },
  { value: "integer", label: "Whole number" },
  { value: "boolean", label: "Yes or no" },
];

/** What the form edits on a property. Every other key is kept as it is, unless it is in `UNDRAWN`. */
const KEYS = [
  "type",
  "title",
  "description",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "format",
  "enum",
];
/** What the form cannot show: a choice of shapes, a nested value, a reference. The JSON box's alone. */
const UNDRAWN = [
  "oneOf",
  "anyOf",
  "allOf",
  "not",
  "$ref",
  "$defs",
  "definitions",
  "properties",
  "patternProperties",
  "items",
  "prefixItems",
  "if",
  "then",
  "else",
  "dependentSchemas",
];
/** What the form edits at the top of the schema. The order of the rows is written afresh. */
const TOP = ["type", "title", "properties", "required", FIELD_ORDER];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The rows a schema is, or the reason the form cannot show it. */
export function fieldsOf(
  schema: Record<string, unknown> | undefined,
): { rows: SchemaRow[]; title?: string; extras: Record<string, unknown> } | { why: string } {
  if (schema === undefined) return { rows: [], extras: {} };
  const undrawn = Object.keys(schema).find((key) => UNDRAWN.includes(key) && key !== "properties");
  if (schema.title !== undefined && typeof schema.title !== "string")
    return { why: "Its title is not text." };
  if (undrawn) return { why: `It uses ${undrawn}.` };
  if (schema.type !== "object") return { why: 'It is not of type "object".' };
  const properties = schema.properties ?? {};
  if (!isObject(properties)) return { why: "Its properties are not an object." };
  const required = schema.required ?? [];
  if (!Array.isArray(required) || required.some((one) => typeof one !== "string")) {
    return { why: "Its required list is not a list of names." };
  }
  const rows: SchemaRow[] = [];
  for (const name of orderedNames(schema)) {
    const property = properties[name];
    if (!isObject(property)) return { why: `"${name}" is not an object.` };
    const key = Object.keys(property).find((one) => UNDRAWN.includes(one));
    if (key) return { why: `"${name}" uses ${key}.` };
    const type = property.type;
    if (type !== "string" && type !== "number" && type !== "integer" && type !== "boolean") {
      return { why: `"${name}" has a type the form does not offer.` };
    }
    const text = type === "string";
    const [low, high] = text ? ["minLength", "maxLength"] : ["minimum", "maximum"];
    const stray = (text ? ["minimum", "maximum"] : ["minLength", "maxLength"]).find(
      (one) => one in property,
    );
    if (stray || (type === "boolean" && (low as string) in property)) {
      return { why: `"${name}" uses ${stray ?? low}, which does not fit its type.` };
    }
    const bound = (key: string | undefined) => {
      const value = key === undefined ? undefined : property[key];
      return typeof value === "number" ? value : undefined;
    };
    if (
      [low, high].some((one) => one !== undefined && one in property && bound(one) === undefined)
    ) {
      return { why: `"${name}" has a limit that is not a number.` };
    }
    if (property.description !== undefined && typeof property.description !== "string") {
      return { why: `"${name}" has a description that is not text.` };
    }
    if (property.title !== undefined && typeof property.title !== "string") {
      return { why: `"${name}" has a title that is not text.` };
    }
    const extras: Record<string, unknown> = {};
    for (const [one, value] of Object.entries(property)) {
      if (!KEYS.includes(one)) extras[one] = value;
    }
    // A format is text's. On another type it is kept as it was.
    let format: string | undefined;
    if (property.format !== undefined) {
      if (text && typeof property.format === "string") format = property.format;
      else extras.format = property.format;
    }
    // A list of text is what a pick offers. Any other enum is kept as it was.
    let options: string[] | undefined;
    if (property.enum !== undefined) {
      if (
        text &&
        Array.isArray(property.enum) &&
        property.enum.every((one) => typeof one === "string")
      ) {
        options = property.enum as string[];
      } else extras.enum = property.enum;
    }
    rows.push({
      name,
      type,
      required: required.includes(name),
      description: (property.description as string | undefined) ?? "",
      title: (property.title as string | undefined) ?? "",
      min: type === "boolean" ? undefined : bound(low),
      max: type === "boolean" ? undefined : bound(high),
      format,
      options,
      extras,
    });
  }
  if (required.some((one) => !(one in properties))) {
    return { why: "It requires a name that is not one of its properties." };
  }
  const extras: Record<string, unknown> = {};
  for (const [one, value] of Object.entries(schema)) if (!TOP.includes(one)) extras[one] = value;
  return {
    rows,
    extras,
    ...(typeof schema.title === "string" ? { title: schema.title } : {}),
  };
}

/** What is wrong with the rows, by the place of the row, or nothing when they are a schema. */
export function problemsOf(rows: readonly SchemaRow[]): Map<number, string> {
  const found = new Map<number, string>();
  rows.forEach((row, at) => {
    const name = row.name.trim();
    if (name === "") found.set(at, "Give the field a name.");
    else if (rows.some((other, index) => index !== at && other.name.trim() === name)) {
      found.set(at, "Another field has this name.");
    } else if (row.min !== undefined && row.max !== undefined && row.min > row.max) {
      found.set(at, "The smallest is larger than the largest.");
    }
  });
  return found;
}

/** The schema the rows make: nothing when there are none. */
export function schemaOf(
  rows: readonly SchemaRow[],
  /** The schema's own title, which the form does not edit and keeps. */
  title?: string,
  /** What the schema holds at its top that the form does not edit (`$schema`), kept as it was. */
  extras: Record<string, unknown> = {},
): Record<string, unknown> | undefined {
  if (rows.length === 0) return undefined;
  const properties: Record<string, unknown> = {};
  for (const row of rows) {
    const text = row.type === "string";
    properties[row.name.trim()] = {
      type: row.type,
      ...(text && row.format ? { format: row.format } : {}),
      ...(text && row.options && row.options.length > 0 ? { enum: row.options } : {}),
      ...(row.title.trim() ? { title: row.title.trim() } : {}),
      ...(row.description.trim() ? { description: row.description.trim() } : {}),
      ...(row.type !== "boolean" && row.min !== undefined
        ? { [text ? "minLength" : "minimum"]: row.min }
        : {}),
      ...(row.type !== "boolean" && row.max !== undefined
        ? { [text ? "maxLength" : "maximum"]: row.max }
        : {}),
      ...row.extras,
    };
  }
  const required = rows.filter((row) => row.required).map((row) => row.name.trim());
  const order = Object.keys(properties);
  return {
    ...extras,
    type: "object",
    ...(title ? { title } : {}),
    properties,
    ...(order.length > 1 ? { [FIELD_ORDER]: order } : {}),
    ...(required.length > 0 ? { required } : {}),
  };
}
