/**
 * The typed scope of a flow: what an expression may name at a place, and how sure it is that the
 * name is there when the flow runs (decision 0009, 1 to 3). Pure, with no I/O. The editor's
 * completion, the deploy check and `volvel build` all read this one answer, so what the editor
 * offers is what the check accepts.
 *
 * Three degrees of knowledge, and only the first two can make an error:
 * - certain: the value is there and has that type;
 * - optional (a field) or maybe (a step): it may be absent;
 * - unknown (`any`): nothing is declared, so nothing can be wrong.
 */
import { orderedProperties } from "@volvel/widgets/schema-order";
import { tableRowSchema } from "./env-types.js";
import type { FlowBody, FlowNode } from "./flow.js";
import {
  flowOutputSchema,
  type JsonSchema,
  type SchemaContext,
  stepOutputSchema,
  stepTable,
} from "./flow-schemas.js";
import { RESERVED_STEP_NAMES, ROW_OF, rowTableOf } from "./flow-words.js";
import { hasOwn, own, put } from "./own.js";
import type { TableColumn } from "./table.js";

export { RESERVED_STEP_NAMES, ROW_OF, rowTableOf };

/** Whether each certain or maybe step is also a root named after itself (`quote.amount`). Decision 0009, 3. */
export const SHORT_PATHS = true;

/** What a value is. `any` is untyped: nothing about it can be wrong. Numbers are `double`, as they are at run time. */
export type ScopeType =
  | { kind: "any" }
  | {
      kind: "string" /** The values the schema allows, when it lists them (a select, not free text). */;
      enum?: string[];
      /** The table whose row id it is, when the schema says so with `x-row-of`. */
      rowOf?: string;
    }
  | { kind: "double" }
  | { kind: "bool" }
  | { kind: "timestamp" }
  | { kind: "list"; item: ScopeType }
  | { kind: "object"; fields: Record<string, ScopeField>; open: false | ScopeType };

export interface ScopeField {
  type: ScopeType;
  /** The field may be absent. Reading it unguarded is a definite error. */
  optional: boolean;
  description?: string;
  /** An example value the schema gives, for completion. */
  sample?: unknown;
  /** The starts that send it, when several start the flow (the matrix of "What each start sends"). */
  from?: string[];
  /**
   * The typed starts (a closed schema) that do not send it. Reading it unguarded fails on a run
   * they start, so it is a definite error. Absent when every typed start sends it, and an untyped
   * start never appears here: it may send anything.
   */
  without?: string[];
}

type ObjectType = Extract<ScopeType, { kind: "object" }>;

const ANY: ScopeType = { kind: "any" };
const STRING: ScopeType = { kind: "string" };
const DOUBLE: ScopeType = { kind: "double" };

/** An object whose keys are not known. */
export const OPEN_OBJECT: ObjectType = { kind: "object", fields: {}, open: ANY };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MAX_DEPTH = 24;

