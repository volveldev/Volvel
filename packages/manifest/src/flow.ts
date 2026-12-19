import { EXPRESSION_NAMES, ROW_OF, reservedStepNameReason, rowTableOf } from "./flow-words.js";
import { checkForm, type FormTrigger } from "./form.js";
import { hasOwn, own } from "./own.js";
import { jsonSchemaProblem, type ManifestIssue } from "./registry.js";
import { type StepRetries, stepOptionsIssues } from "./step-options.js";

/** The ways a flow can be drawn. */
export const FLOW_DIRECTIONS = ["vertical", "horizontal"] as const;
export type FlowDirection = (typeof FLOW_DIRECTIONS)[number];

/** The longest a Wait may last, in seconds: 30 days. One limit for `seconds` and for `until`. */
export const DELAY_MAX_SECONDS = 2592000;

/** The body of a `flow` manifest, version 1. */
export interface FlowBody {
  description?: string;
  /**
   * Which way the flow is drawn: top to bottom or left to right. It changes nothing about how the
   * flow runs. A flow without it reads as horizontal.
   */
  direction?: FlowDirection;
  nodes: Record<string, FlowNode>;
  edges: FlowEdge[];
  /**
   * A JSON Schema for what a run ends with: an object keyed by the names of the
   * flow's last steps, which is what a `subflow` step that runs this flow gives.
   * Without one, it is worked out from the last steps.
   */
  output?: Record<string, unknown>;
  /** Where each node sits in the editor. Nothing about how the flow runs. */
  layout?: Record<string, { x: number; y: number }>;
}

export interface FlowEdge {
  from: string;
  to: string;
  /**
   * Leaves a branch by this case, or by "otherwise". Leaves an approval by `approved`, `refused`
   * or `timed_out`.
   */
  output?: string;
  /** The error path of `from`: taken when that step fails for real, and only then. */
  error?: boolean;
}

/** How a webhook checks that a request was signed with a shared secret. */
export interface WebhookVerify {
  scheme: "hmac-sha256" | "hmac-sha1";
  header: string;
  /** The name of the workspace secret that holds the shared secret. */
  secret: string;
  encoding?: "hex" | "base64";
  prefix?: string;
  /** What was signed: `{body}` and `{timestamp}` stand for the raw body and the timestamp header. */
  signed?: string;
  timestampHeader?: string;
  toleranceSeconds?: number;
}

export type FlowTrigger =
  | {
      type: "manual";
      /**
       * A JSON Schema the input must match when the flow is started this way: by
       * hand, from the API, by an agent or as a sub-flow. Without one, any object.
       */
      input?: Record<string, unknown>;
    }
  | {
      type: "schedule";
      cron: string;
      timezone?: string;
      source?: string;
      tags?: string[];
      /** `skip` passes over a time while the flow's last run from it is still going. Default `skip`. */
      overlap?: "allow" | "skip";
    }
  | {
      type: "webhook";
      /** CEL expressions over `trigger` that tag each run it starts. */
      tags?: string[];
      input?: "body" | "request";
      /**
       * A JSON Schema for the body of a request. It says what `trigger` holds (or
       * `trigger.body`, with `input: request`), for completion and checks. It does
       * not refuse a request.
       */
      body?: Record<string, unknown>;
      verify?: WebhookVerify;
      source?: string;
      /** `flow` holds the request open for a respond step to answer. Default `now`. */
      respond?: "now" | "flow";
    }
  | { type: "event"; event: string; filter?: string; tags?: string[] }
  | ({ type: "form" } & FormTrigger);

/**
 * What a step hands the script it runs, beyond what the script declares for
 * itself. A generic step such as "send email" declares nothing: the flow says
 * which connection it sends through, and the run may reach that one.
 */
export interface FlowGrants {
  connections?: string[];
  tables?: string[];
  events?: string[];
}

