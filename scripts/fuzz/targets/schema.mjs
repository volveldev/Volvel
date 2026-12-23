import { schemaToType } from "../../../packages/manifest/dist/json-schema-ts.js";
import {
  patternProblems,
  schemaCostProblems,
  schemaProblem,
} from "../../../packages/manifest/dist/pattern-guard.js";
import { jsonSchemaProblem, validateJson } from "../../../packages/manifest/dist/registry.js";
import { hold, json, jsonLike, none, only } from "../harness.mjs";

/**
 * Ajv makes each schema into code, and runs it with `new Function`. What a tenant writes must reach
 * that code only as data: a string literal, a number, `true` or `false`, or the name of a property
 * after a dot. The harness looks at each body Ajv makes, and holds it to that.
 *
 * Jazzer's "Remote Code Execution" detector stays on. It reports a body with the word `MARKER` in
 * it anywhere, even inside a quoted string, where it is only data. So the harness writes the `_` of
 * each `MARKER` that it found to be data as `\u005f`, which is the same string or the same name to
 * JavaScript. Each other `MARKER` is left as it is, and the detector reports it.
 */
const MARKER = "jaz_zer";
const SAFE_MARKER = "jaz\\u005fzer";
/** Only code that a schema or a value put into the body could set this. */
const CANARY = "volvelFuzzCanary";
/** A string literal as Ajv writes one: JSON.stringify's. */
const STRING_LITERAL = /"(?:[^"\\\n\r]|\\.)*"/g;
/** The name of a property, after a dot, as Ajv writes it (`getProperty`). */
const PROPERTY_NAME = /\.[A-Za-z$_][A-Za-z$_0-9]*/g;

let watching = false;
/** What was wrong with the bodies made while `watching`. */
const unsafe = [];

/** The body with each `MARKER` that is data made safe; and whether a `MARKER` is left. */
function inspect(body) {
  const made = body.replace(STRING_LITERAL, (literal) => literal.replaceAll(MARKER, SAFE_MARKER));
  const code = made.replace(PROPERTY_NAME, (name) => name.replaceAll(MARKER, SAFE_MARKER));
  const outside = code.replace(STRING_LITERAL, "").replace(PROPERTY_NAME, "");
  return { code, left: outside.includes(MARKER) || outside.includes(CANARY) };
}

const Original = globalThis.Function;
globalThis.Function = new Proxy(Original, {
  construct(target, args, newTarget) {
    return Reflect.construct(
      target,
      watch(args),
      newTarget === globalThis.Function ? target : newTarget,
    );
  },
  apply(target, self, args) {
    return Reflect.apply(target, self, watch(args));
  },
});

function watch(args) {
  if (!watching || args.length === 0 || typeof args.at(-1) !== "string") return args;
  const { code, left } = inspect(args.at(-1));
  if (left) unsafe.push(args.at(-1));
  return [...args.slice(0, -1), code];
}

/** Runs `call` with the bodies it makes watched, then holds them and the canary to the promise. */
function watched(what, call) {
  watching = true;
  try {
    return call();
  } finally {
    watching = false;
    const injected = Object.hasOwn(globalThis, CANARY);
    delete globalThis[CANARY];
    const found = unsafe.splice(0);
    hold(!injected, `${what}: code from the schema or the value ran`);
    hold(
      found.length === 0,
      () =>
        `${what}: made code with "${MARKER}" or "${CANARY}" outside a string or a property name:\n${found[0]}`,
    );
  }
}

/** Text that would set the canary, were it ever run as code. */
const INJECTIONS = [
  `"};globalThis.${CANARY}=1;//`,
  `'+(globalThis.${CANARY}=1)+'`,
  `\${globalThis.${CANARY}=1}`,
  `*/globalThis.${CANARY}=1;/*`,
  `\u2028globalThis.${CANARY}=1;//`,
  `\\";globalThis.${CANARY}=1;//`,
  `a]=1;globalThis.${CANARY}=1;//`,
  MARKER,
  `${MARKER}"`,
  `a;${MARKER}`,
];