/** Follows a `$ref` that points inside the same document. Anything else is not drawn. */
function deref(schema: JsonSchema, root: JsonSchema): JsonSchema | undefined {
  let current: JsonSchema = schema;
  for (let hops = 0; hops < 16; hops++) {
    const ref = current.$ref;
    if (typeof ref !== "string") return current;
    if (!ref.startsWith("#")) return undefined;
    let target: unknown = root;
    for (const part of ref.slice(1).split("/").filter(Boolean)) {
      target = isObject(target) ? target[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    }
    if (!isObject(target)) return undefined;
    current = target;
  }
  return undefined;
}

/** Text, with the values a schema lists for it, or the table it is a row id of. */
function stringOf(schema: JsonSchema): ScopeType {
  const listed = schema.enum;
  if (Array.isArray(listed) && listed.length > 0 && listed.every((v) => typeof v === "string"))
    return { kind: "string", enum: listed as string[] };
  const table = rowTableOf(schema);
  return table ? { kind: "string", rowOf: table } : STRING;
}

function convert(schema: unknown, root: JsonSchema, depth: number): ScopeType {
  if (!isObject(schema) || depth > MAX_DEPTH) return ANY;
  const one = deref(schema, root);
  if (!one) return ANY;
  if (Array.isArray(one.anyOf) || Array.isArray(one.oneOf)) return ANY;
  if (Array.isArray(one.allOf)) return fromAllOf(one, root, depth);
  const type = one.type;
  if (Array.isArray(type)) {
    // A nullable value, or a union, is untyped: it may be null where a check expects a type.
    const numeric =
      type.length > 0 && type.every((name) => name === "integer" || name === "number");
    return numeric ? DOUBLE : ANY;
  }
  switch (type) {
    case "string":
      return stringOf(one);
    case "integer":
    case "number":
      return DOUBLE;
    case "boolean":
      return { kind: "bool" };
    case "array":
      return { kind: "list", item: convert(one.items, root, depth + 1) };
    case "object":
      return fromObject(one, root, depth);
    case "null":
      return ANY;
  }
  if (type === undefined) {
    if (isObject(one.properties)) return fromObject(one, root, depth);
    if (Array.isArray(one.enum) && one.enum.length > 0) {
      if (one.enum.every((value) => typeof value === "string")) return stringOf(one);
      if (one.enum.every((value) => typeof value === "number")) return DOUBLE;
      if (one.enum.every((value) => typeof value === "boolean")) return { kind: "bool" };
    }
    if (typeof one.const === "string") return STRING;
    if (typeof one.const === "number") return DOUBLE;
    if (typeof one.const === "boolean") return { kind: "bool" };
  }
  return ANY;
}

function fromAllOf(schema: JsonSchema, root: JsonSchema, depth: number): ScopeType {
  const parts = (schema.allOf as unknown[]).map((part) => convert(part, root, depth + 1));
  const { allOf: _dropped, ...rest } = schema;
  if (Object.keys(rest).length > 0) parts.push(convert(rest, root, depth + 1));
  const typed = parts.filter((part) => part.kind !== "any");
  if (typed.length === 1) return typed[0] as ScopeType;
  const objects = typed.filter((part): part is ObjectType => part.kind === "object");
  if (objects.length > 1 && objects.length === typed.length) {
    const fields: Record<string, ScopeField> = {};
    let open: false | ScopeType = false;
    for (const part of objects) {
      for (const [name, field] of Object.entries(part.fields)) {
        const before = own(fields, name);
        put(
          fields,
          name,
          before ? { ...before, ...field, optional: before.optional && field.optional } : field,
        );
      }
      if (part.open !== false) open = part.open;
    }
    return { kind: "object", fields, open };
  }
  return ANY;
}

function fromObject(schema: JsonSchema, root: JsonSchema, depth: number): ScopeType {
  const properties = isObject(schema.properties) ? schema.properties : undefined;
  const required = Array.isArray(schema.required) ? (schema.required as unknown[]) : [];
  const fields: Record<string, ScopeField> = {};
  // In the order the schema was written, which a deployed (jsonb) body keeps only in `x-order`.
  for (const [name, value] of orderedProperties<JsonSchema>(schema)) {
    const field: ScopeField = {
      type: convert(value, root, depth + 1),
      optional: !required.includes(name),
    };
    if (isObject(value)) {
      const note = deref(value, root) ?? value;
      if (typeof note.description === "string") field.description = note.description;
      const sample = Array.isArray(note.examples) ? note.examples[0] : (note.const ?? note.default);
      if (sample !== undefined) field.sample = sample;
    }
    put(fields, name, field);
  }
  const extra = schema.additionalProperties;
  let open: false | ScopeType;
  if (extra === false) open = false;
  else if (isObject(extra)) open = convert(extra, root, depth + 1);
  else if (extra === true) open = ANY;
  // Absent: a fixed list of properties is closed, so a mistyped key is caught. With none listed (or an
  // empty list, which declares nothing), any key.
  else open = properties && Object.keys(properties).length > 0 ? false : ANY;
  return { kind: "object", fields, open };
}

/**
 * A JSON Schema as a type. `integer` and `number` are both `double` (JSON numbers are doubles at
 * run time). A union, a nullable value and anything that cannot be drawn is `any`. It never throws.
 * An object with `properties` and no `additionalProperties` is closed.
 */
export function schemaToScopeType(schema: JsonSchema | undefined): ScopeType {
  try {
    return schema === undefined ? ANY : convert(schema, schema, 0);
  } catch {
    return ANY;
  }
}

// The values a text may take, and the table it is a row of, are for the picker; two starts that
// send the same kind send the same type.
const kinds = (_: string, value: unknown) =>
  typeof value === "object" && value !== null && ("enum" in value || "rowOf" in value)
    ? { ...value, enum: undefined, rowOf: undefined }
    : value;
const typesEqual = (a: ScopeType, b: ScopeType): boolean =>
  JSON.stringify(a, kinds) === JSON.stringify(b, kinds);

/**
 * One type for what several starts send as the same type. A text's values are those of all of
 * them, and only when every one lists its own: a start that takes free text may send anything.
 */
function valuesOfAll(types: ScopeType[]): ScopeType {
  const first = types[0] as ScopeType;
  if (first.kind !== "string") return first;
  const lists = types.map((one) => (one.kind === "string" ? one.enum : undefined));
  if (lists.some((one) => !one)) {
    // A row id of the same table from every start is still that table's.
    const tables = new Set(types.map((one) => (one.kind === "string" ? one.rowOf : undefined)));
    const [table] = tables;
    return tables.size === 1 && table ? { kind: "string", rowOf: table } : STRING;
  }
  return { kind: "string", enum: [...new Set(lists.flatMap((one) => one ?? []))] };
}

/**
 * The type of what several starts send, as the one `trigger` a node reached from all of them
 * sees. A field is certain only if every start declares it, as the same type; otherwise it is
 * optional, with `from` naming the starts that send it. A start that declares nothing sends
 * anything, so it makes the others' fields optional and the object open.
 */
export function unionOfStarts(starts: readonly { name: string; type: ScopeType }[]): ScopeType {
  const only = starts[0];
  if (!only) return ANY;
  if (starts.length === 1) return only.type;
  const objects = starts.map((start) => ({
    name: start.name,
    type: start.type.kind === "object" ? start.type : OPEN_OBJECT,
  }));
  const names = new Set(objects.flatMap((one) => Object.keys(one.type.fields)));
  const fields: Record<string, ScopeField> = {};
  for (const name of names) {
    const senders = objects.filter((one) => hasOwn(one.type.fields, name));
    const declared = senders.map((one) => own(one.type.fields, name) as ScopeField);
    const first = declared[0] as ScopeField;
    const agree =
      senders.length === objects.length &&
      declared.every((one) => typesEqual(one.type, first.type));
    const without = objects
      .filter((one) => !hasOwn(one.type.fields, name) && one.type.open === false)
      .map((one) => one.name);
    put(fields, name, {
      type: agree ? valuesOfAll(declared.map((one) => one.type)) : ANY,
      optional: !agree || declared.some((one) => one.optional),
      ...(first.description ? { description: first.description } : {}),
      ...(first.sample !== undefined ? { sample: first.sample } : {}),
      from: senders.map((one) => one.name),
      ...(without.length > 0 ? { without } : {}),
    });
  }
  const allClosed = objects.every((one) => one.type.open === false);
  return { kind: "object", fields, open: allClosed ? false : ANY };
}

/** A name a root can have in CEL, and so a step name usable as a short path. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** One name in the scope. */
export interface ScopeRoot {
  type: ScopeType;
  /** `maybe`: the value is there on some paths to here, not all. */
  presence: "certain" | "maybe";
}

/** What an expression field can name. */
export interface FlowScope {
  /**
   * By name: `trigger`, `steps`, `now`, `item` and `index` where they apply, `event` in an event
   * start's filter, and (with `SHORT_PATHS`) each step that has run, as its output. `steps` is a
   * closed object with one field per step that has run; a `maybe` step is an optional field, and
   * each has `output` and/or `error` (`output` optional when some path to here left the step by
   * its error edge, `error` there only when one did).
   */
  roots: Record<string, ScopeRoot>;
  /** The steps that are not upstream of the node: "not yet run". Never in scope. */
  absent: string[];
}

type Outcome = "ok" | "error";
interface Reached {
  /** Whether the step is on every path from a start to here. */
  every: boolean;
  /** How the paths that went through it left it: by its result or by its error edge. */
  outcomes: Set<Outcome>;
}
type Upstream = Map<string, Reached>;

/**
 * For each node, the steps that ran before it. The intersection over incoming paths is dominance:
 * a step is certain only if every path from a start goes through it, which is what the engine
 * guarantees when a branch's other cases are dead paths. Every labelled edge (`output`: a case, an
 * approval's outcome) is an ordinary one; only `error` is told apart. A cycle is cut at its back
 * edge, so it always returns.
 */
function upstreamOf(body: Pick<FlowBody, "nodes" | "edges">): Map<string, Upstream> {
  const incoming = new Map<string, { from: string; error: boolean; output: boolean }[]>();
  for (const id of Object.keys(body.nodes)) incoming.set(id, []);
  for (const edge of body.edges) {
    if (!hasOwn(body.nodes, edge.from) || !hasOwn(body.nodes, edge.to)) continue;
    incoming.get(edge.to)?.push({
      from: edge.from,
      error: edge.error === true,
      output: edge.output !== undefined,
    });
  }
  const done = new Map<string, Upstream>();
  const visiting = new Set<string>();
  let cuts = 0;
  const visit = (id: string): Upstream => {
    const cached = done.get(id);
    if (cached) return cached;
    visiting.add(id);
    const cutsBefore = cuts;
    const arrivals: Upstream[] = [];
    // The arrivals no choice lies on: a join waits for all of them, so what ran on one of them ran.
    const sure = new Set<Upstream>();
    for (const edge of incoming.get(id) ?? []) {
      if (visiting.has(edge.from)) {
        cuts++;
        continue;
      }
      const before: Upstream = new Map(
        [...visit(edge.from)].map(([name, reached]) => [
          name,
          { every: reached.every, outcomes: new Set(reached.outcomes) },
        ]),
      );
      // The step the edge leaves has run, and left by this edge.
      before.set(edge.from, {
        every: true,
        outcomes: new Set<Outcome>([edge.error ? "error" : "ok"]),
      });
      arrivals.push(before);
      const from = own(body.nodes, edge.from);
      const chosen = [...before].some(([name, reached]) => {
        const type = own(body.nodes, name)?.type;
        return type === "branch" || type === "approval" || reached.outcomes.has("error");
      });
      if (!edge.error && !edge.output && !chosen && from?.type !== "branch") sure.add(before);
    }
    visiting.delete(id);
    const merged: Upstream = new Map();
    for (const arrival of arrivals) {
      for (const [name, reached] of arrival) {
        const into = merged.get(name);
        if (into) for (const outcome of reached.outcomes) into.outcomes.add(outcome);
        else merged.set(name, { every: true, outcomes: new Set(reached.outcomes) });
      }
    }
    for (const [name, reached] of merged) {
      reached.every =
        (own(body.nodes, id)?.type === "join" &&
          arrivals.some((arrival) => sure.has(arrival) && arrival.get(name)?.every === true)) ||
        arrivals.every((arrival) => arrival.get(name)?.every === true);
    }
    // A node whose walk met a cycle is not cached: its answer depends on where the walk entered.
    if (cuts === cutsBefore) done.set(id, merged);
    return merged;
  };
  const all = new Map<string, Upstream>();
  for (const id of Object.keys(body.nodes)) all.set(id, visit(id));
  return all;
}

/** What ran before each node of a flow. Valid for the body it was made from, until it changes. */
export type FlowUpstream = Map<string, Upstream>;

export const flowUpstream = (body: Pick<FlowBody, "nodes" | "edges">): FlowUpstream =>
  upstreamOf(body);

/** The starts that can reach a node (a start reaches itself), in the order the flow lists them. */
export function startsReaching(
  body: Pick<FlowBody, "nodes" | "edges">,
  nodeId: string,
  known?: FlowUpstream,
): string[] {
  const node = own(body.nodes, nodeId);
  if (!node) return [];
  if (node.type === "trigger") return [nodeId];
  const upstream = (known ?? upstreamOf(body)).get(nodeId);
  return Object.keys(body.nodes).filter(
    (id) => own(body.nodes, id)?.type === "trigger" && upstream?.has(id),
  );
}

const ERROR_TYPE: ScopeType = {
  kind: "object",
  fields: { message: { type: STRING, optional: false } },
  open: false,
};

/** Options beyond the contracts. */
export interface ScopeOptions {
  /**
   * The type of a foreach's list item, when the caller can type `items` better than a plain path
   * (the checker, with CEL). By default `items` is read as a path into the scope.
   */
  itemOf?: (items: string, scope: FlowScope) => ScopeType | undefined;
  /** What `flowUpstream(body)` gave, to read many fields of one unchanged flow without redoing it. */
  upstream?: FlowUpstream;
}

/** Reads `a.b.c` or `steps.a.output.b` against a scope: the type it names, or nothing. */
function readPath(expression: string, scope: FlowScope): ScopeType | undefined {
  const text = expression.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(text)) return undefined;
  const [head, ...rest] = text.split(".") as [string, ...string[]];
  let current: ScopeType | undefined = own(scope.roots, head)?.type;
  for (const part of rest) {
    if (current?.kind !== "object") return undefined;
    const field: ScopeField | undefined = own(current.fields, part);
    current = field?.type ?? (current.open === false ? undefined : current.open);
  }
  return current;
}