/** The kinds of thing a step can hand a script, as a script's `node.takes` names them. */
export const GRANT_KINDS = { connections: "connection", tables: "table", events: "event" } as const;

export type FlowNode =
  | {
      type: "trigger";
      /**
       * What names this start for as long as the flow lives: its address, its pause
       * and when it last fired follow the key through a rename of the step. Left out,
       * the step's own name is the key.
       */
      key?: string;
      trigger: FlowTrigger;
    }
  | {
      type: "script";
      script: string;
      /** One expression for the whole input. */
      input?: string;
      /** An expression per field of the input. Use this or `input`. */
      inputs?: Record<string, string>;
      with?: FlowGrants;
      /** How often a failed run is tried again, for this step. Left out, the script's own. */
      retries?: StepRetries;
      /** How long a run may take, in seconds, for this step. Left out, the script's own. */
      timeoutSeconds?: number;
    }
  | { type: "set"; values: Record<string, string> }
  | { type: "branch"; cases: { name: string; when: string }[] }
  | {
      type: "foreach";
      items: string;
      script?: string;
      flow?: string;
      flowFrom?: string;
      allow?: string[];
      input?: string;
      concurrency?: number;
      /**
       * Whether a failed item lets the others carry on. Each failed item is then
       * `{ error: { message } }` in the step's output, and the step succeeds.
       */
      continueOnError?: boolean;
      /** For a foreach that runs a script. */
      with?: FlowGrants;
      /** For a foreach that runs a script: how often a failed item's run is tried again. */
      retries?: StepRetries;
      /** For a foreach that runs a script: how long each item's run may take, in seconds. */
      timeoutSeconds?: number;
    }
  | { type: "join" }
  | {
      type: "delay";
      /** Wait for this many seconds. Give this or `until`. */
      seconds?: number;
      /** An expression that gives the moment to wake at, a timestamp. Give this or `seconds`. */
      until?: string;
    }
  | {
      type: "approval";
      title: string;
      detail?: string;
      timeoutSeconds?: number;
      /**
       * Who may decide, beyond holding `approval:write`: a member of one of these
       * groups, or one bound to one of these roles. Nobody named means anyone
       * who holds the permission.
       */
      approvers?: { groups?: string[]; roles?: string[] };
      /**
       * Where the approval is listed while it waits. It is always listed in its
       * workspace. `tenant` lists it on the tenant's page as well, for a
       * decision that matters beyond the workspace. Left out, `workspace`.
       */
      surface?: "workspace" | "tenant";
    }
  | { type: "subflow"; flow?: string; flowFrom?: string; allow?: string[]; input?: string }
  | {
      type: "respond";
      status?: number;
      /** An expression for each header. Each must give text. */
      headers?: Record<string, string>;
      /** An expression. An object or a list is sent as JSON, and text as it is. */
      body?: string;
    }
  | { type: "fail"; message: string };

/**
 * Headers a respond step may set, besides `x-` headers of its own and `location` on a redirect:
 * what the answer is, how long it may be kept, and a file's name for a download. Not a cookie or a
 * rule for the browser: the answer is sent from the instance's own address.
 */
export const RESPONSE_HEADERS_ALLOWED: readonly string[] = [
  "content-type",
  "content-language",
  "content-disposition",
  "cache-control",
  "etag",
  "last-modified",
  "expires",
  "vary",
  "retry-after",
];

/** A header a respond step may set only when its status is a redirect (3xx). */
export const RESPONSE_HEADER_REDIRECT = "location";

/**
 * `x-` headers a respond step may not set: the server's own, and those a browser or a proxy reads
 * as a rule for the answer.
 */
export const RESPONSE_HEADERS_REFUSED: readonly string[] = [
  "x-content-type-options",
  "x-frame-options",
  "x-xss-protection",
  "x-dns-prefetch-control",
  "x-download-options",
  "x-permitted-cross-domain-policies",
  "x-robots-tag",
  "x-powered-by",
  "x-flow-run",
  "x-request-id",
  "x-trace-id",
  "x-real-ip",
];

