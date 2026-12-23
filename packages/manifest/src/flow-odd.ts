/**
 * A flow's draft may hold a value of the wrong kind: `input: {}` where an expression belongs, or
 * a list where there are named values. The API and the code tools save such a draft, as a draft
 * may be unfinished. What reads a flow step by step expects each value to be of its kind, so these
 * functions set the wrong ones aside. The step remembers them: they are named as problems, and a
 * save puts back each one that was not replaced.
 */
import { flowKind } from "./kinds.js";

type Json = Record<string, unknown>;
interface Schema {
  type?: string;
  enum?: readonly unknown[];
  const?: unknown;
  oneOf?: readonly Schema[];
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  required?: readonly string[];
  items?: Schema;
}

/** One value set aside from the object that held it. */
interface Kept {
  /** Whether the object had the value. A required one that was missing is only stood in for. */
  given: boolean;
  value?: unknown;
  /** What stands in its place, when the place cannot be left empty. */
  filler?: unknown;
  /** A row of named values: its name goes with it when it is removed. */
  row?: boolean;
  must: string;
}

/** Where an object keeps what was set aside from it. JSON does not write it; a spread copies it. */
const ASIDE = Symbol("wrong values");
/** Where the place of a whole step that is not one keeps what is there. */
const WHOLE = Symbol("not a step");

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const keptOf = (value: Json): Record<string, Kept> =>
  (value as { [ASIDE]?: Record<string, Kept> })[ASIDE] ?? {};
const withKept = (value: Json, kept: Record<string, Kept>): Json => {
  const { [ASIDE]: _before, ...rest } = value as Json & { [ASIDE]?: unknown };
  return Object.keys(kept).length > 0 ? { ...rest, [ASIDE]: kept } : rest;
};

const STEP = (
  (flowKind.body as Schema).properties?.nodes as { additionalProperties: Schema } | undefined
)?.additionalProperties as Schema;

/** What a value must be, in words. */
function mustBe(schema: Schema): string {
  switch (schema.type) {
    case "array":
      return "a list";
    case "integer":
    case "number":
      return "a number";
    case "boolean":
      return "true or false";
    case "string":
      return "text";
    default:
      return schema.enum ? "text" : "an object with named values";
  }
}

/** What stands in for a value: empty, of its kind. */
function fillerOf(schema: Schema): unknown {
  if (schema.type === "string") return "";
  if (schema.type === "array") return [];
  if (schema.type === "object") return {};
  return schema.oneOf ? { type: "" } : undefined;
}

const isFiller = (value: unknown, filler: unknown) =>
  JSON.stringify(value) === JSON.stringify(filler);

/** The value with what is wrong inside it set aside, or nothing when the value itself is wrong. */
function tidy(schema: Schema, value: unknown): { value: unknown } | undefined {
  if (schema.oneOf) {
    if (!isObject(value) || typeof value.type !== "string") return undefined;
    const own = schema.oneOf.find((one) => one.properties?.type?.const === value.type);
    // A kind that nobody knows is said by its name: there is nothing to hold it to.
    return own ? tidy(own, value) : { value };
  }
  if (schema.enum) return typeof value === typeof schema.enum[0] ? { value } : undefined;
  switch (schema.type) {
    case "string":
    case "boolean":
      return typeof value === schema.type ? { value } : undefined;
    case "integer":
    case "number":
      return typeof value === "number" ? { value } : undefined;
    case "array": {
      if (!Array.isArray(value)) return undefined;
      const items = schema.items;
      if (!items) return { value };
      const tidied = value.map((one) => tidy(items, one));
      if (tidied.some((one) => one === undefined)) return undefined;
      return tidied.every((one, at) => one?.value === value[at])
        ? { value }
        : { value: tidied.map((one) => one?.value) };
    }
    case "object":
      return isObject(value) ? { value: tidyObject(schema, value) } : undefined;
    default:
      return { value };
  }
}

