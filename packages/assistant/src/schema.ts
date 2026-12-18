/**
 * Tool schemas as an agent is given them. MCP (`apps/control-plane/src/routes/mcp.ts`) and the
 * assistant trim them with the same function, so an agent outside and the assistant inside see
 * the same tools; a provider is also spared the keywords no model uses (`modelSchema`).
 */

/** A JSON Schema, as plain data. */
export type JsonSchema = Record<string, unknown>;

/**
 * A schema as an agent is best given it: without `$schema`, and without a
 * `pattern` that only restates the `format` beside it, which zod writes out as
 * a long regular expression, and without the bounds zod gives every integer,
 * which say only that it is a safe integer. Validation still uses the schema as declared.
 */
export function leanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(leanSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const given = schema as Record<string, unknown>;
  const restated = typeof given.format === "string" && typeof given.pattern === "string";
  return Object.fromEntries(
    Object.entries(given)
      .filter(
        ([key, value]) =>
          !(key === "$schema" && typeof value === "string") &&
          !(key === "pattern" && restated) &&
          !(
            (key === "maximum" || key === "minimum") &&
            Math.abs(value as number) === Number.MAX_SAFE_INTEGER
          ),
      )
      .map(([key, value]) => [key, leanSchema(value)]),
  );
}

/**
 * Keywords no model uses: the console's own (`x-order` keeps a form's order, `x-pick` and
 * `x-row-of` say what a field picks from) and `title`, a form's label beside the `description`
 * a model reads. MCP keeps them, since an outside agent may draw a form from them (#370).
 */
const UNSAID = new Set(["x-order", "x-pick", "x-row-of", "title"]);

/** Keywords whose value maps names to subschemas: its keys are names, not keywords. */
const NAMED = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

const withoutUnsaid = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutUnsaid);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !UNSAID.has(key))
      .map(([key, inner]) => [
        key,
        NAMED.has(key) && inner !== null && typeof inner === "object" && !Array.isArray(inner)
          ? Object.fromEntries(
              Object.entries(inner).map(([name, one]) => [name, withoutUnsaid(one)]),
            )
          : withoutUnsaid(inner),
      ]),
  );
};

/**
 * A schema as a provider is given it: `leanSchema`, and without the keywords no model uses. A
 * property named like one of them (a field called `title`) is kept.
 */
export const modelSchema = (schema: unknown): unknown => withoutUnsaid(leanSchema(schema));

/** Whether a schema refers to definitions elsewhere in its document, which do not travel. */
export const refers = (schema: unknown): boolean =>
  Array.isArray(schema)
    ? schema.some(refers)
    : schema !== null &&
      typeof schema === "object" &&
      Object.entries(schema).some(([key, value]) => key === "$ref" || refers(value));

/** A tool as a provider is told of it. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the tool's input, an object. */
  inputSchema: JsonSchema;
}

/**
 * What a tool does, as #288 names it. Every gate (the loop's, the cards', the docs') reads it
 * from one table of the loop's tools. A provider is never told it: `prepareTools` sends only a
 * tool's name, description and schema, whatever else the loop's tool carries.
 *
 * `ask` is the assistant asking the person a question (`ask_person`): it changes nothing, and
 * the loop waits for the answer. `cancel` stops a run, which cannot be undone and can leave work
 * half done (#377): it always asks, Auto too. `share` shows something of the person's, and the rows
 * it reads, to other people (#380): it always asks, Auto too.
 * `bind` points a data source or connection somewhere, with a password the person types on the
 * card and the model never sees (#379): it always asks.
 * `code` saves a draft of code, a script or a code model: a worker runs that code once it is
 * saved, to read what it takes and gives, so it always asks, Auto too.
 */
export type ToolEffect =
  | "read"
  | "draft"
  | "code"
  | "operate"
  | "decide"
  | "cancel"
  | "share"
  | "remove"
  | "bind"
  | "ask";

export const TOOL_EFFECTS: readonly ToolEffect[] = [
  "read",
  "draft",
  "code",
  "operate",
  "decide",
  "cancel",
  "share",
  "remove",
  "bind",
  "ask",
];

/**
 * A schema in the form one provider takes. `schema` is absent when it cannot be given at all, and
 * the tool is then left out of that provider's requests. `losses` names each keyword dropped.
 */
export interface Translated {
  schema?: JsonSchema;
  losses: string[];
}

export type TranslateSchema = (schema: JsonSchema) => Translated;

/**
 * The default: JSON Schema as it is, trimmed by `modelSchema`. Every provider at launch takes
 * JSON Schema whole (Gemini through `parametersJsonSchema`, #289). A schema with `$ref` cannot be
 * given, since its definitions do not travel with it.
 */
export const translateSchema: TranslateSchema = (schema) =>
  refers(schema) ? { losses: ["$ref"] } : { schema: modelSchema(schema) as JsonSchema, losses: [] };

/** One line for the log. It names tools and keywords, nothing a person typed. */
export type Log = (message: string, details: Record<string, unknown>) => void;

export interface PreparedTools {
  tools: ToolSpec[];
  /** Tools left out because their schema could not be given, with why. */
  omitted: { name: string; losses: string[] }[];
  /** Tools given with keywords dropped. */
  lossy: { name: string; losses: string[] }[];
}

/** Tools as one provider is given them, through its `translateSchema`; logs what was lost. */
export function prepareTools(
  tools: readonly ToolSpec[],
  translate: TranslateSchema,
  log?: Log,
): PreparedTools {
  const out: PreparedTools = { tools: [], omitted: [], lossy: [] };
  for (const tool of tools) {
    const { schema, losses } = translate(tool.inputSchema);
    if (!schema) {
      out.omitted.push({ name: tool.name, losses });
      log?.("A tool was left out: its schema cannot be given to this provider", {
        tool: tool.name,
        losses,
      });
      continue;
    }
    if (losses.length > 0) {
      out.lossy.push({ name: tool.name, losses });
      log?.("A tool's schema lost keywords this provider does not take", {
        tool: tool.name,
        losses,
      });
    }
    out.tools.push({ name: tool.name, description: tool.description, inputSchema: schema });
  }
  return out;
}
