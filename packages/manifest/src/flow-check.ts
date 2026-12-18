/**
 * The one check of a flow's expressions: `checkExpression` says what is wrong, with where, and
 * what the expression gives; `completionsAt` says what can be written at a place. The editor,
 * the deploy check and `volvel build` all call these, so what the editor offers is what the
 * check accepts (decision 0009, 4).
 *
 * How it is built (the spike's decision, in the pull request that added it): cel-js parses, with
 * the engine's limits and optional types on, and gives the source range of every node. It does
 * not check. `check()` stops at its first error, does not know `has()` as a guard, refuses what
 * the engine runs (`x.n == 1`), and cannot say which key of an object is missing in words. So
 * member access, presence and guards are resolved here, over the typed scope, and operators are
 * typed here by the rules the engine applies; the functions' signatures are read from cel-js's
 * own table (`getDefinitions`), so they never drift from what the engine accepts.
 *
 * Only what the engine would refuse, or what is certainly absent, is an error. A value of
 * unknown type (`any`, an open object's key) is never wrong. It does not evaluate anything.
 */
import { Environment } from "@marcbachmann/cel-js";
import { plainParseError } from "./cel-errors.js";
import type { FlowScope, ScopeField, ScopeType } from "./flow-scope.js";
import { EXPRESSION_FUNCTIONS, EXPRESSION_NAMES } from "./flow-words.js";
import { hasOwn, own } from "./own.js";

/** A range of the expression as the author typed it: offsets into its text, the end excluded. */
export interface SourceRange {
  start: number;
  end: number;
}

export interface Diagnostic {
  range: SourceRange;
  severity: "error" | "warning";
  /** A stable name for the kind of mistake. */
  code: DiagnosticCode;
  /** In words that name the step, the field and what exists. */
  message: string;
}

export type DiagnosticCode =
  | "syntax"
  | "too_long"
  | "too_complex"
  | "unknown_name"
  | "step_not_run"
  | "unknown_step"
  | "unknown_key"
  | "optional_field"
  | "start_missing"
  | "missing_key"
  | "maybe_step"
  | "step_error_path"
  | "no_field"
  | "type_mismatch"
  | "doubles"
  | "optional_value"
  | "unknown_function"
  | "wrong_result"
  | "never_there"
  | "not_a_value";

/** What a value is: the kinds of a scope's types. */
export type ScopeKind = ScopeType["kind"];

export interface CheckOptions {
  /** The kind the expression must give (a branch's `when`, an event's `filter`: `bool`). */
  expect?: ScopeKind;
  /**
   * The object the expression gives, when it is written as a map (`{'a': 1}`): its keys are read
   * against it. A key the object does not take is a warning; a required key that is not written is
   * an error. An expression that is not a map literal is not read against it.
   */
  shape?: ScopeType;
}

export interface CheckResult {
  diagnostics: Diagnostic[];
  /** What the expression gives, or undefined when that is not known. */
  type: ScopeType | undefined;
}

/** What a position may complete to. */
export interface Completion {
  label: string;
  kind: "field" | "step" | "start" | "function" | "keyword" | "value";
  /** What it is, when known. For a function, what it gives. */
  type: ScopeType | undefined;
  description: string;
  /** An example value, when the schema gives one. */
  sample?: unknown;
  /** The text that takes the place of `replace`. An optional field is `.?name`. */
  insert: string;
  /** The part of the expression `insert` replaces: the word being typed, with its dot when `insert` has one. */
  replace: SourceRange;
  /** Whether the value may be absent: reading it needs `.?` or `has()`. */
  optional?: boolean;
  /** How it is written, for a function. */
  signature?: string;
  /** For a value: the field whose schema lists it (`trigger.clinic`). */
  source?: string;
}

/** The longest expression a flow takes (the control plane's limit). */
export const MAX_EXPRESSION_LENGTH = 4000;

// --- types ------------------------------------------------------------------------------------

/** What the walk knows about a value: the scope's types, and what only a literal or a call gives. */
type Ty =
  | Exclude<ScopeType, { kind: "list" }>
  | { kind: "list"; item: Ty }
  | { kind: "int" }
  | { kind: "null" }
  | { kind: "duration" }
  | { kind: "bytes" }
  | { kind: "optional"; item: Ty };

const ANY: Ty = { kind: "any" };
const STRING: Ty = { kind: "string" };
const DOUBLE: Ty = { kind: "double" };
const INT: Ty = { kind: "int" };
const BOOL: Ty = { kind: "bool" };

const isNumber = (ty: Ty) => ty.kind === "double" || ty.kind === "int";

function describe(ty: Ty): string {
  switch (ty.kind) {
    case "int":
      return "a whole number";
    case "double":
      return "a number";
    case "string":
      return "text";
    case "bool":
      return "true or false";
    case "timestamp":
      return "a moment";
    case "duration":
      return "a duration";
    case "list":
      return "a list";
    case "object":
      return "an object";
    case "null":
      return "null";
    case "bytes":
      return "bytes";
    case "optional":
      return "an optional value";
    default:
      return "a value of no known type";
  }
}

/** The kind as the words of a result: what `expect` asks for. */
const KIND_WORDS: Record<ScopeKind, string> = {
  any: "a value",
  string: "text",
  double: "a number",
  bool: "true or false",
  timestamp: "a moment",
  list: "a list",
  object: "an object",
};

function sameTy(a: Ty, b: Ty): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "list" && b.kind === "list") return sameTy(a.item, b.item);
  return true;
}

const join = (a: Ty, b: Ty): Ty => (sameTy(a, b) ? a : ANY);

/** A type as the scope names it, when it is one; undefined when the checker knows no more than "something". */
function toScopeType(ty: Ty): ScopeType | undefined {
  switch (ty.kind) {
    case "int":
      return DOUBLE as ScopeType;
    case "list": {
      const item = toScopeType(ty.item);
      return { kind: "list", item: item ?? { kind: "any" } };
    }
    case "null":
    case "duration":
    case "bytes":
    case "optional":
    case "any":
      return undefined;
    default:
      return ty;
  }
}

// --- the engine's functions -------------------------------------------------------------------

interface Overload {
  name: string;
  receiver: string | null;
  params: string[];
  returns: string;
}

let overloads: Map<string, Overload[]> | undefined;

/** Built like the engine's own environment, so what it lists is what the engine accepts. */
function functionTable(): Map<string, Overload[]> {
  if (overloads) return overloads;
  const env = new Environment({
    unlistedVariablesAreDyn: true,
    homogeneousAggregateLiterals: false,
    enableOptionalTypes: true,
  }).registerFunction("string(google.protobuf.Timestamp): string", (time: Date) =>
    time.toISOString(),
  );
  const table = new Map<string, Overload[]>();
  for (const definition of env.getDefinitions().functions) {
    const list = table.get(definition.name) ?? [];
    list.push({
      name: definition.name,
      receiver: definition.receiverType ?? null,
      params: definition.params.map((param) => param.type),
      returns: definition.returnType,
    });
    table.set(definition.name, list);
  }
  overloads = table;
  return table;
}

