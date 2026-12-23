import { Environment } from "@marcbachmann/cel-js";
import { reservedStepNameReason } from "@volvel/manifest";

/**
 * Renaming a step rewrites every expression that reads it: `steps.<old>`, `steps['<old>']` and the
 * short path `<old>` (`quote.amount`), found by parsing each expression, never by matching text,
 * so a string that happens to say `steps.<old>` is left as it is, and neither is a name that a
 * macro binds for itself (`steps.list.map(quote, quote.sku)` has a `quote` of its own).
 *
 * One function serves the editor's rename, paste and the picker's names (POLISH-013): `renameInNode`
 * for a step, `stepNameProblem` and `freeStepName` for a name.
 */

/** A step's name, as the flow's schema takes it. */
export const STEP_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * Why `name` cannot be a step's name, in words for the author, or nothing when it can. `taken` is
 * the names of the other steps.
 */
export function stepNameProblem(name: string, taken: Iterable<string> = []): string | undefined {
  if (name === "") return "A step needs a name.";
  if (name.length > 63) return "A step's name is at most 63 characters.";
  if (!STEP_NAME.test(name))
    return "A step's name starts with a lowercase letter and holds only lowercase letters, digits and underscores.";
  const reserved = reservedStepNameReason(name);
  if (reserved) return reserved;
  for (const other of taken) if (other === name) return `Another step is already called ${name}.`;
  return undefined;
}

/** `base`, or with `_2`, `_3` and on, until it is a name no step has and no expression keeps. */
export function freeStepName(base: string, taken: ReadonlySet<string>): string {
  let id = reservedStepNameReason(base) ? `${base}_step` : base;
  const root = id;
  for (let n = 2; taken.has(id); n++) id = `${root}_${n}`;
  return id;
}

export interface Node {
  op: string;
  args: unknown;
  range: { start: number; end: number };
}
export const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "op" in value && "range" in value;

// The engine's own reading of an expression, so `.?` parses as it does at run time.
export const cel = new Environment({
  unlistedVariablesAreDyn: true,
  homogeneousAggregateLiterals: false,
  enableOptionalTypes: true,
});

/** The macros that bind names for their last argument, and how many names they bind. */
const BINDERS: Record<string, number> = {
  map: 1,
  filter: 1,
  all: 1,
  exists: 1,
  exists_one: 1,
  existsOne: 1,
  optMap: 1,
  optFlatMap: 1,
  transformList: 2,
  transformMap: 2,
  transformMapEntry: 2,
};

/** Where `steps.<from>`, `steps['<from>']` and the short path `<from>` name the step in one expression. */
function places(
  expression: string,
  from: string,
): { start: number; end: number; quoted: boolean }[] {
  let ast: unknown;
  try {
    ast = cel.parse(expression).ast;
  } catch {
    // An expression that does not parse is left for its own problem to report.
    return [];
  }
  const found: { start: number; end: number; quoted: boolean }[] = [];
  const isSteps = (node: unknown, bound: ReadonlySet<string>) =>
    isNode(node) && node.op === "id" && node.args === "steps" && !bound.has("steps");
  const walk = (value: unknown, bound: ReadonlySet<string>) => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one, bound);
      return;
    }
    if (!isNode(value)) return;
    const args = value.args as unknown[];
    if (value.op === "id") {
      // The short path: the step's own name, unless a macro around it binds that name.
      if ((value.args as unknown) === from && !bound.has(from)) {
        found.push({ start: value.range.start, end: value.range.end, quoted: false });
      }
      return;
    }
    if (value.op === "." || value.op === ".?") {
      const [target, field] = args as [unknown, string];
      if (isSteps(target, bound) && field === from) {
        found.push({ start: value.range.end - from.length, end: value.range.end, quoted: false });
        return;
      }
    } else if (value.op === "[]" || value.op === "[?]") {
      const [target, key] = args as [unknown, unknown];
      if (isSteps(target, bound) && isNode(key) && key.op === "value" && key.args === from) {
        found.push({ start: key.range.start + 1, end: key.range.end - 1, quoted: true });
        return;
      }
    } else if (value.op === "rcall") {
      // receiver.macro(name, ..., body): the receiver is read outside, the rest sees the names.
      const [method, receiver, macroArgs] = args as [string, unknown, unknown[]];
      walk(receiver, bound);
      const count = BINDERS[method] ?? 0;
      const names = (macroArgs ?? [])
        .slice(0, count)
        .map((one) => (isNode(one) && one.op === "id" ? (one.args as string) : undefined))
        .filter((name): name is string => name !== undefined);
      if (count > 0 && names.length === count) {
        walk((macroArgs ?? []).slice(count), new Set([...bound, ...names]));
      } else walk(macroArgs, bound);
      return;
    }
    walk(value.args, bound);
  };
  walk(ast, new Set());
  return found;
}