function tidyObject(schema: Schema, value: Json): Json {
  const rest = isObject(schema.additionalProperties) ? (schema.additionalProperties as Schema) : {};
  const required = schema.required ?? [];
  const kept = { ...keptOf(value) };
  const out: Json = { ...value };
  let changed = false;
  const names = new Set([...Object.keys(value), ...required]);
  for (const name of names) {
    const known = Object.hasOwn(schema.properties ?? {}, name)
      ? schema.properties?.[name]
      : undefined;
    const own = known ?? rest;
    const given = value[name] !== undefined;
    if (!given && !required.includes(name)) continue;
    const good = given ? tidy(own, value[name]) : undefined;
    if (good) {
      if (good.value === value[name]) continue;
      out[name] = good.value;
    } else {
      // A place that must be there, and a row of named values, stay to be filled in.
      const filler = required.includes(name) || !known ? fillerOf(own) : undefined;
      if (!given && filler === undefined) continue;
      kept[name] = {
        given,
        ...(given ? { value: value[name] } : {}),
        ...(filler === undefined ? {} : { filler }),
        ...(known ? {} : { row: true }),
        must: mustBe(own),
      };
      if (filler === undefined) delete out[name];
      else out[name] = filler;
    }
    changed = true;
  }
  return changed ? withKept(out, kept) : value;
}

/** A step whose every value is of its kind. What was not is set aside, and the step remembers it. */
export function setStepAside<N>(step: N): N {
  const good = tidy(STEP, step);
  if (good) return good.value as N;
  return { type: "", [WHOLE]: { value: step } } as N;
}

/** Every step of a flow with its wrong values set aside. The same steps when none has any. */
export function setStepsAside<N>(steps: Record<string, N>): Record<string, N> {
  const out = Object.entries(steps).map(([id, step]) => [id, step, setStepAside(step)] as const);
  return out.every(([, before, after]) => before === after)
    ? steps
    : Object.fromEntries(out.map(([id, , after]) => [id, after]));
}

/**
 * A flow's body for what only reads it, such as a list: every value is of its kind. A draft may
 * hold others, and one draft must not keep the list from the rest of the workspace.
 */
export function flowToRead<B extends object>(body: B): B {
  const nodes = (body as { nodes?: unknown }).nodes;
  return isObject(nodes) ? { ...body, nodes: setStepsAside(nodes) } : body;
}

/** Whether nothing took the place of what was set aside. */
const untouched = (value: Json, name: string, kept: Kept) =>
  "filler" in kept ? isFiller(value[name], kept.filler) : value[name] === undefined;

/** A step as it is saved: each value that was set aside and not replaced is back in its place. */
export function putStepBack<N>(step: N): N {
  return putBack(step) as N;
}

function putBack(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out = value.map(putBack);
    return out.every((one, at) => one === value[at]) ? value : out;
  }
  if (!isObject(value)) return value;
  if (WHOLE in value) return (value[WHOLE as never] as { value: unknown }).value;
  const kept = keptOf(value);
  const entries = Object.entries(value).map(([name, one]) => [name, putBack(one)] as const);
  if (Object.keys(kept).length === 0 && entries.every(([name, one]) => one === value[name]))
    return value;
  const out: Json = Object.fromEntries(entries);
  for (const [name, one] of Object.entries(kept)) {
    if (!untouched(value, name, one)) continue;
    if (one.given) out[name] = one.value;
    else delete out[name];
  }
  return out;
}

/** Fields of which a step takes one: a value given to the first ends what was wrong in the second. */
const INSTEAD: Record<string, string> = {
  input: "inputs",
  inputs: "input",
  seconds: "until",
  until: "seconds",
  flow: "flowFrom",
  flowFrom: "flow",
};

/**
 * A step after a person changed it. A wrong value that they replaced is forgotten, and one beside
 * it, which the change did not touch, is still remembered.
 */
export function changeStep<N extends object>(step: N, change: Partial<N>): N {
  const before = step as Json;
  const next: Json = { ...before };
  const kept = { ...keptOf(before) };
  for (const [name, value] of Object.entries(change)) {
    next[name] = carry(before[name], value);
    const held = kept[name];
    if (held && (!("filler" in held) || !untouched(next, name, held))) delete kept[name];
    const other = INSTEAD[name];
    if (other && value !== undefined && value !== "") delete kept[other];
  }
  return withKept(next, kept) as N;
}

/**
 * The new value of a place, with what the old one remembered and nothing took the place of. It is
 * the same object wherever it can be: an editor's rows tell their own change from another by it.
 */
