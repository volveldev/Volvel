/**
 * The order of an object schema's fields. JSON Schema gives `properties` no order, and a body
 * stored as `jsonb` comes back with its keys by length, then alphabetically. So the order a schema
 * was written in is written down beside its properties, as `"x-order": ["line", "clinic", …]`, and
 * whatever draws fields reads it: the names it lists first, then any it does not name, as they
 * come. A schema without it draws in the order of its keys, as before.
 */

/** The keyword that holds the order of an object schema's properties. */
export const FIELD_ORDER = "x-order";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is an object schema with properties: one whose fields have an order. */
function isObjectSchema(value: Json): value is Json & { properties: Json } {
  if (!isObject(value.properties)) return false;
  const type = value.type;
  return type === "object" || (Array.isArray(type) && type.includes("object"));
}

/** The names of a schema's properties, in the order they are drawn. */
export function orderedNames(schema: unknown): string[] {
  if (!isObject(schema) || !isObject(schema.properties)) return [];
  const names = Object.keys(schema.properties);
  const said = schema[FIELD_ORDER];
  if (!Array.isArray(said)) return names;
  const first = [
    ...new Set(said.filter((one): one is string => typeof one === "string" && names.includes(one))),
  ];
  return [...first, ...names.filter((one) => !first.includes(one))];
}

/** A schema's properties as `[name, schema]`, in the order they are drawn. */
export function orderedProperties<T = unknown>(schema: unknown): [string, T][] {
  if (!isObject(schema) || !isObject(schema.properties)) return [];
  const properties = schema.properties as Record<string, T>;
  return orderedNames(schema).map((name) => [name, properties[name] as T]);
}

/**
 * The value with `x-order` written into each object schema of more than one property, from the
 * order it has (its own `x-order`, then its keys). Anything else is copied as it is, so a whole
 * manifest body can be given: a schema anywhere in it is ordered.
 */
export function withFieldOrder<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withFieldOrder) as T;
  if (!isObject(value)) return value;
  const out: Json = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === FIELD_ORDER && isObjectSchema(value)) continue;
    // Set as the copy's own, so a property named `__proto__` is copied as one.
    Object.defineProperty(out, key, {
      value: withFieldOrder(inner),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    if (key === "properties" && isObjectSchema(value)) {
      const names = orderedNames(value);
      if (names.length > 1) out[FIELD_ORDER] = names;
    }
  }
  return out as T;
}

/**
 * The value with each object schema's properties written in their order and `x-order` left out:
 * how a schema reads in a file, where the order of the lines is the order.
 */
export function withoutFieldOrder<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutFieldOrder) as T;
  if (!isObject(value)) return value;
  const schema = isObject(value.properties) && FIELD_ORDER in value;
  // `fromEntries` sets each key as the copy's own, one named `__proto__` too (#994).
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(schema && key === FIELD_ORDER))
      .map(([key, inner]) => [
        key,
        schema && key === "properties"
          ? Object.fromEntries(
              orderedProperties(value).map(([name, one]) => [name, withoutFieldOrder(one)]),
            )
          : withoutFieldOrder(inner),
      ]),
  ) as T;
}

/** What is wrong with one `x-order`: where it is, as a JSON pointer, and why. */
export interface FieldOrderProblem {
  path: string;
  message: string;
}

/**
 * What is wrong with each `x-order` in a value (a schema, or a manifest body holding schemas): it
 * is a list of names, each once, each one of the schema's properties.
 */
export function fieldOrderProblems(value: unknown, at = ""): FieldOrderProblem[] {
  if (Array.isArray(value))
    return value.flatMap((item, i) => fieldOrderProblems(item, `${at}/${i}`));
  if (!isObject(value)) return [];
  const problems: FieldOrderProblem[] = [];
  if (FIELD_ORDER in value) {
    const said = value[FIELD_ORDER];
    const path = `${at}/${FIELD_ORDER}`;
    const names = isObject(value.properties) ? Object.keys(value.properties) : [];
    if (!Array.isArray(said) || said.some((one) => typeof one !== "string")) {
      problems.push({ path, message: "is not a list of property names" });
    } else {
      const twice = said.find((one, i) => said.indexOf(one) !== i);
      if (twice !== undefined) problems.push({ path, message: `names "${twice}" twice` });
      for (const one of said as string[]) {
        if (!names.includes(one))
          problems.push({ path, message: `names "${one}", which is not one of its properties` });
      }
    }
  }
  for (const [key, inner] of Object.entries(value)) {
    if (key !== FIELD_ORDER) problems.push(...fieldOrderProblems(inner, `${at}/${key}`));
  }
  return problems;
}