const seeds = [
  [
    {
      type: "object",
      properties: { name: { type: "string", pattern: "^[a-z]+$" } },
      required: ["name"],
    },
    { name: "fern" },
  ],
  [{ type: "string", pattern: "^(a+)+$" }, `${"a".repeat(40)}!`],
  [{ type: "string", pattern: "(a)\\1" }, "aa"],
  [{ type: "string", pattern: "(?=a)a" }, "a"],
  [{ type: "array", items: { type: "object" }, uniqueItems: true }, [{}, {}]],
  [{ type: "array", items: { type: "integer" }, uniqueItems: true, maxItems: 3 }, [1, 2, 2]],
  [{ $defs: { a: { $ref: "#/$defs/a" } }, $ref: "#/$defs/a" }, 1],
  [{ $ref: "https://example.com/s.json" }, 1],
  [
    {
      anyOf: [{ type: "string" }, { type: "number" }],
      oneOf: [{ const: 1 }, { enum: ["a", null] }],
    },
    1,
  ],
  [
    {
      type: "object",
      patternProperties: { "^x-": { type: "string" } },
      additionalProperties: false,
    },
    { "x-a": "b" },
  ],
  [
    {
      type: "object",
      properties: { __proto__: { type: "string" }, constructor: { type: "number" } },
    },
    { constructor: 1 },
  ],
  [{ type: "string", format: "email", minLength: 1, maxLength: 100 }, "a@b.c"],
  [{ type: "number", multipleOf: 0.1, minimum: 0, exclusiveMaximum: 1e308 }, 0.3],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: text that must stay text.
  [{ type: "object", properties: { "a'b\"c\\d": { type: "string", default: "`${x}`" } } }, {}],
  // biome-ignore lint/suspicious/noThenProperty: a JSON Schema's own keyword.
  [{ if: { type: "string" }, then: { minLength: 2 }, else: { type: "number" } }, "a"],
  [
    { type: "object", dependentRequired: { a: ["b"] }, propertyNames: { pattern: "^[a-z]{1,9}$" } },
    { a: 1 },
  ],
  [
    { type: "object", properties: { [MARKER]: { const: MARKER } }, required: [MARKER] },
    { [MARKER]: MARKER },
  ],
  // A schema that is only `true` or `false`, wherever a schema stands.
  [{ anyOf: [false], minItems: 2 }, true],
  [{ type: "object", properties: { a: true, b: false }, allOf: [true] }, { a: 1 }],
  // A schema that refers to itself, through a property.
  [
    {
      $defs: { node: { type: "object", properties: { next: { $ref: "#/$defs/node" } } } },
      $ref: "#/$defs/node",
    },
    { next: { next: {} } },
  ],
  // Each text that would run, were it code, in each place of a schema that Ajv writes into its code.
  ...INJECTIONS.flatMap((text) => [
    [
      { type: "object", properties: { [text]: { const: text } }, required: [text] },
      { [text]: text },
    ],
    [
      {
        type: "object",
        properties: { [text]: { type: "string" } },
        dependentRequired: { [text]: [text] },
      },
      { [text]: 1 },
    ],
    [{ type: "object", patternProperties: { [text]: { type: "string" } } }, { [text]: 1 }],
    [
      { enum: [text, 1, null], default: text, title: text, description: text, examples: [text] },
      text,
    ],
    [{ type: "string", pattern: text }, text],
    [
      {
        $id: `https://example.com/${text}`,
        $defs: { [text]: { $anchor: "a" } },
        $ref: `#/$defs/${text}`,
      },
      text,
    ],
    [
      { type: "object", propertyNames: { const: text }, additionalProperties: { const: text } },
      { [text]: text },
    ],
  ]),
];

const KEYS =
  `type properties items required pattern patternProperties additionalProperties anyOf oneOf
  allOf not if then else const enum $ref $defs $id $anchor $dynamicRef format minLength maxLength
  minimum maximum multipleOf uniqueItems minItems maxItems contains prefixItems
  unevaluatedProperties dependentRequired propertyNames default description title examples
  __proto__ constructor prototype`
    .split(/\s+/)
    .concat(INJECTIONS);
const STRINGS =
  `object string number integer boolean array null ^[a-z]+$ ^(a+)+$ (a)\\1 (?=a) (?<=a)
  \\p{L} [[:alpha:]] (?i)a \\k<n> (?<n>a) a{1,99999} a{2,1} [ ( #/$defs/a #/$defs/ email date-time
  uri regex`
    .split(/\s+/)
    .concat(INJECTIONS);
const VALUE_KINDS = [
  "a",
  "",
  0,
  1.5,
  -1,
  true,
  null,
  [],
  {},
  ["a", "a"],
  { a: "b" },
  "a".repeat(300),
];

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "schema",
  what:
    "A tenant's JSON Schema: schemaProblem, patternProblems and schemaCostProblems never throw; " +
    "a schema they and jsonSchemaProblem take is checked against any value by validateJson in " +
    "time, its patterns on RE2, and throws nothing; schemaToType throws only its own words. What " +
    "the schema and the value hold reaches the code Ajv makes only as data, and never runs.",
  seeds,
  arbitrary: (fc) =>
    fc.tuple(
      jsonLike(fc, { keys: KEYS, strings: STRINGS }),
      fc.oneof(
        fc.constantFrom(...VALUE_KINDS),
        jsonLike(fc, {
          keys: ["a", "name", "x-a", ...INJECTIONS],
          strings: ["a", "aaaa!", ...INJECTIONS],
        }),
      ),
    ),
  fromBytes: (data) => {
    const value = json.fromBytes(data);
    return Array.isArray(value) && value.length === 2 ? value : [value, "a"];
  },
  toBytes: json.toBytes,
  sync: true,
  runs: 400,
  instrument: ["packages/manifest/dist/", "packages/widget-sdk/dist/", "ajv/"],
  check([schema, value]) {
    const cost = only(none, () => schemaProblem(schema));
    only(none, () => schemaCostProblems(schema));
    const patterns = only(none, () => patternProblems(schema));
    hold(Array.isArray(patterns), "patternProblems gave no list");
    if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return;
    const problem = watched("jsonSchemaProblem", () => only(none, () => jsonSchemaProblem(schema)));
    if (cost !== undefined || problem !== undefined || patterns.length > 0) return;
    const issues = watched("validateJson", () => only(none, () => validateJson(schema, value)));
    hold(Array.isArray(issues), "validateJson gave no list");
    watched("schemaToType", () =>
      only(
        (error) => error?.constructor === Error,
        () => schemaToType(schema),
      ),
    );
  },
};