/**
 * What the expression field `field` of node `nodeId` can name. `field` is the part of the path
 * `flowExpressions` gives after `/body/nodes/<id>/` (`input`, `values/total`, `trigger/filter`).
 * A missing contract is `any`, never an error.
 */
export function scopeAt(
  body: FlowBody,
  nodeId: string,
  field: string,
  context: SchemaContext = {},
  options: ScopeOptions = {},
): FlowScope {
  const node = own(body.nodes, nodeId);
  const roots: Record<string, ScopeRoot> = {};
  const certain = (type: ScopeType): ScopeRoot => ({ type, presence: "certain" });
  const startType = (id: string): ScopeType =>
    schemaToScopeType(stepOutputSchema(body.nodes[id] as FlowNode, context));
  if (!node) return { roots, absent: [] };

  if (node.type === "trigger") {
    // An event start's filter sees the event, and nothing else.
    if (field === "trigger/filter") {
      roots.event = certain({
        kind: "object",
        fields: {
          name: { type: STRING, optional: false },
          payload: { type: startType(nodeId), optional: false },
        },
        open: false,
      });
    } else {
      // A start's tags see its own `trigger`, and nothing else.
      roots.trigger = certain(startType(nodeId));
    }
    return { roots, absent: [] };
  }

  const upstream = (options.upstream ?? upstreamOf(body)).get(nodeId) ?? new Map<string, Reached>();
  const starts = startsReaching(body, nodeId, options.upstream);
  roots.trigger = certain(unionOfStarts(starts.map((id) => ({ name: id, type: startType(id) }))));
  roots.now = certain({ kind: "timestamp" });

  const stepFields: Record<string, ScopeField> = {};
  const absent: string[] = [];
  for (const [id, step] of Object.entries(body.nodes)) {
    if (id === nodeId) continue;
    const reached = upstream.get(id);
    if (!reached) {
      absent.push(id);
      continue;
    }
    const mayFail = reached.outcomes.has("error");
    const mayWork = reached.outcomes.has("ok");
    const output = schemaToScopeType(stepOutputSchema(step, context));
    const fields: Record<string, ScopeField> = {};
    if (mayWork) fields.output = { type: output, optional: mayFail };
    if (mayFail) fields.error = { type: ERROR_TYPE, optional: mayWork };
    put(stepFields, id, {
      type: { kind: "object", fields, open: false },
      optional: !reached.every,
    });
    if (SHORT_PATHS && mayWork && IDENTIFIER.test(id) && !RESERVED_STEP_NAMES.includes(id)) {
      put(roots, id, { type: output, presence: reached.every && !mayFail ? "certain" : "maybe" });
    }
  }
  roots.steps = certain({ kind: "object", fields: stepFields, open: false });

  const scope: FlowScope = { roots, absent };
  // A foreach's `input` and `flowFrom` run once per item.
  if (node.type === "foreach" && (field === "input" || field === "flowFrom")) {
    const given = options.itemOf?.(node.items, scope);
    const list = readPath(node.items, scope);
    roots.item = certain(given ?? (list?.kind === "list" ? list.item : ANY));
    roots.index = certain(DOUBLE);
  }
  return scope;
}

