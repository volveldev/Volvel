import { Environment } from "@marcbachmann/cel-js";
import type { FlowScope, ScopeType } from "@volvel/manifest";
import { describeType } from "../kit/celScope.ts";
import type { SentencePart } from "./flow/stepSentence.ts";

/** A text as the CEL literal that gives it. FlowSteps' own, here so that this file stays light. */
const quoted = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/**
 * A branch case read as a sentence: "quote · needs_approval is true or quote · amount is more than 500".
 * The sentence is a view of the case's one CEL string, never a form of its own: `readCase` takes
 * only what `writeCase` writes back to the same expression, and anything else is `null`, so the
 * case stays an expression and nothing is lost. Pure, so it is tested without a page.
 */

/** What one condition says about its value. */
export type Op =
  | "is"
  | "is_not"
  | "over"
  | "under"
  | "at_least"
  | "at_most"
  | "between"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "one_of"
  | "empty"
  | "set"
  | "not_set"
  | "true"
  | "false"
  | "no_items"
  | "has_items"
  | "list_has"
  | "before"
  | "after";

/** One condition. `value` and `to` are CEL: the literal as it is written in the expression. */
export interface Condition {
  /** The value it is about, as a path: `quote.amount`, or `steps.quote.output.amount` as written. */
  path: string;
  op: Op;
  value: string;
  /** The upper end of "is between". */
  to: string;
}

export interface Sentence {
  join: "and" | "or";
  conditions: Condition[];
}

/** What kind of control the value of an operator takes. */
export type ValueKind =
  | "none"
  | "text"
  | "number"
  | "enum"
  | "enums"
  | "texts"
  | "time"
  | "range"
  | "cel";

export interface OpInfo {
  op: Op;
  label: string;
}

const LABELS: Record<Op, string> = {
  is: "is",
  is_not: "is not",
  over: "is more than",
  under: "is less than",
  at_least: "is at least",
  at_most: "is at most",
  between: "is between",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  one_of: "is one of",
  empty: "is empty",
  set: "is set",
  not_set: "is not set",
  true: "is true",
  false: "is false",
  no_items: "is empty",
  has_items: "has items",
  list_has: "contains",
  before: "is before",
  after: "is after",
};

const SETS: Record<string, Op[]> = {
  string: ["is", "is_not", "contains", "starts_with", "ends_with", "one_of", "empty"],
  double: ["is", "is_not", "over", "under", "at_least", "at_most", "between"],
  bool: ["true", "false"],
  list: ["no_items", "has_items", "list_has"],
  timestamp: ["before", "after"],
  any: [
    "is",
    "is_not",
    "over",
    "under",
    "at_least",
    "at_most",
    "between",
    "contains",
    "starts_with",
    "ends_with",
    "one_of",
    "empty",
    "true",
    "false",
    "no_items",
    "has_items",
    "before",
    "after",
  ],
};

/**
 * The operators a value of this type is offered, in the order they read. An untyped value is
 * offered all of them. A value that may be absent also gets "is set" and "is not set", which
 * write `has()`, so that reading it needs no guard of its own.
 */
export function operatorsFor(type: ScopeType | undefined, optional: boolean): OpInfo[] {
  const ops = [...(SETS[type?.kind ?? "any"] ?? SETS.any ?? [])];
  // A certain value is always there, so "is set" would say nothing of it.
  if (optional || type === undefined || type.kind === "any") ops.push("set", "not_set");
  return ops.map((op) => ({ op, label: labelOf(op, type) }));
}

/** An operator's words. "is empty" is the same words for text and for a list. */
export const labelOf = (op: Op, _type?: ScopeType): string => LABELS[op];

/** The control the operator's value takes, for a value of this type. */
export function valueKind(op: Op, type: ScopeType | undefined): ValueKind {
  switch (op) {
    case "empty":
    case "set":
    case "not_set":
    case "true":
    case "false":
    case "no_items":
    case "has_items":
      return "none";
    case "before":
    case "after":
      return "time";
    case "contains":
    case "starts_with":
    case "ends_with":
      return type === undefined || type.kind === "string" ? "text" : "cel";
    case "one_of":
      return type?.kind === "string" && type.enum
        ? "enums"
        : type?.kind === "string"
          ? "texts"
          : "cel";
    case "list_has":
      return type?.kind === "list" && type.item.kind === "string"
        ? "text"
        : type?.kind === "list" && type.item.kind === "double"
          ? "number"
          : "cel";
    case "between":
      return type?.kind === "double" ? "range" : "cel";
    default:
      if (type?.kind === "double") return "number";
      if (type?.kind === "string") return type.enum ? "enum" : "text";
      return "cel";
  }
}