/**
 * Prefixes of `x-` headers a respond step may not set: the server's own, and those a proxy in
 * front of it reads from the answer as an instruction (nginx `X-Accel-*`, Apache and lighttpd
 * `X-Sendfile`, lighttpd `X-Lighttpd-*`, Envoy `x-envoy-*`, LiteSpeed `x-litespeed-*`), which
 * it would then act on in place of sending the header on.
 */
const RESPONSE_HEADER_PREFIXES_REFUSED: readonly string[] = [
  "x-forwarded-",
  "x-volvel",
  "x-ratelimit-",
  "x-accel-",
  "x-sendfile",
  "x-lighttpd-",
  "x-envoy-",
  "x-litespeed-",
];

/**
 * Whether a respond step with this status may set a header: one of `RESPONSE_HEADERS_ALLOWED`,
 * `location` when the status is a redirect (3xx), or an `x-` header that is not the server's, a
 * browser's, or one a proxy in front acts on. Checked when the flow is deployed and again when the step runs.
 */
export function responseHeaderAllowed(name: string, status = 200): boolean {
  const lower = name.toLowerCase();
  if (RESPONSE_HEADERS_ALLOWED.includes(lower)) return true;
  if (lower === RESPONSE_HEADER_REDIRECT) return status >= 300 && status <= 399;
  if (!/^x-[a-z0-9-]+$/.test(lower)) return false;
  if (RESPONSE_HEADERS_REFUSED.includes(lower)) return false;
  return !RESPONSE_HEADER_PREFIXES_REFUSED.some((prefix) => lower.startsWith(prefix));
}

/** Why a respond step may not set a header, for the build and the run to say alike. */
export function responseHeaderRefusal(name: string): string {
  return name.toLowerCase() === RESPONSE_HEADER_REDIRECT
    ? `a flow can set the header "${name}" only on a redirect, with a status from 300 to 399`
    : `a flow cannot set the header "${name}": it can set ${RESPONSE_HEADERS_ALLOWED.join(", ")}, location on a redirect, and x- headers of its own. It cannot set the server's headers, or headers that a proxy in front of the instance acts on`;
}

export const OTHERWISE = "otherwise";

/** The ways an approval ends, each an edge out of it as a branch's case is. Decision 0009, 5. */
export const APPROVAL_OUTCOMES = ["approved", "refused", "timed_out"] as const;
/** What each outcome is called to a person. The stored edge `output` stays the key. */
export const APPROVAL_OUTCOME_WORDS: Record<(typeof APPROVAL_OUTCOMES)[number], string> = {
  approved: "approved",
  refused: "refused",
  timed_out: "gave up",
};
export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number];

/**
 * Brings a flow written before 0.8 to the shape it has now: an edge out of an approval that says
 * nothing is the `approved` path, and an `error` edge out of one stood for a refusal and for a
 * timeout, so it becomes a `refused` edge and a `timed_out` edge to the same step. An approval
 * with no error edge gets none. Pure and idempotent: a flow already upgraded comes back the same,
 * and the argument is never changed. The one definition every place that reads an older flow uses.
 *
 * An approval is taken to be written the old way when none of its edges names an outcome. One
 * that has any is already written the new way, and its `error` edge, if it has one, is for a real
 * failure and stays. That is how a flow is told from an old one without a version to read: an
 * approval of the new shape that has only an error edge is the one case it cannot tell apart.
 */