/** A cel-js type name as the walk's type. */
function fromCel(name: string): Ty {
  if (name === "string") return STRING;
  if (name === "int" || name === "uint") return INT;
  if (name === "double") return DOUBLE;
  if (name === "bool") return BOOL;
  if (name === "bytes") return { kind: "bytes" };
  if (name === "google.protobuf.Timestamp") return { kind: "timestamp" };
  if (name === "google.protobuf.Duration") return { kind: "duration" };
  const list = name.match(/^list<(.*)>$/);
  if (list) return { kind: "list", item: fromCel(list[1] as string) };
  if (name.startsWith("map<")) return { kind: "object", fields: {}, open: { kind: "any" } };
  return ANY;
}

/** Whether a value of this type is taken where cel-js asks for `name`. An unknown value is taken anywhere. */
function accepts(name: string, ty: Ty): boolean {
  if (ty.kind === "any" || name === "dyn" || name === "ast" || name === "A" || name === "T") {
    return true;
  }
  if (name.startsWith("optional<")) return ty.kind === "optional";
  if (ty.kind === "optional") return false;
  if (name.startsWith("list<")) {
    if (ty.kind !== "list") return false;
    const inner = name.slice(5, -1);
    return inner === "dyn" || accepts(inner, ty.item);
  }
  if (name.startsWith("map<")) return ty.kind === "object";
  if (name === "string") return ty.kind === "string";
  if (name === "bool") return ty.kind === "bool";
  if (name === "double") return ty.kind === "double";
  if (name === "int" || name === "uint") return ty.kind === "int";
  if (name === "bytes") return ty.kind === "bytes";
  if (name === "google.protobuf.Timestamp") return ty.kind === "timestamp";
  if (name === "google.protobuf.Duration") return ty.kind === "duration";
  // A namespace (`cel`, `optional`) is not a value.
  return false;
}

// --- the walk ---------------------------------------------------------------------------------

interface Node {
  op: string;
  args: unknown;
  range: SourceRange;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "op" in value && "range" in value;

/** The names CEL itself gives, which are not variables of the flow. */
const CEL_TYPE_NAMES = new Set([
  "bool",
  "int",
  "uint",
  "double",
  "string",
  "bytes",
  "list",
  "map",
  "type",
  "dyn",
  "null_type",
]);

/** The roots whose names are not steps. */
const FIXED_ROOTS = new Set(["trigger", "steps", "now", "item", "index", "event"]);

const MACROS = new Set(["all", "exists", "exists_one", "map", "filter"]);

interface Env {
  /** Names bound by a macro or `cel.bind`, which hide the roots. */
  bound: ReadonlyMap<string, Ty>;
  /** Paths that `has()` has shown to be there. */
  guards: ReadonlySet<string>;
}

const list = (names: string[]): string => {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

/**
 * `a, b or c`: the list with its first " and " after its last comma said as " or ". Found with
 * `indexOf`, since the names are a schema's values and may be long.
 */
export const orList = (names: string[]): string => {
  const text = list(names);
  const at = text.indexOf(" and ", text.lastIndexOf(",") + 1);
  return at === -1 ? text : `${text.slice(0, at)} or ${text.slice(at + " and ".length)}`;
};

/** How far apart two names are, for the nearest one. */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0] as number;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] as number;
      row[j] = Math.min(
        above + 1,
        (row[j - 1] as number) + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = above;
    }
  }
  return row[b.length] as number;
}

function nearest(name: string, names: string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(name.length / 3)) + 1;
  for (const candidate of names) {
    const away = distance(name.toLowerCase(), candidate.toLowerCase());
    if (away < bestDistance) {
      best = candidate;
      bestDistance = away;
    }
  }
  return best;
}

/** `a.b.c` as a guard path: `has(a.b.c)` shows it. A short step name and `steps.<name>` are one path. */
function pathOf(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.op === "id") return node.args as string;
  if (node.op === "." || node.op === ".?") {
    const [target, field] = node.args as [unknown, string];
    const base = pathOf(target);
    return base === undefined ? undefined : `${base}.${field}`;
  }
  if (node.op === "[]" || node.op === "[?]") {
    const [target, key] = node.args as [unknown, unknown];
    const base = pathOf(target);
    return base !== undefined && isNode(key) && key.op === "value" && typeof key.args === "string"
      ? `${base}.${key.args}`
      : undefined;
  }
  return undefined;
}

/** The paths a true (or false) expression shows to be there. */
function guardsWhen(node: unknown, truth: boolean): string[] {
  if (!isNode(node)) return [];
  if (node.op === "call" && truth) {
    const [name, args] = node.args as [string, unknown[]];
    if (name === "has" && args.length === 1) {
      const path = pathOf(args[0]);
      return path === undefined ? [] : [path];
    }
  }
  if (node.op === "!_") return guardsWhen(node.args, !truth);
  if (node.op === "&&" && truth) {
    const [left, right] = node.args as [unknown, unknown];
    return [...guardsWhen(left, true), ...guardsWhen(right, true)];
  }
  if (node.op === "||" && !truth) {
    const [left, right] = node.args as [unknown, unknown];
    return [...guardsWhen(left, false), ...guardsWhen(right, false)];
  }
  return [];
}

const withGuards = (env: Env, paths: string[]): Env =>
  paths.length === 0 ? env : { ...env, guards: new Set([...env.guards, ...paths]) };

const withBound = (env: Env, name: string, ty: Ty): Env => ({
  ...env,
  bound: new Map([...env.bound, [name, ty]]),
});

const asTy = (type: ScopeType): Ty => type as Ty;

/** What the walk of one expression gathers. */
class Walk {
  readonly diagnostics: Diagnostic[] = [];

  constructor(
    private readonly source: string,
    private readonly scope: FlowScope,
  ) {}

  private add(
    range: SourceRange,
    severity: Diagnostic["severity"],
    code: DiagnosticCode,
    message: string,
  ) {
    const same = this.diagnostics.some(
      (one) => one.range.start === range.start && one.range.end === range.end && one.code === code,
    );
    if (!same) this.diagnostics.push({ range, severity, code, message });
  }

  private text(node: unknown): string {
    if (!isNode(node)) return "it";
    const text = this.source.slice(node.range.start, node.range.end).trim();
    return text.length > 40 ? `${text.slice(0, 37)}...` : text;
  }