/** The value a condition starts with when its operator is chosen. */
export function startingValue(op: Op, type: ScopeType | undefined): string {
  const kind = valueKind(op, type);
  if (kind === "time") return "now";
  return "";
}

// ----- Reading -----

interface Node {
  op: string;
  args: unknown;
  start: number;
  end: number;
}
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "op" in value && "args" in value;

// The engine's own reading of an expression, so `.?` parses as it does at run time.
const cel = new Environment({
  unlistedVariablesAreDyn: true,
  homogeneousAggregateLiterals: false,
  enableOptionalTypes: true,
});

function parseOf(expression: string): Node | undefined {
  try {
    const ast = cel.parse(expression).ast as unknown;
    return isNode(ast) ? ast : undefined;
  } catch {
    return undefined;
  }
}

/** The tree without where it was written, so that two spellings of one expression are equal. */
function shape(node: unknown): string {
  return JSON.stringify(node, (key, value) =>
    key === "pos" || key === "start" || key === "end"
      ? undefined
      : typeof value === "bigint"
        ? `${value}n`
        : value,
  );
}

/** Whether the node is a plain path (`a.b.c`): names joined by dots, nothing else. */
function isPath(node: unknown): boolean {
  if (!isNode(node)) return false;
  if (node.op === "id") return true;
  if (node.op === ".") return isPath((node.args as unknown[])[0]);
  return false;
}

/** A path's names, from its text, or undefined when the text is not a plain path. */
export function pathNames(text: string): string[] | undefined {
  const node = parseOf(text.trim());
  if (node?.start !== 0 || node.end !== text.trim().length || !isPath(node)) return undefined;
  const names: string[] = [];
  let at: Node = node;
  while (at.op === ".") {
    const [target, name] = at.args as [Node, string];
    names.unshift(name);
    at = target;
  }
  names.unshift(at.args as string);
  return names;
}

const COMPARES: Record<string, Op> = {
  "==": "is",
  "!=": "is_not",
  ">": "over",
  "<": "under",
  ">=": "at_least",
  "<=": "at_most",
};

const isLiteral = (node: unknown): node is Node =>
  isNode(node) &&
  (node.op === "value" ||
    node.op === "list" ||
    (node.op === "-_" && isNode(node.args) && node.args.op === "value") ||
    (node.op === "id" && node.args === "now") ||
    (node.op === "call" &&
      (node.args as unknown[])[0] === "timestamp" &&
      ((node.args as unknown[])[1] as unknown[]).length === 1));

const emptyCondition = (path: string, op: Op, value = "", to = ""): Condition => ({
  path,
  op,
  value,
  to,
});

/** A condition from one node, or undefined when it is not one a sentence can say. */
function conditionOf(
  node: Node,
  source: string,
  scope: FlowScope | undefined,
): Condition | undefined {
  const text = (at: Node) => source.slice(at.start, at.end);
  if (isPath(node)) return emptyCondition(text(node), "true");
  if (node.op === "!_" && isPath(node.args))
    return emptyCondition(text(node.args as Node), "false");
  if (node.op === "!_" && isNode(node.args) && node.args.op === "call") {
    const [name, args] = node.args.args as [string, Node[]];
    if (name === "has" && args.length === 1 && isPath(args[0]))
      return emptyCondition(text(args[0] as Node), "not_set");
  }
  if (node.op === "call") {
    const [name, args] = node.args as [string, Node[]];
    if (name === "has" && args.length === 1 && isPath(args[0]))
      return emptyCondition(text(args[0] as Node), "set");
    return undefined;
  }
  if (node.op === "rcall") {
    const [name, target, args] = node.args as [string, Node, Node[]];
    const op =
      name === "contains"
        ? "contains"
        : name === "startsWith"
          ? "starts_with"
          : name === "endsWith"
            ? "ends_with"
            : undefined;
    if (op && isPath(target) && args.length === 1 && isLiteral(args[0]))
      return emptyCondition(text(target), op, text(args[0] as Node));
    return undefined;
  }
  if (node.op === "in") {
    const [left, right] = node.args as [Node, Node];
    if (isPath(left) && isNode(right) && right.op === "list") {
      return emptyCondition(text(left), "one_of", text(right));
    }
    if (isLiteral(left) && isPath(right))
      return emptyCondition(text(right), "list_has", text(left));
    return undefined;
  }
  const compare = COMPARES[node.op];
  if (compare) {
    const [left, right] = node.args as [Node, Node];
    // `size(path) == 0` and `size(path) > 0`: a list that is empty, or has items.
    if (
      isNode(left) &&
      left.op === "call" &&
      (left.args as unknown[])[0] === "size" &&
      isPath(((left.args as unknown[])[1] as Node[])[0]) &&
      isNode(right) &&
      right.op === "value" &&
      Number(right.args) === 0
    ) {
      const target = ((left.args as unknown[])[1] as Node[])[0] as Node;
      if (compare === "is") return emptyCondition(text(target), "no_items");
      if (compare === "over") return emptyCondition(text(target), "has_items");
      return undefined;
    }
    if (!isPath(left) || !isLiteral(right)) return undefined;
    const path = text(left);
    const value = text(right);
    if (compare === "is" && right.op === "value" && right.args === "")
      return emptyCondition(path, "empty");
    const timed =
      (compare === "over" || compare === "under") &&
      (value === "now" ||
        value.startsWith("timestamp(") ||
        typeOf(path, scope)?.kind === "timestamp");
    if (timed) return emptyCondition(path, compare === "over" ? "after" : "before", value);
    return emptyCondition(path, compare, value);
  }
  return undefined;
}