/** `scopeAt` for a path as `flowExpressions` gives it: `/body/nodes/<id>/<field>`. */
export function scopeAtPath(
  body: FlowBody,
  path: string,
  context: SchemaContext = {},
  options: ScopeOptions = {},
): FlowScope | undefined {
  const match = path.match(/^\/body\/nodes\/([^/]+)\/(.+)$/);
  return match
    ? scopeAt(body, match[1] as string, match[2] as string, context, options)
    : undefined;
}

/** What a flow gives (a sub-flow's output), as a type. */
export const flowOutputType = (body: FlowBody, context: SchemaContext = {}): ScopeType =>
  schemaToScopeType(flowOutputSchema(body, context));

/** A manifest as the bundle carries it, as far as contracts need. */
export interface ContractManifest {
  kind: string;
  path: string;
  body: Record<string, unknown>;
}

/**
 * The contracts a bundle's manifests give, as the context the schemas and the scope read: a
 * script's `output`, a flow's body, an event's `payload`. Core nodes are script manifests
 * (`coreManifest`), so they are read like any script; `core/table-read` and `core/table-write`
 * give rows typed by the table the step names, when it is a literal and a manifest of that table
 * is present. A platform event needs no manifest (`startOutputSchema` knows it). A contract that
 * is not there is `undefined`: untyped.
 */
