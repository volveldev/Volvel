import type { Arbitrary } from "fast-check";
import { type BundleManifest, keyOf } from "../bundle.js";
import { PATH_PATTERN } from "../envelope.js";
import {
  carriesCode,
  DOC_KIND,
  entryFor,
  FOLDER_KIND,
  FOLDER_NAME,
  folderFilePath,
  MODEL_KIND,
} from "../files.js";
import { CODE_MODEL_FIELDS, platformKinds } from "../kinds.js";
import { KindRegistry } from "../registry.js";
import { fc } from "./properties.js";

/**
 * What the property tests are tried on (#657): text that is hard to write and read again, a value
 * for any JSON Schema of a kind, and a manifest of every kind. A kind's body is made from the
 * kind's own schema, so a field added to a kind is tried with no change here.
 */

type Json = Record<string, unknown>;

/** Text a format is likely to read as something else, or to lose a part of. */
const HARD_TEXT = [
  ...[
    "",
    " ",
    "\n",
    "\t",
    "\r",
    "\r\n",
    "a\r\nb",
    "a\rb",
    "\n\n",
    "a\n",
    "a\n\n",
    "\na",
    "  a\n b",
  ],
  ...[" a", "a ", "a \nb", "a\n ", "\ta\n\tb", "a: b", "a:", ": a", "a #b", "#a", "- a", "-", "?"],
  ...[
    "null",
    "~",
    "true",
    "yes",
    "no",
    "on",
    "NULL",
    "0",
    "-0",
    "007",
    "0x1F",
    "0o7",
    "1e3",
    "1_0",
  ],
  ...[
    ".5",
    "1.",
    ".inf",
    ".nan",
    "NaN",
    "12:30:45",
    "2026-01-31",
    "2026-01-31T09:30:00Z",
    "=",
    "<<",
  ],
  ...["---", "...", "--- a", "a\n---\nb", "%YAML 1.2", "&a", "*a", "!a", "!!str a", "|", ">", "|-"],
  ...[
    "[a]",
    "{a: b}",
    "[",
    "}",
    ",",
    "`",
    "@",
    "'",
    '"',
    "''",
    '""',
    "it's",
    'say "a"',
    "\\",
    "\\n",
  ],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the text itself is what is tried
  ...["${a}", "`${a}`", "*/", "//", "/* a", "$1", "$$", "\u0000", "\u0007", "\u001b[0m", "\u007f"],
  ...[
    "\u0085",
    "\u00a0",
    "\u2028",
    "\u2029",
    "\ufeff",
    "\ufeffa",
    "é",
    "e\u0301",
    "名前",
    "🦊",
    "👩‍🔬",
  ],
  ...["__proto__", "constructor", "toString", `${"long ".repeat(40)}end`, "x".repeat(200)],
];

/** Any text: the hard ones above, one of them inside other text, and characters of every sort. */
export const anyText: Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.string({ maxLength: 12 }) },
  { weight: 3, arbitrary: fc.constantFrom(...HARD_TEXT) },
  {
    weight: 2,
    arbitrary: fc
      .array(fc.oneof(fc.constantFrom(...HARD_TEXT), fc.string({ maxLength: 4 })), {
        minLength: 2,
        maxLength: 5,
      })
      .map((parts) => parts.join("")),
  },
  { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 8 }) },
  { weight: 1, arbitrary: fc.string({ unit: "grapheme", maxLength: 8 }) },
);

/** The names of an object's keys: those a program would choose, and those that are hard. */
const anyKey = fc
  .oneof(
    { weight: 4, arbitrary: fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/) },
    { weight: 1, arbitrary: anyText },
  )
  // A key with this name is lost when a file is written (#994).
  .filter((name) => name !== "__proto__");

/** The value as JSON holds it: what a manifest is once it was sent or stored. */
export const asJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Any JSON value, a few levels deep. */
export const anyJson: Arbitrary<unknown> = fc
  .letrec((tie) => ({
    value: fc.oneof(
      { depthSize: "small", maxDepth: 3 },
      anyText,
      fc.integer(),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.boolean(),
      fc.constant(null),
      fc.array(tie("value"), { maxLength: 3 }),
      fc.dictionary(anyKey, tie("value"), { maxKeys: 3 }),
    ),
  }))
  .value.map(asJson);