/** `a >= x && a <= y`, one condition: the value is between. */
function betweenOf(node: Node, source: string): Condition | undefined {
  if (node.op !== "&&") return undefined;
  const [first, second] = node.args as [Node, Node];
  if (!isNode(first) || !isNode(second) || first.op !== ">=" || second.op !== "<=")
    return undefined;
  const [a, low] = first.args as [Node, Node];
  const [b, high] = second.args as [Node, Node];
  if (!isPath(a) || !isPath(b) || !isLiteral(low) || !isLiteral(high)) return undefined;
  const path = source.slice(a.start, a.end);
  if (path !== source.slice(b.start, b.end)) return undefined;
  return emptyCondition(
    path,
    "between",
    source.slice(low.start, low.end),
    source.slice(high.start, high.end),
  );
}

/** The nodes joined by `op` all the way down: `a || b || c` is three. */
function flatten(node: Node, op: string): Node[] {
  if (node.op !== op) return [node];
  const [left, right] = node.args as [Node, Node];
  return [...flatten(left, op), ...flatten(right, op)];
}

/**
 * A case's `when` as a sentence, or `null` when it is not one: mixed `&&` and `||`, a call a
 * sentence does not know, a comparison of two paths, or anything that would not be written back
 * as the same expression. An empty `when` is a sentence with no condition yet.
 */
export function readCase(when: string, scope?: FlowScope): Sentence | null {
  const source = when.trim();
  if (source === "") return { join: "and", conditions: [] };
  const root = parseOf(source);
  if (!root) return null;
  const join = root.op === "||" ? "or" : "and";
  const parts = flatten(root, join === "or" ? "||" : "&&");
  const conditions: Condition[] = [];
  if (join === "and") {
    for (let at = 0; at < parts.length; at++) {
      const part = parts[at] as Node;
      const next = parts[at + 1];
      // `a >= x && a <= y` is one condition. `&&` is flat here, so the pair is found by its neighbours.
      if (part.op === ">=" && next && next.op === "<=") {
        const pair = betweenOf(
          { op: "&&", args: [part, next], start: part.start, end: next.end },
          source,
        );
        if (pair) {
          conditions.push(pair);
          at++;
          continue;
        }
      }
      const one = conditionOf(part, source, scope);
      if (!one) return null;
      conditions.push(one);
    }
  } else {
    for (const part of parts) {
      const one = betweenOf(part, source) ?? conditionOf(part, source, scope);
      if (!one) return null;
      conditions.push(one);
    }
  }
  const sentence: Sentence = { join, conditions };
  // Only what is written back exactly: the same tree, however it was spaced.
  const again = parseOf(writeCase(sentence));
  return again && shape(again) === shape(root) ? sentence : null;
}

// ----- Writing -----

/** Whether a condition has all it needs to be written. */
export function isComplete(condition: Condition, scope?: FlowScope): boolean {
  if (!pathNames(condition.path)) return false;
  const kind = valueKind(condition.op, typeOf(condition.path, scope));
  if (kind === "none") return true;
  if (condition.value.trim() === "") return false;
  if (condition.op === "between") return condition.to.trim() !== "";
  return true;
}

