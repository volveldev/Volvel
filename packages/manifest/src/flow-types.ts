/**
 * The gate of definite type errors: every expression of a flow, run through the checker with the
 * kind its field must give. `volvel build`, a deploy and a test run all call this one function, so
 * they cannot disagree. Only errors are returned; a warning never refuses anything, and a value of
 * unknown type is never an error.
 */

import { fitsItsKind } from "./bundle-check.js";
import { type FlowBody, type FlowNode, flowExpressions } from "./flow.js";
import {
  type CheckOptions,
  checkExpression,
  type Diagnostic,
  type ScopeKind,
  type SourceRange,
} from "./flow-check.js";
import type { JsonSchema, SchemaContext } from "./flow-schemas.js";
import {
  type ContractManifest,
  contractsFromManifests,
  flowUpstream,
  schemaToScopeType,
  scopeAtPath,
} from "./flow-scope.js";
import { own } from "./own.js";

export interface FlowTypeProblem {
  /** The flow's manifest path. */
  flow: string;
  /** `/body/nodes/<node>/<field>`. */
  path: string;
  /** The field after the node: `input`, `cases/0/when`. */
  field: string;
  expression: string;
  range: SourceRange;
  /** What is wrong, in the checker's words, ending in the position (`at 14-19`). */
  message: string;
}

/** The kind a script input of this schema must be, when it is plain: text, a number, true or false. */
function inputKind(schema: JsonSchema | undefined): ScopeKind | undefined {
  if (!schema) return undefined;
  // A text with a format (a date, a moment) may be given as a moment: that is not a mismatch.
  if (typeof schema.format === "string") return undefined;
  const type = schemaToScopeType(schema);
  return type.kind === "string" || type.kind === "double" || type.kind === "bool"
    ? type.kind
    : undefined;
}

/** The input schema of the one manual start of a flow, when it has one. */
function manualInput(child: FlowBody | undefined): JsonSchema | undefined {
  const starts = Object.values(child?.nodes ?? {}).filter(
    (node) => node.type === "trigger" && node.trigger.type === "manual",
  );
  const only = starts.length === 1 ? starts[0] : undefined;
  return only?.type === "trigger" && only.trigger.type === "manual"
    ? only.trigger.input
    : undefined;
}

/**
 * What an expression field of a step must give, by its place in the step (`flowExpressions`' own
 * paths). The one function the deploy check and the editor both read, so they cannot disagree:
 * - a branch's `when` and an event's filter: true or false; a foreach's `items`: a list; a header: text;
 * - a script's `inputs/<name>`: the kind of that input in the script's schema, when it is plain;
 * - a script's, sub-flow's or foreach flow's whole `input`, written as a map: the keys of its schema.
 * Anything untyped or `any` asks for nothing, so it is never an error.
 */
export function expectationOf(
  node: FlowNode | undefined,
  field: string,
  context: SchemaContext = {},
): CheckOptions {
  if (field === "trigger/filter" || /^cases\/\d+\/when$/.test(field)) return { expect: "bool" };
  if (field === "items") return { expect: "list" };
  if (field.startsWith("headers/")) return { expect: "string" };
  if (node?.type === "script") {
    if (field.startsWith("inputs/")) {
      const name = field.slice("inputs/".length);
      const schema = context.scriptInput?.(node.script);
      const properties = schema?.properties;
      const one =
        typeof properties === "object" && properties !== null
          ? ((properties as Record<string, unknown>)[name] as JsonSchema | undefined)
          : undefined;
      const expect = inputKind(one);
      return expect ? { expect } : {};
    }
    if (field === "input") {
      const shape = schemaToScopeType(context.scriptInput?.(node.script));
      return shape.kind === "object" ? { shape } : {};
    }
  }
  // A sub-flow, or a foreach that runs a flow, is given what the child's one manual start takes.
  if (
    (node?.type === "subflow" || node?.type === "foreach") &&
    field === "input" &&
    node.flow !== undefined
  ) {
    const shape = schemaToScopeType(manualInput(context.flow?.(node.flow)));
    return shape.kind === "object" ? { shape } : {};
  }
  return {};
}

/** Most expressions checked in one flow: the schema allows 200 nodes, each with a handful. */
const MAX_CHECKED = 2000;

/** The errors in one flow's expressions. `context` carries the contracts of what it calls. */
export function checkFlowBodyTypes(
  body: FlowBody,
  context: SchemaContext = {},
): Omit<FlowTypeProblem, "flow">[] {
  const problems: Omit<FlowTypeProblem, "flow">[] = [];
  const upstream = flowUpstream(body);
  for (const { path, expression } of flowExpressions(body).slice(0, MAX_CHECKED)) {
    const scope = scopeAtPath(body, path, context, { upstream });
    if (!scope) continue;
    const field = path.replace(/^\/body\/nodes\/[^/]+\//, "");
    const node = own(body.nodes, path.split("/")[3] as string);
    const result = checkExpression(expression, scope, expectationOf(node, field, context));
    const errors: Diagnostic[] = result.diagnostics.filter((one) => one.severity === "error");
    // A wait gives text or a moment; the checker takes one kind.
    if (
      field === "until" &&
      errors.length === 0 &&
      result.type &&
      result.type.kind !== "any" &&
      result.type.kind !== "string" &&
      result.type.kind !== "timestamp"
    ) {
      errors.push({
        range: { start: 0, end: expression.length },
        severity: "error",
        code: "wrong_result",
        message: `this gives ${result.type.kind === "double" ? "a number" : `a ${result.type.kind}`}; here it must give text or a moment`,
      });
    }
    for (const one of errors) {
      problems.push({
        path,
        field,
        expression,
        range: one.range,
        message: `${one.message} (at ${one.range.start}-${one.range.end})`,
      });
    }
  }
  return problems;
}

/**
 * The errors in every flow of a bundle's manifests, with contracts read from the same manifests.
 * `only` limits it to some flows (by manifest path). A manifest without the shape of its kind is
 * left out: `checkBundleManifests` says what is wrong with it.
 */
export function checkFlowTypes(
  manifests: readonly ContractManifest[],
  options: { only?: ReadonlySet<string> } = {},
): FlowTypeProblem[] {
  const sound = manifests.filter((manifest) => manifest.kind !== "flow" || fitsItsKind(manifest));
  const context = contractsFromManifests(sound);
  const problems: FlowTypeProblem[] = [];
  for (const manifest of sound) {
    if (manifest.kind !== "flow") continue;
    if (options.only && !options.only.has(manifest.path)) continue;
    const body = manifest.body as unknown as FlowBody;
    for (const problem of checkFlowBodyTypes(body, context)) {
      problems.push({ flow: manifest.path, ...problem });
    }
  }
  return problems;
}

/** A problem as the build and the deploy list it: `<flow> (flow): <path> <message>`. */
export const flowTypeProblemText = (problem: FlowTypeProblem): string =>
  `${problem.flow} (flow): ${problem.path} ${problem.message}`;