  /** The range of the name after a dot, or of the quoted key of `x['k']`. */
  private fieldRange(node: Node, field: string): SourceRange {
    if (node.op === "[]" || node.op === "[?]") {
      const key = (node.args as [unknown, Node])[1];
      return { start: key.range.start + 1, end: key.range.end - 1 };
    }
    return { start: node.range.end - field.length, end: node.range.end };
  }

  /** The step an object is the output of, for the words of a message. */
  private subject(target: unknown): string {
    const path = pathOf(target);
    if (path === undefined) return this.text(target);
    const output = path.match(/^steps\.([^.]+)\.output$/);
    if (output) return output[1] as string;
    return path;
  }

  private isStepOutput(target: unknown): boolean {
    const path = pathOf(target);
    if (path === undefined) return false;
    if (/^steps\.[^.]+\.output$/.test(path)) return true;
    return !path.includes(".") && !FIXED_ROOTS.has(path) && hasOwn(this.scope.roots, path);
  }

  // -- names ----------------------------------------------------------------------------------

  private id(node: Node, env: Env, inHas: boolean): Ty {
    const name = node.args as string;
    const bound = env.bound.get(name);
    if (bound) return bound;
    const root = own(this.scope.roots, name);
    if (root) {
      if (
        root.presence === "maybe" &&
        !inHas &&
        !env.guards.has(name) &&
        !env.guards.has(`steps.${name}`)
      ) {
        this.add(
          node.range,
          "warning",
          "maybe_step",
          `${name} did not run on every path that leads here, so it may not be there. Check has(steps.${name}) first, or write steps.?${name}`,
        );
      }
      return asTy(root.type);
    }
    if (CEL_TYPE_NAMES.has(name)) return ANY;
    if (this.scope.absent.includes(name)) {
      this.add(
        node.range,
        "error",
        "step_not_run",
        `"${name}" has not run at this point: nothing leads from it to here`,
      );
      return ANY;
    }
    if (name === "item" || name === "index") {
      this.add(
        node.range,
        "error",
        "unknown_name",
        `"${name}" is only there in the input of a For each step, where it is the item being worked on`,
      );
      return ANY;
    }
    if (name === "event") {
      this.add(
        node.range,
        "error",
        "unknown_name",
        `"event" is only there in the filter of an event start`,
      );
      return ANY;
    }
    const names = Object.keys(this.scope.roots);
    const near = nearest(name, names);
    this.add(
      node.range,
      "error",
      "unknown_name",
      `"${name}" is not there. Here you can use ${list(names)}${near ? `. Did you mean "${near}"?` : ""}`,
    );
    return ANY;
  }

  // -- member access --------------------------------------------------------------------------

  private select(
    node: Node,
    target: unknown,
    field: string,
    optionalSelect: boolean,
    env: Env,
    inHas: boolean,
  ): Ty {
    const targetTy = this.infer(target, env);
    const range = this.fieldRange(node, field);
    const path = pathOf(node);
    const guarded = inHas || (path !== undefined && env.guards.has(path));
    // Past a `.?`, a key that is not there gives nothing, not an error.
    let chain = optionalSelect;
    let ty: Ty = targetTy;
    if (ty.kind === "optional") {
      chain = true;
      ty = ty.item;
    }
    const wrap = (result: Ty): Ty => (chain ? { kind: "optional", item: result } : result);
    if (ty.kind === "any") return chain ? { kind: "optional", item: ANY } : ANY;
    if (ty.kind !== "object") {
      if (ty.kind === "null") return ANY;
      this.add(
        range,
        "error",
        "no_field",
        `${this.text(target)} is ${describe(ty)}; it has no "${field}"`,
      );
      return ANY;
    }
    const found: ScopeField | undefined = own(ty.fields, field);
    if (found) {
      // An optional field of a union of starts is certain only when every start is typed: an
      // untyped start (the object is open) may send it.
      const unsure = found.from !== undefined && ty.open !== false;
      if (found.without && found.without.length > 0 && !chain && !guarded) {
        // Some start that is typed does not send it: the runs it starts fail here, whatever the
        // other starts do. Definite, so an error.
        this.add(range, "error", "start_missing", this.missingMessage(field, found));
      } else if (found.optional && !chain && !guarded && !unsure) {
        // An optional field is there on some runs, so reading it unguarded is a warning, not an
        // error. Only a key that is never there is an error.
        this.add(range, "warning", "optional_field", this.optionalMessage(target, field, found));
      }
      return wrap(asTy(found.type));
    }
    if (ty.open !== false) return wrap(asTy(ty.open));
    // A closed object that has no such key.
    const targetPath = pathOf(target);
    const known = Object.keys(ty.fields);
    if (targetPath !== undefined && /^steps\.[^.]+$/.test(targetPath)) {
      const step = targetPath.slice(6);
      if (field === "output" && hasOwn(ty.fields, "error")) {
        this.add(
          range,
          "warning",
          "step_error_path",
          `steps.${step}.output is not there on the error path; use steps.${step}.error.message`,
        );
        return ANY;
      }
      if (field === "error" && hasOwn(ty.fields, "output")) {
        this.add(
          range,
          chain || guarded ? "warning" : "error",
          "unknown_key",
          `steps.${step} did not take its error path on any way to here, so it has no "error": it gave steps.${step}.output`,
        );
        return ANY;
      }
    }
    if (targetPath === "steps") {
      if (this.scope.absent.includes(field)) {
        this.add(
          range,
          "error",
          "step_not_run",
          `"${field}" has not run at this point: nothing leads from it to here`,
        );
      } else {
        const near = nearest(field, known);
        this.add(
          range,
          chain || guarded ? "warning" : "error",
          "unknown_step",
          known.length === 0
            ? `there is no step called "${field}": no step has run before this one`
            : `there is no step called "${field}" before this one. The steps that have run are ${list(known)}${near ? `. Did you mean "${near}"?` : ""}`,
        );
      }
      return ANY;
    }
    const near = nearest(field, known);
    const subject = this.subject(target);
    const isStep = this.isStepOutput(target);
    const what =
      known.length === 0
        ? `${subject} has no fields`
        : isStep
          ? `${subject} returns ${list(known)}; it has no "${field}"`
          : `${subject} has ${list(known)}; it has no "${field}"`;
    const severity = chain || guarded ? "warning" : "error";
    this.add(
      range,
      severity,
      severity === "warning" ? "never_there" : "unknown_key",
      `${what}${near ? `. Did you mean "${near}"?` : ""}`,
    );
    return ANY;
  }