export function upgradeFlowBody<T extends { nodes?: unknown; edges?: unknown }>(body: T): T {
  const nodes = body.nodes as Record<string, { type?: string } | null> | undefined;
  const edges = body.edges;
  if (!nodes || typeof nodes !== "object" || !Array.isArray(edges)) return body;
  const named = new Set(
    (edges as (FlowEdge | null)[]).filter((edge) => edge?.output !== undefined).map((e) => e?.from),
  );
  const approvals = new Set(
    Object.entries(nodes)
      .filter(([id, node]) => node?.type === "approval" && !named.has(id))
      .map(([id]) => id),
  );
  if (approvals.size === 0) return body;
  let changed = false;
  const upgraded: FlowEdge[] = [];
  for (const edge of edges as FlowEdge[]) {
    if (!edge || !approvals.has(edge.from)) {
      upgraded.push(edge);
    } else if (edge.error) {
      changed = true;
      const { error: _error, ...rest } = edge;
      upgraded.push({ ...rest, output: "refused" }, { ...rest, output: "timed_out" });
    } else if (edge.output === undefined) {
      changed = true;
      upgraded.push({ ...edge, output: "approved" });
    } else {
      upgraded.push(edge);
    }
  }
  return changed ? { ...body, edges: upgraded } : body;
}

/**
 * The starts of a flow that have an address of their own, a webhook or a form,
 * by what names them: their `key`, or their step's name without one.
 */
export function addressedStarts(body: {
  nodes: Record<string, FlowNode>;
}): Map<string, { node: string; type: "webhook" | "form" }> {
  const found = new Map<string, { node: string; type: "webhook" | "form" }>();
  for (const [node, definition] of Object.entries(body.nodes)) {
    if (definition.type !== "trigger") continue;
    const type = definition.trigger.type;
    if (type === "webhook" || type === "form") found.set(definition.key ?? node, { node, type });
  }
  return found;
}

/**
 * The names an expression in a flow may read: what started it, what the steps gave, the
 * time, the item and its place in a For each, and the event an event start was given.
 * Each has its words in `EXPRESSION_NAMES`.
 */
export const EXPRESSION_ROOTS: readonly string[] = EXPRESSION_NAMES.filter(
  (one) => !one.family,
).map((one) => one.name);

/** Every expression in a flow, with the place it was written. */
export function flowExpressions(body: FlowBody): { path: string; expression: string }[] {
  const found: { path: string; expression: string }[] = [];
  for (const [id, node] of Object.entries(body.nodes)) {
    const at = (field: string, expression: string | undefined) => {
      if (expression !== undefined) found.push({ path: `/body/nodes/${id}/${field}`, expression });
    };
    switch (node.type) {
      case "trigger":
        if (node.trigger.type === "event") at("trigger/filter", node.trigger.filter);
        if ("tags" in node.trigger)
          for (const [index, tag] of (node.trigger.tags ?? []).entries())
            at(`trigger/tags/${index}`, tag);
        break;
      case "script":
        at("input", node.input);
        for (const [name, expression] of Object.entries(node.inputs ?? {}))
          at(`inputs/${name}`, expression);
        break;
      case "subflow":
        at("flowFrom", node.flowFrom);
        at("input", node.input);
        break;
      case "set":
        for (const [name, expression] of Object.entries(node.values))
          at(`values/${name}`, expression);
        break;
      case "branch":
        for (const [index, item] of node.cases.entries()) at(`cases/${index}/when`, item.when);
        break;
      case "foreach":
        at("items", node.items);
        at("flowFrom", node.flowFrom);
        at("input", node.input);
        break;
      case "delay":
        at("until", node.until);
        break;
      case "approval":
        at("detail", node.detail);
        break;
      case "respond":
        at("body", node.body);
        for (const [name, expression] of Object.entries(node.headers ?? {}))
          at(`headers/${name}`, expression);
        break;
      case "fail":
        at("message", node.message);
        break;
    }
  }
  return found;
}

