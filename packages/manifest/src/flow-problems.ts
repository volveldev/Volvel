/**
 * What is wrong with a flow, in words, each with the step and field it is about: the one checker
 * the flow editor draws and the assistant's `draft_flow` reports (#266, POLISH-013). Pure: no
 * React, no requests. What it needs to know of the workspace (the scripts' forms, the tenant's
 * groups, the workspace's flows) is passed in, once read.
 */
import { Environment } from "@marcbachmann/cel-js";
import { checkFlow, type FlowBody, OTHERWISE } from "./flow.js";
import { oddProblems, setStepsAside } from "./flow-odd.js";
import { FORM_RESERVED_NAMES } from "./form.js";

/** A step of a flow as the editor holds it. */
export type ProblemNode = { type: string } & Record<string, unknown>;
/** A connection between two steps. */
export interface ProblemEdge {
  from: string;
  to: string;
  output?: string;
  error?: boolean;
}

/** One thing wrong with a flow: what, and which step and field it is in, to go to it. */
export interface FlowProblem {
  message: string;
  node?: string;
  /** The inspector field it is about: `script`, `title`, `inputs/<name>`… */
  field?: string;
  /** A flow other than this one that a refusal named: it is said, with a link to it. */
  flow?: string;
}

/** What a script step's form asks: its fields, and which of them must be given. */
export interface ProblemSpec {
  input: { properties?: Record<string, { title?: string }>; required?: string[] };
}

/** The longest expression a step takes, said as "2,000" in its problem. */
export const MAX_EXPRESSION = 2000;
/** The longest title of an approval. */
export const MAX_APPROVAL_TITLE = 200;
/** The most cases of a branch. */
export const MAX_CASES = 20;
/** The most tags a start gives. */
export const MAX_START_TAGS = 10;
/** The most items a for-each step runs at once. */
export const MAX_AT_ONCE = 20;
/** The most rows of an approval's detail, as a set step's values. */
export const MAX_DETAIL_ROWS = 50;
/** What a join with one way in is told. */
export const JOIN_PROBLEM = "A join needs two or more paths. With one, it does nothing.";

const NODE_ID = /^[a-z][a-z0-9_]*$/;

/**
 * A manifest problem as a person reads it. The build and the control plane
 * name where a problem is by its address in the manifest ("/body/nodes/mail/with/to",
 * "/body/edges/2"); a person names a step, or a connection. One piece for the
 * refusal of a deploy, a promotion, and the flow editor's own list.
 */
export function inWords(message: string): string {
  const match = /^\/body\/([^\s]+)\s+(.*)$/s.exec(message);
  if (!match) return message;
  const [, address = "", rest = ""] = match;
  const [kind, id, ...field] = address.split("/");
  const said = rest.charAt(0).toUpperCase() + rest.slice(1);
  if (kind === "nodes" && id)
    return `${id}${field.length > 0 ? `, ${field.join(" ").replace(/_/g, " ")}` : ""}: ${rest}`;
  if (kind === "edges" && id && /^\d+$/.test(id))
    return `Connection ${Number(id) + 1}${field.length > 0 ? ` (${field.join(" ")})` : ""}: ${rest}`;
  return `${[kind, id, ...field].filter(Boolean).join(" ")}: ${said}`;
}

// The engine's own reading of an expression, so `.?` parses as it does at run time.
const cel = new Environment({
  unlistedVariablesAreDyn: true,
  homogeneousAggregateLiterals: false,
  enableOptionalTypes: true,
});

interface CelNode {
  op: string;
  args: unknown;
  range: { start: number; end: number };
}
const isNode = (value: unknown): value is CelNode =>
  typeof value === "object" && value !== null && "op" in value && "range" in value;

/** One field an approver is shown: its label, and the expression that gives its value. */
export interface DetailRow {
  label: string;
  /** A CEL expression; empty while the row is new. */
  value: string;
}

const quote = (label: string) =>
  `'${label.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\r/g, "\\r")}'`;

/**
 * The rows as the map the flow stores, or nothing for no rows. A row with no value yet is written
 * as empty text, so that the map still parses and the row is still there to be filled: it is
 * said to be unfinished, as an empty value of a set step is.
 */
export function writeDetail(rows: readonly DetailRow[]): string | undefined {
  if (rows.length === 0) return undefined;
  return `{${rows.map((row) => `${quote(row.label)}: ${row.value.trim() === "" ? "''" : row.value.trim()}`).join(", ")}}`;
}