/** A JSON Schema a tenant could write for an input, an output or a payload. */
export const anySchema: Arbitrary<Json> = fc
  .letrec<{ schema: Json }>((tie) => ({
    schema: fc.oneof(
      { depthSize: "small", maxDepth: 3 },
      fc.record(
        {
          type: fc.constantFrom("string", "integer", "number", "boolean"),
          description: anyText,
          default: anyJson,
        },
        { requiredKeys: ["type"] },
      ),
      fc.record({ enum: fc.uniqueArray(anyText, { minLength: 1, maxLength: 3 }) }),
      fc.record({ type: fc.constant("array"), items: tie("schema") }),
      fc
        .record({
          properties: fc.dictionary(anyKey, tie("schema"), { maxKeys: 4 }),
          closed: fc.boolean(),
        })
        .map(({ properties, closed }) => ({
          type: "object",
          properties,
          required: Object.keys(properties).slice(0, 1),
          ...(closed ? { additionalProperties: false } : {}),
        })),
    ) as Arbitrary<Json>,
  }))
  .schema.map(asJson);

/** A path a resource may have: short as people write them, and up to the longest. */
export const anyPath: Arbitrary<string> = fc
  .oneof(
    {
      weight: 6,
      arbitrary: fc
        .array(fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,5}$/), { minLength: 1, maxLength: 3 })
        .map((parts) => parts.join("/")),
    },
    { weight: 1, arbitrary: fc.constantFrom("docs", "docs/a", "true", "0", "1/2", "null/no") },
    { weight: 1, arbitrary: fc.constant(`${"long-/x".replace("-", "-folder").repeat(18)}`) },
  )
  // The last part `folder` is a folder's file, and `core/` is the platform's.
  .filter((path) => !path.startsWith("core/") && path.split("/").at(-1) !== FOLDER_NAME);

const ABSENT = Symbol("absent");

/** Whether a kind's field holds a JSON Schema: any object, by its schema, and one by its words. */
const holdsSchema = (schema: Json) =>
  schema.type === "object" &&
  schema.properties === undefined &&
  schema.additionalProperties === undefined &&
  /JSON Schema/.test(String(schema.description ?? ""));

