/**
 * What each step of a flow, and each start, gives: a JSON Schema for `steps.<name>.output` and for
 * `trigger`. Pure, and given what it cannot know by a context, so that the console, the control
 * plane and the command line all ask it alike.
 *
 * A schema is never a guess: where nothing is declared (a script with no `output`, a table that is
 * not chosen, an undeclared webhook body) the answer is `undefined`, which a check never refuses.
 */
import { PLATFORM_EVENT_PREFIX, PLATFORM_EVENTS } from "./bundle-check.js";
import type { FlowBody, FlowNode, FlowTrigger } from "./flow.js";
import { APPROVAL_OUTCOMES, OTHERWISE } from "./flow.js";
import type { FormField } from "./form.js";

/** A JSON Schema. */
export type JsonSchema = Record<string, unknown>;

type StepOf<Type extends FlowNode["type"]> = Extract<FlowNode, { type: Type }>;

/** What inference needs and the caller must supply. Everything is optional: what is missing is untyped. */
export interface SchemaContext {
  /**
   * The schema of what a script gives, by its path. `step` is the step that runs it, for a
   * core node that is typed by what the step chooses (see `stepTable`).
   */
  scriptOutput?: (script: string, step: StepOf<"script">) => JsonSchema | undefined;
  /** The schema of what a script takes, by its path. Without it, its inputs are untyped. */
  scriptInput?: (script: string) => JsonSchema | undefined;
  /** The body of a flow of the workspace, by its path. */
  flow?: (path: string) => FlowBody | undefined;
  /** The payload schema of an event of the workspace, by its name. Platform events are known here. */
  eventPayload?: (event: string) => JsonSchema | undefined;
  /** The schema of an expression's value. Without it, each value of a `set` is untyped. */
  expressionType?: (expression: string) => JsonSchema | undefined;
}

const NULL: JsonSchema = { type: "null" };
const OBJECT: JsonSchema = { type: "object" };

/** The output of an item of a foreach that failed and was let go: `continueOnError`. */
export const ITEM_ERROR_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    error: { type: "object", properties: { message: { type: "string" } }, required: ["message"] },
  },
  required: ["error"],
};

/**
 * What an approval gives, whichever way it ends. `outcome` is the edge it left by. `decided_by` is
 * who decided, `{ type, id, name }`, and null when nobody did: a timeout. `via` is there when the
 * decision was made in an app.
 */
export const APPROVAL_OUTPUT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: [...APPROVAL_OUTCOMES] },
    approved: { type: "boolean" },
    comment: { type: ["string", "null"] },
    decided_by: {
      type: ["object", "null"],
      properties: {
        type: { type: "string", enum: ["member", "service_account"] },
        id: { type: "string" },
        name: { type: "string" },
      },
      required: ["type", "id", "name"],
    },
    via: { type: "string" },
  },
  required: ["outcome", "approved", "comment", "decided_by"],
};

/** What a respond step gives. */
export const RESPOND_OUTPUT_SCHEMA: JsonSchema = {
  type: "object",
  properties: { status: { type: "integer" }, answered: { type: "boolean" } },
  required: ["status", "answered"],
};

/** The schema of a branch's output: the case it took, by name, or `otherwise`. */
function branchSchema(node: StepOf<"branch">): JsonSchema {
  return {
    type: "object",
    properties: {
      case: { type: "string", enum: [...node.cases.map((one) => one.name), OTHERWISE] },
    },
    required: ["case"],
  };
}

/** The text an expression is, when it is nothing but a string literal: `"inventory/items"`. */
export function literalText(expression: string | undefined): string | undefined {
  const match = expression?.trim().match(/^(?:"([^"\\]*)"|'([^'\\]*)')$/);
  return match ? (match[1] ?? match[2]) : undefined;
}

/**
 * The table a script step works on, when its `inputs` name it with a string literal. Nothing for
 * an expression, or for a step that gives its whole input as one expression.
 */
export function stepTable(step: StepOf<"script">): string | undefined {
  return literalText(step.inputs?.table);
}

/**
 * The nodes a run ends with: those nothing leads on from, apart from by an error path. The
 * engine's rule for a flow's output, and so a sub-flow's. A trigger is skipped and a fail never
 * succeeds, so neither gives one.
 */
export function lastSteps(body: Pick<FlowBody, "nodes" | "edges">): string[] {
  return Object.entries(body.nodes)
    .filter(
      ([id, node]) =>
        node.type !== "trigger" &&
        node.type !== "fail" &&
        body.edges.filter((edge) => edge.from === id).every((edge) => edge.error),
    )
    .map(([id]) => id);
}

/**
 * What a flow ends with: the schema it declares, or an object keyed by its last steps, each as
 * its own schema tells (anything where it is untyped). A step on a branch not taken is not in
 * the object, so none is required.
 */
export function flowOutputSchema(
  body: FlowBody,
  context: SchemaContext = {},
  seen: readonly string[] = [],
): JsonSchema {
  if (body.output !== undefined) return body.output;
  const properties: Record<string, unknown> = {};
  for (const id of lastSteps(body)) {
    const node = body.nodes[id] as FlowNode;
    properties[id] = stepOutputSchemaIn(node, context, seen) ?? {};
  }
  // In a flow with one start, no choice and no error path, every last step runs: each is there.
  const nodes = Object.values(body.nodes);
  const straight =
    nodes.filter((node) => node.type === "trigger").length === 1 &&
    !nodes.some((node) => node.type === "branch" || node.type === "approval") &&
    !body.edges.some((edge) => edge.error || edge.output !== undefined);
  return {
    type: "object",
    properties,
    ...(straight ? { required: Object.keys(properties) } : {}),
  };
}