/**
 * The rows of a detail that is a map literal with plain string keys, or `null` for anything else
 * (a call, a variable, a key that is computed): that is left to be written as an expression. No
 * detail is no rows.
 */
/** The text without a comma at its end and the white space around it: what `/\s*,\s*$/` took off. */
export function withoutTrailingComma(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.endsWith(",") ? trimmed.slice(0, -1).trimEnd() : text;
}

export function readDetail(expression: string | undefined): DetailRow[] | null {
  const text = (expression ?? "").trim();
  if (text === "") return [];
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  let ast: unknown;
  try {
    ast = cel.parse(text).ast;
  } catch {
    return null;
  }
  if (!isNode(ast) || ast.op !== "map" || !Array.isArray(ast.args)) return null;
  const entries = ast.args as [CelNode, CelNode][];
  if (entries.length > MAX_DETAIL_ROWS) return null;
  const rows: DetailRow[] = [];
  for (let at = 0; at < entries.length; at++) {
    const [key] = entries[at] as [CelNode, CelNode];
    if (!isNode(key) || key.op !== "value" || typeof key.args !== "string") return null;
    // The value is the text between its key's colon and the next key (or the closing brace):
    // a range of the parser's covers a value that ends in a parenthesis short.
    const next = entries[at + 1];
    const end = next ? next[0].range.start : text.length - 1;
    const between = text.slice(key.range.end, end);
    const colon = between.match(/^\s*:/);
    if (!colon) return null;
    const value = withoutTrailingComma(between.slice(colon[0].length)).trim();
    if (value !== "") {
      try {
        cel.parse(value);
      } catch {
        return null;
      }
    }
    rows.push({ label: key.args, value: value === "''" ? "" : value });
  }
  // What was read must write back to the same map, or it is not one this panel may rewrite.
  const again = writeDetail(rows);
  try {
    const parsed = again ? cel.parse(again).ast : undefined;
    if (!isNode(parsed) || !Array.isArray(parsed.args) || parsed.args.length !== rows.length)
      return rows.length === 0 ? rows : null;
  } catch {
    return null;
  }
  return rows;
}

/** What is wrong with an approval's fields, as the words and the field they are about. */
export function detailProblems(id: string, node: Record<string, unknown>): { message: string }[] {
  const rows = readDetail(typeof node.detail === "string" ? node.detail : undefined);
  if (!rows) return [];
  const found: { message: string }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.label.trim() === "") {
      found.push({ message: `${id} shows the approver a field with no label.` });
      continue;
    }
    if (seen.has(row.label)) {
      found.push({
        message: `${id} shows the approver "${row.label}" twice. Each field needs its own label.`,
      });
    }
    seen.add(row.label);
    if (row.value === "") {
      found.push({ message: `${id} shows the approver "${row.label}" with no value yet.` });
    }
  }
  return found;
}

/** What is wrong with the flow a step runs, as the flow's problems list says it. */
export function childFlowProblems(
  id: string,
  node: Record<string, unknown>,
  flows: ReadonlyMap<string, { starts: string[] }> | undefined,
): { message: string; field: string }[] {
  if (!flows || (node.type !== "subflow" && node.type !== "foreach")) return [];
  if (node.flowFrom !== undefined) {
    return ((node.allow as string[] | undefined) ?? [])
      .filter((path) => flows.has(path) && !flows.get(path)?.starts.includes("manual"))
      .map((path) => ({
        message: `${id} may start ${path}, which has no manual start, so it cannot be started from another flow.`,
        field: "allow",
      }));
  }
  const path = typeof node.flow === "string" ? node.flow : "";
  if (!path) return [];
  const child = flows.get(path);
  if (!child)
    return [
      {
        message: `${id} runs ${path}, which is not a flow of this workspace. It may have been removed.`,
        field: "flow",
      },
    ];
  if (!child.starts.includes("manual"))
    return [
      {
        message: `${id} runs ${path}, which has no manual start, so it cannot be started from another flow.`,
        field: "flow",
      },
    ];
  return [];
}

/** The fields of a node's input that must be given and are not. */
export function missingInputs(spec: ProblemSpec, node: Record<string, unknown>): string[] {
  if (node.input !== undefined) return [];
  const inputs = (node.inputs as Record<string, string> | undefined) ?? {};
  return (spec.input.required ?? [])
    .filter((name) => !(inputs[name] ?? "").trim())
    .map((name) => spec.input.properties?.[name]?.title ?? name);
}