function textFor(schema: Json): Arbitrary<string> {
  const {
    minLength = 0,
    maxLength = 100_000,
    pattern,
  } = schema as {
    minLength?: number;
    maxLength?: number;
    pattern?: string;
  };
  const fits = (value: string) => {
    // JSON Schema counts characters, not the halves of the ones JavaScript writes in two.
    const { length } = [...value];
    return length >= minLength && length <= maxLength;
  };
  if (pattern === undefined) {
    return anyText.map((value) => {
      const cut = [...value].slice(0, maxLength).join("");
      return fits(cut) ? cut : cut.padEnd(minLength, "a");
    });
  }
  if (pattern === PATH_PATTERN) return anyPath;
  const whole = new RegExp(pattern);
  // fast-check makes no text for a lookahead: it is made without it, then held to the whole.
  const made = new RegExp(pattern.replace(/\(\?!.*?\)(?=[[(])/, ""));
  return fc.stringMatching(made, { size: "small" }).filter((one) => whole.test(one) && fits(one));
}

function objectFor(schema: Json, depth: number): Arbitrary<unknown> {
  if (holdsSchema(schema)) return anySchema;
  const properties = (schema.properties ?? {}) as Record<string, Json>;
  const required = new Set((schema.required ?? []) as string[]);
  const {
    additionalProperties: more,
    minProperties = 0,
    maxProperties = 3,
  } = schema as {
    additionalProperties?: Json | boolean;
    minProperties?: number;
    maxProperties?: number;
  };
  const named = fc
    .tuple(
      ...Object.entries(properties).map(([name, one]) => {
        const value = fc.tuple(fc.constant(name), valueFor(one, depth + 1));
        if (required.has(name)) return value;
        // Fewer of the fields that may be left out, the deeper they are.
        return fc.oneof(
          { weight: 1 + depth, arbitrary: fc.constant(ABSENT) },
          { weight: 1, arbitrary: value },
        );
      }),
    )
    .map((entries) =>
      Object.fromEntries(entries.filter((one) => one !== ABSENT) as [string, unknown][]),
    );
  if (more === false) return named;
  const names = schema.propertyNames
    ? textFor(schema.propertyNames as Json)
    : anyKey.filter((name) => !Object.hasOwn(properties, name));
  const others = fc.dictionary(
    names,
    typeof more === "object" ? valueFor(more, depth + 1) : anyJson,
    { minKeys: minProperties, maxKeys: Math.max(minProperties, Math.min(maxProperties, 3)) },
  );
  return Object.keys(properties).length === 0
    ? others
    : fc.tuple(named, others).map(([one, other]) => ({ ...other, ...one }));
}

/** The schema with one of its `oneOf` chosen: its fields and what it requires are added to it. */
function choose(schema: Json, choice: Json, all: readonly Json[]): Json {
  const { oneOf: _oneOf, ...rest } = schema;
  if (rest.properties === undefined) return { ...rest, ...choice };
  const wanted = (choice.required ?? []) as string[];
  // `oneOf: [{ required: [script] }, { required: [flow] }]`: the one, and none of the others.
  const others = all.flatMap((one) => (one.required ?? []) as string[]);
  return {
    ...rest,
    properties: Object.fromEntries(
      Object.entries(rest.properties as Json).filter(
        ([name]) => wanted.includes(name) || !others.includes(name),
      ),
    ),
    required: [...((rest.required ?? []) as string[]), ...wanted],
  };
}

/** A value for a kind's JSON Schema. What the schema says beyond its shape is held by a filter. */
function valueFor(schema: Json, depth = 0): Arbitrary<unknown> {
  if ("const" in schema) return fc.constant(schema.const);
  if (Array.isArray(schema.enum)) return fc.constantFrom(...schema.enum);
  if (Array.isArray(schema.oneOf)) {
    const all = schema.oneOf as Json[];
    return fc.oneof(...all.map((one) => valueFor(choose(schema, one, all), depth)));
  }
  if (Array.isArray(schema.type)) {
    return fc.oneof(...schema.type.map((type) => valueFor({ ...schema, type }, depth)));
  }
  switch (schema.type) {
    case "string":
      return textFor(schema);
    case "boolean":
      return fc.boolean();
    case "null":
      return fc.constant(null);
    case "integer":
    case "number": {
      const { minimum, maximum } = schema as { minimum?: number; maximum?: number };
      const bounds = {
        ...(minimum === undefined ? {} : { min: minimum }),
        ...(maximum === undefined ? {} : { max: maximum }),
      };
      const integers = fc.integer(bounds);
      return schema.type === "integer"
        ? integers
        : fc.oneof(
            integers,
            fc.double({ ...bounds, noNaN: true, noDefaultInfinity: true }).map(asJson),
          );
    }
    case "array": {
      const {
        items = {},
        minItems = 0,
        maxItems = 3,
        uniqueItems,
      } = schema as {
        items?: Json;
        minItems?: number;
        maxItems?: number;
        uniqueItems?: boolean;
      };
      const lengths = { minLength: minItems, maxLength: Math.max(minItems, Math.min(maxItems, 3)) };
      const item = valueFor(items, depth + 1);
      return uniqueItems
        ? fc.uniqueArray(item, { ...lengths, selector: (one) => JSON.stringify(one) })
        : fc.array(item, lengths);
    }
    case "object":
      return objectFor(schema, depth);
    default:
      return schema.properties === undefined ? anyJson : objectFor(schema, depth);
  }
}

const registry = new KindRegistry();
for (const kind of platformKinds) registry.register(kind);

/** Whether the kinds take a manifest: the check a deploy and a build make first. */
export const taken = (manifest: unknown): boolean => registry.validateManifest(manifest).ok;

/** Line ends as a file has them: a model's SQL and a source are written with `\n` on purpose. */
const lines = (text: string) => text.replace(/\r\n?/g, "\n");

/** Code, as it is kept in a file of its own: it ends with a line end. */
const code = anyText.map((text) => `export default ${JSON.stringify(text)};\n// ${lines(text)}\n`);

/**
 * The body as the console can hold it: a model is SQL, code or an extract, with no field of the
 * other two; an app is an interface or pages, as one made of files is the repository's code. What
 * the platform says itself, a resource's entry and its source, is as the platform says it.
 */
function settled(kind: string, body: Json, key: string, source: string): Json {
  if (kind === "app" && "entry" in body) {
    const { entry: _entry, ...rest } = body;
    return { ...rest, interface: "screens/main" };
  }
  const own = kind === MODEL_KIND ? modelBody(body) : body;
  if (!carriesCode(kind, own)) return own;
  return { ...own, entry: entryFor(kind, key), source: { language: "typescript", code: source } };
}

function modelBody(body: Json): Json {
  const others =
    body.language === "typescript"
      ? ["sql", "extract"]
      : "extract" in body
        ? ["sql", "language", ...CODE_MODEL_FIELDS]
        : CODE_MODEL_FIELDS;
  const { sql, tests, ...rest } = Object.fromEntries(
    Object.entries(body).filter(([name]) => !(others as readonly string[]).includes(name)),
  ) as { sql?: string; tests?: { sql?: string }[] };
  return {
    ...rest,
    ...(sql === undefined ? {} : { sql: lines(sql) }),
    ...(tests === undefined
      ? {}
      : {
          tests: tests.map((one) =>
            one.sql === undefined ? one : { ...one, sql: lines(one.sql) },
          ),
        }),
  };
}

const title = anyText
  .map((text) => [...text].slice(0, 200).join(""))
  .filter((one) => one.trim() !== "");

/** A page of documentation: its text, which says its own title and its key when it has them. */
const page = fc
  .record({
    path: anyPath,
    key: fc.option(anyPath, { nil: undefined }),
    title: fc.option(title, { nil: undefined }),
    text: anyText.filter((one) => !one.startsWith("---")),
  })
  .map(({ path, key, title: said, text }): BundleManifest => {
    const names = [
      ...(key === undefined ? [] : [`key: "${key}"`]),
      ...(said === undefined ? [] : [`title: ${JSON.stringify(said)}`]),
    ];
    return {
      kind: DOC_KIND,
      schemaVersion: 1,
      path,
      ...(key === undefined || key === path ? {} : { key }),
      ...(said === undefined ? {} : { title: said.trim() }),
      ownership: "ui",
      body: { source: names.length === 0 ? text : ["---", ...names, "---", text].join("\n") },
    };
  });

/** The kinds the console holds: a widget is the repository's code. */
export const consoleKinds = platformKinds
  .map((one) => one.kind)
  .filter((kind) => kind !== "widget");
const bodies = new Map(
  platformKinds.map((one) => [one.kind, valueFor(one.body as Json) as Arbitrary<Json>]),
);

/** A manifest of a kind, managed in the console, that the kind takes. */
export function anyManifest(kind: string): Arbitrary<BundleManifest> {
  if (kind === DOC_KIND) return page;
  const schemaVersion = platformKinds.find((one) => one.kind === kind)?.schemaVersion as number;
  return fc
    .record({
      path: kind === FOLDER_KIND ? anyPath.map(folderFilePath) : anyPath,
      key: fc.option(anyPath, { nil: undefined }),
      title: fc.option(title, { nil: undefined }),
      body: bodies.get(kind) as Arbitrary<Json>,
      source: code,
    })
    .map(({ path, key, title: said, body, source }) =>
      asJson({
        kind,
        schemaVersion,
        path,
        ...(key === undefined || key === path ? {} : { key }),
        ...(said === undefined ? {} : { title: said }),
        ownership: "ui" as const,
        body: settled(kind, body, key ?? path, source),
      }),
    )
    .filter(taken);
}

/** Manifests of any kinds together, as a workspace holds them: each path and each key is one's. */
export const anyManifests: Arbitrary<BundleManifest[]> = fc
  .array(fc.constantFrom(...consoleKinds).chain(anyManifest), { minLength: 1, maxLength: 5 })
  .map((all) => {
    const used = new Set<string>();
    return all.filter((one) => {
      const names = [...new Set([one.path, keyOf(one)])];
      if (names.some((name) => used.has(name))) return false;
      for (const name of names) used.add(name);
      return true;
    });
  });

/**
 * A change to one place of a manifest, most of which no kind takes: a field left out, a field
 * nobody knows, another value in its place, or text far too long.
 */
export const anyChange: Arbitrary<(manifest: BundleManifest) => unknown> = fc
  .record({
    steps: fc.array(fc.nat(), { minLength: 1, maxLength: 6 }),
    how: fc.constantFrom("drop", "add", "put", "long"),
    value: anyJson,
  })
  .map(({ steps, how, value }) => (manifest) => {
    const copy = asJson(manifest) as Json;
    let held = copy;
    let name = "body";
    for (const step of steps) {
      const names = Object.keys(held);
      if (names.length === 0) break;
      name = names[step % names.length] as string;
      const inner = held[name];
      if (typeof inner !== "object" || inner === null || Object.keys(inner).length === 0) break;
      held = inner as Json;
      name = Object.keys(held)[0] as string;
    }
    if (how === "drop") delete held[name];
    else if (how === "add") held.unknown = value;
    else if (how === "put") held[name] = value;
    else held[name] = "a".repeat(300);
    return copy;
  });