  private missingMessage(field: string, found: ScopeField): string {
    const without = found.without ?? [];
    const only = found.from ?? [];
    const sent = only.length > 0 ? `: only ${list(only)} ${only.length === 1 ? "does" : "do"}` : "";
    return `${list(without)} ${without.length === 1 ? "does" : "do"} not send "${field}"${sent}. Write trigger.?${field}, or check has(trigger.${field}) first`;
  }

  private optionalMessage(target: unknown, field: string, found: ScopeField): string {
    const path = pathOf(target);
    const full = path === undefined ? `${this.text(target)}.${field}` : `${path}.${field}`;
    const safe = path === undefined ? undefined : `${path}.?${field}`;
    const how = safe ? `Write ${safe}, or check has(${full}) first` : `Check has(${full}) first`;
    if (path !== undefined && /^steps\.[^.]+$/.test(path) && field === "output") {
      return `${full} is not there when the step took its error path. ${how}`;
    }
    if (path !== undefined && /^steps\.[^.]+$/.test(path) && field === "error") {
      return `${full} is only there when the step took its error path. ${how}`;
    }
    if (path === "steps") {
      return `step "${field}" ran on some of the ways to here, not all. ${how}`;
    }
    if (path === "trigger" && found.from) {
      const trigger = this.scope.roots.trigger?.type;
      const all =
        trigger?.kind === "object"
          ? [...new Set(Object.values(trigger.fields).flatMap((one) => one.from ?? []))]
          : [];
      const missing = all.filter((start) => !(found.from as string[]).includes(start));
      if (missing.length > 0) {
        const only = found.from;
        return `${list(missing)} ${missing.length === 1 ? "does" : "do"} not send "${field}": only ${list(only)} ${only.length === 1 ? "does" : "do"}. ${how}`;
      }
    }
    return `${full} is not always there. ${how}`;
  }

  private index(node: Node, env: Env, optional: boolean): Ty {
    const [target, key] = node.args as [unknown, unknown];
    if (isNode(key) && key.op === "value" && typeof key.args === "string") {
      return this.select(node, target, key.args, optional, env, false);
    }
    const targetTy = this.infer(target, env);
    this.infer(key, env);
    let ty = targetTy;
    let chain = optional;
    if (ty.kind === "optional") {
      chain = true;
      ty = ty.item;
    }
    const wrap = (result: Ty): Ty => (chain ? { kind: "optional", item: result } : result);
    if (ty.kind === "list") return wrap(ty.item);
    if (ty.kind === "object") return wrap(ty.open === false ? ANY : asTy(ty.open));
    if (ty.kind === "any") return wrap(ANY);
    this.add(
      node.range,
      "error",
      "no_field",
      `${this.text(target)} is ${describe(ty)}; it cannot be indexed`,
    );
    return ANY;
  }

  // -- operators ------------------------------------------------------------------------------

  /**
   * A text literal compared with a value whose schema lists the values it takes, and is not one of
   * them. A warning, never an error: the engine runs it, it is just never equal (decision 0009, 3).
   */
  private allowedValue(side: unknown, ty: Ty, other: unknown) {
    if (ty.kind !== "string" || !ty.enum || ty.enum.length === 0) return;
    if (!isNode(other) || other.op !== "value" || typeof other.args !== "string") return;
    if (ty.enum.includes(other.args)) return;
    const path = pathOf(side);
    const name = path === undefined ? this.text(side) : (path.split(".").pop() as string);
    this.add(
      other.range,
      "warning",
      "not_a_value",
      `${name} is one of ${orList(ty.enum)}, so it is never "${other.args}"`,
    );
  }