/** The scripts, flows and events a flow refers to, with the place each is named. */
export function flowReferences(
  body: FlowBody,
): { path: string; kind: "script" | "flow" | "event" | "table"; target: string }[] {
  const found: { path: string; kind: "script" | "flow" | "event" | "table"; target: string }[] = [];
  for (const [id, node] of Object.entries(body.nodes)) {
    const at = (
      field: string,
      kind: "script" | "flow" | "event" | "table",
      target: string | undefined,
    ) => {
      if (target !== undefined) found.push({ path: `/body/nodes/${id}/${field}`, kind, target });
    };
    if (node.type === "script") at("script", "script", node.script);
    if (node.type === "subflow") at("flow", "flow", node.flow);
    if (node.type === "foreach") {
      at("script", "script", node.script);
      at("flow", "flow", node.flow);
    }
    // A flow chosen when the step runs can be any of these, so each is a reference like one named outright.
    if (node.type === "subflow" || node.type === "foreach") {
      for (const [index, allowed] of (node.allow ?? []).entries()) {
        at(`allow/${index}`, "flow", allowed);
      }
    }
    if (node.type === "trigger" && node.trigger.type === "event")
      at("trigger/event", "event", node.trigger.event);
    // A field of a by-hand start that is a row of a table (`x-row-of`), alone or in a list.
    if (node.type === "trigger" && node.trigger.type === "manual") {
      const properties = node.trigger.input?.properties;
      if (typeof properties === "object" && properties !== null) {
        for (const [name, property] of Object.entries(properties as Record<string, unknown>)) {
          const field = `trigger/input/properties/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`;
          at(`${field}/${ROW_OF}`, "table", rowTableOf(property));
          const items = (property as { items?: unknown } | null)?.items;
          at(`${field}/items/${ROW_OF}`, "table", rowTableOf(items));
        }
      }
    }
  }
  return found;
}

/** What the steps of a flow hand their scripts, with the place each is written and the script it goes to. */
export function flowGrants(
  body: FlowBody,
): { path: string; kind: "connection" | "table" | "event"; target: string; script: string }[] {
  const found: ReturnType<typeof flowGrants> = [];
  for (const [id, node] of Object.entries(body.nodes)) {
    if ((node.type !== "script" && node.type !== "foreach") || !node.with || !node.script) continue;
    for (const [field, kind] of Object.entries(GRANT_KINDS)) {
      for (const [index, target] of (node.with[field as keyof FlowGrants] ?? []).entries()) {
        found.push({
          path: `/body/nodes/${id}/with/${field}/${index}`,
          kind,
          target,
          script: node.script,
        });
      }
    }
  }
  return found;
}