function carry(before: unknown, after: unknown): unknown {
  if (after === before) return after;
  if (Array.isArray(after)) {
    const out = after.map((one, at) => carry(itemBefore(before, after, at), one));
    return out.every((one, at) => one === after[at]) ? after : out;
  }
  if (!isObject(after)) return after;
  const from = isObject(before) && before.type === after.type ? before : {};
  const entries = Object.entries(after).map(([name, one]) => [name, carry(from[name], one)]);
  const same = entries.every(([name, one]) => one === after[name as string]);
  const value: Json = same ? after : { ...after, ...Object.fromEntries(entries) };
  const own = keptOf(after);
  const kept = Object.fromEntries(
    Object.entries({ ...renamed(from, value), ...own }).filter(([name, one]) =>
      untouched(value, name, one),
    ),
  );
  const names = Object.keys(kept);
  if (names.length === Object.keys(own).length && names.every((name) => kept[name] === own[name]))
    return value;
  // An object that the editor just made, from one that remembered.
  if (Object.keys(own).length === 0) return Object.assign(value, { [ASIDE]: kept });
  return withKept(value, kept);
}

/** What an object remembered, under the names of now: a row that got a new name keeps its value. */
function renamed(before: Json, after: Json): Record<string, Kept> {
  const names = Object.keys(before);
  const now = Object.keys(after);
  return Object.fromEntries(
    Object.entries(keptOf(before)).map(([name, one]) => {
      const next = names.length === now.length ? now[names.indexOf(name)] : undefined;
      const moved = one.row && !(name in after) && next !== undefined && !(next in before);
      return [moved ? next : name, one];
    }),
  );
}

const isSameItem = (one: unknown, other: unknown) =>
  isObject(one) && isObject(other) && one.name === other.name;

/**
 * What an item of a list was before the change: itself, or the one with its name, wherever it was.
 * A new name, and one that two items have, is looked for in the same place of the list.
 */
function itemBefore(before: unknown, after: readonly unknown[], at: number): unknown {
  const one = after[at];
  if (!Array.isArray(before) || before.includes(one)) return one;
  const named = before.filter((other) => isSameItem(other, one));
  if (named.length === 1 && after.filter((other) => isSameItem(other, one)).length === 1)
    return named[0];
  const there = before.length === after.length ? before[at] : undefined;
  const elsewhere = after.some((other, place) => place !== at && isSameItem(there, other));
  return isSameItem(there, one) || !elsewhere ? there : undefined;
}

/** A value of a step that is not of its kind. */
export interface OddValue {
  /** Where it is in the step: `["input"]`, `["cases", "0", "when"]`. None for the whole step. */
  at: string[];
  value: unknown;
  /** What it must be, in words. */
  must: string;
}

/** The wrong values that a step still has. */
export function oddValues(step: unknown, at: string[] = []): OddValue[] {
  if (Array.isArray(step))
    return step.flatMap((one, index) => oddValues(one, [...at, String(index)]));
  if (!isObject(step)) return [];
  if (WHOLE in step)
    return [{ at, value: putBack(step), must: "an object with a type that is text" }];
  const own = Object.entries(keptOf(step))
    .filter(([name, one]) => one.given && untouched(step, name, one))
    .map(([name, one]) => ({ at: [...at, name], value: one.value, must: one.must }));
  return [...own, ...Object.entries(step).flatMap(([name, one]) => oddValues(one, [...at, name]))];
}

/** A step without the wrong value at a place. */
export function dropOddValue<N>(step: N, at: readonly string[]): N {
  const [name, ...rest] = at;
  if (name === undefined) return step;
  if (Array.isArray(step))
    return step.map((one, index) => (String(index) === name ? dropOddValue(one, rest) : one)) as N;
  if (!isObject(step)) return step;
  if (rest.length > 0) return { ...step, [name]: dropOddValue(step[name], rest) };
  const { [name]: held, ...others } = keptOf(step);
  const out = withKept(step, others);
  if (held?.row) delete out[name];
  return out as N;
}

/** Where a wrong value is, in the words of the step's settings. */
export function oddPlace(at: readonly string[]): string {
  const [first, ...rest] = at[0] === "trigger" && at.length > 1 ? at.slice(1) : at;
  if (first === undefined) return "the step";
  return [first, ...rest.map((one) => (/^\d+$/.test(one) ? `number ${Number(one) + 1}` : one))]
    .map((one) => one.replace(/_/g, " "))
    .join(", ");
}

/** What the editor and `draft_flow` say about the wrong values of a step. */
export function oddProblems(
  id: string,
  step: unknown,
): { message: string; node: string; field?: string }[] {
  return oddValues(step).map(({ at, must }) => {
    const field = (at[0] === "trigger" ? at.slice(1) : at).join("/");
    return {
      message:
        at.length === 0
          ? `${id} cannot be read as a step: it must be ${must}.`
          : `${id} has a value it cannot use in ${oddPlace(at)}: it must be ${must}.`,
      node: id,
      ...(field ? { field } : {}),
    };
  });
}