  private binary(node: Node, env: Env): Ty {
    const [left, right] = node.args as [unknown, unknown];
    const op = node.op;
    let rightEnv = env;
    if (op === "&&") rightEnv = withGuards(env, guardsWhen(left, true));
    if (op === "||") rightEnv = withGuards(env, guardsWhen(left, false));
    const l = this.infer(left, env);
    const r = this.infer(right, rightEnv);

    if (op === "&&" || op === "||") {
      for (const [side, ty] of [
        [left, l],
        [right, r],
      ] as const) {
        this.needBool(side, ty, `"${op}"`);
      }
      return BOOL;
    }
    if (op === "==" || op === "!=") {
      this.allowedValue(left, l, right);
      this.allowedValue(right, r, left);
      if ((l.kind === "optional") !== (r.kind === "optional")) {
        const which = l.kind === "optional" ? left : right;
        this.add(
          isNode(which) ? which.range : node.range,
          "error",
          "optional_value",
          `${this.text(which)} gives an optional value, which cannot be compared with ${describe(l.kind === "optional" ? r : l)}. End it with .orValue(a value to use when it is not there)`,
        );
      }
      return BOOL;
    }
    if (op === "in") {
      if (isNode(right) && right.op === "list") {
        for (const item of right.args as unknown[]) this.allowedValue(left, l, item);
      }
      if (r.kind === "string" || isNumber(r) || r.kind === "bool" || r.kind === "timestamp") {
        this.add(
          isNode(right) ? right.range : node.range,
          "error",
          "type_mismatch",
          `${this.text(right)} is ${describe(r)}; "in" looks in a list or an object`,
        );
      }
      return BOOL;
    }
    // Everything else is arithmetic or an order.
    if (l.kind === "any" || r.kind === "any") return this.looseResult(op, l, r);
    if (l.kind === "optional" || r.kind === "optional") {
      const which = l.kind === "optional" ? left : right;
      this.add(
        isNode(which) ? which.range : node.range,
        "error",
        "optional_value",
        `${this.text(which)} gives an optional value, which "${op}" cannot use. End it with .orValue(a value to use when it is not there)`,
      );
      return ANY;
    }
    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      const sameKind = l.kind === r.kind || (isNumber(l) && isNumber(r));
      const orderable = ["string", "bool", "timestamp", "duration", "bytes"];
      const known = (ty: Ty) => isNumber(ty) || orderable.includes(ty.kind);
      if (!sameKind && (known(l) || known(r))) {
        this.add(
          node.range,
          "error",
          "type_mismatch",
          `${this.text(left)} is ${describe(l)} and ${this.text(right)} is ${describe(r)}; they cannot be compared with "${op}"`,
        );
      } else if (!sameKind || !known(l)) {
        if (l.kind === "list" || l.kind === "object" || r.kind === "list" || r.kind === "object") {
          this.add(
            node.range,
            "error",
            "type_mismatch",
            `${describe(l.kind === "list" || l.kind === "object" ? l : r)} cannot be compared with "${op}"`,
          );
        }
      }
      return BOOL;
    }
    return this.arithmetic(node, op, left, right, l, r);
  }

  private looseResult(op: string, l: Ty, r: Ty): Ty {
    if (op === "<" || op === "<=" || op === ">" || op === ">=") return BOOL;
    // `text + something unknown` is text if it works at all.
    if (op === "+" && (l.kind === "string" || r.kind === "string")) return STRING;
    return ANY;
  }

  private arithmetic(node: Node, op: string, left: unknown, right: unknown, l: Ty, r: Ty): Ty {
    const verbs: Record<string, string> = {
      "+": "added",
      "-": "subtracted",
      "*": "multiplied",
      "/": "divided",
      "%": "used with %",
    };
    const L = this.text(left);
    const R = this.text(right);
    if (isNumber(l) && isNumber(r)) {
      if (l.kind !== r.kind) {
        this.add(
          node.range,
          "error",
          "doubles",
          `${L} is ${describe(l)} and ${R} is ${describe(r)}, and "${op}" cannot mix them. Numbers from steps are decimals: write 1.0 instead of 1, or convert with int(...)`,
        );
        return l.kind === "double" ? DOUBLE : r;
      }
      if (op === "%" && l.kind === "double") {
        this.add(
          node.range,
          "error",
          "type_mismatch",
          `${L} is a number with decimals, and "%" works on whole numbers only. Write int(${L}) % ...`,
        );
        return INT;
      }
      return l;
    }
    if (op === "+") {
      if (l.kind === "string" && r.kind === "string") return STRING;
      if (l.kind === "list" && r.kind === "list") return join(l, r);
      if (l.kind === "bytes" && r.kind === "bytes") return l;
      if (l.kind === "timestamp" && r.kind === "duration") return l;
      if (l.kind === "duration" && (r.kind === "timestamp" || r.kind === "duration")) return r;
    }
    if (op === "-") {
      if (l.kind === "timestamp" && r.kind === "timestamp") return { kind: "duration" };
      if (l.kind === "timestamp" && r.kind === "duration") return l;
      if (l.kind === "duration" && r.kind === "duration") return l;
    }
    if (l.kind === "null" || r.kind === "null") return ANY;
    this.add(
      node.range,
      "error",
      "type_mismatch",
      `${L} is ${describe(l)}; ${describe(r)} cannot be ${verbs[op] ?? "combined"}${op === "+" ? " to" : op === "-" ? " from" : op === "*" ? " by" : op === "/" ? " by" : ""} it`.replace(
        / by it$/,
        " with it",
      ),
    );
    return ANY;
  }

  private needBool(node: unknown, ty: Ty, what: string) {
    if (ty.kind === "any" || ty.kind === "bool") return;
    if (ty.kind === "optional") {
      this.add(
        isNode(node) ? node.range : { start: 0, end: 0 },
        "error",
        "optional_value",
        `${this.text(node)} gives an optional value, which ${what} cannot use. End it with .orValue(false)`,
      );
      return;
    }
    this.add(
      isNode(node) ? node.range : { start: 0, end: 0 },
      "error",
      "type_mismatch",
      `${this.text(node)} is ${describe(ty)}; ${what} needs true or false`,
    );
  }

  // -- calls ----------------------------------------------------------------------------------

  private call(node: Node, env: Env): Ty {
    const [name, args] = node.args as [string, unknown[]];
    if (name === "has" && args.length === 1) {
      const arg = args[0];
      if (isNode(arg) && (arg.op === "." || arg.op === ".?" || arg.op === "[]")) {
        const [target, key] = arg.args as [unknown, unknown];
        if (arg.op === "[]") {
          if (isNode(key) && key.op === "value" && typeof key.args === "string") {
            this.select(arg, target, key.args, false, env, true);
          } else this.infer(arg, env);
        } else this.select(arg, target, key as string, arg.op === ".?", env, true);
      } else this.infer(arg, env);
      return BOOL;
    }
    const types = args.map((arg) => this.infer(arg, env));
    return this.resolve(node, name, undefined, types, args);
  }

  private rcall(node: Node, env: Env): Ty {
    const [name, target, args] = node.args as [string, unknown, unknown[]];
    if (isNode(target) && target.op === "id") {
      const space = target.args as string;
      if (space === "cel" && name === "bind" && args.length === 3) {
        const variable = args[0];
        const value = this.infer(args[1], env);
        const inner = isNode(variable) ? withBound(env, variable.args as string, value) : env;
        return this.infer(args[2], inner);
      }
      if (space === "optional" && !env.bound.has(space) && !this.scope.roots.optional) {
        const types = args.map((arg) => this.infer(arg, env));
        if (name === "of") return { kind: "optional", item: types[0] ?? ANY };
        return { kind: "optional", item: ANY };
      }
    }
    const receiver = this.infer(target, env);
    if (MACROS.has(name) && args.length >= 2)
      return this.macro(node, name, receiver, target, args, env);
    const types = args.map((arg) => this.infer(arg, env));
    if (receiver.kind === "optional") return this.optionalCall(node, name, receiver, target, types);
    return this.resolve(node, name, receiver, types, args, target);
  }

  private optionalCall(
    node: Node,
    name: string,
    receiver: Extract<Ty, { kind: "optional" }>,
    target: unknown,
    types: Ty[],
  ): Ty {
    switch (name) {
      case "orValue":
        return receiver.item.kind === "any" ? (types[0] ?? ANY) : receiver.item;
      case "value":
        return receiver.item;
      case "hasValue":
        return BOOL;
      case "or":
        return receiver;
      default:
        this.add(
          node.range,
          "error",
          "optional_value",
          `${this.text(target)} gives an optional value, which has no ${name}(). End it with .orValue(a value to use when it is not there)`,
        );
        return ANY;
    }
  }

  private macro(
    node: Node,
    name: string,
    receiver: Ty,
    target: unknown,
    args: unknown[],
    env: Env,
  ): Ty {
    let item: Ty = ANY;
    if (receiver.kind === "list") item = receiver.item;
    else if (receiver.kind !== "any" && receiver.kind !== "object") {
      this.add(
        node.range,
        "error",
        "type_mismatch",
        `${this.text(target)} is ${describe(receiver)}; ${name}() works on a list`,
      );
    }
    const variable = args[0];
    const inner =
      isNode(variable) && variable.op === "id"
        ? withBound(env, variable.args as string, item)
        : env;
    const rest = args.slice(1);
    const types = rest.map((arg) => this.infer(arg, inner));
    if (name === "map") {
      return { kind: "list", item: types[types.length - 1] ?? ANY };
    }
    if (name === "filter") return receiver.kind === "list" ? receiver : { kind: "list", item: ANY };
    return BOOL;
  }

  private resolve(
    node: Node,
    name: string,
    receiver: Ty | undefined,
    types: Ty[],
    args: unknown[],
    target?: unknown,
  ): Ty {
    const candidates = functionTable().get(name);
    if (candidates && receiver?.kind === "any") return ANY;
    if (!candidates) {
      this.add(
        node.range,
        "error",
        "unknown_function",
        `there is no function called ${name}. The functions are listed in the reference's page on expressions`,
      );
      return ANY;
    }
    const wanted = candidates.filter(
      (one) =>
        (one.receiver !== null) === (receiver !== undefined) && one.params.length === types.length,
    );
    const matching = wanted.filter(
      (one) =>
        (receiver === undefined || accepts(one.receiver as string, receiver)) &&
        one.params.every((param, index) => accepts(param, types[index] as Ty)),
    );
    if (matching.length === 0) {
      const sameShape = candidates.filter(
        (one) => (one.receiver !== null) === (receiver !== undefined),
      );
      if (receiver !== undefined && !candidates.some((one) => one.receiver !== null)) {
        this.add(
          node.range,
          "error",
          "unknown_function",
          `${name}() is written ${name}(value), not on a value`,
        );
      } else if (receiver === undefined && !candidates.some((one) => one.receiver === null)) {
        this.add(
          node.range,
          "error",
          "unknown_function",
          `${name}() is written on a value: value.${name}(...)`,
        );
      } else if (wanted.length === 0) {
        const counts = [...new Set(sameShape.map((one) => one.params.length))].sort();
        this.add(
          node.range,
          "error",
          "unknown_function",
          `${name}() takes ${list(counts.map(String)).replace(" and ", " or ")} ${counts.length === 1 && counts[0] === 1 ? "argument" : "arguments"}, not ${types.length}`,
        );
      } else if (
        receiver !== undefined &&
        !wanted.some((one) => accepts(one.receiver as string, receiver))
      ) {
        const on = [...new Set(wanted.map((one) => describe(fromCel(one.receiver as string))))];
        this.add(
          node.range,
          "error",
          "type_mismatch",
          `${this.text(target)} is ${describe(receiver)}; ${name}() works on ${list(on)}`,
        );
      } else {
        const bad = types.findIndex((ty, index) =>
          wanted.every((one) => !accepts(one.params[index] as string, ty)),
        );
        const at = isNode(args[bad]) ? (args[bad] as Node).range : node.range;
        this.add(
          at,
          "error",
          "type_mismatch",
          `${name}() cannot take ${this.text(args[bad])}, which is ${describe(types[bad] ?? ANY)}`,
        );
      }
      return ANY;
    }
    const gives = [...new Set(matching.map((one) => one.returns))];
    return gives.length === 1 ? fromCel(gives[0] as string) : ANY;
  }

  // -- the walk -------------------------------------------------------------------------------

  infer(value: unknown, env: Env): Ty {
    if (!isNode(value)) return ANY;
    switch (value.op) {
      case "value": {
        const literal = value.args;
        if (typeof literal === "bigint") return INT;
        if (typeof literal === "number") return DOUBLE;
        if (typeof literal === "string") return STRING;
        if (typeof literal === "boolean") return BOOL;
        if (literal === null) return { kind: "null" };
        return ANY;
      }
      case "id":
        return this.id(value, env, false);
      case ".":
      case ".?": {
        const [target, field] = value.args as [unknown, string];
        return this.select(value, target, field, value.op === ".?", env, false);
      }
      case "[]":
      case "[?]":
        return this.index(value, env, value.op === "[?]");
      case "list": {
        const items = (value.args as unknown[]).map((one) => this.infer(one, env));
        const first = items[0];
        return {
          kind: "list",
          item: first && items.every((one) => sameTy(one, first)) ? first : ANY,
        };
      }
      case "map": {
        for (const pair of value.args as unknown[][]) for (const one of pair) this.infer(one, env);
        return { kind: "object", fields: {}, open: { kind: "any" } };
      }
      case "call":
        return this.call(value, env);
      case "rcall":
        return this.rcall(value, env);
      case "!_": {
        const ty = this.infer(value.args, env);
        this.needBool(value.args, ty, '"!"');
        return BOOL;
      }
      case "-_": {
        const ty = this.infer(value.args, env);
        if (ty.kind !== "any" && !isNumber(ty) && ty.kind !== "duration") {
          this.add(
            value.range,
            "error",
            "type_mismatch",
            `${this.text(value.args)} is ${describe(ty)}; "-" needs a number`,
          );
          return ANY;
        }
        return ty;
      }
      case "?:": {
        const [condition, yes, no] = value.args as [unknown, unknown, unknown];
        const test = this.infer(condition, env);
        this.needBool(condition, test, "a condition");
        const a = this.infer(yes, withGuards(env, guardsWhen(condition, true)));
        const b = this.infer(no, withGuards(env, guardsWhen(condition, false)));
        return join(a, b);
      }
      case "+":
      case "-":
      case "*":
      case "/":
      case "%":
      case "==":
      case "!=":
      case "<":
      case "<=":
      case ">":
      case ">=":
      case "&&":
      case "||":
      case "in":
        return this.binary(value, env);
      default: {
        // An operation this walk has no rule for: its parts are still read.
        const args = Array.isArray(value.args) ? value.args : [value.args];
        for (const one of args.flat(2)) this.infer(one, env);
        return ANY;
      }
    }
  }
}

