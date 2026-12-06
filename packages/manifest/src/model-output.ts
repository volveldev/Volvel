import { orderedProperties } from "@volvel/widgets/schema-order";
import type { ColumnType } from "./kinds.js";

/**
 * The JSON Schema half of the one type map (decision 0017, section 2; decision 0018, section 6):
 * what column each property of a code model's declared output becomes. The build, the deploy and
 * the console's check all read a code model's columns through this, so a property is typed the
 * same wherever it is read.
 *
 * | JSON Schema                                              | Column type |
 * | -------------------------------------------------------- | ----------- |
 * | `integer`                                                | integer     |
 * | `number`                                                 | number      |
 * | `string` with `format` `date-time` / `date` / `uuid`     | timestamp / date / uuid |
 * | any other `string`, an `enum` of strings                 | text        |
 * | `boolean`                                                | boolean     |
 * | `object`, `array`, or a union of more than one type      | json        |
 * | `null` beside one type (`["string","null"]` or `anyOf`)  | that type   |
 * | `{}`                                                     | refused     |
 *
 * Every column may be empty, as a SQL model's may: required is not "not null". A `not_null` test
 * says otherwise.
 */

/** A column a code model's output gives, in the order it declares them (`x-order`). */
export interface OutputColumn {
  name: string;
  /** Its type, or none when it declares no type a column can hold (`problem` says why). */
  type?: ColumnType;
  /** Why it has no type. */
  problem?: string;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const FORMATS: Record<string, ColumnType> = {
  "date-time": "timestamp",
  date: "date",
  uuid: "uuid",
};

/** The column type of one JSON Schema type name, with the schema's `format` for a string. */
function ofType(type: string, schema: Json): ColumnType | undefined {
  switch (type) {
    case "integer":
      return "integer";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "string":
      return FORMATS[String(schema.format)] ?? "text";
    case "object":
    case "array":
      return "json";
    default:
      return undefined;
  }
}

/** The type of a value given as `const` or in an `enum`. */
function ofValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/**
 * The column type of a property's schema, or none for `{}`, which zod writes alike for
 * `z.unknown()`, `z.any()` and anything it cannot represent.
 */
export function columnTypeOf(schema: unknown): ColumnType | undefined {
  if (schema === true) return undefined;
  if (!isObject(schema)) return undefined;
  // The shapes that are one of several: `null` beside one type is that type, else json.
  const options = [schema.anyOf, schema.oneOf].find(Array.isArray) as unknown[] | undefined;
  if (options) {
    const kept = options.filter((option) => !(isObject(option) && option.type === "null"));
    if (kept.length === 1) return columnTypeOf(kept[0]);
    if (kept.length === 0) return undefined;
    const types = new Set(kept.map(columnTypeOf));
    if (types.has(undefined)) return undefined;
    return types.size === 1 ? [...types][0] : "json";
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1)
    return columnTypeOf(schema.allOf[0]);
  let types: string[] | undefined;
  if (typeof schema.type === "string") types = [schema.type];
  else if (Array.isArray(schema.type)) types = schema.type.map(String);
  else if (Array.isArray(schema.enum)) types = [...new Set(schema.enum.map(ofValue))];
  else if ("const" in schema) types = [ofValue(schema.const)];
  if (!types) return undefined;
  const kept = types.filter((type) => type !== "null");
  if (kept.length === 0) return undefined;
  // An integer beside a number is a number.
  const merged =
    kept.includes("number") && kept.includes("integer")
      ? kept.filter((type) => type !== "integer")
      : kept;
  if (merged.length > 1) return "json";
  return ofType(merged[0] as string, schema);
}

/** What to declare instead of a property with no type a column can hold. */
export function untypedOutputField(name: string): string {
  return `\`${name}\` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array.`;
}

/**
 * The columns a code model's output declares, in its order (`x-order`, else its keys), each with
 * the column type the one map gives it. An output that is not an object schema gives none.
 */
export function outputColumns(output: unknown): OutputColumn[] {
  return orderedProperties(output).map(([name, schema]) => {
    const type = columnTypeOf(schema);
    return type ? { name, type } : { name, problem: untypedOutputField(name) };
  });
}

/** Whether a model body is a code model's: `language: typescript`. */
export function isCodeModel(body: unknown): boolean {
  return isObject(body) && body.language === "typescript";
}