/**
 * What the build and a deploy check about a flow's graph that the editor's own list did not
 * name, in words. A step the editor already names is left to it, so one fault is said once.
 */
export function manifestProblems(
  nodes: Record<string, ProblemNode>,
  edges: ProblemEdge[],
  named: FlowProblem[],
): FlowProblem[] {
  let issues: { path: string; message: string }[];
  try {
    issues = checkFlow({ nodes: setStepsAside(nodes), edges } as unknown as FlowBody);
  } catch {
    return [];
  }
  const seen = new Set(named.map((one) => one.node).filter(Boolean));
  const out: FlowProblem[] = [];
  for (const issue of issues) {
    const node = /^\/body\/nodes\/([^/]+)/.exec(issue.path)?.[1];
    if (node && seen.has(node)) continue;
    // A fault of the flow as a whole is said once, and only when nothing else is.
    if (!node && named.length > 0) continue;
    out.push({ message: inWords(`${issue.path} ${issue.message}`), ...(node ? { node } : {}) });
  }
  return out;
}

/** The expressions a step holds, to measure against the longest the kind takes. */
function expressionsOf(node: ProblemNode): string[] {
  const out: string[] = [];
  for (const key of ["items", "input", "flowFrom", "message", "detail", "with"]) {
    const value = (node as Record<string, unknown>)[key];
    if (typeof value === "string") out.push(value);
  }
  for (const key of ["values", "inputs", "headers"]) {
    const map = (node as Record<string, unknown>)[key];
    if (map && typeof map === "object")
      for (const value of Object.values(map)) if (typeof value === "string") out.push(value);
  }
  for (const one of (node as { cases?: { when?: unknown }[] }).cases ?? [])
    if (typeof one.when === "string") out.push(one.when);
  return out;
}

/** What is wrong with a flow that can be seen without asking the server, as words. */
export const problemsOf = (...args: Parameters<typeof problemsAt>): string[] =>
  problemsAt(...args).map((one) => one.message);

/**
 * Everything the editor says is wrong with a flow: its own list, then what the manifest's check
 * finds that the list did not name. The editor draws this; `draft_flow` reports it (#266).
 */
export function flowProblems(...args: Parameters<typeof problemsAt>): {
  own: FlowProblem[];
  manifest: FlowProblem[];
} {
  const own = problemsAt(...args);
  return { own, manifest: manifestProblems(args[0], args[1], own) };
}