// --- the check --------------------------------------------------------------------------------

let parser: Environment | undefined;

/** The engine's limits, so a checked expression is one the engine will take. Nothing is evaluated. */
function parserEnvironment(): Environment {
  parser ??= new Environment({
    unlistedVariablesAreDyn: true,
    homogeneousAggregateLiterals: false,
    enableOptionalTypes: true,
    limits: {
      maxAstNodes: 2000,
      maxDepth: 64,
      maxListElements: 200,
      maxMapEntries: 200,
      maxCallArguments: 16,
    },
  });
  return parser;
}

type Parsed = { ast: unknown } | { error: Diagnostic };

function parseExpression(expression: string): Parsed {
  try {
    return { ast: parserEnvironment().parse(expression).ast };
  } catch (thrown) {
    const error = thrown as { message?: string; range?: SourceRange; code?: string };
    const first = ((error.message ?? "").split("\n")[0] ?? "").trim();
    const at = error.range ?? { start: 0, end: expression.length };
    // A mistake at the very end has no width to underline: take the character before it.
    const range =
      at.start === at.end
        ? {
            start: Math.max(0, at.start - 1),
            end: Math.max(at.end, Math.min(expression.length, 1)),
          }
        : at;
    const limit = /exceed|limit|maximum|too (many|deep|long)/i.test(first);
    return {
      error: {
        range,
        severity: "error",
        code: limit ? "too_complex" : "syntax",
        message: limit
          ? `${first}. Split it into shorter expressions`
          : plainParseError(expression, error),
      },
    };
  }
}

