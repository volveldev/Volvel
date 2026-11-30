import {
  checkExpression,
  expectationOf,
  type FlowBody,
  flowExpressions,
  type JsonSchema,
  type SchemaContext,
  type ScopeType,
  scopeAtPath,
} from "@volvel/manifest";
import type { FlowContracts } from "./flowContracts.ts";
import { fieldOfPlace } from "./problemField.ts";

/** What the flow editor's expression fields are checked against: pure, so it is tested without a page. */

/** The schemas the scope reads, from the contracts the control plane serves. A contract that is not there is untyped. */
export function contextFromContracts(contracts: FlowContracts | undefined): SchemaContext {
  if (!contracts) return {};
  const scripts = new Map((contracts.scripts ?? []).map((one) => [one.path, one]));
  const core = new Map((contracts.coreNodes ?? []).map((one) => [one.path, one]));
  const flows = new Map((contracts.flows ?? []).map((one) => [one.path, one]));
  const events = new Map((contracts.events ?? []).map((one) => [one.name, one]));
  return {
    scriptOutput: (script) => (scripts.get(script) ?? core.get(script))?.output as JsonSchema,
    // A flow's contract is what it gives and what its one manual start takes: a body that only
    // declares those is enough for the scope and for what a step that runs it must hand over.
    flow: (path) => {
      const one = flows.get(path);
      if (!one) return undefined;
      const manual = (one.starts ?? []).filter((start) => start === "manual").length === 1;
      if (!one.output && !(manual && one.input)) return undefined;
      return {
        nodes:
          manual && one.input
            ? { start: { type: "trigger", trigger: { type: "manual", input: one.input } } }
            : {},
        edges: [],
        // Undeclared, what it gives is untyped, as it is with no contract at all.
        output: one.output ?? {},
      } as FlowBody;
    },
    eventPayload: (event) => events.get(event)?.payload as JsonSchema | undefined,
    scriptInput: (script) => (scripts.get(script) ?? core.get(script))?.input as JsonSchema,
  };
}

/**
 * What an expression field must give, by its place in the step (`flowExpressions`' own paths):
 * the manifest package's one function, the same the deploy check reads.
 */
export const expectOf = expectationOf;

/** A problem of one expression field, in the editor's list. */
export interface TypedProblem {
  message: string;
  node: string;
  field: string;
}

/**
 * The definite mistakes of every expression of a flow: what the typed scope shows is wrong. Values
 * of unknown type are never mistakes. Each says where it is, so that the header's count includes
 * it and pressing it focuses the field.
 */
export function typedProblems(
  body: Pick<FlowBody, "nodes" | "edges">,
  context: SchemaContext,
): TypedProblem[] {
  const found: TypedProblem[] = [];
  for (const { path, expression } of flowExpressions(body as FlowBody)) {
    if (expression.trim() === "") continue;
    const scope = scopeAtPath(body as FlowBody, path, context);
    const [, node, field] = path.match(/^\/body\/nodes\/([^/]+)\/(.+)$/) ?? [];
    if (!scope || !node || !field) continue;
    const { diagnostics } = checkExpression(
      expression,
      scope,
      expectOf((body as FlowBody).nodes[node], field, context),
    );
    const first = diagnostics.find((one) => one.severity === "error");
    if (first)
      found.push({
        node,
        // The inspector's field to focus, not the manifest's address of it.
        field:
          fieldOfPlace(body.nodes as Record<string, Record<string, unknown>>, node, field) ?? field,
        message: `${node}: ${first.message}`,
      });
  }
  return found;
}

/** What a type is, in a word or two for a person. */
export function describeType(type: ScopeType | undefined): string {
  if (!type) return "unknown";
  switch (type.kind) {
    case "any":
      return "any value";
    case "string":
      return "text";
    case "double":
      return "number";
    case "bool":
      return "true or false";
    case "timestamp":
      return "date and time";
    case "list":
      return `list of ${describeType(type.item)}`;
    case "object": {
      const keys = Object.keys(type.fields);
      return keys.length === 0
        ? "object"
        : `object (${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""})`;
    }
  }
}

/** What was seen when the flow last ran, or was given as a sample: what a name holds, as a value. */
export interface SampleData {
  /** What the start gave. */
  trigger?: unknown;
  /** What each step that ran gave, by step. */
  steps: Record<string, unknown>;
  /** A foreach's first item, when its list is known. */
  item?: unknown;
  event?: unknown;
  /** Where this came from, in words ("the last test run"). */
  from: string;
}

/** Steps the path text into names: `a.b['c'][0]` is a, b, c, 0. Undefined when it is not a plain path. */
export function pathParts(text: string): (string | number)[] | undefined {
  const parts: (string | number)[] = [];
  let rest = text.trim();
  const head = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/);
  if (!head) return undefined;
  parts.push(head[0]);
  rest = rest.slice(head[0].length);
  while (rest.length > 0) {
    const dot = rest.match(/^\.\??([A-Za-z_][A-Za-z0-9_]*)/);
    const key = rest.match(/^\[\??\s*(?:'([^']*)'|"([^"]*)"|(\d+))\s*\]/);
    if (dot) {
      parts.push(dot[1] as string);
      rest = rest.slice(dot[0].length);
    } else if (key) {
      parts.push(key[3] !== undefined ? Number(key[3]) : ((key[1] ?? key[2]) as string));
      rest = rest.slice(key[0].length);
    } else return undefined;
  }
  return parts;
}

/** The value a path holds in the sample data, or undefined. A step's short name reads its output. */
export function valueAtPath(text: string, data: SampleData | undefined): unknown {
  if (!data) return undefined;
  const parts = pathParts(text);
  if (!parts) return undefined;
  const [head, ...rest] = parts as [string, ...(string | number)[]];
  let current: unknown;
  if (head === "steps") {
    // The sample of a step is its output: `steps.x.output.y`.
    const [id, field, ...more] = rest;
    if (id === undefined)
      return Object.fromEntries(
        Object.entries(data.steps).map(([key, value]) => [key, { output: value }]),
      );
    const output = data.steps[String(id)];
    if (output === undefined) return undefined;
    if (field === undefined) return { output };
    return field === "output" ? walk(output, more) : undefined;
  }
  if (head === "trigger") current = data.trigger;
  else if (head === "item") current = data.item;
  else if (head === "event") current = data.event;
  else if (Object.hasOwn(data.steps, head)) current = data.steps[head];
  else return undefined;
  return walk(current, rest);
}

function walk(from: unknown, keys: (string | number)[]): unknown {
  let current = from;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}

/** A sample as a short line. */
export function sampleText(value: unknown, width = 80): string {
  const text = JSON.stringify(value);
  if (text === undefined) return "";
  return text.length > width ? `${text.slice(0, width - 1)}…` : text;
}