function writeOne(condition: Condition): string {
  const { path: p, value: v } = condition;
  switch (condition.op) {
    case "is":
      return `${p} == ${v}`;
    case "is_not":
      return `${p} != ${v}`;
    case "over":
    case "after":
      return `${p} > ${v}`;
    case "under":
    case "before":
      return `${p} < ${v}`;
    case "at_least":
      return `${p} >= ${v}`;
    case "at_most":
      return `${p} <= ${v}`;
    case "between":
      return `${p} >= ${v} && ${p} <= ${condition.to}`;
    case "contains":
      return `${p}.contains(${v})`;
    case "starts_with":
      return `${p}.startsWith(${v})`;
    case "ends_with":
      return `${p}.endsWith(${v})`;
    case "one_of":
      return `${p} in ${v}`;
    case "empty":
      return `${p} == ''`;
    case "set":
      return `has(${p})`;
    case "not_set":
      return `!has(${p})`;
    case "true":
      return p;
    case "false":
      return `!${p}`;
    case "no_items":
      return `size(${p}) == 0`;
    case "has_items":
      return `size(${p}) > 0`;
    case "list_has":
      return `${v} in ${p}`;
  }
}

/** The CEL of a sentence: its conditions joined by `&&` or `||`. A "between" inside an "or" is in brackets. */
export function writeCase(sentence: Sentence): string {
  const many = sentence.conditions.length > 1;
  return sentence.conditions
    .map((one) => {
      const text = writeOne(one);
      return many && sentence.join === "or" && one.op === "between" ? `(${text})` : text;
    })
    .join(sentence.join === "or" ? " || " : " && ");
}

// ----- Values as the controls hold them -----

/** The text of a text literal (`'x'` or `"x"`), or undefined when the literal is anything else. */
export function textOf(literal: string): string | undefined {
  const node = parseOf(literal.trim());
  return node && node.op === "value" && typeof node.args === "string" ? node.args : undefined;
}

/** The number of a number literal, or undefined. */
export function numberOf(literal: string): number | undefined {
  const node = parseOf(literal.trim());
  if (!node) return undefined;
  const negative = node.op === "-_";
  const inner = negative ? (node.args as Node) : node;
  if (!isNode(inner) || inner.op !== "value") return undefined;
  if (typeof inner.args !== "number" && typeof inner.args !== "bigint") return undefined;
  return negative ? -Number(inner.args) : Number(inner.args);
}

/** A number as the literal that gives it: a whole number as itself. */
export const numberLiteral = (value: number): string => String(value);

/** The texts of a list literal (`['a', 'b']`), or undefined when it is anything else. */
export function textsOf(literal: string): string[] | undefined {
  const node = parseOf(literal.trim());
  if (node?.op !== "list") return undefined;
  const items = node.args as Node[];
  if (!items.every((one) => isNode(one) && one.op === "value" && typeof one.args === "string"))
    return undefined;
  return items.map((one) => one.args as string);
}

/** Texts as the list literal that gives them. */
export const textsLiteral = (items: string[]): string =>
  items.length === 0 ? "" : `[${items.map(quoted).join(", ")}]`;

/** The instant of `timestamp('...')`, or undefined. */
export function instantOf(literal: string): string | undefined {
  const node = parseOf(literal.trim());
  if (node?.op !== "call") return undefined;
  const [name, args] = node.args as [string, Node[]];
  const first = args[0];
  return name === "timestamp" && first && first.op === "value" && typeof first.args === "string"
    ? first.args
    : undefined;
}

export const instantLiteral = (instant: string): string => `timestamp(${quoted(instant)})`;

// ----- What a path is -----

/** What a path is in the scope, and whether it may be absent, or undefined when nothing is known. */
export function typeOf(path: string, scope: FlowScope | undefined): ScopeType | undefined {
  return lookup(path, scope)?.type;
}

/** The type of a path and whether reading it unguarded may find nothing. */
export function lookup(
  path: string,
  scope: FlowScope | undefined,
): { type: ScopeType; optional: boolean } | undefined {
  const names = pathNames(path);
  if (!names || !scope) return undefined;
  const [first, ...rest] = names as [string, ...string[]];
  const root = scope.roots[first];
  if (!root) return undefined;
  let type: ScopeType = root.type;
  let optional = root.presence === "maybe";
  for (const name of rest) {
    if (type.kind !== "object") return type.kind === "any" ? { type, optional } : undefined;
    const field = type.fields[name];
    if (field) {
      optional ||= field.optional;
      type = field.type;
    } else if (type.open !== false) type = type.open;
    else return undefined;
  }
  return { type, optional };
}

export interface PathOption {
  /** The short path the editor writes: `quote.amount`. */
  path: string;
  type: ScopeType;
  optional: boolean;
  /** Its type in words. */
  words: string;
}