const emptyEnv = (): Env => ({ bound: new Map(), guards: new Set() });

/**
 * What is wrong with `expression` in `scope`, where, and what it gives. It never throws and never
 * evaluates. `expect` is the kind the expression must give.
 */
export function checkExpression(
  expression: string,
  scope: FlowScope,
  options: CheckOptions = {},
): CheckResult {
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    return {
      diagnostics: [
        {
          range: { start: 0, end: expression.length },
          severity: "error",
          code: "too_long",
          message: `an expression is at most ${MAX_EXPRESSION_LENGTH} characters; this one has ${expression.length}`,
        },
      ],
      type: undefined,
    };
  }
  if (expression.trim() === "") return { diagnostics: [], type: undefined };
  const parsed = parseExpression(expression);
  if ("error" in parsed) return { diagnostics: [parsed.error], type: undefined };
  const walk = new Walk(expression, scope);
  let ty: Ty;
  try {
    ty = walk.infer(parsed.ast, emptyEnv());
  } catch {
    // A shape this walk did not foresee must not stop an author from saving: it knows nothing.
    return { diagnostics: walk.diagnostics, type: undefined };
  }
  const { expect } = options;
  if (expect && expect !== "any") {
    const ok =
      ty.kind === "any" || ty.kind === expect || (expect === "double" && ty.kind === "int");
    if (!ok) {
      const node = parsed.ast as Node;
      walk.diagnostics.push({
        range: isNode(node) ? node.range : { start: 0, end: expression.length },
        severity: "error",
        code: "wrong_result",
        message:
          ty.kind === "optional"
            ? `this gives an optional value; here it must give ${KIND_WORDS[expect]}. End it with .orValue(a value to use when it is not there)`
            : `this gives ${describe(ty)}; here it must give ${KIND_WORDS[expect]}`,
      });
    }
  }
  if (options.shape)
    checkShape(parsed.ast, options.shape, walk.diagnostics, (value) =>
      walk.infer(value, emptyEnv()),
    );
  return { diagnostics: walk.diagnostics, type: toScopeType(ty) };
}

/** The keys of a map written out, against the object it must be. Anything else is left alone. */
function checkShape(
  ast: unknown,
  shape: ScopeType,
  into: Diagnostic[],
  infer: (value: unknown) => Ty,
): void {
  if (shape.kind !== "object" || !isNode(ast) || ast.op !== "map") return;
  const written = new Map<string, SourceRange>();
  const values = new Map<string, unknown>();
  for (const pair of ast.args as unknown[][]) {
    const key = pair[0];
    if (!isNode(key) || key.op !== "value" || typeof key.args !== "string") return;
    written.set(key.args, key.range);
    values.set(key.args, pair[1]);
  }
  // A value that is plainly the wrong kind for its field: text for a number, a number for text.
  for (const [name, value] of values) {
    const wanted = own(shape.fields, name)?.type.kind;
    if (wanted !== "string" && wanted !== "double" && wanted !== "bool") continue;
    const ty = infer(value);
    const concrete = ["string", "double", "int", "bool", "timestamp"].includes(ty.kind);
    if (!concrete || ty.kind === wanted || (wanted === "double" && ty.kind === "int")) continue;
    into.push({
      range: isNode(value) ? value.range : (written.get(name) as SourceRange),
      severity: "error",
      code: "wrong_result",
      message: `"${name}" must be ${KIND_WORDS[wanted]}; this gives ${describe(ty)}`,
    });
  }
  const names = Object.keys(shape.fields);
  if (shape.open === false) {
    for (const [name, range] of written) {
      if (hasOwn(shape.fields, name)) continue;
      const near = nearest(name, names);
      into.push({
        range,
        severity: "warning",
        code: "unknown_key",
        message: `"${name}" is not taken here; it takes ${list(names)}${near ? `. Did you mean "${near}"?` : ""}`,
      });
    }
  }
  const missing = names.filter((name) => !own(shape.fields, name)?.optional && !written.has(name));
  if (missing.length > 0) {
    into.push({
      range: ast.range,
      severity: "error",
      code: "missing_key",
      message: `${list(missing.map((name) => `"${name}"`))} ${missing.length === 1 ? "is" : "are"} required here and not given`,
    });
  }
}

// --- completion -------------------------------------------------------------------------------

const WORD = /[A-Za-z0-9_]*$/;

/** Whether `offset` is inside a quoted string of the text. */
function inString(text: string): boolean {
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') quote = char;
  }
  return quote !== undefined;
}