/** The nodes that can be reached from one node by following edges. Includes the node itself. */
export function reachableFrom(body: FlowBody, start: string): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    for (const edge of body.edges) {
      if (edge.from === node && !seen.has(edge.to)) {
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return seen;
}

/**
 * Checks the shape of a flow's graph, beyond what its JSON Schema can say.
 * The build and the control plane both run this.
 */
export function checkFlow(body: FlowBody): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const ids = Object.keys(body.nodes);
  const schemaAt = (path: string, schema: unknown) => {
    if (schema === undefined) return;
    const problem = jsonSchemaProblem(schema);
    if (problem !== undefined) issues.push({ path, message: `is not a JSON Schema: ${problem}` });
  };
  schemaAt("/body/output", body.output);
  const triggers = ids.filter((id) => own(body.nodes, id)?.type === "trigger");
  if (triggers.length === 0) {
    issues.push({ path: "/body/nodes", message: "a flow needs at least one trigger node" });
  }

  body.edges.forEach((edge, index) => {
    const at = `/body/edges/${index}`;
    const from = own(body.nodes, edge.from);
    const to = own(body.nodes, edge.to);
    if (!from) issues.push({ path: `${at}/from`, message: `there is no node "${edge.from}"` });
    if (!to) issues.push({ path: `${at}/to`, message: `there is no node "${edge.to}"` });
    if (to?.type === "trigger") {
      issues.push({
        path: `${at}/to`,
        message: `"${edge.to}" is a trigger, so nothing can lead into it`,
      });
    }
    if (edge.output !== undefined) {
      if (from?.type === "approval") {
        if (!(APPROVAL_OUTCOMES as readonly string[]).includes(edge.output)) {
          issues.push({
            path: `${at}/output`,
            message: `the approval "${edge.from}" has no outcome "${edge.output}": it is ${APPROVAL_OUTCOMES.join(", ")}`,
          });
        }
      } else if (from && from.type !== "branch") {
        issues.push({
          path: `${at}/output`,
          message: `only a branch or an approval has named outputs, and "${edge.from}" is a ${from.type}`,
        });
      } else if (
        from?.type === "branch" &&
        edge.output !== OTHERWISE &&
        !from.cases.some((item) => item.name === edge.output)
      ) {
        issues.push({
          path: `${at}/output`,
          message: `the branch "${edge.from}" has no case "${edge.output}"`,
        });
      }
    }
    if (from?.type === "branch" && edge.output === undefined && !edge.error) {
      issues.push({
        path: `${at}/output`,
        message: `an edge leaving the branch "${edge.from}" must say which case it follows`,
      });
    }
    if (from?.type === "approval" && edge.output === undefined && !edge.error) {
      issues.push({
        path: `${at}/output`,
        message: `an edge leaving the approval "${edge.from}" must say which outcome: ${APPROVAL_OUTCOMES.join(", ")}`,
      });
    }
    if (from?.type === "approval" && edge.error && edge.output !== undefined) {
      issues.push({
        path: `${at}/error`,
        message: `an edge leaving the approval "${edge.from}" is an outcome (${edge.output}) or the error path for a real failure, not both`,
      });
    }
    if (edge.error && from?.type === "trigger") {
      issues.push({
        path: `${at}/error`,
        message: "a trigger cannot fail, so it has no error path",
      });
    }
  });

  for (const [id, node] of Object.entries(body.nodes)) {
    const at = `/body/nodes/${id}`;
    const incoming = body.edges.filter((edge) => edge.to === id);
    // A step's name is a root of every expression after it, so it cannot be one that exists.
    const reserved = reservedStepNameReason(id);
    if (reserved) issues.push({ path: at, message: reserved });
    if (node.type === "join" && incoming.length < 2) {
      issues.push({
        path: at,
        message: "a join waits for several paths, so it needs at least two incoming edges",
      });
    }
    if (node.type === "subflow" || node.type === "foreach") {
      if (node.flow !== undefined && node.flowFrom !== undefined) {
        issues.push({
          path: `${at}/flowFrom`,
          message: "name the flow with `flow`, or choose it with `flowFrom`: not both",
        });
      }
      if ((node.flowFrom === undefined) !== (node.allow === undefined)) {
        issues.push({
          path: `${at}/allow`,
          message:
            "`flowFrom` and `allow` go together: the expression chooses, and the list says what it may choose",
        });
      }
    }
    if (node.type === "subflow" && node.flow === undefined && node.flowFrom === undefined) {
      issues.push({
        path: `${at}/flow`,
        message: "a subflow names a flow, or chooses one with `flowFrom`",
      });
    }
    if (
      node.type === "foreach" &&
      (node.script === undefined) === (node.flow === undefined && node.flowFrom === undefined)
    ) {
      issues.push({
        path: at,
        message: "a foreach runs either a script or a flow: give exactly one",
      });
    }
    // A field is a key of the object the step gives on. `__proto__` names what every object
    // inherits, so a reader of the step's output could take it for that.
    const fieldNames =
      node.type === "script"
        ? { field: "inputs", names: Object.keys(node.inputs ?? {}) }
        : node.type === "set"
          ? { field: "values", names: Object.keys(node.values) }
          : undefined;
    if (fieldNames?.names.includes("__proto__")) {
      issues.push({
        path: `${at}/${fieldNames.field}/__proto__`,
        message: "`__proto__` is not a name for a field: give it another name",
      });
    }
    if (node.type === "script" && node.input !== undefined && node.inputs !== undefined) {
      issues.push({
        path: `${at}/inputs`,
        message:
          "give the input as one expression with `input`, or field by field with `inputs`: not both",
      });
    }
    if (node.type === "delay" && (node.seconds === undefined) === (node.until === undefined)) {
      issues.push({
        path: node.seconds === undefined ? at : `${at}/until`,
        message:
          node.seconds === undefined
            ? "a wait needs `seconds` or `until`: wait for a number of seconds with `seconds`, or until a moment with `until`"
            : "wait for a number of seconds with `seconds`, or until a moment with `until`: not both",
      });
    }
    if (node.type === "foreach" && node.with !== undefined && node.script === undefined) {
      issues.push({
        path: `${at}/with`,
        message: "`with` hands something to a script, and this foreach runs a flow",
      });
    }
    issues.push(...stepOptionsIssues(node, at));
    if (node.type === "trigger" && node.trigger.type === "form") {
      issues.push(...checkForm(node.trigger, `${at}/trigger`));
    }
    if (node.type === "trigger" && node.trigger.type === "webhook") {
      schemaAt(`${at}/trigger/body`, node.trigger.body);
    }
    if (node.type === "respond") {
      for (const name of Object.keys(node.headers ?? {})) {
        if (!responseHeaderAllowed(name, node.status ?? 200)) {
          issues.push({
            path: `${at}/headers/${name}`,
            message: responseHeaderRefusal(name),
          });
        }
      }
    }
    if (
      node.type === "trigger" &&
      node.trigger.type === "webhook" &&
      node.trigger.respond === "flow"
    ) {
      if (node.trigger.source !== undefined) {
        issues.push({
          path: `${at}/trigger/respond`,
          message:
            "a webhook that goes through a trigger source is answered at once: the flow starts later, when the source has run",
        });
      }
      const reached = reachableFrom(body, id);
      if (![...reached].some((other) => own(body.nodes, other)?.type === "respond")) {
        issues.push({
          path: `${at}/trigger/respond`,
          message: "the webhook waits for the flow to answer, and no respond step follows it",
        });
      }
    }
    if (node.type === "trigger") {
      const named = Object.entries(body.nodes).filter(
        ([other, one]) => one.type === "trigger" && (one.key ?? other) === (node.key ?? id),
      );
      if (named.length > 1 && named[0]?.[0] === id) {
        issues.push({
          path: `${at}/key`,
          message: `two starts are named "${node.key ?? id}": give each its own key`,
        });
      }
    }
    if (node.type === "branch") {
      const names = node.cases.map((item) => item.name);
      if (new Set(names).size !== names.length || names.includes(OTHERWISE)) {
        issues.push({
          path: `${at}/cases`,
          message: `case names must be unique, and "${OTHERWISE}" is reserved`,
        });
      }
    }
  }

  const reachable = new Set(triggers.flatMap((trigger) => [...reachableFrom(body, trigger)]));
  for (const id of ids) {
    if (!reachable.has(id)) {
      issues.push({ path: `/body/nodes/${id}`, message: "no trigger leads to this node" });
    }
  }

  // Repetition is a foreach. A cycle in the graph would never settle.
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "visiting") {
      const loop = [...trail.slice(trail.indexOf(id)), id].join(" -> ");
      issues.push({
        path: `/body/nodes/${id}`,
        message: `the flow loops back on itself: ${loop}. Use a foreach to repeat`,
      });
      return;
    }
    state.set(id, "visiting");
    for (const edge of body.edges) {
      if (edge.from === id && hasOwn(body.nodes, edge.to)) visit(edge.to, [...trail, id]);
    }
    state.set(id, "done");
  };
  for (const id of ids) visit(id, []);

  return issues;
}