/** The expression with every reference to step `from` naming `to` instead, and how many there were. */
export function renameInExpression(
  expression: string,
  from: string,
  to: string,
): { expression: string; count: number } {
  const found = places(expression, from).sort((a, b) => b.start - a.start);
  let out = expression;
  for (const place of found) out = out.slice(0, place.start) + to + out.slice(place.end);
  return { expression: out, count: found.length };
}

/**
 * Where a field of the start is read in one expression: `trigger.<from>` and `trigger['<from>']`,
 * found by parsing, as a step is, and not where a macro binds `trigger` for itself.
 */
function fieldPlaces(expression: string, from: string): { start: number; end: number }[] {
  let ast: unknown;
  try {
    ast = cel.parse(expression).ast;
  } catch {
    return [];
  }
  const found: { start: number; end: number }[] = [];
  const isTrigger = (node: unknown, bound: ReadonlySet<string>) =>
    isNode(node) && node.op === "id" && node.args === "trigger" && !bound.has("trigger");
  const walk = (value: unknown, bound: ReadonlySet<string>) => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one, bound);
      return;
    }
    if (!isNode(value) || value.op === "id") return;
    const args = value.args as unknown[];
    if (value.op === "." || value.op === ".?") {
      const [target, field] = args as [unknown, string];
      if (isTrigger(target, bound) && field === from) {
        found.push({ start: value.range.end - from.length, end: value.range.end });
        return;
      }
    } else if (value.op === "[]" || value.op === "[?]") {
      const [target, key] = args as [unknown, unknown];
      if (isTrigger(target, bound) && isNode(key) && key.op === "value" && key.args === from) {
        found.push({ start: key.range.start + 1, end: key.range.end - 1 });
        return;
      }
    } else if (value.op === "rcall") {
      const [method, receiver, macroArgs] = args as [string, unknown, unknown[]];
      walk(receiver, bound);
      const count = BINDERS[method] ?? 0;
      const names = (macroArgs ?? [])
        .slice(0, count)
        .map((one) => (isNode(one) && one.op === "id" ? (one.args as string) : undefined))
        .filter((name): name is string => name !== undefined);
      if (count > 0 && names.length === count) {
        walk((macroArgs ?? []).slice(count), new Set([...bound, ...names]));
      } else walk(macroArgs, bound);
      return;
    }
    walk(value.args, bound);
  };
  walk(ast, new Set());
  return found;
}

/** The expression with every read of the start's field `from` reading `to` instead, and how many there were. */
export function renameFieldInExpression(
  expression: string,
  from: string,
  to: string,
): { expression: string; count: number } {
  const found = fieldPlaces(expression, from).sort((a, b) => b.start - a.start);
  let out = expression;
  for (const place of found) out = out.slice(0, place.start) + to + out.slice(place.end);
  return { expression: out, count: found.length };
}

type Expressions = Record<string, unknown>;

/** A node's expressions with a field of the start renamed: what `renameInNode` does for a step. */
export function renameFieldInNode<T extends Expressions>(
  node: T,
  from: string,
  to: string,
): { node: T; count: number } {
  return renameInNode(node, from, to, renameFieldInExpression);
}

/**
 * A node's expressions renamed: every field the flow's language reads as an
 * expression, as `flowExpressions` lists them.
 */
export function renameInNode<T extends Expressions>(
  node: T,
  from: string,
  to: string,
  rename: typeof renameInExpression = renameInExpression,
): { node: T; count: number } {
  let count = 0;
  const one = (value: unknown) => {
    if (typeof value !== "string") return value;
    const renamed = rename(value, from, to);
    count += renamed.count;
    return renamed.expression;
  };
  const record = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? // Spread first: what was set aside from the values stays with them (flow-odd.ts).
        {
          ...value,
          ...Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, one(inner)])),
        }
      : value;
  const next: Expressions = { ...node };
  switch (node.type) {
    case "trigger": {
      const trigger = node.trigger as { type?: string; filter?: string } | undefined;
      if (trigger?.type === "event" && trigger.filter !== undefined) {
        next.trigger = { ...trigger, filter: one(trigger.filter) };
      }
      break;
    }
    case "script":
      if ("input" in node) next.input = one(node.input);
      if ("inputs" in node) next.inputs = record(node.inputs);
      break;
    case "subflow":
    case "foreach":
      for (const field of ["flowFrom", "input", "items"])
        if (field in node) next[field] = one(node[field]);
      break;
    case "set":
      next.values = record(node.values);
      break;
    case "branch":
      next.cases = (node.cases as { name: string; when: string }[]).map((item) => ({
        ...item,
        when: one(item.when) as string,
      }));
      break;
    case "delay":
      if ("until" in node) next.until = one(node.until);
      break;
    case "approval":
      if ("detail" in node) next.detail = one(node.detail);
      break;
    case "respond":
      if ("body" in node) next.body = one(node.body);
      if ("headers" in node) next.headers = record(node.headers);
      break;
    case "fail":
      next.message = one(node.message);
      break;
  }
  return { node: next as T, count };
}