function childOutput(
  path: string | undefined,
  context: SchemaContext,
  seen: readonly string[],
): JsonSchema | undefined {
  if (path === undefined || seen.includes(path)) return undefined;
  const child = context.flow?.(path);
  return child ? flowOutputSchema(child, context, [...seen, path]) : undefined;
}

function stepOutputSchemaIn(
  node: FlowNode,
  context: SchemaContext,
  seen: readonly string[],
): JsonSchema | undefined {
  switch (node.type) {
    case "trigger":
      return startOutputSchema(node.trigger, context);
    case "script":
      return context.scriptOutput?.(node.script, node);
    case "set": {
      const keys = Object.keys(node.values);
      return {
        type: "object",
        properties: Object.fromEntries(
          keys.map((key) => [key, context.expressionType?.(node.values[key] as string) ?? {}]),
        ),
        required: keys,
      };
    }
    case "branch":
      return branchSchema(node);
    case "foreach": {
      const one =
        node.script !== undefined
          ? context.scriptOutput?.(node.script, {
              type: "script",
              script: node.script,
              ...(node.with ? { with: node.with } : {}),
            })
          : childOutput(node.flow, context, seen);
      if (one === undefined) return { type: "array" };
      return {
        type: "array",
        items: node.continueOnError === true ? { anyOf: [one, ITEM_ERROR_SCHEMA] } : one,
      };
    }
    case "join":
    case "delay":
    case "fail":
      return NULL;
    case "approval":
      return APPROVAL_OUTPUT_SCHEMA;
    case "subflow":
      return childOutput(node.flow, context, seen);
    case "respond":
      return RESPOND_OUTPUT_SCHEMA;
  }
}

/**
 * What `steps.<name>.output` holds for a step, as a JSON Schema, or `undefined` where nothing
 * is declared. Adding a kind of step is a compile error here until it has an answer.
 */
export function stepOutputSchema(
  node: FlowNode,
  context: SchemaContext = {},
): JsonSchema | undefined {
  return stepOutputSchemaIn(node, context, []);
}

const FORM_FIELD_SCHEMA: Record<FormField["type"], (field: FormField) => JsonSchema> = {
  text: () => ({ type: "string" }),
  textarea: () => ({ type: "string" }),
  email: () => ({ type: "string" }),
  number: () => ({ type: "number" }),
  date: () => ({ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  select: (field) => ({ type: "string", enum: field.options ?? [] }),
  checkbox: () => ({ type: "boolean" }),
};

/** What a form gives: one value per field, by name. A box that is not ticked is false, so is always there. */
export function formInputSchema(fields: readonly FormField[]): JsonSchema {
  return {
    type: "object",
    properties: Object.fromEntries(
      fields.map((field) => [
        field.name,
        {
          // A type the schema does not know is said by the manifest's own check; here it is text.
          ...(Object.hasOwn(FORM_FIELD_SCHEMA, field.type)
            ? FORM_FIELD_SCHEMA[field.type](field)
            : { type: "string" }),
          ...(field.label ? { title: field.label } : {}),
          ...(field.help ? { description: field.help } : {}),
        },
      ]),
    ),
    required: fields
      .filter((field) => field.required || field.type === "checkbox")
      .map((f) => f.name),
  };
}

/** The payload schema of an event the platform publishes, by name. */
export function platformEventSchema(name: string): JsonSchema | undefined {
  if (!name.startsWith(PLATFORM_EVENT_PREFIX)) return undefined;
  return PLATFORM_EVENTS.find((one) => one.name === name)?.schema;
}

/** What a webhook with `input: request` hands over, with the declared body schema in `body`. */
function requestSchema(body: JsonSchema | undefined): JsonSchema {
  return {
    type: "object",
    properties: {
      method: { type: "string" },
      headers: {
        type: "object",
        additionalProperties: {
          anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
        },
      },
      query: OBJECT,
      body: body ?? {},
      rawBody: { type: "string" },
    },
    required: ["method", "headers", "query", "body", "rawBody"],
  };
}

/**
 * What a schedule start gives: the time its run was due, which a run that started late (the
 * instance was down, or its triggers paused) keeps. A test run, or one fired by hand, is given the
 * time it was asked for.
 */
const SCHEDULE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    scheduled_for: {
      type: "string",
      format: "date-time",
      description: "The time this run was due, in ISO 8601, even when it started later.",
      examples: ["2026-11-30T09:00:00Z"],
    },
  },
  required: ["scheduled_for"],
  additionalProperties: false,
};

/**
 * What `trigger` holds in a flow that starts this way, as a JSON Schema, or `undefined` where it
 * is not declared (a webhook with no `body`).
 */
export function startOutputSchema(
  trigger: FlowTrigger,
  context: SchemaContext = {},
): JsonSchema | undefined {
  switch (trigger.type) {
    case "manual":
      return trigger.input ?? OBJECT;
    case "schedule":
      // A schedule with a source starts a run for each item the source finds: the item is the input.
      return trigger.source ? undefined : SCHEDULE_OUTPUT;
    case "webhook":
      return trigger.input === "request" ? requestSchema(trigger.body) : trigger.body;
    case "event":
      return platformEventSchema(trigger.event) ?? context.eventPayload?.(trigger.event);
    case "form":
      return formInputSchema(trigger.fields);
  }
}
