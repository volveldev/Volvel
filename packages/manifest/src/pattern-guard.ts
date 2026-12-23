import { compilePattern, patternProblem as widgetPatternProblem } from "@volvel/widgets/pattern";

/**
 * A tenant's JSON Schema may carry a `pattern`, and the string it is run on comes from a caller. The
 * control plane has one thread for every tenant, so a pattern that can backtrack without end
 * (`^(a+)+$`) would stop it for all of them. Tenant patterns run on RE2, an engine that does not
 * backtrack (packages/widget-sdk/src/pattern.ts): a pattern it cannot run is refused at upload,
 * and in a bundle already deployed it fails the check with the same words.
 */

/**
 * The platform's own schemas use the built-in engine; a tenant's use RE2 (`own` is false). A
 * pattern RE2 cannot run (a reference back to a group, looking ahead or behind) is refused when
 * a schema is compiled, with a message that names the construct; the text a pattern is run on is
 * held to what `compilePattern` allows for that pattern.
 */

/** A pattern (or text) that is not run: the message is meant for the author of the schema. */
export class PatternError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatternError";
  }
}

/** Why a pattern is not run, or nothing when it is: the one rule of `@volvel/widgets/pattern`. */
export const patternProblem = (pattern: string): string | undefined =>
  widgetPatternProblem(pattern);

/**
 * What Ajv's `code.regExp` hook returns for a tenant's schema: a pattern that RE2 does not run
 * stops the compile with its reason, and text too long for the pattern stops the check. Ajv keeps one
 * compiled pattern per `toString()`, so that must tell patterns apart.
 */
function re2RegExp(pattern: string, _flags: string): { test(text: string): boolean } {
  const result = compilePattern(pattern);
  if ("problem" in result)
    throw new PatternError(`the pattern "${pattern.slice(0, 60)}" ${result.problem}`);
  const { maxText, test } = result.pattern;
  return {
    test: (text) => {
      if (text.length > maxText)
        throw new PatternError(
          `a value is longer than ${maxText} characters, the most the pattern "${pattern.slice(0, 60)}" is run on`,
        );
      return test(text);
    },
    toString: () => `/${pattern}/re2`,
  } as { test(text: string): boolean };
}
re2RegExp.code = "re2RegExp";

export { re2RegExp };

/** How deep a value is read for what a schema may not hold. No schema a person writes comes near. */
const MAX_GUARD_DEPTH = 500;

/** What a walk of a value finds in anything but an object's own fields; nothing for an object to read. */
function outsideFields(
  value: unknown,
  at: string,
  depth: number,
  walk: (value: unknown, at: string, depth: number) => string[],
): string[] | undefined {
  if (typeof value !== "object" || value === null) return [];
  if (depth > MAX_GUARD_DEPTH) return [`${at.slice(0, 80)} is nested too deeply to be checked`];
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item, i) => walk(item, `${at}/${i}`, depth + 1));
}

/** Every `pattern` in a value that RE2 does not run (a schema, or a manifest body holding schemas), as "<pointer> <why>". */
export function patternProblems(value: unknown, at = "", depth = 0): string[] {
  const outside = outsideFields(value, at, depth, patternProblems);
  if (outside) return outside;
  const problems: string[] = [];
  for (const [key, inner] of Object.entries(value as object)) {
    if (key === "pattern" && typeof inner === "string") {
      const why = patternProblem(inner);
      if (why) problems.push(`${at}/pattern ${why}`);
    } else if (key === "patternProperties" && typeof inner === "object" && inner !== null) {
      for (const [source, sub] of Object.entries(inner)) {
        const why = patternProblem(source);
        if (why)
          problems.push(`${at}/patternProperties: the pattern "${source.slice(0, 40)}" ${why}`);
        problems.push(...patternProblems(sub, `${at}/patternProperties`, depth + 1));
      }
    } else {
      problems.push(...patternProblems(inner, `${at}/${key}`, depth + 1));
    }
  }
  return problems;
}

/**
 * What else in a tenant's JSON Schema costs the shared thread more than the schema is worth, and
 * what a value may be before it is checked against one. Each number is a ceiling a real schema is
 * far under, and was set from a measure (a schema of 20,000 properties compiled in 5 s; 20,000
 * distinct objects under `uniqueItems` took 9 s).
 */
/** The most text a tenant's schema may be, as JSON: 256 KiB. */
export const MAX_SCHEMA_BYTES = 256 * 1024;
/** The most objects, lists and values in one tenant schema: 5,000. */
export const MAX_SCHEMA_NODES = 5000;
/** The most values (objects, lists, strings, numbers) in what is checked against a tenant schema: 100,000. */
export const MAX_VALUE_NODES = 100_000;

const SCALAR_TYPES = new Set(["string", "number", "integer", "boolean", "null"]);

/** How many values are in this one, counting no further than `limit`. */
export function countNodes(value: unknown, limit: number): number {
  let count = 0;
  const pending: unknown[] = [value];
  while (pending.length > 0 && count <= limit) {
    const one = pending.pop();
    count++;
    if (Array.isArray(one)) for (const item of one) pending.push(item);
    else if (typeof one === "object" && one !== null)
      for (const item of Object.values(one)) pending.push(item);
  }
  return count;
}