/** What is wrong with a flow that can be seen without asking the server, each with its place. */
export function problemsAt(
  steps: Record<string, ProblemNode>,
  edges: ProblemEdge[],
  /** The scripts that are nodes with a form of their own, by path. */
  specs: ReadonlyMap<string, ProblemSpec> = new Map(),
  /** The keys of the tenant's groups of members, once read: an approval's group is checked against them. */
  groups?: ReadonlySet<string>,
  /** The workspace's flows by path, once read: a step's flow is checked to be one that can be started. */
  flows?: ReadonlyMap<string, { starts: string[] }>,
): FlowProblem[] {
  const nodes = setStepsAside(steps);
  const ids = Object.keys(nodes);
  const problems: FlowProblem[] = ids.flatMap((id) => oddProblems(id, nodes[id]));
  const answers = ids.some((id) => nodes[id]?.type === "respond");
  if (!ids.some((id) => nodes[id]?.type === "trigger"))
    problems.push({ message: "Add a way for the flow to start." });
  const reached = new Set(edges.map((edge) => edge.to));
  for (const edge of edges) {
    const from = nodes[edge.from];
    if (!from) continue;
    if (from.type === "fail") {
      problems.push({
        message: `${edge.from} ends the flow, so nothing can follow it.`,
        node: edge.from,
      });
    } else if (from.type === "branch") {
      const cases = ((from.cases as { name: string }[] | undefined) ?? []).map((one) => one.name);
      if (edge.output === undefined && !edge.error) {
        problems.push({
          message: `A connection leaves ${edge.from} to ${edge.to} without saying which case it follows.`,
          node: edge.from,
        });
      } else if (
        edge.output !== undefined &&
        edge.output !== OTHERWISE &&
        !cases.includes(edge.output)
      ) {
        problems.push({
          message: `${edge.from} has no case "${edge.output}", and a connection leaves by it to ${edge.to}.`,
          node: edge.from,
        });
      }
    }
  }
  for (const id of ids) {
    const node = nodes[id] as ProblemNode;
    if (node.type === "branch") {
      const names = ((node.cases as { name: string }[] | undefined) ?? []).map((one) => one.name);
      if (new Set(names).size !== names.length || names.includes(OTHERWISE)) {
        problems.push({
          message: `${id} needs a different name for each case, and "${OTHERWISE}" is taken.`,
          node: id,
          field: "cases",
        });
      }
    }
    if (node.type !== "trigger" && !reached.has(id))
      problems.push({ message: `Nothing leads to ${id}.`, node: id });
    // With none, "Nothing leads to" says it; with one, the join waits for nothing.
    if (node.type === "join" && edges.filter((edge) => edge.to === id).length === 1)
      problems.push({ message: JOIN_PROBLEM, node: id });
    if (node.type === "script" && !node.script)
      problems.push({ message: `${id} has no script chosen.`, node: id, field: "script" });
    const spec = node.type === "script" ? specs.get(String(node.script)) : undefined;
    for (const missing of spec ? missingInputs(spec, node) : []) {
      problems.push({ message: `${id} needs: ${missing}.`, node: id, field: "inputs" });
    }
    if (node.type === "trigger") {
      const trigger = node.trigger as {
        type: string;
        respond?: string;
        title?: string;
        verify?: { header?: string; secret?: string; signed?: string; timestampHeader?: string };
        tags?: string[];
        fields?: { name: string; label: string; type: string; options?: string[] }[];
      };
      if (trigger.type === "webhook" && trigger.respond === "flow" && !answers) {
        problems.push({
          message: `${id} waits for the flow to answer. Add an Answer step.`,
          node: id,
        });
      }
      if (trigger.type === "webhook" && trigger.verify && !trigger.verify.secret) {
        problems.push({
          message: `${id} checks a signature and has no secret chosen.`,
          node: id,
          field: "secret",
        });
      }
      if (
        trigger.type === "webhook" &&
        trigger.verify?.signed?.includes("{timestamp}") &&
        !trigger.verify.timestampHeader
      ) {
        problems.push({
          message: `${id} signs the timestamp and names no header it is sent in.`,
          node: id,
          field: "verify-timestamp-header",
        });
      }
      if ((trigger.tags ?? []).length > MAX_START_TAGS) {
        problems.push({
          message: `${id} gives more than ${MAX_START_TAGS} tags.`,
          node: id,
          field: "tags",
        });
      }
      if (trigger.type === "form") {
        if (!trigger.title)
          problems.push({ message: `${id} needs a title for its form.`, node: id, field: "title" });
        const names = (trigger.fields ?? []).map((field) => field.name);
        if (new Set(names).size !== names.length || names.some((name) => !NODE_ID.test(name))) {
          problems.push({
            message: `${id} needs a different name for each question, in lowercase letters.`,
            node: id,
            field: "fields",
          });
        }
        for (const field of trigger.fields ?? []) {
          if (FORM_RESERVED_NAMES.includes(field.name))
            problems.push({
              message: `${id} has a question called "${field.name}", which is kept for the form itself. Choose another name.`,
              node: id,
              field: "fields",
            });
          if (!field.label)
            problems.push({
              message: `${id} has a question with no text.`,
              node: id,
              field: "fields",
            });
          if (field.type === "select" && (field.options ?? []).length === 0) {
            problems.push({
              message: `${id} has a list with nothing in it: ${field.label}.`,
              node: id,
              field: "fields",
            });
          }
        }
      }
    }
    if (
      node.type === "foreach" &&
      typeof node.concurrency === "number" &&
      (node.concurrency < 1 || node.concurrency > MAX_AT_ONCE)
    ) {
      problems.push({
        message: `${id} runs ${node.concurrency} at once: choose from 1 to ${MAX_AT_ONCE}.`,
        node: id,
        field: "concurrency",
      });
    }
    for (const [field, seconds] of [
      ["seconds", node.type === "delay" ? node.seconds : undefined],
      ["timeout", node.type === "approval" ? node.timeoutSeconds : undefined],
    ] as const) {
      if (typeof seconds === "number" && seconds > 2592000) {
        problems.push({
          message: `${id} waits longer than the most allowed, 30 days.`,
          node: id,
          field,
        });
      }
    }
    if (node.type === "subflow" && node.flowFrom === undefined && !node.flow) {
      problems.push({ message: `${id} has no flow chosen.`, node: id, field: "flow" });
    }
    for (const found of childFlowProblems(id, node, flows)) problems.push({ ...found, node: id });
    if (node.type === "delay" && typeof node.until === "string" && node.until.trim() === "")
      problems.push({
        message: `${id} needs a date and time to wait until.`,
        node: id,
        field: "until",
      });
    if ((node.type === "subflow" || node.type === "foreach") && node.flowFrom !== undefined) {
      if (!node.flowFrom)
        problems.push({
          message: `${id} needs an expression that gives the flow to start.`,
          node: id,
          field: "flowFrom",
        });
      if (((node.allow as string[] | undefined) ?? []).length === 0) {
        problems.push({
          message: `${id} needs at least one flow it may start.`,
          node: id,
          field: "allow",
        });
      }
    }
    // A field a step needs, left empty: the draft keeps it, and it is said here, and at deploy.
    const empty = (value: unknown) => typeof value !== "string" || value.trim() === "";
    if (node.type === "approval" && groups) {
      for (const group of (node.approvers as { groups?: string[] } | undefined)?.groups ?? []) {
        if (!groups.has(group)) {
          problems.push({
            message: `${id} asks the group ${group}, which this tenant does not have. Choose another group, or ask a tenant admin to make it.`,
            node: id,
            field: "approvers",
          });
        }
      }
    }
    if (node.type === "approval") {
      for (const found of detailProblems(id, node))
        problems.push({ ...found, node: id, field: "detail" });
    }
    if (node.type === "approval" && empty(node.title))
      problems.push({ message: `${id} needs a title for the approval.`, node: id, field: "title" });
    if (
      node.type === "approval" &&
      typeof node.title === "string" &&
      node.title.length > MAX_APPROVAL_TITLE
    )
      problems.push({
        message: `${id} has a title of more than ${MAX_APPROVAL_TITLE} letters. Make it shorter.`,
        node: id,
        field: "title",
      });
    if (node.type === "branch" && ((node.cases as unknown[] | undefined) ?? []).length > MAX_CASES)
      problems.push({
        message: `${id} has more than ${MAX_CASES} cases. Join some, or split it in two.`,
        node: id,
        field: "cases",
      });
    const tooLong = expressionsOf(node).some((text) => text.length > MAX_EXPRESSION);
    if (tooLong)
      problems.push({
        message: `${id} has an expression longer than 2,000 letters. Move part of it to a Set step.`,
        node: id,
      });
    if (node.type === "fail" && empty(node.message))
      problems.push({ message: `${id} needs a message to fail with.`, node: id, field: "message" });
    if (
      node.type === "branch" &&
      ((node.cases as { when?: unknown }[] | undefined) ?? []).some((one) => empty(one.when))
    )
      problems.push({
        message: `${id} has a case with no condition.`,
        node: id,
        field: `when-${((node.cases as { when?: unknown }[]) ?? []).findIndex((one) => empty(one.when))}`,
      });
    if (
      node.type === "set" &&
      Object.values((node.values as Record<string, unknown> | undefined) ?? {}).some(empty)
    )
      problems.push({
        message: `${id} has a value with no expression.`,
        node: id,
        field: "values",
      });
    if (node.type === "foreach" && empty(node.items))
      problems.push({
        message: `${id} needs an expression that gives the items to go through.`,
        node: id,
        field: "items",
      });
    if (node.type === "foreach" && !node.script && !node.flow && node.flowFrom === undefined)
      problems.push({
        message: `${id} needs a script or a flow to run for each item.`,
        node: id,
        field: "script",
      });
    if (
      node.type === "trigger" &&
      (node.trigger as { type: string; event?: string }).type === "event" &&
      !(node.trigger as { event?: string }).event
    ) {
      problems.push({ message: `${id} has no event chosen.`, node: id, field: "event" });
    }
    const eventFilter =
      node.type === "trigger" && (node.trigger as { type: string }).type === "event"
        ? (node.trigger as { filter?: string }).filter
        : undefined;
    // An event start has no `trigger` to read: its filter is over `event`.
    if (eventFilter && /(^|[^\w.])trigger\s*[.[]/.test(eventFilter)) {
      problems.push({
        message: `${id}'s filter reads trigger, which an event start does not have. Read the event instead: event.payload or event.name.`,
        node: id,
        field: "filter",
      });
    }
  }
  return problems;
}