export function contractsFromManifests(manifests: readonly ContractManifest[]): SchemaContext {
  const byKind = (kind: string) => {
    const map = new Map<string, Record<string, unknown>>();
    for (const manifest of manifests) {
      if (manifest.kind === kind) map.set(manifest.path, manifest.body);
    }
    return map;
  };
  const scripts = byKind("script");
  const flows = byKind("flow");
  const events = byKind("event");
  const tables = byKind("table");
  const tableOutput = (path: string, table: string): JsonSchema | undefined => {
    const columns = tables.get(table)?.columns;
    if (!isObject(columns)) return undefined;
    const row = tableRowSchema(columns as Record<string, TableColumn>);
    const maybeRow = { anyOf: [row, { type: "null" }] };
    if (path === "core/table-read") {
      return {
        type: "object",
        properties: {
          rows: { type: "array", items: row },
          count: { type: "integer" },
          row: maybeRow,
        },
        required: ["rows", "count", "row"],
      };
    }
    return {
      type: "object",
      properties: { row: maybeRow, deleted: { type: "boolean" } },
      required: ["row"],
    };
  };
  const schemaOf = (value: unknown): JsonSchema | undefined =>
    isObject(value) ? value : undefined;
  return {
    scriptOutput: (path, step) => {
      if (path === "core/table-read" || path === "core/table-write") {
        const table = stepTable(step);
        const typed = table === undefined ? undefined : tableOutput(path, table);
        if (typed) return typed;
      }
      return schemaOf(scripts.get(path)?.output);
    },
    flow: (path) => {
      const body = flows.get(path);
      return body && isObject(body.nodes) ? (body as unknown as FlowBody) : undefined;
    },
    eventPayload: (name) => schemaOf(events.get(name)?.payload),
    scriptInput: (path) => schemaOf(scripts.get(path)?.input),
  };
}