/** Whether a schema asks that the items of a list differ, over items that are not plain values. */
function uniqueOfObjects(schema: Record<string, unknown>): boolean {
  if (schema.uniqueItems !== true) return false;
  const items = schema.items;
  if (typeof items !== "object" || items === null || Array.isArray(items)) return true;
  const type = (items as { type?: unknown }).type;
  const types = Array.isArray(type) ? type : [type];
  return !types.every((one) => typeof one === "string" && SCALAR_TYPES.has(one));
}

/**
 * Why a tenant's schema is not compiled or run, or nothing when it is. Too long, with too many
 * parts, or `uniqueItems` over items that are not plain values (the comparison then takes the
 * square of the list's length).
 */
export function schemaProblem(schema: unknown): string | undefined {
  let bytes = 0;
  try {
    bytes = JSON.stringify(schema)?.length ?? 0;
  } catch {
    return "cannot be read as JSON";
  }
  if (bytes > MAX_SCHEMA_BYTES) return `too large (more than ${MAX_SCHEMA_BYTES} characters)`;
  if (countNodes(schema, MAX_SCHEMA_NODES) > MAX_SCHEMA_NODES)
    return `too large (more than ${MAX_SCHEMA_NODES} parts)`;
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const one = pending.pop();
    if (Array.isArray(one)) for (const item of one) pending.push(item);
    else if (typeof one === "object" && one !== null) {
      if (uniqueOfObjects(one as Record<string, unknown>))
        return "uses uniqueItems on items that are not plain values (strings, numbers, booleans), which is not run";
      for (const item of Object.values(one)) pending.push(item);
    }
  }
  return referenceProblem(schema);
}

/**
 * Keywords whose schemas are run on the same value as the schema that holds them, and keywords
 * whose schemas are run on a part of it (a property, an item) or never on their own (`$defs`).
 * A `$ref` is run on the same value. A loop of the first kind never ends: `{"$ref": "#"}`, or
 * `{"anyOf": [{"$ref": "#"}]}`, checks the same value again and again until the stack runs out.
 * A loop that goes through the second kind ends with the value (a tree of items, for example).
 */
