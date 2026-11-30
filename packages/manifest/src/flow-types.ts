/**
 * The gate of definite type errors: every expression of a flow, run through the checker with the
 * kind its field must give. `volvel build`, a deploy and a test run all call this one function, so
 * they cannot disagree. Only errors are returned; a warning never refuses anything, and a value of
 * unknown type is never an error.
 */

import { type FlowBody, flowExpressions } from "./flow.js";
import {
  checkExpression,
  type Diagnostic,
  type ScopeKind,
  type SourceRange,
} from "./flow-check.js";
import type { SchemaContext } from "./flow-schemas.js";
import {
  type ContractManifest,
  contractsFromManifests,
  flowUpstream,
  scopeAtPath,
} from "./flow-scope.js";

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

/** The kind a field must give, when it must give one. */
function expectedKind(field: string): ScopeKind | undefined {
  if (field === "trigger/filter" || /^cases\/\d+\/when$/.test(field)) return "bool";
  if (field === "items") return "list";
  if (field.startsWith("headers/")) return "string";
  return undefined;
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
    const expect = expectedKind(field);
    const result = checkExpression(expression, scope, expect ? { expect } : {});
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
 * `only` limits it to some flows (by manifest path).
 */
export function checkFlowTypes(
  manifests: readonly ContractManifest[],
  options: { only?: ReadonlySet<string> } = {},
): FlowTypeProblem[] {
  const context = contractsFromManifests(manifests);
  const problems: FlowTypeProblem[] = [];
  for (const manifest of manifests) {
    if (manifest.kind !== "flow") continue;
    if (options.only && !options.only.has(manifest.path)) continue;
    const body = manifest.body as unknown as FlowBody;
    if (!body || typeof body !== "object" || typeof body.nodes !== "object") continue;
    for (const problem of checkFlowBodyTypes(body, context)) {
      problems.push({ flow: manifest.path, ...problem });
    }
  }
  return problems;
}

/** A problem as the build and the deploy list it: `<flow> (flow): <path> <message>`. */
export const flowTypeProblemText = (problem: FlowTypeProblem): string =>
  `${problem.flow} (flow): ${problem.path} ${problem.message}`;