const MOST_PATHS = 300;
const DEEPEST = 5;

/** The values a condition can be about: every field of every name in scope, as a short path. */
export function scopePaths(scope: FlowScope | undefined): PathOption[] {
  const found: PathOption[] = [];
  if (!scope) return found;
  const walk = (path: string, type: ScopeType, optional: boolean, depth: number) => {
    if (found.length >= MOST_PATHS) return;
    if (type.kind === "object") {
      if (depth >= DEEPEST) return;
      for (const [name, field] of Object.entries(type.fields)) {
        walk(`${path}.${name}`, field.type, optional || field.optional, depth + 1);
      }
      return;
    }
    found.push({ path, type, optional, words: describeType(type) });
  };
  for (const [name, root] of Object.entries(scope.roots)) {
    if (name === "steps" || name === "now" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    walk(name, root.type, root.presence === "maybe", 0);
  }
  return found;
}

/** A path as it reads on a chip: `steps.quote.output.amount` is `quote · amount`. */
export function chipWords(path: string): string {
  const names = pathNames(path) ?? [path];
  const [first, ...rest] = names as [string, ...string[]];
  const parts =
    first === "steps" && rest.length > 0
      ? rest.filter((one, at) => !(at === 1 && one === "output"))
      : names;
  return parts.join(" · ");
}

// ----- The case as the drawer reads it -----

/** A value's type as the tag beside its chip says it: "yes/no", "number", "text". Nothing for one not known. */
export function typeTag(type: ScopeType | undefined): string | undefined {
  switch (type?.kind) {
    case "bool":
      return "yes/no";
    case "double":
      return "number";
    case "string":
      return type.enum ? "choice" : "text";
    case "list":
      return "list";
    case "timestamp":
      return "date and time";
    case "object":
      return "object";
    default:
      return undefined;
  }
}

/**
 * The one line under a condition that says why these operators are the ones offered: by the type
 * of the value. It is help, so it shows only while the condition has the focus.
 */
export function operatorHelp(type: ScopeType | undefined): string {
  switch (type?.kind) {
    case "bool":
      return "A yes/no value only offers true or false. A number would offer is more than, is between, and so on.";
    case "double":
      return "A number offers is more than, is between, and so on. Text would offer is, contains, starts with.";
    case "string":
      return "Text offers is, contains, starts with, and so on. A number would offer is more than, is between.";
    case "list":
      return "A list offers is empty, has items and contains. A number would offer is more than, is between.";
    case "timestamp":
      return "A date and time offers is before and is after.";
    default:
      return "What is offered follows the value's type: true or false for a yes/no value, is more than for a number, contains for text.";
  }
}

/** "1st", "2nd", "3rd", "4th"… "11th", "12th", "21st". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}

/**
 * What a case's `when` says, as parts of a sentence: "quote · needs_approval is true". Without
 * "when", for the caller to put where it reads. A case no sentence can say is its expression and
 * "holds"; an empty one, or one with no finished condition, is nothing.
 */
export function caseParts(when: string, scope?: FlowScope): SentencePart[] {
  const read = readCase(when, scope);
  if (!read) return [{ expr: when.trim() }, { text: " holds" }];
  const done = read.conditions.filter((one) => pathNames(one.path));
  const parts: SentencePart[] = [];
  done.forEach((one, at) => {
    if (at > 0) parts.push({ text: read.join === "or" ? " or " : " and " });
    parts.push({ expr: one.path }, { text: ` ${LABELS[one.op]}` });
    if (valueKind(one.op, typeOf(one.path, scope)) === "none" || one.value.trim() === "") return;
    parts.push({ text: " " }, { expr: one.value });
    if (one.op === "between") parts.push({ text: " and " }, { expr: one.to || "…" });
  });
  return parts;
}

/**
 * The words a branch's card says under its name: the condition, when there is one case of one
 * condition ("needs_approval is true"); else how many cases it tries. It follows the cases as
 * they are edited.
 */
export function branchSubtitle(cases: readonly { when: string }[]): string {
  if (cases.length === 0) return "No cases yet";
  const read = cases.length === 1 ? readCase(cases[0]?.when ?? "") : null;
  const one = read && read.conditions.length === 1 ? read.conditions[0] : undefined;
  if (one && pathNames(one.path)) {
    const last = pathNames(one.path)?.at(-1) ?? one.path;
    const value = one.value.trim() === "" ? "" : ` ${textOf(one.value) ?? one.value}`;
    return `${last} ${LABELS[one.op]}${value}`;
  }
  return cases.length === 1 ? "1 case" : `${cases.length} cases`;
}