const SAME_ONE = ["not", "if", "then", "else"];
const SAME_LIST = ["allOf", "anyOf", "oneOf"];
const SAME_MAP = ["dependentSchemas", "dependencies"];
const INTO_ONE = [
  "additionalProperties",
  "items",
  "additionalItems",
  "contains",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
];
const INTO_LIST = ["prefixItems", "items"];
const INTO_MAP = ["properties", "patternProperties", "$defs", "definitions"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The part of `root` a JSON Pointer ("" or "/a/b", from a `$ref`'s fragment) names, or nothing. */
function resolvePointer(root: unknown, pointer: string): unknown {
  if (pointer === "") return root;
  let current: unknown = root;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (typeof current !== "object" || current === null) return undefined;
    if (!Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** The schemas a schema holds, each with its pointer, and whether it is run on the same value. */
function* parts(
  node: Record<string, unknown>,
  pointer: string,
): Generator<[unknown, string, boolean]> {
  const groups: [string[], "one" | "list" | "map", boolean][] = [
    [SAME_ONE, "one", true],
    [SAME_LIST, "list", true],
    [SAME_MAP, "map", true],
    [INTO_ONE, "one", false],
    [INTO_LIST, "list", false],
    [INTO_MAP, "map", false],
  ];
  for (const [keys, shape, same] of groups) {
    for (const key of keys) {
      if (!Object.hasOwn(node, key)) continue;
      const value = node[key];
      if (shape === "one") yield [value, `${pointer}/${key}`, same];
      else if (shape === "list" && Array.isArray(value))
        for (const [i, item] of value.entries()) yield [item, `${pointer}/${key}/${i}`, same];
      else if (shape === "map" && isObject(value))
        for (const [name, item] of Object.entries(value))
          yield [item, `${pointer}/${key}/${name}`, same];
    }
  }
}

/** A base for a schema without an `$id`, so that a `$ref` that names another document is seen. */
const NO_ID = "volvel-schema:/";

/** The address a `$ref` is read against: the schema's own `$id`, or a placeholder. */
function baseOf(root: Record<string, unknown>): URL | undefined {
  try {
    return new URL(typeof root.$id === "string" ? root.$id : "", NO_ID);
  } catch {
    return undefined;
  }
}

/**
 * The part of the schema a `$ref` names: a JSON Pointer ("#", "#/$defs/a"), an `$anchor`
 * ("#name"), either after the schema's own `$id`. Nothing when it names no part of this schema.
 */
function resolveRef(
  root: Record<string, unknown>,
  base: URL | undefined,
  anchors: Map<string, object>,
  ref: string,
): unknown {
  const hash = ref.indexOf("#");
  const address = hash === -1 ? ref : ref.slice(0, hash);
  let fragment = hash === -1 ? "" : ref.slice(hash + 1);
  if (address !== "") {
    if (!base) return undefined;
    try {
      const target = new URL(address, base);
      target.hash = "";
      const self = new URL(base.href);
      self.hash = "";
      if (target.href !== self.href) return undefined;
    } catch {
      return undefined;
    }
  }
  try {
    fragment = decodeURIComponent(fragment);
  } catch {
    return undefined;
  }
  if (fragment === "" || fragment.startsWith("/")) return resolvePointer(root, fragment);
  return anchors.get(fragment);
}

/**
 * Why the references in a tenant's schema are not run, or nothing. A `$ref` names a part of the
 * same schema: "#", "#/$defs/name", "#name" for an `$anchor`, each also after the schema's own
 * `$id`. `$dynamicRef` and `$recursiveRef` are not run, and `$id` is read only at the top, since
 * one lower down changes what "#" names. A schema that refers back to itself before it goes into
 * a property or an item is refused: checking a value against it never ends.
 */
function referenceProblem(root: unknown): string | undefined {
  if (!isObject(root)) return undefined;
  // The anchors, found as Ajv finds them: through the keywords that hold schemas.
  const anchors = new Map<string, object>();
  const seen = new Set<object>([root]);
  const walk: Record<string, unknown>[] = [root];
  while (walk.length > 0) {
    const node = walk.pop() as Record<string, unknown>;
    for (const key of ["$anchor", "$dynamicAnchor"]) {
      const name = node[key];
      if (Object.hasOwn(node, key) && typeof name === "string" && !anchors.has(name))
        anchors.set(name, node);
    }
    for (const [value] of parts(node, "")) {
      if (isObject(value) && !seen.has(value)) {
        seen.add(value);
        walk.push(value);
      }
    }
  }
  const base = baseOf(root);
  /** Each schema met, the pointer it was first met at, and the schemas run on the same value. */
  const at = new Map<object, string>();
  const same = new Map<object, object[]>();
  const pending: Array<[Record<string, unknown>, string]> = [[root, ""]];
  const visit = (value: unknown, pointer: string, list: object[] | undefined) => {
    if (!isObject(value)) return;
    list?.push(value);
    if (!at.has(value)) {
      at.set(value, pointer);
      pending.push([value, pointer]);
    }
  };
  at.set(root, "");
  while (pending.length > 0) {
    const [node, pointer] = pending.pop() as [Record<string, unknown>, string];
    const here = pointer || "the top";
    const sameHere: object[] = [];
    same.set(node, sameHere);
    for (const key of ["$dynamicRef", "$recursiveRef"])
      if (Object.hasOwn(node, key))
        return `not run: it uses ${key} (at ${here}), which Volvel does not run. Use $ref to a schema under $defs`;
    if (node !== root && Object.hasOwn(node, "$id"))
      return `not run: it has an $id below the top (at ${here}). $id is read only at the top of a schema`;
    if (Object.hasOwn(node, "$ref") && typeof node.$ref === "string") {
      const ref = node.$ref;
      const target = resolveRef(root, base, anchors, ref);
      if (target === undefined)
        return `not run: its $ref "${ref.slice(0, 60)}" (at ${here}) does not name a part of the same schema. Use "#", "#/$defs/<name>" or "#<an $anchor>"`;
      visit(target, at.get(target as object) ?? ref, sameHere);
    }
    for (const [value, path, onSame] of parts(node, pointer))
      visit(value, path, onSame ? sameHere : undefined);
  }
  // A loop among the schemas run on the same value, found without recursion: 1 is on the path, 2 done.
  const state = new Map<object, 1 | 2>();
  for (const start of same.keys()) {
    if (state.has(start)) continue;
    const stack: Array<[object, number]> = [[start, 0]];
    state.set(start, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as [object, number];
      const next = same.get(top[0])?.[top[1]++];
      if (next === undefined) {
        state.set(top[0], 2);
        stack.pop();
      } else if (state.get(next) === 1) {
        return `not run: it refers back to itself (at ${at.get(next) || "the top"}) before it goes into a property or an item, so checking a value against it would never end`;
      } else if (!state.has(next)) {
        state.set(next, 1);
        stack.push([next, 0]);
      }
    }
  }
  return undefined;
}

const SCHEMA_KEYS = ["properties", "items", "anyOf", "oneOf", "allOf", "type", "uniqueItems"];

/**
 * The schemas in a manifest body (any object that reads as one), as "<pointer> <why>" for each
 * that `schemaProblem` refuses. A schema inside a schema is judged with the one around it.
 */
export function schemaCostProblems(value: unknown, at = "", depth = 0): string[] {
  const outside = outsideFields(value, at, depth, schemaCostProblems);
  if (outside) return outside;
  if (SCHEMA_KEYS.some((key) => key in (value as object))) {
    const why = schemaProblem(value);
    return why ? [`${at} is a schema that is ${why}`] : [];
  }
  return Object.entries(value as object).flatMap(([key, inner]) =>
    schemaCostProblems(inner, `${at}/${key}`, depth + 1),
  );
}