/** The chain of selections that ends right before `end`: `steps.quote.output`, `a['b'].c`. */
function receiverBefore(text: string, end: number): { start: number; text: string } | undefined {
  const head = text.slice(0, end);
  const quoted = head.match(/(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")$/);
  if (quoted) return { start: end - quoted[0].length, text: quoted[0] };
  const chain = head.match(
    /[A-Za-z_][A-Za-z0-9_]*(?:\.\??[A-Za-z_][A-Za-z0-9_]*|\[\??(?:'[^']*'|"[^"]*"|[0-9]+)\])*$/,
  );
  return chain ? { start: end - chain[0].length, text: chain[0] } : undefined;
}

const functionWords = new Map(EXPRESSION_FUNCTIONS.map((one) => [one.name, one]));
const nameWords = new Map(EXPRESSION_NAMES.map((one) => [one.name, one]));

function functionCompletion(name: string, group: Overload[], replace: SourceRange): Completion {
  const words = functionWords.get(name);
  const zero = group.some((one) => one.params.length === 0);
  const gives = [...new Set(group.map((one) => one.returns))];
  const type = gives.length === 1 ? toScopeType(fromCel(gives[0] as string)) : undefined;
  return {
    label: name,
    kind: "function",
    type,
    description: words?.description ?? `The ${name} function.`,
    insert: zero ? `${name}()` : `${name}(`,
    replace,
    ...(words ? { signature: words.signature } : {}),
  };
}

const QUOTED = `(?:'(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*")`;
const AFTER_COMPARISON = /(==|!=)\s*$/;
const IN_LIST_ITEMS = new RegExp(`\\bin\\s*\\[((?:\\s*${QUOTED}\\s*,)*)\\s*$`);

/**
 * The values a text field allows, where one is written: on the right of `==` or `!=`, and as an
 * item of `in [...]`, when the other side is a field whose schema lists them. Quoted, with the
 * text the author has begun (a word, or an open quote) as what they replace.
 */
function valuesAt(expression: string, text: string, scope: FlowScope): Completion[] {
  const quoted = inString(text);
  const partial = quoted
    ? (text.match(/(['"])(?:[^'"\\]|\\.)*$/)?.[0] ?? "")
    : ((text.match(WORD)?.[0] ?? "") as string);
  const head = text.slice(0, text.length - partial.length);
  let end: number;
  let taken: string[] = [];
  const comparison = head.match(AFTER_COMPARISON);
  const items = comparison ? null : head.match(IN_LIST_ITEMS);
  if (comparison) end = head.length - comparison[0].length;
  else if (items) {
    end = head.length - items[0].length;
    taken = [...(items[1] ?? "").matchAll(new RegExp(QUOTED, "g"))].map((one) =>
      one[0].slice(1, -1),
    );
  } else return [];
  while (end > 0 && /\s/.test(head[end - 1] as string)) end--;
  const receiver = receiverBefore(head, end);
  if (!receiver) return [];
  const parsed = parseExpression(receiver.text);
  if ("error" in parsed) return [];
  let ty: Ty;
  try {
    ty = new Walk(receiver.text, scope).infer(parsed.ast, emptyEnv());
  } catch {
    return [];
  }
  if (ty.kind === "optional") ty = ty.item;
  if (ty.kind !== "string" || !ty.enum) return [];
  const quote = quoted ? (partial[0] as string) : "'";
  const begun = (quoted ? partial.slice(1) : partial).toLowerCase();
  // An editor that closes quotes has put one after the cursor: it is part of what is replaced.
  const closing = quoted && expression[text.length] === quote ? 1 : 0;
  const replace: SourceRange = { start: head.length, end: text.length + closing };
  return ty.enum
    .filter((value) => value.toLowerCase().startsWith(begun) && !taken.includes(value))
    .map((value) => ({
      label: value,
      kind: "value" as const,
      type: { kind: "string" } as ScopeType,
      description: `One of the values ${receiver.text} takes`,
      source: receiver.text,
      insert: `${quote}${value.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`)}${quote}`,
      replace,
    }));
}

/**
 * What can be written at `offset` of `expression`: after a dot, the fields of what comes before
 * it (or, after a value of a known type, its functions); at the start of a word, the names in
 * scope. It reads the text up to `offset`, not the tree, so it answers while the expression is
 * still being typed and does not parse.
 */
export function completionsAt(expression: string, offset: number, scope: FlowScope): Completion[] {
  const text = expression.slice(0, Math.max(0, Math.min(offset, expression.length)));
  const values = valuesAt(expression, text, scope);
  if (inString(text)) return values;
  const word = (text.match(WORD)?.[0] ?? "") as string;
  const wordStart = text.length - word.length;
  const prefix = word.toLowerCase();
  const matches = (name: string) => name.toLowerCase().startsWith(prefix);
  const out: Completion[] = [...values];

  const before = text.slice(0, wordStart);
  const optionalDot = before.endsWith(".?");
  const dot = optionalDot ? wordStart - 2 : before.endsWith(".") ? wordStart - 1 : -1;
  if (dot >= 0) {
    const receiver = receiverBefore(text, dot);
    if (!receiver) return [];
    const parsed = parseExpression(receiver.text);
    if ("error" in parsed) return [];
    const walk = new Walk(receiver.text, scope);
    let ty: Ty;
    try {
      ty = walk.infer(parsed.ast, emptyEnv());
    } catch {
      return [];
    }
    const chain = optionalDot || ty.kind === "optional";
    if (ty.kind === "optional") ty = ty.item;
    const replace: SourceRange = { start: dot, end: text.length };
    const isSteps = receiver.text === "steps";
    if (ty.kind === "object") {
      for (const [name, field] of Object.entries(ty.fields)) {
        if (!matches(name)) continue;
        const used = chain || field.optional;
        out.push({
          label: name,
          kind: isSteps ? "step" : "field",
          type: isSteps
            ? toScopeType(
                asTy(
                  (field.type as Extract<ScopeType, { kind: "object" }>).fields.output?.type ?? {
                    kind: "any",
                  },
                ),
              )
            : toScopeType(asTy(field.type)),
          description:
            field.description ??
            (isSteps ? `What step "${name}" gave` : field.optional ? "Not always there" : ""),
          ...(field.sample !== undefined ? { sample: field.sample } : {}),
          insert: `${used ? ".?" : "."}${name}`,
          replace,
          ...(field.optional ? { optional: true } : {}),
        });
      }
    }
    if (ty.kind !== "any" && ty.kind !== "null") {
      const table = functionTable();
      const receiverFunctions = new Map<string, Overload[]>();
      for (const [name, group] of table) {
        const methods = group.filter((one) => one.receiver !== null && accepts(one.receiver, ty));
        if (methods.length > 0 && matches(name)) receiverFunctions.set(name, methods);
      }
      for (const [name, group] of receiverFunctions) {
        out.push(functionCompletion(name, group, { start: dot + 1, end: text.length }));
      }
    }
    if (chain) {
      for (const name of ["orValue", "hasValue", "value", "or"]) {
        if (!matches(name)) continue;
        const words = functionWords.get(name);
        out.push({
          label: name,
          kind: "function",
          type: undefined,
          description: words?.description ?? `Reads an optional value: ${name}`,
          insert: name === "orValue" || name === "or" ? `${name}(` : `${name}()`,
          replace: { start: dot + 1, end: text.length },
        });
      }
    }
    return out;
  }

  // The start of a word.
  const replace: SourceRange = { start: wordStart, end: text.length };
  for (const [name, root] of Object.entries(scope.roots)) {
    if (!matches(name)) continue;
    const words = nameWords.get(name);
    const fixed = FIXED_ROOTS.has(name);
    out.push({
      label: name,
      kind:
        name === "trigger" || name === "event"
          ? "start"
          : fixed
            ? name === "steps"
              ? "step"
              : "field"
            : "step",
      type: toScopeType(asTy(root.type)),
      description:
        words?.description ??
        (root.presence === "maybe"
          ? `What step "${name}" gave, when it ran: it did not on every path`
          : `What step "${name}" gave`),
      insert: name,
      replace,
      ...(root.presence === "maybe" ? { optional: true } : {}),
    });
  }
  for (const [name, group] of functionTable()) {
    if (!matches(name) || !group.some((one) => one.receiver === null)) continue;
    if (name === "type" || name === "dyn") continue;
    out.push(
      functionCompletion(
        name,
        group.filter((one) => one.receiver === null),
        replace,
      ),
    );
  }
  for (const keyword of ["true", "false", "null"]) {
    if (!matches(keyword)) continue;
    out.push({
      label: keyword,
      kind: "keyword",
      type: keyword === "null" ? undefined : { kind: "bool" },
      description: keyword === "null" ? "No value" : `The value ${keyword}`,
      insert: keyword,
      replace,
    });
  }
  return out;
}
