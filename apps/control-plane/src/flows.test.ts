import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { newId } from "@volvel/db";
import {
  type Bundle,
  type BundleManifest,
  bundleDigest,
  type FlowBody,
  formatFor,
  type SchemaContext,
  stepOutputSchema,
  validateJson,
} from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startRun as startRunDirect } from "./kernel/execution/runs.js";
import { fireDueSchedules } from "./kernel/execution/triggers.js";
import { advanceDueFlows, startFlowRun } from "./kernel/flows/engine.js";
import { publishEvent, publishPlatformEvent } from "./kernel/flows/events.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let url: string;
let tenant: string;
let other: Client; // admin of another tenant
let otherTenant: string;
let dev: string;
let alice: Client;
let bob: Client; // developer: may start flows, may not approve
const LEAK_VALUE = "leak-7f3a9c21-private";
let worker: Worker;
let working: Promise<unknown>;
let roles: Record<string, string>;
let chat: ReturnType<typeof createServer>;
const notified: string[] = [];

const object = (properties: Record<string, object> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  required,
});
const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const script = (path: string, entry: string, extra: Record<string, unknown> = {}) =>
  manifest("script", path, {
    entry,
    input: object(),
    output: object(),
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
    ...extra,
  });
type Edge = [string, string] | [string, string, { output?: string; error?: boolean }];
const flow = (path: string, nodes: Record<string, object>, edges: Edge[]) =>
  manifest("flow", path, {
    nodes,
    edges: edges.map(([from, to, extra]) => ({ from, to, ...extra })),
  });
const manual = { type: "trigger", trigger: { type: "manual" } };
const run = (path: string, input?: string) => ({
  type: "script",
  script: path,
  ...(input ? { input } : {}),
});
const set = (values: Record<string, string>) => ({ type: "set", values });

const code = (label: string) => `
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});
export const double = { execute: async (input, ctx) => { ctx.log.info("Doubling", { n: input.n }); return { n: input.n * 2 }; } };
export const risky = { execute: async (input) => { if (input.fail) throw new Error("The ERP said no"); return { ok: true }; } };
export const slow = { execute: async (input, ctx) => { await wait(input.ms, ctx.signal); return { label: "${label}" }; } };
export const sink = { execute: async (input) => ({ got: input }) };
export const finished = { execute: async (input) => ({ got: input }) };
export const publisher = { execute: async (input, ctx) => { await ctx.events.publish(input.event, input.payload); return { published: true }; } };
export const leaky = { execute: async (input) => ({ echo: input.say }) };
export const keyed = { execute: async (input, ctx) => ({ key: ctx.run.idempotencyKey }) };
export const big = { execute: async () => ({ blob: "x".repeat(300 * 1024) }) };
export const flaky = { execute: async (input, ctx) => { if (ctx.run.attempt < 3) throw new Error("Not yet, try " + ctx.run.attempt); return { tries: ctx.run.attempt }; } };
`;

function bundle(
  label = "one",
  change: (manifests: BundleManifest[]) => BundleManifest[] = (m) => m,
): Bundle {
  const manifests = change([
    manifest("connection", "chat", { connector: "http" }),
    manifest("event", "orders/placed", {
      payload: object(
        {
          id: { type: "string" },
          total: { type: "number" },
          card: { type: "string", "x-secret": true },
        },
        ["id", "total"],
      ),
    }),
    script("double", "double", { input: object({ n: { type: "number" } }, ["n"]) }),
    script("risky", "risky"),
    script("slow", "slow"),
    script("sink", "sink"),
    script("finished-sink", "finished"),
    script("publisher", "publisher", {
      uses: { connections: [], secrets: [], variables: [], events: ["orders/placed"] },
    }),
    script("big", "big"),
    script("keyed", "keyed"),
    // Fails twice, then succeeds: only a step that gives it retries sees it through.
    script("flaky", "flaky", { timeoutSeconds: 60 }),
    script("leaky", "leaky", {
      uses: { connections: [], secrets: ["LEAK"], variables: [] },
    }),
    manifest("trigger", "big-orders", {
      type: "event",
      script: "sink",
      event: "orders/placed",
      filter: "event.payload.total > 100.0",
    }),
    // Hears of every run that did not succeed, by the one event that carries how a run ended.
    manifest("trigger", "on-not-succeeded", {
      type: "event",
      script: "finished-sink",
      event: "platform/run-finished",
      filter: "event.payload.status != 'succeeded'",
    }),
    // Hears of a flow run that was canceled: the same rule as for a script run.
    manifest("trigger", "on-flow-canceled", {
      type: "event",
      script: "finished-sink",
      event: "platform/flow-run-finished",
      filter: "event.payload.status == 'cancelled'",
    }),
    manifest("trigger", "on-failure", {
      type: "event",
      script: "sink",
      event: "platform/run-failed",
    }),
    // A step that fails until a moment given in the input: a retry after it succeeds.
    flow(
      "retrying",
      {
        start: manual,
        a: run("double", "{'n': trigger.n}"),
        b: run("risky", "{'fail': now < timestamp(trigger.failUntil)}"),
        c: set({ total: "steps.a.output.n" }),
      },
      [
        ["start", "a"],
        ["a", "b"],
        ["b", "c"],
      ],
    ),
    flow(
      "approved-then-fail",
      {
        start: manual,
        gate: { type: "approval", title: "Go ahead?" },
        b: run("risky", "{'fail': now < timestamp(trigger.failUntil)}"),
        c: set({ done: "true" }),
      },
      [
        ["start", "gate"],
        ["gate", "b", { output: "approved" }],
        ["b", "c"],
      ],
    ),
    flow(
      "linear",
      {
        start: manual,
        a: run("double", "{'n': trigger.n}"),
        b: run("double", "{'n': steps.a.output.n}"),
        c: set({ result: "steps.b.output.n", label: `'${label}'` }),
      },
      [
        ["start", "a"],
        ["a", "b"],
        ["b", "c"],
      ],
    ),
    // Names every object has are names like any other for a step's fields.
    flow(
      "own-names",
      {
        start: manual,
        a: {
          type: "script",
          script: "sink",
          inputs: { constructor: "trigger.n", toString: "'text'" },
        },
        b: set({ constructor: "trigger.n", valueOf: "1", hasOwnProperty: "'set'" }),
      },
      [
        ["start", "a"],
        ["a", "b"],
      ],
    ),
    // A step's name is a short path: `a.n` reads `steps.a.output.n`, and both forms mix.
    flow(
      "shortpath",
      {
        start: manual,
        a: run("double", "{'n': trigger.n}"),
        b: run("double", "{'n': a.n}"),
        c: set({
          short: "b.n",
          long: "steps.b.output.n",
          mixed: "a.n + steps.b.output.n",
          guarded: "has(a.n) ? a.n : 0.0",
          optional: "trigger.?line.orValue('none')",
          bare: "trigger.?line",
          present: "trigger.?n.orValue(0.0)",
        }),
      },
      [
        ["start", "a"],
        ["a", "b"],
        ["b", "c"],
      ],
    ),
    flow(
      "branching",
      {
        start: manual,
        size: { type: "branch", cases: [{ name: "large", when: "trigger.total > 100.0" }] },
        large_path: set({ kind: "'large'" }),
        small_path: set({ kind: "'small'" }),
        together: { type: "join" },
        done: set({
          kind: "has(steps.large_path) ? steps.large_path.output.kind : steps.small_path.output.kind",
        }),
      },
      [
        ["start", "size"],
        ["size", "large_path", { output: "large" }],
        ["size", "small_path", { output: "otherwise" }],
        ["large_path", "together"],
        ["small_path", "together"],
        ["together", "done"],
      ],
    ),
    flow(
      "parallel",
      {
        start: manual,
        left: run("double", "{'n': trigger.a}"),
        right: run("double", "{'n': trigger.b}"),
        both: { type: "join" },
        total: set({ sum: "steps.left.output.n + steps.right.output.n" }),
      },
      [
        ["start", "left"],
        ["start", "right"],
        ["left", "both"],
        ["right", "both"],
        ["both", "total"],
      ],
    ),
    flow(
      "tolerant",
      {
        start: manual,
        each: {
          type: "foreach",
          items: "trigger.fails",
          script: "risky",
          input: "{'fail': item}",
          continueOnError: true,
        },
        done: set({
          failed: "size(steps.each.output.filter(o, has(o.error)))",
          when: "string(now).substring(0, 4)",
        }),
      },
      [
        ["start", "each"],
        ["each", "done"],
      ],
    ),
    flow(
      "typed",
      {
        start: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: object({ sku: { type: "string" }, quantity: { type: "integer", minimum: 1 } }, [
              "sku",
              "quantity",
            ]),
          },
        },
        done: set({ ordered: "trigger.sku" }),
      },
      [["start", "done"]],
    ),
    flow(
      "calls-typed",
      { start: manual, child: { type: "subflow", flow: "typed", input: "dyn({'sku': 'A'})" } },
      [["start", "child"]],
    ),
    flow(
      "looping",
      {
        start: manual,
        each: {
          type: "foreach",
          items: "trigger.numbers",
          script: "double",
          input: "{'n': item + double(index)}",
          concurrency: 2,
        },
        done: set({ out: "steps.each.output.map(o, o.n)" }),
      },
      [
        ["start", "each"],
        ["each", "done"],
      ],
    ),
    flow(
      "recovering",
      {
        start: manual,
        attempt: run("risky", "{'fail': trigger.fail}"),
        fine: set({ outcome: "'fine'" }),
        recovered: set({ outcome: "'recovered'", why: "steps.attempt.error.message" }),
      },
      [
        ["start", "attempt"],
        ["attempt", "fine"],
        ["attempt", "recovered", { error: true }],
      ],
    ),
    flow(
      "unhandled",
      { start: manual, attempt: run("risky", "{'fail': true}"), never: set({ x: "1" }) },
      [
        ["start", "attempt"],
        ["attempt", "never"],
      ],
    ),
    flow(
      "stopping",
      { start: manual, stop: { type: "fail", message: "'Stopped: ' + trigger.reason" } },
      [["start", "stop"]],
    ),
    flow(
      "answering-plain",
      {
        start: manual,
        answer: { type: "respond", status: 201, body: "{'ok': true}" },
      },
      [["start", "answer"]],
    ),
    flow(
      "waiting",
      { start: manual, pause: { type: "delay", seconds: 3600 }, after: set({ done: "true" }) },
      [
        ["start", "pause"],
        ["pause", "after"],
      ],
    ),
    flow(
      "answering",
      {
        start: manual,
        answer: {
          type: "respond",
          status: 201,
          body: "{'ok': trigger.who}",
          headers: { "X-Who": "trigger.who" },
        },
      },
      [["start", "answer"]],
    ),
    flow(
      "brittle",
      { start: manual, work: set({ first: "trigger.n * 2.0", second: "trigger.nothing.deeper" }) },
      [["start", "work"]],
    ),
    flow(
      "echoes",
      {
        start: manual,
        show: run("leaky", "{'say': trigger.say}"),
        copy: set({ again: "steps.show.output.echo" }),
      },
      [
        ["start", "show"],
        ["show", "copy"],
      ],
    ),
    flow(
      "waiting-until",
      {
        start: manual,
        pause: { type: "delay", until: "timestamp(trigger.when)" },
        after: set({ done: "true" }),
      },
      [
        ["start", "pause"],
        ["pause", "after"],
      ],
    ),
    flow("waiting-until-raw", { start: manual, pause: { type: "delay", until: "trigger.when" } }, [
      ["start", "pause"],
    ]),
    flow(
      "leaks",
      {
        start: manual,
        show: run("leaky", "{'say': trigger.say}"),
        gate: {
          type: "approval",
          title: "Look at this",
          detail: "'Sent ' + steps.show.output.echo + ' on'",
          surface: "tenant",
        },
      },
      [
        ["start", "show"],
        ["show", "gate"],
      ],
    ),
    flow(
      "approving",
      {
        start: manual,
        gate: {
          type: "approval",
          title: "Approve the order",
          detail: "{'order': trigger.id, 'total': trigger.total}",
          // It matters beyond this workspace, so the tenant's page lists it too.
          surface: "tenant",
        },
        send: set({ sent: "trigger.id" }),
        refused: set({
          why: "steps.gate.output.comment",
          by: "steps.gate.output.decided_by.name",
          outcome: "steps.gate.output.outcome",
        }),
        late: set({ late: "steps.gate.output.approved" }),
      },
      [
        ["start", "gate"],
        ["gate", "send", { output: "approved" }],
        ["gate", "refused", { output: "refused" }],
        ["gate", "late", { output: "timed_out" }],
      ],
    ),
    // An approval whose refusal has no edge, with an error edge beside it: the error path is for a
    // real failure, so a refusal ends the flow.
    flow(
      "unrouted-refusal",
      {
        start: manual,
        gate: { type: "approval", title: "Only yes", timeoutSeconds: 3600, surface: "tenant" },
        send: set({ sent: "true" }),
        caught: set({ caught: "true" }),
      },
      [
        ["start", "gate"],
        ["gate", "send", { output: "approved" }],
        ["gate", "caught", { error: true }],
      ],
    ),
    // A detail that cannot be worked out is a real failure, and takes the error edge.
    flow(
      "broken-detail",
      {
        start: manual,
        gate: { type: "approval", title: "Broken", detail: "trigger.nothing.at.all" },
        send: set({ sent: "true" }),
        caught: set({ caught: "steps.gate.error.message" }),
      },
      [
        ["start", "gate"],
        ["gate", "send", { output: "approved" }],
        ["gate", "caught", { error: true }],
      ],
    ),
    // In format 5 an approval with only an error edge is read as written: a refusal has no path.
    flow(
      "error-only",
      {
        start: manual,
        gate: { type: "approval", title: "Error only", timeoutSeconds: 3600, surface: "tenant" },
        caught: set({ caught: "true" }),
      },
      [
        ["start", "gate"],
        ["gate", "caught", { error: true }],
      ],
    ),
    flow(
      "waiting-outcome",
      {
        start: manual,
        gate: { type: "approval", title: "Join", timeoutSeconds: 3600 },
        yes: set({ yes: "true" }),
        no: set({ no: "true" }),
        late: set({ late: "true" }),
        after: { type: "join" },
      },
      [
        ["start", "gate"],
        ["gate", "yes", { output: "approved" }],
        ["gate", "no", { output: "refused" }],
        ["gate", "late", { output: "timed_out" }],
        ["yes", "after"],
        ["no", "after"],
        ["late", "after"],
      ],
    ),
    flow(
      "impatient",
      {
        start: manual,
        gate: { type: "approval", title: "Quick", timeoutSeconds: 3600 },
        send: set({ sent: "true" }),
      },
      [
        ["start", "gate"],
        ["gate", "send", { output: "approved" }],
      ],
    ),
    flow(
      "parent",
      {
        start: manual,
        child: { type: "subflow", flow: "linear", input: "{'n': trigger.n}" },
        wrap: set({ from_child: "steps.child.output.c.result" }),
      },
      [
        ["start", "child"],
        ["child", "wrap"],
      ],
    ),
    flow(
      "chooser",
      {
        start: manual,
        child: {
          type: "subflow",
          flowFrom: "trigger.which",
          allow: ["linear", "impatient"],
          input: "{'n': trigger.n}",
        },
        wrap: set({ from_child: "steps.child.output" }),
      },
      [
        ["start", "child"],
        ["child", "wrap"],
      ],
    ),
    flow(
      "fanout-chosen",
      {
        start: manual,
        each: {
          type: "foreach",
          items: "trigger.jobs",
          flowFrom: "item.flow",
          allow: ["linear"],
          input: "{'n': item.n}",
        },
        done: set({ results: "steps.each.output.map(o, o.c.result)" }),
      },
      [
        ["start", "each"],
        ["each", "done"],
      ],
    ),
    flow(
      "fanout",
      {
        start: manual,
        each: {
          type: "foreach",
          items: "trigger.numbers",
          flow: "linear",
          input: "{'n': item}",
          concurrency: 3,
        },
        done: set({ results: "steps.each.output.map(o, o.c.result)" }),
      },
      [
        ["start", "each"],
        ["each", "done"],
      ],
    ),
    flow(
      "many-triggers",
      {
        by_hand: manual,
        by_hook: { type: "trigger", trigger: { type: "webhook" } },
        by_event: { type: "trigger", trigger: { type: "event", event: "orders/placed" } },
        nightly: { type: "trigger", trigger: { type: "schedule", cron: "0 2 * * *" } },
        hand_path: set({ via: "'hand'" }),
        hook_path: set({ via: "'hook'", name: "trigger.name" }),
        event_path: set({ via: "'event'", order: "trigger.id" }),
        night_path: set({
          via: "'schedule'",
          due: "trigger.scheduled_for",
          day_before: "string(timestamp(trigger.scheduled_for) - duration('24h'))",
        }),
      },
      [
        ["by_hand", "hand_path"],
        ["by_hook", "hook_path"],
        ["by_event", "event_path"],
        ["nightly", "night_path"],
      ],
    ),
    flow(
      "slow-flow",
      {
        start: manual,
        work: run("slow", "{'ms': trigger.ms}"),
        after: set({ label: "steps.work.output.label", version: `'${label}'` }),
      },
      [
        ["start", "work"],
        ["work", "after"],
      ],
    ),
    // Two ends, each under the inline limit and together over it: this flow's own output is stored.
    // It says its output is an object of any keys: a too-large one is read as `{ stored, note }`.
    {
      ...flow(
        "wide",
        { start: manual, a: set({ x: "trigger.blob" }), b: set({ y: "trigger.blob" }) },
        [
          ["start", "a"],
          ["start", "b"],
        ],
      ),
      body: {
        output: { type: "object" },
        nodes: {
          start: manual,
          a: set({ x: "trigger.blob" }),
          b: set({ y: "trigger.blob" }),
        },
        edges: [
          { from: "start", to: "a" },
          { from: "start", to: "b" },
        ],
      },
    },
    flow(
      "wide-parent",
      {
        start: manual,
        child: { type: "subflow", flow: "wide", input: "{'blob': trigger.blob}" },
        use: run("risky", "{'fail': now < timestamp(trigger.failUntil)}"),
        note: set({ note: "steps.child.output.note" }),
      },
      [
        ["start", "child"],
        ["child", "use"],
        ["use", "note"],
      ],
    ),
    // The step's own retries and time limit, in place of the script's (none, 60 s).
    flow(
      "persistent",
      {
        start: manual,
        call: { ...run("flaky"), retries: { limit: 3 }, timeoutSeconds: 120 },
      },
      [["start", "call"]],
    ),
    flow("retry-not", { start: manual, plain: run("flaky") }, [["start", "plain"]]),
    // Each item's run is held to the step's options; a failed item is kept going past.
    flow(
      "persistent-each",
      {
        start: manual,
        each: {
          type: "foreach",
          items: "trigger.fails",
          script: "risky",
          input: "{'fail': item}",
          concurrency: 4,
          continueOnError: true,
          retries: { limit: 1, delaySeconds: 0 },
          timeoutSeconds: 45,
        },
      },
      [["start", "each"]],
    ),
    flow("quoting", { start: manual, span: set({ span: "duration(trigger.apiKey)" }) }, [
      ["start", "span"],
    ]),
    flow("cutting", { start: manual, half: set({ half: "trigger.text.substring(0, 2)" }) }, [
      ["start", "half"],
    ]),
    flow(
      "heavy",
      { start: manual, make: run("big"), use: set({ note: "steps.make.output.note" }) },
      [
        ["start", "make"],
        ["make", "use"],
      ],
    ),
  ]);
  const unsigned = {
    formatVersion: formatFor(1, manifests),
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: code(label),
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  seconds = 15,
): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(100);
  }
}
// biome-ignore lint/suspicious/noExplicitAny: flow run bodies are inspected freely
type Any = any;
const read = async (id: string): Promise<Any> => (await alice.get(`${ws()}/flow-runs/${id}`)).body;
const finished = (id: string, seconds = 20): Promise<Any> =>
  until(
    () => read(id),
    (r) => r.status !== "running",
    seconds,
  );
async function start(path: string, input: unknown = {}, as = alice): Promise<string> {
  const response = await as.post(`${ws()}/flow-runs`, { flow: path, input });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.id;
}
const step = (flowRun: Any, node: string, item = "") =>
  flowRun.steps.find((s: Any) => s.node === node && s.item === item);
/**
 * Holds what each step of a run gave to the schema `stepOutputSchema` says it gives, so that the
 * schemas the console and the checks rely on cannot drift from the engine. Returns how many
 * steps were checked (a step whose schema is undefined is untyped, and not checked).
 */
async function outputsHold(id: string): Promise<number> {
  const run = await read(id);
  const manifests = bundle().manifests;
  const named = (kind: string, path: string) =>
    manifests.find((one) => one.kind === kind && one.path === path)?.body;
  const context: SchemaContext = {
    scriptOutput: (path) => named("script", path)?.output as Record<string, unknown> | undefined,
    flow: (path) => named("flow", path) as FlowBody | undefined,
  };
  const definition = (await alice.get(`${ws()}/flow-runs/${id}/definition`)).body;
  let checked = 0;
  for (const one of run.steps as Any[]) {
    if (one.item !== "" || one.status !== "succeeded") continue;
    const schema = stepOutputSchema(definition.nodes[one.node], context);
    if (!schema) continue;
    // A sub-flow's output is what the flow it started ended with, kept on that run.
    const gave =
      definition.nodes[one.node].type === "subflow"
        ? (await read(one.childFlowRunId)).output
        : (one.output ?? null);
    const problems = validateJson(schema, gave, "", true);
    expect(problems, `${run.flow}: ${one.node} gave ${JSON.stringify(gave)}`).toEqual([]);
    checked++;
  }
  return checked;
}
async function deploy(content: Bundle) {
  const uploaded = await alice.post(`${ws()}/bundles`, content);
  if (uploaded.status >= 300) return uploaded;
  return alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
}

beforeAll(async () => {
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  chat = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      notified.push(body);
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => chat.listen(0, "127.0.0.1", resolve));

  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const seed = async (slug: string, email: string) => {
    const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
    const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    const member = await t.admin.post(`/tenants/${id}/members`, {
      email,
      name: email,
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${id}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: roles.tenant_admin,
    });
    await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
    return { id, client: await t.signIn(email, PASSWORD) };
  };
  const acme = await seed("acme", "alice@acme.example");
  tenant = acme.id;
  alice = acme.client;
  const globex = await seed("globex", "gina@globex.example");
  other = globex.client;
  otherTenant = globex.id;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      // Its triggers are exercised here: a dev workspace would otherwise start them paused.
      triggersPaused: false,
    })
  ).body.id;

  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "bob@acme.example",
    name: "Bob",
    password: PASSWORD,
  });
  await alice.post(`/tenants/${tenant}/bindings`, {
    workspaceId: dev,
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.developer,
  });
  bob = await t.signIn("bob@acme.example", PASSWORD);

  await alice.put(`${ws()}/connection-bindings/chat`, {
    config: { baseUrl: `http://127.0.0.1:${(chat.address() as AddressInfo).port}/hook` },
  });
  await alice.patch(ws(), { failureAlert: { notify: "chat" } });
  expect((await alice.put(`${ws()}/secrets/LEAK`, { value: LEAK_VALUE })).status).toBe(204);
  {
    const r = await deploy(bundle());
    expect(r.status, JSON.stringify(r.body?.errors)).toBe(201);
  }

  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "flows" });
  worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1, concurrency: 6 });
  working = worker.run();
}, 60_000);

afterAll(async () => {
  worker?.stop();
  await working;
  chat.closeAllConnections();
  await new Promise((resolve) => chat.close(resolve));
  await t.stop();
});

describe("a bundle with a broken flow is refused at upload, with the flow, node and field named", () => {
  const problems = async (broken: BundleManifest) => {
    const response = await alice.post(
      `${ws()}/bundles`,
      bundle("broken", (m) => [...m, broken]),
    );
    expect(response.status).toBe(400);
    return (response.body.errors as { path: string; message: string }[]).map(
      (e) => `${e.path}: ${e.message}`,
    );
  };

  test("graph mistakes", async () => {
    expect(
      await problems(
        flow("bad", { start: manual, a: set({ x: "1" }), b: set({ y: "2" }) }, [
          ["start", "a"],
          ["a", "b"],
          ["b", "a"],
        ]),
      ),
    ).toEqual([
      "bad (flow): /body/nodes/a the flow loops back on itself: a -> b -> a. Use a foreach to repeat",
    ]);
    expect(
      await problems(
        flow("bad", { start: manual, a: set({ x: "1" }), lonely: set({ y: "2" }) }, [
          ["start", "a"],
          ["a", "ghost"],
        ]),
      ),
    ).toEqual([
      'bad (flow): /body/edges/1/to there is no node "ghost"',
      "bad (flow): /body/nodes/lonely no trigger leads to this node",
    ]);
    expect(
      await problems(flow("bad", { start: manual, j: { type: "join" } }, [["start", "j"]])),
    ).toEqual([
      "bad (flow): /body/nodes/j a join waits for several paths, so it needs at least two incoming edges",
    ]);
    expect(await problems(flow("bad", { a: set({ x: "1" }) }, []))).toEqual([
      "bad (flow): /body/nodes a flow needs at least one trigger node",
      "bad (flow): /body/nodes/a no trigger leads to this node",
    ]);
  });

  test("a tag that does not parse is refused, on a flow's start and on a trigger kind (FLW-27)", async () => {
    const webhook = { type: "trigger", trigger: { type: "webhook", tags: ["trigger.((("] } };
    expect(
      await problems(flow("bad", { start: webhook, a: set({ x: "1" }) }, [["start", "a"]])),
    ).toEqual([
      expect.stringMatching(
        /^bad \(flow\): \/body\/nodes\/start\/trigger\/tags\/0 is not a valid expression: /,
      ),
    ]);
    expect(
      await problems(
        manifest("trigger", "bad-hook", { type: "webhook", script: "double", tags: ["a >"] }),
      ),
    ).toEqual([
      expect.stringMatching(/^bad-hook \(trigger\): \/body\/tags\/0 is not a valid expression: /),
    ]);
  });

  test("a definite type error in an expression refuses the bundle, naming the flow, step and field (typegate)", async () => {
    const found = await problems(
      flow("typegate", { start: manual, a: set({ x: "steps.ghost.output.n" }) }, [["start", "a"]]),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^typegate \(flow\): \/body\/nodes\/a\/values\/x .*\(at \d+-\d+\)$/);
    // A value that is not known is never refused, and a number is a number with 1.0.
    expect(
      (
        await alice.post(
          `${ws()}/bundles`,
          bundle("typegate-ok", (m) => [
            ...m,
            flow("typegate-ok", { start: manual, a: set({ x: "trigger.anything + 1.0" }) }, [
              ["start", "a"],
            ]),
          ]),
        )
      ).status,
    ).toBeLessThan(300);
  });

  test("a sub-flow's input written as a map that lacks a key the child requires is refused, naming the step and key (typegate)", async () => {
    const found = await problems(
      flow(
        "typegate-child",
        { start: manual, child: { type: "subflow", flow: "typed", input: "{'sku': 'A'}" } },
        [["start", "child"]],
      ),
    );
    expect(found).toEqual([
      expect.stringMatching(
        /^typegate-child \(flow\): \/body\/nodes\/child\/input "quantity" is required here and not given/,
      ),
    ]);
  });

  test("a step called by a name an expression keeps is refused, naming the step and a way out", async () => {
    for (const name of ["list", "trigger", "now", "item", "in"]) {
      expect(
        await problems(flow("bad", { start: manual, [name]: set({ x: "1" }) }, [["start", name]])),
      ).toEqual([
        expect.stringMatching(
          new RegExp(`^bad \\(flow\\): /body/nodes/${name} "${name}" is .*Choose another name`),
        ),
      ]);
    }
  });

  test("each place reads only its own names, and a step's name is a name only in its own flow", async () => {
    const one = (nodes: Record<string, object>, edges: Edge[]) =>
      problems(flow("bad", nodes, edges));
    const named = (name: string) =>
      expect.stringMatching(new RegExp(`is not a valid expression: .*${name}`));
    // A short path to a step the flow does not have is an unknown name, as any other.
    expect(await one({ start: manual, a: set({ x: "zzz.y" }) }, [["start", "a"]])).toEqual([
      named("zzz"),
    ]);
    // `item` is there in a foreach's input only.
    expect(await one({ start: manual, a: set({ x: "item.sku" }) }, [["start", "a"]])).toEqual([
      named("item"),
    ]);
    // An event start's filter reads `event` only, and a start's tags read `trigger` only.
    expect(
      await one(
        {
          start: {
            type: "trigger",
            trigger: { type: "event", event: "orders/placed", filter: "trigger.x == 'a'" },
          },
          a: set({ x: "1" }),
        },
        [["start", "a"]],
      ),
    ).toEqual([named("trigger")]);
    expect(
      await one(
        {
          start: { type: "trigger", trigger: { type: "webhook", tags: ["steps.a.output.b"] } },
          a: set({ x: "1" }),
        },
        [["start", "a"]],
      ),
    ).toEqual([named("steps")]);
  });

  test("expressions that do not parse, and references to things that are not there", async () => {
    expect(
      (
        await problems(
          flow("bad", { start: manual, a: set({ x: "trigger.n >" }) }, [["start", "a"]]),
        )
      )[0],
    ).toMatch(/^bad \(flow\): \/body\/nodes\/a\/values\/x is not a valid expression: /);
    // A name no expression of a flow has, such as `input` for what started it (FLW-11).
    expect(
      await problems(
        flow("bad", { start: manual, a: set({ x: "input.amount" }) }, [["start", "a"]]),
      ),
    ).toEqual([
      expect.stringMatching(
        /^bad \(flow\): \/body\/nodes\/a\/values\/x is not a valid expression: .*input/,
      ),
    ]);
    expect(
      await problems(
        flow(
          "bad",
          {
            start: manual,
            a: run("no-such-script"),
            b: { type: "subflow", flow: "many-triggers-x" },
          },
          [
            ["start", "a"],
            ["a", "b"],
          ],
        ),
      ),
    ).toEqual([
      'bad (flow): /body/nodes/a/script refers to "no-such-script", which is not a script in this repository.',
      'bad (flow): /body/nodes/b/flow refers to "many-triggers-x", which is not a flow in this repository.',
    ]);
    expect(
      await problems(
        flow(
          "bad",
          {
            start: { type: "trigger", trigger: { type: "webhook" } },
            sub: { type: "subflow", flow: "bad" },
          },
          [["start", "sub"]],
        ),
      ),
    ).toEqual([
      'bad (flow): /body/nodes/sub/flow uses the flow "bad", which has no manual trigger to start it from.',
      "bad (flow): flows use each other in a circle: bad -> bad.",
    ]);
  });
});

describe("running a flow", () => {
  test("steps run in order, each using what the ones before produced", async () => {
    const id = await start("linear", { n: 3 });
    const done = await finished(id);
    expect(done).toMatchObject({
      status: "succeeded",
      flow: "linear",
      triggerNode: "start",
      trigger: { type: "manual" },
      output: { c: { result: 12, label: "one" } },
    });
    expect(done.steps.map((s: Any) => [s.node, s.status])).toEqual([
      ["start", "succeeded"],
      ["a", "succeeded"],
      ["b", "succeeded"],
      ["c", "succeeded"],
    ]);
    expect(step(done, "a").output).toEqual({ n: 6 });
    expect(step(done, "b").output).toEqual({ n: 12 });
    // Each step says what it was given.
    expect(step(done, "a").input).toEqual({ n: 3 });
    expect(step(done, "b").input).toEqual({ n: 6 });

    // The graph as it was when the run started, and whether the flow differs now.
    const definition = (await alice.get(`${ws()}/flow-runs/${id}/definition`)).body;
    expect(definition).toMatchObject({
      path: "linear",
      bundleVersion: done.bundleVersion,
      changed: false,
    });
    expect(Object.keys(definition.nodes).sort()).toEqual(["a", "b", "c", "start"]);

    // A code step is an ordinary run, linked to its flow, with its own logs.
    const stepRun = (await alice.get(`${ws()}/runs/${step(done, "a").runId}`)).body;
    expect(stepRun).toMatchObject({
      script: "double",
      status: "succeeded",
      input: { n: 3 },
      trigger: { type: "flow", flowRunId: id, node: "a" },
    });
    const logs = await until(
      async () => (await alice.get(`${ws()}/runs/${stepRun.id}/logs`)).body,
      (l) => l.items.length > 0,
    );
    expect(logs.items[0]).toMatchObject({ message: "Doubling", fields: { n: 3 } });
    expect((await alice.get(`${ws()}/flow-runs?flow=linear`)).body.items[0].id).toBe(id);
    const audit = await alice.get(`/tenants/${tenant}/audit?action=flow_run.started`);
    expect(audit.body.items[0]).toMatchObject({ targetId: id, details: { flow: "linear" } });
  });

  test("a step's name is a short path: the short and the long form give the same, and mix", async () => {
    const done = await finished(await start("shortpath", { n: 3 }));
    expect(done.status).toBe("succeeded");
    expect(step(done, "b").input).toEqual({ n: 6 });
    expect(step(done, "c").output).toEqual({
      short: 12,
      long: 12,
      mixed: 18,
      guarded: 6,
      // An absent field with a default; an optional on its own is null, not {}.
      optional: "none",
      bare: null,
      present: 3,
    });
  });

  test("a step's input or value named constructor or valueOf is kept as a field like any other", async () => {
    const done = await finished(await start("own-names", { n: 4 }));
    expect(done.status).toBe("succeeded");
    expect(step(done, "a").input).toEqual({ constructor: 4, toString: "text" });
    expect(step(done, "a").output).toEqual({ got: { constructor: 4, toString: "text" } });
    expect(step(done, "b").output).toEqual({ constructor: 4, valueOf: 1, hasOwnProperty: "set" });
  });

  test("every kind of step keeps what it was given, worked out before it acted", async () => {
    const branched = await finished(await start("branching", { total: 500 }));
    // The branch lists each case it evaluated, up to the one that matched.
    expect(step(branched, "size").input).toEqual({ cases: [{ name: "large", when: true }] });
    expect(step(branched, "large_path").input).toEqual({ kind: "large" });
    expect(step(branched, "together").input).toEqual({ arrived: ["large_path"] });
    expect(step(branched, "done").input).toEqual({ kind: "large" });

    const answered = await finished(await start("answering", { who: "ada" }));
    expect(step(answered, "answer").input).toEqual({
      status: 201,
      headers: { "x-who": "ada" },
      body: { ok: "ada" },
    });

    const stopped = await finished(await start("stopping", { reason: "enough" }));
    expect(step(stopped, "stop")).toMatchObject({
      status: "failed",
      input: { message: "Stopped: enough" },
    });

    const paused = await start("waiting");
    const sleeping = await until(
      () => read(paused),
      (r) => step(r, "pause")?.status === "waiting",
    );
    expect(step(sleeping, "pause").input).toEqual({ seconds: 3600 });
    await alice.post(`${ws()}/flow-runs/${paused}/cancel`, {});

    // A code step's input is still its run's, and is not copied onto the step.
    const linear = await finished(await start("linear", { n: 3 }));
    expect(step(linear, "a").input).toEqual({ n: 3 });
    const row = await t.db
      .selectFrom("step_run")
      .select(["input", "input_ref"])
      .where("flow_run_id", "=", linear.id)
      .where("node_id", "=", "a")
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ input: null, input_ref: null });
  });

  test("a step that fails still shows the part of its input that was worked out", async () => {
    const failed = await finished(await start("brittle", { n: 4 }));
    expect(step(failed, "work")).toMatchObject({ status: "failed", input: { first: 8 } });
    expect(step(failed, "work").error.message).toContain('"second"');
  });

  test("what a run was served is masked in the inputs of the steps that use it", async () => {
    const id = await start("echoes", { say: LEAK_VALUE });
    const done = await finished(id);
    expect(JSON.stringify(done)).not.toContain(LEAK_VALUE);
    expect(step(done, "copy").input).toEqual({ again: "[redacted]" });
    // Kept as it was, so the step acts on the real value: only the page masks it.
    const row = await t.db
      .selectFrom("step_run")
      .select("input")
      .where("flow_run_id", "=", id)
      .where("node_id", "=", "copy")
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(row.input)).toContain(LEAK_VALUE);
  });

  test("a run made before inputs were kept reports what it reported before, with no error", async () => {
    const id = await start("branching", { total: 5 });
    await finished(id);
    await t.db
      .updateTable("step_run")
      .set({ input: null, input_ref: null })
      .where("flow_run_id", "=", id)
      .execute();
    const old = await read(id);
    expect(step(old, "size").input).toBeNull();
    expect(step(old, "small_path").input).toBeNull();
    expect(old.state).toBe("succeeded");
  });

  test("what each kind of step gave is what its schema says (script, set, branch, foreach, join, subflow, respond)", async () => {
    const runs = [
      await start("linear", { n: 3 }),
      await start("branching", { total: 500 }),
      await start("branching", { total: 5 }),
      await start("parallel", { a: 1, b: 10 }),
      await start("looping", { numbers: [1, 2, 3] }),
      await start("tolerant", { fails: [false, true, false] }),
      await start("parent", { n: 5 }),
      await start("answering-plain"),
    ];
    let checked = 0;
    for (const id of runs) {
      expect((await finished(id)).status).toBe("succeeded");
      checked += await outputsHold(id);
    }
    // Every step that has a schema was held to it: the set, branch, foreach (with and without
    // continueOnError), join, subflow and respond steps, and the scripts that declare an output.
    expect(checked).toBeGreaterThanOrEqual(20);
    // A wrong schema is caught: the run really gave the case "large", not "small".
    const large = await finished(runs[1] as string);
    const schema = stepOutputSchema({ type: "branch", cases: [{ name: "small", when: "true" }] });
    expect(validateJson(schema as object, step(large, "size").output, "", true)).not.toEqual([]);
  });

  test("a branch follows one case, and a join does not wait for the path not taken", async () => {
    expect((await finished(await start("branching", { total: 500 }))).output).toEqual({
      done: { kind: "large" },
    });
    const small = await finished(await start("branching", { total: 5 }));
    expect(small.output).toEqual({ done: { kind: "small" } });
    expect(step(small, "size")).toMatchObject({ outputName: "otherwise" });
    expect(step(small, "large_path").status).toBe("skipped");
    expect(step(small, "small_path").status).toBe("succeeded");
  });

  test("parallel paths both run, and the join waits for both", async () => {
    const done = await finished(await start("parallel", { a: 1, b: 10 }));
    expect(done.output).toEqual({ total: { sum: 22 } });
    const [left, right] = [step(done, "left"), step(done, "right")];
    // Both were started before either finished.
    expect(Date.parse(left.startedAt)).toBeLessThan(Date.parse(right.finishedAt));
    expect(Date.parse(right.startedAt)).toBeLessThan(Date.parse(left.finishedAt));
  });

  test("a foreach runs once per item and gives the results in order", async () => {
    const done = await finished(await start("looping", { numbers: [1, 2, 3, 4, 5] }));
    expect(done.output).toEqual({ done: { out: [2, 6, 10, 14, 18] } });
    expect(done.steps.filter((s: Any) => s.node === "each" && s.item !== "")).toHaveLength(5);
    expect((await finished(await start("looping", { numbers: [] }))).output).toEqual({
      done: { out: [] },
    });

    const notList = await finished(await start("looping", { numbers: "seven" }));
    expect(notList.status).toBe("failed");
    expect(notList.error.message).toContain('"items" must give a list');
  });

  test("a foreach told to carry on gives each failed item's error in its place, and succeeds", async () => {
    const done = await finished(await start("tolerant", { fails: [false, true, false, true] }));
    expect(done.status).toBe("succeeded");
    expect(done.output.done.failed).toBe(2);
    // `now` is the time the expression was worked out.
    expect(done.output.done.when).toBe(String(new Date().getUTCFullYear()));
    expect(step(done, "each").output).toEqual([
      { ok: true },
      { error: { message: "The ERP said no" } },
      { ok: true },
      { error: { message: "The ERP said no" } },
    ]);
  });

  test("a step's own retries and time limit replace the script's, and the run says where they came from", async () => {
    const done = await finished(await start("persistent"), 40);
    const failed = await finished(await start("retry-not"), 40);
    // The step with three retries succeeds on the third try; the script's own (none) fails at once.
    expect(step(done, "call").status).toBe("succeeded");
    expect(step(done, "call").output).toEqual({ tries: 3 });
    expect(step(failed, "plain").status).toBe("failed");
    const runs = await t.db
      .selectFrom("run")
      .select(["id", "step_node", "max_attempts", "attempt", "trigger_detail"])
      .where("flow_run_id", "in", [done.id, failed.id])
      .execute();
    const of = (node: string) => runs.find((one) => one.step_node === node) as Any;
    expect(of("call")).toMatchObject({ max_attempts: 4, attempt: 3 });
    expect(of("call").trigger_detail.limits).toEqual({
      retries: 3,
      delaySeconds: 0,
      backoff: false,
      timeoutSeconds: 120,
      retriesFrom: "step",
      timeoutFrom: "step",
    });
    expect(of("plain")).toMatchObject({ max_attempts: 1, attempt: 1 });
    expect(of("plain").trigger_detail.limits).toMatchObject({
      retries: 0,
      timeoutSeconds: 60,
      retriesFrom: "script",
      timeoutFrom: "script",
    });
    // The run page reads the limit the run was held to, and the run says where it came from.
    const insight = await alice.get(`${ws()}/runs/${of("call").id}/insight`);
    expect(insight.body.timeoutSeconds).toBe(120);
    const shown = await alice.get(`${ws()}/runs/${of("call").id}`);
    expect(shown.body.trigger.limits).toMatchObject({ retries: 3, retriesFrom: "step" });
  }, 60_000);

  test("a For each's options apply to each item's run, and a failed item is kept going past", async () => {
    const done = await finished(
      await start("persistent-each", { fails: [false, true, false] }),
      40,
    );
    expect(done.status).toBe("succeeded");
    expect(step(done, "each").output).toEqual([
      { ok: true },
      { error: { message: "The ERP said no" } },
      { ok: true },
    ]);
    const runs = await t.db
      .selectFrom("run")
      .select(["step_item", "max_attempts", "attempt", "trigger_detail"])
      .where("flow_run_id", "=", done.id)
      .orderBy("step_item")
      .execute();
    expect(runs.map((one) => one.max_attempts)).toEqual([2, 2, 2]);
    // The failing item was tried again once, as the step said, before it was let go.
    expect(runs.map((one) => one.attempt)).toEqual([1, 2, 1]);
    for (const one of runs) {
      expect((one.trigger_detail as Any).limits).toMatchObject({
        retries: 1,
        timeoutSeconds: 45,
        retriesFrom: "step",
        timeoutFrom: "step",
      });
    }
  }, 60_000);

  test("a manual trigger that declares its input refuses one that does not match, by hand and as a sub-flow", async () => {
    const refused = await alice.post(`${ws()}/flow-runs`, {
      flow: "typed",
      input: { sku: "A", quantity: 0 },
    });
    expect(refused.status).toBe(400);
    // The words name the field; the path is in `errors`.
    expect(refused.body.detail).toContain("quantity must be");
    expect(refused.body.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "/input/quantity" })]),
    );
    const started = await finished(await start("typed", { sku: "A", quantity: 2 }));
    expect(started.output).toEqual({ done: { ordered: "A" } });

    const parent = await finished(await start("calls-typed"));
    expect(parent.status).toBe("failed");
    expect(step(parent, "child").error.message).toContain("It needs quantity");
  });

  test("a failed step takes its error path when it has one", async () => {
    const fine = await finished(await start("recovering", { fail: false }));
    expect(fine.output).toEqual({ fine: { outcome: "fine" } });
    expect(step(fine, "recovered").status).toBe("skipped");

    const recovered = await finished(await start("recovering", { fail: true }));
    expect(recovered.status).toBe("succeeded");
    expect(recovered.output).toEqual({
      recovered: { outcome: "recovered", why: "The ERP said no" },
    });
    expect(step(recovered, "attempt")).toMatchObject({
      status: "failed",
      handled: true,
      error: { message: "The ERP said no" },
    });
    expect(step(recovered, "fine").status).toBe("skipped");
  });

  test("a failed step with no error path fails the flow, and the workspace is alerted once", async () => {
    const before = notified.length;
    const id = await start("unhandled");
    const failed = await finished(id);
    expect(failed).toMatchObject({
      status: "failed",
      error: { message: 'The step "attempt" failed: The ERP said no' },
    });
    expect(step(failed, "never")).toBeUndefined();
    await until(
      async () => notified.length,
      (n) => n > before,
    );
    const alerts = notified.slice(before).map((body) => JSON.parse(body));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ run: { id, script: "unhandled" } });
    // The flow run says what became of the alert, as a script run does (OPS-MP10).
    const alerted = await until(
      () => read(id),
      (r) => r.alert !== null && r.alert !== undefined,
    );
    expect(alerted.alert).toMatchObject({ alertedAt: expect.any(String) });

    const stopped = await finished(await start("stopping", { reason: "out of stock" }));
    expect(stopped.error.message).toBe('The step "stop" failed: Stopped: out of stock');
  });

  test("a mistake in an expression fails its step with a message for the author", async () => {
    const failed = await finished(await start("linear", { wrong: 1 }));
    expect(failed.status).toBe("failed");
    expect(failed.error.message).toBe(
      'The step "a" failed: The expression for "input" could not be evaluated: No such key: n',
    );
    // Input that does not fit the script fails the step too.
    const bad = await finished(await start("linear", { n: "three" }));
    expect(bad.error.message).toContain(
      "The input does not match the script's schema. /input/n must be number",
    );
  });

  test("an output too large to hold is kept out of flow state, and expressions see a note in its place", async () => {
    const done = await finished(await start("heavy"));
    expect(done.status).toBe("succeeded");
    expect(done.output.use.note).toMatch(/too large to use in an expression/);
    expect(step(done, "make").output).toEqual({
      stored: expect.stringMatching(/^runs\/.+\/output-1\.json$/),
    });
  });

  test("WLK-15: an input too large to load is named when an expression reads a key of it", async () => {
    const failed = await finished(await start("wide", { blob: "x".repeat(300 * 1024) }));
    expect(failed.status).toBe("failed");
    expect(failed.error.message).toContain("No such key: blob");
    expect(failed.error.message).toContain(
      "The input the flow was started with is too large to use in an expression",
    );
  });

  test("a sub-flow's answer too large to hold gives the next step a note, and a retry keeps its own copy (FLW-33)", async () => {
    const blob = "x".repeat(200 * 1024);
    const failUntil = new Date(Date.now() + 1500).toISOString();
    const failed = await finished(await start("wide-parent", { blob, failUntil }));
    expect(failed.status).toBe("failed");
    const child = await read(step(failed, "child").childFlowRunId);
    expect(child.output).toEqual({
      stored: expect.stringMatching(/^flow-runs\/.+\/output\.json$/),
    });
    // The next step's expressions see the note, as they do for a script's large output.
    const next = await alice.post(`${ws()}/flow-runs`, {
      flow: "wide-parent",
      input: { blob, failUntil: new Date(0).toISOString() },
    });
    const done = await finished(next.body.id);
    expect(done.output.note.note).toMatch(/too large to use in an expression/);

    await new Promise((resolve) => setTimeout(resolve, 1600));
    const retried = await alice.post(`${ws()}/flow-runs/${failed.id}/retry`, { from: "failed" });
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    const again = await finished(retried.body.id);
    // What the retry kept is stored under the retry's own name, not the run it copies.
    expect(step(again, "child").output).toEqual({
      stored: expect.stringContaining(`flow-runs/${retried.body.id}/`),
    });
  });

  test("an expression's failure that quotes a secret the run was given is masked in the lists too (mask2)", async () => {
    const id = await start("quoting", { apiKey: "k-live-98765" });
    const done = await finished(id);
    expect(done.status).toBe("failed");
    const listed = (await alice.get(`${ws()}/flow-runs`)).body.items.find(
      (one: Any) => one.id === id,
    );
    expect(JSON.stringify(listed)).not.toContain("k-live-98765");
    expect(JSON.stringify(done)).not.toContain("k-live-98765");
    const activity = (await alice.get(`${ws()}/activity?q=${id}`)).body;
    expect(JSON.stringify(activity)).not.toContain("k-live-98765");
  });

  test("a value the database cannot hold does not leave the run going for ever (FLW-02)", async () => {
    // The second character is an emoji: cut after two units, half of it is left.
    const done = await finished(await start("cutting", { text: "a\u{1F600}b" }));
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output.half.half).toBeTypeOf("string");
    // A NUL in what a start is given is refused, naming where, and is not a 500.
    const refused = await alice.post(`${ws()}/flow-runs`, {
      flow: "cutting",
      input: { text: "a\u0000b" },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toContain("at text");
  });

  test("a sub-flow runs as a step, and a foreach can run a flow per item", async () => {
    const parent = await finished(await start("parent", { n: 5 }));
    expect(parent.output).toEqual({ wrap: { from_child: 20 } });
    const child = await read(step(parent, "child").childFlowRunId);
    expect(child).toMatchObject({
      flow: "linear",
      status: "succeeded",
      parentFlowRunId: parent.id,
      trigger: { type: "flow" },
    });
    // Sub-flow runs are left out of the list unless asked for.
    const listed = (await alice.get(`${ws()}/flow-runs?flow=linear&limit=200`)).body.items.map(
      (r: Any) => r.id,
    );
    expect(listed).not.toContain(child.id);
    expect(
      (await alice.get(`${ws()}/flow-runs?flow=linear&limit=200&all=true`)).body.items.map(
        (r: Any) => r.id,
      ),
    ).toContain(child.id);

    const fanout = await finished(await start("fanout", { numbers: [1, 2, 3] }), 40);
    expect(fanout.output).toEqual({ done: { results: [4, 8, 12] } });
  }, 60_000);
});

describe("a flow chosen when the step runs", () => {
  test("the expression chooses one of the flows written beside it, and that flow runs", async () => {
    const chosen = await finished(await start("chooser", { which: "linear", n: 5 }));
    expect(chosen.status).toBe("succeeded");
    expect(chosen.output).toMatchObject({ wrap: { from_child: { c: { result: 20 } } } });
    expect((await read(step(chosen, "child").childFlowRunId)).flow).toBe("linear");

    // In a foreach, each item may choose.
    const fanout = await finished(
      await start("fanout-chosen", {
        jobs: [
          { flow: "linear", n: 1 },
          { flow: "linear", n: 2 },
        ],
      }),
      40,
    );
    expect(fanout.output).toEqual({ done: { results: [4, 8] } });
  }, 60_000);

  test("a flow that is not on the list is not started, whatever the data says", async () => {
    const refused = await finished(await start("chooser", { which: "parent", n: 5 }));
    expect(refused.status).toBe("failed");
    expect(step(refused, "child").error.message).toBe(
      '"flowFrom" gave "parent", which is not a flow this step may start. It may start: linear, impatient.',
    );
    expect(step(refused, "child").childFlowRunId).toBeNull();
    const notText = await finished(await start("chooser", { which: 7, n: 5 }));
    expect(step(notText, "child").error.message).toContain('"flowFrom" gave 7');
  });

  test("the list is checked when the bundle is built, like a flow named outright", async () => {
    const problems = async (node: object) => {
      const response = await alice.post(
        `${ws()}/bundles`,
        bundle("broken", (m) => [
          ...m,
          flow("bad", { start: manual, sub: node }, [["start", "sub"]]),
        ]),
      );
      expect(response.status).toBe(400);
      return (response.body.errors as { path: string; message: string }[]).map(
        (e) => `${e.path}: ${e.message}`,
      );
    };
    expect(await problems({ type: "subflow", flowFrom: "trigger.which" })).toEqual([
      "bad (flow): /body/nodes/sub/allow `flowFrom` and `allow` go together: the expression chooses, and the list says what it may choose",
    ]);
    expect(
      await problems({
        type: "subflow",
        flow: "linear",
        flowFrom: "trigger.which",
        allow: ["linear"],
      }),
    ).toEqual([
      "bad (flow): /body/nodes/sub/flowFrom name the flow with `flow`, or choose it with `flowFrom`: not both",
    ]);
    expect(await problems({ type: "subflow" })).toEqual([
      "bad (flow): /body/nodes/sub/flow a subflow names a flow, or chooses one with `flowFrom`",
    ]);
    expect(
      (
        await problems({
          type: "subflow",
          flowFrom: "trigger.which",
          allow: ["linear", "no-such-flow"],
        })
      ).join("\n"),
    ).toContain("no-such-flow");
    expect(
      (await problems({ type: "subflow", flowFrom: "trigger.which >", allow: ["linear"] }))[0],
    ).toMatch(/\/body\/nodes\/sub\/flowFrom is not a valid expression/);
  });
});

describe("starting one flow and no other", () => {
  test("a screen asks what is held on one flow, and a grant on it counts (GOV-37)", async () => {
    // The member and the binding on `linear` are made by the next test; this one makes its own.
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "flow_starter_asked",
      description: "Starts flows it is bound to.",
      permissions: ["flow_run:write"],
    });
    const member = await alice.post(`/tenants/${tenant}/members`, {
      email: "quinn@acme.example",
      name: "Quinn",
      password: PASSWORD,
    });
    const linear = (await alice.get(`${ws()}/resources/linear`)).body;
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: dev,
      resourceId: linear.id,
      principalType: "member",
      principalId: member.body.id,
      roleId: role.body.id,
    });
    const quinn = await t.signIn("quinn@acme.example", PASSWORD);
    const asked = (query: string) =>
      quinn.get(`${ws()}/allowed?permissions=flow_run:write${query}`);
    expect((await asked("")).body.allowed).toEqual([]);
    expect((await asked("&kind=flow&path=linear")).body.allowed).toEqual(["flow_run:write"]);
    expect((await asked("&kind=flow&path=parent")).body.allowed).toEqual([]);
    expect((await asked("&kind=flow&path=no-such-flow")).body.allowed).toEqual([]);
  });

  test("someone allowed to start a single flow starts it, reads how it ended, and nothing else", async () => {
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "flow_starter",
      description: "Starts flows it is bound to.",
      permissions: ["flow_run:write"],
    });
    const member = await alice.post(`/tenants/${tenant}/members`, {
      email: "petra@acme.example",
      name: "Petra",
      password: PASSWORD,
    });
    expect(member.status, JSON.stringify(member.body)).toBe(201);
    const linear = (await alice.get(`${ws()}/resources/linear`)).body;
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: dev,
      resourceId: linear.id,
      principalType: "member",
      principalId: member.body.id,
      roleId: role.body.id,
    });
    const petra = await t.signIn("petra@acme.example", PASSWORD);

    const started = await petra.post(`${ws()}/flow-runs`, { flow: "linear", input: { n: 3 } });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    // A flow she was not given, and one that does not exist, answer the same.
    expect(
      (await petra.post(`${ws()}/flow-runs`, { flow: "parent", input: { n: 1 } })).status,
    ).toBe(403);
    expect(
      (await petra.post(`${ws()}/flow-runs`, { flow: "no-such-flow", input: {} })).status,
    ).toBe(403);

    await finished(started.body.id);
    const hers = await petra.get(`${ws()}/flow-runs/${started.body.id}`);
    expect(hers.status).toBe(200);
    expect(hers.body.status).toBe("succeeded");
    expect(hers.body.output).toMatchObject({ c: { result: 12 } });
    // What each step produced is not hers to read.
    expect(hers.body.steps).toEqual([]);
    expect(
      (await alice.get(`${ws()}/flow-runs/${started.body.id}`)).body.steps.length,
    ).toBeGreaterThan(0);

    // Someone else's run does not exist for her, and neither does the list.
    const aliceRun = await start("linear", { n: 1 });
    expect((await petra.get(`${ws()}/flow-runs/${aliceRun}`)).status).toBe(403);
    expect((await petra.get(`${ws()}/flow-runs`)).status).toBe(403);
    // She may cancel what she may start: hers has ended, so it says so; another flow's is refused.
    expect((await petra.post(`${ws()}/flow-runs/${started.body.id}/cancel`)).status).toBe(409);
    const parentRun = await start("parent", { n: 1 });
    expect((await petra.post(`${ws()}/flow-runs/${parentRun}/cancel`)).status).toBe(403);
  });
});

describe("someone bound on one flow or one script reaches that one (phase 29, r-screens 6)", () => {
  test("reads, starts and re-runs the flow it was given, and nothing else", async () => {
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "one_flow_operator",
      description: "Reads, starts and re-runs the flows it is bound to.",
      permissions: ["flow:read", "flow_run:read", "flow_run:write"],
    });
    const gina = await alice.post(`/tenants/${tenant}/members`, {
      email: "gina@acme.example",
      name: "Gina",
      password: PASSWORD,
    });
    const linear = (await alice.get(`${ws()}/resources/linear`)).body;
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: dev,
      resourceId: linear.id,
      principalType: "member",
      principalId: gina.body.id,
      roleId: role.body.id,
    });
    await alice.post(`/tenants/${tenant}/members`, {
      email: "nogrant@acme.example",
      name: "No grant",
      password: PASSWORD,
    });
    const gina_ = await t.signIn("gina@acme.example", PASSWORD);
    const nogrant = await t.signIn("nogrant@acme.example", PASSWORD);

    // The flow she was given.
    const page = await gina_.get(`${ws()}/flows/linear`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect((await gina_.get(`${ws()}/flows/parent`)).status).toBe(403);

    const started = await gina_.post(`${ws()}/flow-runs`, { flow: "linear", input: { n: 3 } });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    await finished(started.body.id);
    const listed = await gina_.get(`${ws()}/flow-runs?flow=linear`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.items.some((one: Any) => one.id === started.body.id)).toBe(true);
    const run = await gina_.get(`${ws()}/flow-runs/${started.body.id}`);
    expect(run.status).toBe(200);
    expect(run.body.steps.length).toBeGreaterThan(0);
    expect((await gina_.get(`${ws()}/flow-runs/${started.body.id}/definition`)).status).toBe(200);
    expect((await gina_.get(`${ws()}/flow-runs/${started.body.id}/retry-plan`)).status).toBe(200);
    const again = await gina_.post(`${ws()}/flow-runs/${started.body.id}/retry`, {
      from: "start",
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    await finished(again.body.id);

    // Another flow, its runs, and a list of every run are not hers.
    const others = await start("parent", { n: 1 });
    await finished(others);
    expect((await gina_.get(`${ws()}/flow-runs?flow=parent`)).status).toBe(403);
    expect((await gina_.get(`${ws()}/flow-runs`)).status).toBe(403);
    expect((await gina_.get(`${ws()}/flow-runs/${others}`)).status).toBe(403);
    expect((await gina_.get(`${ws()}/flow-runs/${others}/definition`)).status).toBe(403);
    expect((await gina_.get(`${ws()}/flow-runs/${others}/retry-plan`)).status).toBe(403);
    expect((await gina_.post(`${ws()}/flow-runs/${others}/retry`, { from: "start" })).status).toBe(
      403,
    );
    expect((await gina_.post(`${ws()}/flow-runs/${others}/cancel`)).status).toBe(403);
    expect(
      (await gina_.post(`${ws()}/flow-runs`, { flow: "parent", input: { n: 1 } })).status,
    ).toBe(403);
    // Writes she was not given: the flow's drawing, a script.
    expect((await gina_.put(`${ws()}/flow-layouts/linear`, { positions: {} })).status).toBe(403);
    expect((await gina_.get(`${ws()}/runs`)).status).toBe(403);

    // Someone with no grant is refused all of it.
    for (const path of [
      `/flows/linear`,
      `/flow-runs?flow=linear`,
      `/flow-runs/${started.body.id}`,
      `/flow-runs/${started.body.id}/definition`,
      `/flow-runs/${started.body.id}/retry-plan`,
    ]) {
      expect((await nogrant.get(`${ws()}${path}`)).status, path).toBeGreaterThanOrEqual(403);
    }
    expect(
      (await nogrant.post(`${ws()}/flow-runs/${started.body.id}/retry`, { from: "start" })).status,
    ).toBeGreaterThanOrEqual(403);
    expect(
      (await nogrant.post(`${ws()}/flow-runs`, { flow: "linear", input: {} })).status,
    ).toBeGreaterThanOrEqual(403);
  });

  test("reads, runs and re-runs the script it was given, and no other", async () => {
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "one_script_operator",
      description: "Reads and runs the scripts it is bound to.",
      permissions: ["run:read", "run:write"],
    });
    const sam = await alice.post(`/tenants/${tenant}/members`, {
      email: "scripty@acme.example",
      name: "Scripty",
      password: PASSWORD,
    });
    const double = (await alice.get(`${ws()}/resources/double`)).body;
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: dev,
      resourceId: double.id,
      principalType: "member",
      principalId: sam.body.id,
      roleId: role.body.id,
    });
    const scripty = await t.signIn("scripty@acme.example", PASSWORD);
    const mine = await scripty.post(`${ws()}/runs`, { script: "double", input: { n: 2 } });
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    const theirs = await alice.post(`${ws()}/runs`, { script: "sink", input: {} });
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
    const listed = await scripty.get(`${ws()}/runs?script=double`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect((await scripty.get(`${ws()}/runs?script=sink`)).status).toBe(403);
    expect((await scripty.get(`${ws()}/runs`)).status).toBe(403);
    // Someone else's run of the script she was given, and of one she was not.
    const aliceDouble = await alice.post(`${ws()}/runs`, { script: "double", input: { n: 5 } });
    expect((await scripty.get(`${ws()}/runs/${aliceDouble.body.id}`)).status).toBe(200);
    expect((await scripty.get(`${ws()}/runs/${aliceDouble.body.id}/logs`)).status).toBe(200);
    expect((await scripty.get(`${ws()}/runs/${theirs.body.id}`)).status).toBe(403);
    expect((await scripty.get(`${ws()}/runs/${theirs.body.id}/logs`)).status).toBe(403);
    expect((await scripty.post(`${ws()}/runs/${theirs.body.id}/cancel`)).status).toBe(403);
    expect((await scripty.post(`${ws()}/runs/${theirs.body.id}/rerun`, {})).status).toBe(403);
    expect((await scripty.post(`${ws()}/runs/${aliceDouble.body.id}/rerun`, {})).status).toBe(201);
  });
});

describe("waiting", () => {
  test("a delay holds the flow until its time comes", async () => {
    const id = await start("waiting");
    const paused = await until(
      () => read(id),
      (r) => step(r, "pause")?.status === "waiting",
    );
    expect(paused.status).toBe("running");
    // It is not "running" to a person: it waits for its time.
    expect(paused.state).toBe("waiting_time");
    expect(step(paused, "pause").state).toBe("waiting_time");
    // The list counts the runs that wait for a person: a delay waits for its time (FLW-13).
    const listed = (await alice.get(`${ws()}/flows`)).body.items.find(
      (one: { path: string }) => one.path === "waiting",
    );
    expect(listed.runs.waiting).toBe(0);
    expect(Date.parse(step(paused, "pause").wakeAt)).toBeGreaterThan(Date.now() + 3000_000);
    // Whatever else is due on the instance, this flow is not: it stays where it is.
    await advanceDueFlows(t.kernel);
    expect(step(await read(id), "pause").status).toBe("waiting");

    await t.db
      .updateTable("step_run")
      .set({ wake_at: new Date(Date.now() - 1000) })
      .where("flow_run_id", "=", id)
      .where("node_id", "=", "pause")
      .execute();
    expect(await advanceDueFlows(t.kernel)).toBeGreaterThanOrEqual(1);
    expect((await read(id)).output).toEqual({ after: { done: true } });
    // The delay gave null, as its schema says.
    expect(step(await read(id), "pause").output).toBeNull();
    expect(await outputsHold(id)).toBeGreaterThanOrEqual(2);
  });

  test("a wait until a moment wakes at that moment, at once when it is past", async () => {
    const soon = await start("waiting-until", { when: new Date(Date.now() + 2000).toISOString() });
    const waiting = await until(
      () => read(soon),
      (r) => step(r, "pause")?.status === "waiting",
    );
    expect(waiting.state).toBe("waiting_time");
    expect(step(waiting, "pause").wakeAt).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await advanceDueFlows(t.kernel);
    const done = await finished(soon);
    expect(done.output).toEqual({ after: { done: true } });

    const past = await start("waiting-until", { when: "2020-01-01T00:00:00Z" });
    expect((await finished(past)).output).toEqual({ after: { done: true } });
  }, 20_000);

  test("a wait until something that is not a moment, or too far off, fails the step", async () => {
    const text = await finished(await start("waiting-until-raw", { when: "tomorrow" }));
    expect(text.status).toBe("failed");
    expect(step(text, "pause").error.message).toBe(
      'The expression for "until" must give a moment, and gave "tomorrow"',
    );
    const number = await finished(await start("waiting-until-raw", { when: 5 }));
    expect(step(number, "pause").error.message).toBe(
      'The expression for "until" must give a moment, and gave 5',
    );
    const far = await finished(
      await start("waiting-until", { when: new Date(Date.now() + 31 * 86400_000).toISOString() }),
    );
    expect(far.status).toBe("failed");
    expect(step(far, "pause").error.message).toContain("2592000 seconds");
  });

  test("an approval waits for a person, and only someone permitted may decide", async () => {
    const id = await start("approving", { id: "1001", total: 1250 }, bob);
    const waiting = await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    // Every list says the same: it waits for a person.
    expect(waiting).toMatchObject({ status: "running", state: "waiting_approval" });
    const counted = (await alice.get(`${ws()}/flows`)).body.items.find(
      (one: { path: string }) => one.path === "approving",
    );
    expect(counted.runs.waiting).toBeGreaterThanOrEqual(1);
    expect(step(waiting, "gate").state).toBe("waiting_approval");
    const listed = (await alice.get(`${ws()}/activity?state=waiting_approval`)).body;
    expect(listed.items.map((one: { id: string; state: string }) => [one.id, one.state])).toEqual([
      [id, "waiting_approval"],
    ]);
    expect(listed.stateCounts.waiting_approval).toBe(1);
    expect(
      (await alice.get(`${ws()}/activity?state=waiting`)).body.items.map(
        (one: { id: string }) => one.id,
      ),
    ).toContain(id);
    const flows = (await alice.get(`${ws()}/flows`)).body.items;
    expect(flows.find((one: { path: string }) => one.path === "approving").lastRun.state).toBe(
      "waiting_approval",
    );

    const pending = (await alice.get(`${ws()}/approvals`)).body.items;
    expect(pending).toEqual([
      expect.objectContaining({
        flowRunId: id,
        flow: "approving",
        node: "gate",
        title: "Approve the order",
        detail: { order: "1001", total: 1250 },
      }),
    ]);
    expect((await alice.get(`/tenants/${tenant}/approvals`)).body.items).toHaveLength(1);
    // The summary counts what waits, and apart from it what the caller may decide: the
    // same ones `?mine=true` lists, so the overview's count opens a queue that matches.
    for (const [who, mine] of [
      [alice, 1],
      [bob, 0],
    ] as const) {
      const summary = (await who.get(`${ws()}/summary`)).body;
      expect(summary.approvalsWaiting).toBe(1);
      expect(summary.approvalsWaitingMine).toBe(mine);
      expect((await who.get(`${ws()}/approvals?mine=true`)).body.items).toHaveLength(mine);
    }
    // The tenant's summary counts the same way: what waits, and what this caller may decide,
    // so the tenant overview's count opens a queue that matches.
    const tenantSummary = (await alice.get(`/tenants/${tenant}/summary`)).body;
    expect(tenantSummary.approvalsWaiting).toBe(1);
    expect(tenantSummary.approvalsWaitingMine).toBe(
      (await alice.get(`/tenants/${tenant}/approvals`)).body.items.length,
    );
    // `all=true` lists what waits for anyone, which the queue's read-only "others" view takes
    // less what the caller may decide.
    expect((await alice.get(`/tenants/${tenant}/approvals?all=true`)).body.items).toHaveLength(1);
    const bobSummary = await bob.get(`/tenants/${tenant}/summary`);
    if (bobSummary.status === 200 && bobSummary.body.approvalsWaiting !== null) {
      expect(bobSummary.body.approvalsWaitingMine).toBe(0);
    }
    // A developer started it, sees it, but cannot approve it.
    expect((await bob.get(`${ws()}/approvals`)).status).toBe(200);
    expect((await bob.get(`/tenants/${tenant}/approvals`)).status).toBe(403);
    expect(
      (await bob.post(`${ws()}/flow-runs/${id}/approvals/gate`, { decision: "approve" })).status,
    ).toBe(403);
    // Deciding as oneself is for a test run only, and this one ran from the deployed flow.
    expect(
      (
        await bob.post(`${ws()}/flow-runs/${id}/approvals/gate/test-decision`, {
          decision: "approve",
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, {
          decision: "approve",
          comment: "Known customer",
        })
      ).status,
    ).toBe(204);
    const done = await finished(id);
    expect(done.state).toBe("succeeded");
    expect(done.output).toEqual({ send: { sent: "1001" } });
    expect(step(done, "gate")).toMatchObject({ outputName: "approved" });
    expect(step(done, "gate").output).toEqual({
      outcome: "approved",
      approved: true,
      comment: "Known customer",
      decided_by: { type: "member", id: expect.any(String), name: expect.any(String) },
    });
    // The other two outcomes of the approval were not taken.
    expect(step(done, "refused").status).toBe("skipped");
    expect(step(done, "late").status).toBe("skipped");
    expect(await outputsHold(id)).toBeGreaterThanOrEqual(2);
    // Deciding twice is refused.
    expect(
      (await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, { decision: "reject" })).status,
    ).toBe(409);
    expect(
      (await alice.post(`${ws()}/flow-runs/${id}/approvals/start`, { decision: "approve" })).status,
    ).toBe(404);

    const audit = await alice.get(`/tenants/${tenant}/audit?action=approval.approved`);
    expect(audit.body.items[0]).toMatchObject({
      targetId: id,
      details: { node: "gate", title: "Approve the order", comment: "Known customer" },
    });
    expect((await alice.get(`${ws()}/approvals`)).body.items).toEqual([]);
  });

  test("a test run is refused for a definite type error in the flow run, not for one in another draft's flow (typegate)", async () => {
    const draft = (name: string, expression: string, revision?: number) =>
      alice.put(`${ws()}/drafts/drafted/${name}`, {
        kind: "flow",
        schemaVersion: 1,
        ...(revision ? { revision } : {}),
        body: {
          nodes: { start: manual, a: set({ x: expression }) },
          edges: [{ from: "start", to: "a" }],
        },
      });
    const first = await draft("typegate-bad", "steps.ghost.output.n");
    expect(first.status).toBe(200);
    expect((await draft("typegate-good", "'a' + 'b'")).status).toBe(200);
    const refused = await alice.post(`${ws()}/test-runs`, { flow: "drafted/typegate-bad" });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(JSON.stringify(refused.body.errors)).toContain("/body/nodes/a/values/x");
    // The checker's own fields come beside the text, so a reader need not take them from it.
    expect(refused.body.errors[0]).toMatchObject({
      flow: "drafted/typegate-bad",
      node: "a",
      field: "values/x",
      range: { start: expect.any(Number), end: expect.any(Number) },
      sentence: expect.not.stringMatching(/\(at \d+-\d+\)$/),
    });
    expect(refused.body.errors[0].message).toMatch(/\(at \d+-\d+\)$/);
    // The same fields are in what a deploy would refuse for.
    const preview = await alice.get(`${ws()}/changes/preview?paths=drafted/typegate-bad`);
    expect(preview.body.refusal.errors[0]).toMatchObject({ node: "a", field: "values/x" });
    // Fixing the draft starts it.
    expect((await draft("typegate-bad", "'a' + 'b'", first.body.revision)).status).toBe(200);
    const started = await alice.post(`${ws()}/test-runs`, { flow: "drafted/typegate-bad" });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    await alice.delete(`${ws()}/drafts/drafted/typegate-bad`);
    await alice.delete(`${ws()}/drafts/drafted/typegate-good`);
  });

  test("the person who started a test run approves its approval as themselves", async () => {
    const saved = await alice.put(`${ws()}/drafts/drafted/ask`, {
      kind: "flow",
      schemaVersion: 1,
      body: {
        nodes: {
          start: manual,
          gate: { type: "approval", title: "Try it" },
          after: set({ ok: "true" }),
        },
        edges: [
          { from: "start", to: "gate" },
          { from: "gate", to: "after", output: "approved" },
        ],
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const started = await alice.post(`${ws()}/test-runs`, { flow: "drafted/ask" });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = started.body.runId as string;
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    const decided = await alice.post(`${ws()}/flow-runs/${id}/approvals/gate/test-decision`, {
      decision: "approve",
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(204);
    expect((await finished(id)).state).toBe("succeeded");
    await alice.delete(`${ws()}/drafts/drafted/ask`);
  });

  test("a refusal takes the refused edge, and the flow reads the comment and who decided", async () => {
    const id = await start("approving", { id: "1002", total: 9000 });
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, {
      decision: "reject",
      comment: "Over the limit",
    });
    const done = await finished(id);
    expect(done.status).toBe("succeeded");
    expect(done.output).toEqual({
      refused: { why: "Over the limit", by: expect.any(String), outcome: "refused" },
    });
    expect(step(done, "send").status).toBe("skipped");
    expect(step(done, "late").status).toBe("skipped");
    // A routed refusal is a step that succeeded, by its outcome, and the lists still say rejected.
    expect(step(done, "gate")).toMatchObject({ status: "succeeded", outputName: "refused" });
    const decided = (await alice.get(`/tenants/${tenant}/approvals/decided`)).body.items as Any[];
    expect(decided.find((one) => one.flowRunId === id)).toMatchObject({
      approved: false,
      comment: "Over the limit",
    });
  });

  test("an approval nobody decides takes its timed_out edge", async () => {
    const id = await start("approving", { id: "1003", total: 1 });
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await t.db
      .updateTable("step_run")
      .set({ wake_at: new Date(Date.now() - 1000) })
      .where("flow_run_id", "=", id)
      .where("node_id", "=", "gate")
      .execute();
    await advanceDueFlows(t.kernel);
    const done = await finished(id);
    expect(done.status).toBe("succeeded");
    expect(step(done, "gate")).toMatchObject({
      status: "succeeded",
      outputName: "timed_out",
      output: { outcome: "timed_out", approved: false, comment: null, decided_by: null },
    });
    expect(step(done, "late").status).toBe("succeeded");
    expect(step(done, "send").status).toBe("skipped");
    expect(step(done, "refused").status).toBe("skipped");
  });

  test("a join after an approval's outcomes waits for the one taken, the others being dead", async () => {
    const id = await start("waiting-outcome");
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, {
      decision: "reject",
      comment: "No",
    });
    const done = await finished(id);
    expect(done.status).toBe("succeeded");
    expect(step(done, "no").status).toBe("succeeded");
    expect(step(done, "yes").status).toBe("skipped");
    expect(step(done, "late").status).toBe("skipped");
    expect(step(done, "after").status).toBe("succeeded");
  });

  test("a refusal with no refused edge fails the flow as it did, even beside an error edge", async () => {
    const id = await start("unrouted-refusal");
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, {
      decision: "reject",
      comment: "Not today",
    });
    const done = await finished(id);
    expect(done.status).toBe("failed");
    expect(done.error.message).toBe('The step "gate" failed: Rejected: Not today');
    expect(step(done, "gate")).toMatchObject({ status: "failed", outputName: "refused" });
    expect(step(done, "caught")?.status).not.toBe("succeeded");
    // The list of what was decided still says it was rejected.
    const decided = (await alice.get(`/tenants/${tenant}/approvals/decided`)).body.items as Any[];
    expect(decided.find((one) => one.flowRunId === id)).toMatchObject({ approved: false });
  });

  test("a timeout with no timed_out edge fails the flow, and takes no error edge", async () => {
    const id = await start("unrouted-refusal");
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await t.db
      .updateTable("step_run")
      .set({ wake_at: new Date(Date.now() - 1000) })
      .where("flow_run_id", "=", id)
      .where("node_id", "=", "gate")
      .execute();
    await advanceDueFlows(t.kernel);
    const done = await finished(id);
    expect(done.status).toBe("failed");
    expect(done.error.message).toBe(
      'The step "gate" failed: Nobody decided before the approval timed out.',
    );
    expect(step(done, "caught")?.status).not.toBe("succeeded");
  });

  test("a detail that cannot be worked out is a real failure, and takes the error edge", async () => {
    const id = await start("broken-detail");
    const done = await finished(id);
    expect(done.status).toBe("succeeded");
    expect(step(done, "gate").status).toBe("failed");
    expect(step(done, "caught").status).toBe("succeeded");
    expect(step(done, "send").status).toBe("skipped");
  });

  test("a format 5 bundle is read as written: an approval with only an error edge is not upgraded", async () => {
    const id = await start("error-only");
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    const definition = (await alice.get(`${ws()}/flow-runs/${id}/definition`)).body;
    expect(definition.edges).toEqual([
      { from: "start", to: "gate" },
      { from: "gate", to: "caught", error: true },
    ]);
    await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, {
      decision: "reject",
      comment: "No",
    });
    const done = await finished(id);
    expect(done.status).toBe("failed");
    expect(step(done, "caught")?.status).not.toBe("succeeded");
  });

  test("a format 4 bundle, as an older CLI built it, is read upgraded and behaves as it did", async () => {
    const flows = [
      flow(
        "old-approval",
        {
          start: manual,
          gate: { type: "approval", title: "Old", timeoutSeconds: 3600 },
          send: set({ sent: "true" }),
          caught: set({ caught: "true" }),
        },
        [
          ["start", "gate"],
          ["gate", "send"],
          ["gate", "caught", { error: true }],
        ],
      ),
      // The shape that format 5 reads as written, in format 4 stands for an old flow.
      flow(
        "old-error-only",
        {
          start: manual,
          gate: { type: "approval", title: "Old", timeoutSeconds: 3600 },
          caught: set({ caught: "true" }),
        },
        [
          ["start", "gate"],
          ["gate", "caught", { error: true }],
        ],
      ),
    ];
    const unsigned = {
      formatVersion: 4 as const,
      sdkVersion: "0.2.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: flows,
      code: "",
    };
    const old: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };
    // A bundle that says an outcome is not format 4.
    const claims = {
      ...unsigned,
      manifests: [
        flow(
          "claims",
          { start: manual, gate: { type: "approval", title: "X" }, a: set({ a: "1" }) },
          [
            ["start", "gate"],
            ["gate", "a", { output: "approved" }],
          ],
        ),
      ],
    };
    const refusedUpload = await alice.post(`${ws()}/bundles`, {
      ...claims,
      digest: bundleDigest(claims),
    });
    expect(refusedUpload.status).toBe(400);
    expect(JSON.stringify(refusedUpload.body)).toContain("format 5");
    try {
      const stored = await alice.post(`${ws()}/bundles`, old);
      expect(stored.status, JSON.stringify(stored.body)).toBeLessThan(300);
      const put = await alice.post(`${ws()}/deployments`, {
        bundleId: stored.body.id,
        allowDelete: bundle().manifests.map((one) => one.path),
      });
      expect(put.status, JSON.stringify(put.body)).toBe(201);
      const refused = await start("old-approval");
      await until(
        () => read(refused),
        (r) => step(r, "gate")?.status === "waiting",
      );
      await alice.post(`${ws()}/flow-runs/${refused}/approvals/gate`, {
        decision: "reject",
        comment: "No",
      });
      const done = await finished(refused);
      // The bundle holds the old shape, and the flow is read in the new one.
      const definition = (await alice.get(`${ws()}/flow-runs/${refused}/definition`)).body;
      expect(definition.edges).toEqual([
        { from: "start", to: "gate" },
        { from: "gate", to: "send", output: "approved" },
        { from: "gate", to: "caught", output: "refused" },
        { from: "gate", to: "caught", output: "timed_out" },
      ]);
      expect(done.status).toBe("succeeded");
      expect(step(done, "caught").status).toBe("succeeded");
      expect(step(done, "send").status).toBe("skipped");

      const approved = await start("old-approval");
      await until(
        () => read(approved),
        (r) => step(r, "gate")?.status === "waiting",
      );
      await alice.post(`${ws()}/flow-runs/${approved}/approvals/gate`, { decision: "approve" });
      const ok = await finished(approved);
      expect(step(ok, "send").status).toBe("succeeded");
      expect(step(ok, "caught").status).toBe("skipped");

      const errorOnly = await start("old-error-only");
      const upgraded = (await alice.get(`${ws()}/flow-runs/${errorOnly}/definition`)).body;
      expect(upgraded.edges).toEqual([
        { from: "start", to: "gate" },
        { from: "gate", to: "caught", output: "refused" },
        { from: "gate", to: "caught", output: "timed_out" },
      ]);
      await alice.post(`${ws()}/flow-runs/${errorOnly}/cancel`);
    } finally {
      const stored = await alice.post(`${ws()}/bundles`, bundle());
      const back = await alice.post(`${ws()}/deployments`, {
        bundleId: stored.body.id,
        allowDelete: ["old-approval", "old-error-only"],
      });
      expect(back.status, JSON.stringify(back.body)).toBe(201);
    }
  });

  test("an approval nobody decides times out and fails", async () => {
    const id = await start("impatient");
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await t.db
      .updateTable("step_run")
      .set({ wake_at: new Date(Date.now() - 1000) })
      .where("flow_run_id", "=", id)
      .where("node_id", "=", "gate")
      .execute();
    await advanceDueFlows(t.kernel);
    expect((await read(id)).error.message).toBe(
      'The step "gate" failed: Nobody decided before the approval timed out.',
    );
  });

  test("a canceled flow run is heard of by platform/flow-run-finished, as a canceled script run is", async () => {
    const id = await start("slow-flow", { ms: 20_000 });
    await until(
      () => read(id),
      (r) => step(r, "work")?.runId != null,
    );
    expect((await alice.post(`${ws()}/flow-runs/${id}/cancel`)).body.status).toBe("cancelled");
    const heard = await until(
      async () => {
        const items = (await alice.get(`${ws()}/runs?script=finished-sink&limit=100`)).body
          .items as Any[];
        for (const candidate of items.filter((r) => r.status === "succeeded")) {
          const found = (await alice.get(`${ws()}/runs/${candidate.id}`)).body;
          if (found.input.flowRunId === id) return found;
        }
        return undefined;
      },
      (found) => found !== undefined,
    );
    expect(heard.input).toMatchObject({ flowRunId: id, flow: "slow-flow", status: "cancelled" });
  });

  test("a flow run can be canceled, and its running step is canceled with it", async () => {
    const id = await start("slow-flow", { ms: 20_000 });
    const running = await until(
      () => read(id),
      (r) => step(r, "work")?.runId != null,
    );
    await until(
      async () => (await alice.get(`${ws()}/runs/${step(running, "work").runId}`)).body,
      (r) => r.status === "running",
    );
    expect((await alice.post(`${ws()}/flow-runs/${id}/cancel`)).body.status).toBe("cancelled");
    expect((await alice.get(`${ws()}/runs/${step(running, "work").runId}`)).body.status).toBe(
      "cancelled",
    );
    expect(step(await read(id), "work").status).toBe("cancelled");
    expect((await alice.post(`${ws()}/flow-runs/${id}/cancel`)).status).toBe(409);
  });
});

describe("retrying a flow run", () => {
  const soon = () => new Date(Date.now() + 1500).toISOString();
  const retry = (id: string, body: object) => alice.post(`${ws()}/flow-runs/${id}/retry`, body);

  test("from the failed step, only it and what follows run again, on the same version", async () => {
    const id = await start("retrying", { n: 21, failUntil: soon() });
    const failed = await finished(id);
    expect(failed.state).toBe("failed");
    expect(step(failed, "b").status).toBe("failed");
    expect(step(failed, "c")).toBeUndefined();

    expect((await alice.get(`${ws()}/flow-runs/${id}/retry-plan`)).body).toEqual({
      flow: "retrying",
      bundleVersion: failed.bundleVersion,
      changed: [],
      missing: [],
      kept: ["a"],
      again: ["b", "c"],
      approvalsKept: [],
    });
    // The failure was over a moment ago.
    await new Promise((resolve) => setTimeout(resolve, 1600));
    const started = await retry(id, { from: "failed" });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body).toMatchObject({ retryOf: id, bundleId: failed.bundleId });
    const done = await finished(started.body.id);
    expect(done.state).toBe("succeeded");
    // a was kept: copied with its output, not run again. c read that output.
    expect(step(done, "a")).toMatchObject({
      status: "succeeded",
      runId: null,
      output: { n: 42 },
      copiedFrom: { flowRunId: id, runId: step(failed, "a").runId },
    });
    expect(step(done, "b").runId).not.toBe(step(failed, "b").runId);
    expect(step(done, "b").copiedFrom).toBeNull();
    expect(step(done, "c").output).toEqual({ total: 42 });
    // The original says it was retried.
    expect((await read(id)).retries).toEqual([
      expect.objectContaining({ id: started.body.id, state: "succeeded" }),
    ]);
    const audit = await alice.get(`/tenants/${tenant}/audit?action=flow_run.retried`);
    expect(audit.body.items[0]).toMatchObject({
      targetId: started.body.id,
      details: { of: id, from: "failed", bundle: "original" },
    });
  });

  test("an approval already granted is kept, and not asked again", async () => {
    const id = await start("approved-then-fail", { failUntil: soon() });
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, { decision: "approve" });
    expect((await finished(id)).state).toBe("failed");
    expect((await alice.get(`${ws()}/flow-runs/${id}/retry-plan`)).body).toMatchObject({
      kept: ["gate"],
      again: ["b", "c"],
      approvalsKept: [
        {
          node: "gate",
          decidedBy: expect.any(String),
          decided: expect.stringMatching(/ decided$/),
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 1600));
    const started = await retry(id, { from: "failed" });
    const done = await finished(started.body.id);
    expect(done.state).toBe("succeeded");
    expect(step(done, "gate")).toMatchObject({
      status: "succeeded",
      output: { approved: true },
      copiedFrom: { flowRunId: id },
      // What it was asked is copied with it, as its output is.
      input: { title: "Go ahead?", detail: null },
    });
  });

  test("an approval that was refused is asked again", async () => {
    const id = await start("impatient");
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, {
      decision: "reject",
      comment: "Not this one",
    });
    expect((await finished(id)).state).toBe("failed");
    const started = await retry(id, { from: "failed" });
    const asked = await until(
      () => read(started.body.id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    expect(asked.state).toBe("waiting_approval");
    expect(step(asked, "gate").copiedFrom).toBeNull();
    await alice.post(`${ws()}/flow-runs/${asked.id}/cancel`);
  });

  test("from the start it runs whole, with new input if given; a step retry cannot change its input", async () => {
    const id = await start("retrying", { n: 1, failUntil: soon() });
    await finished(id);
    expect((await retry(id, { from: "failed", input: { n: 2 } })).status).toBe(409);
    const again = await retry(id, {
      from: "start",
      input: { n: 5, failUntil: new Date(0).toISOString() },
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const done = await finished(again.body.id);
    expect(done.state).toBe("succeeded");
    expect(step(done, "a").copiedFrom).toBeNull();
    expect(step(done, "c").output).toEqual({ total: 10 });
    // A flow run still going cannot be retried, and a succeeded one has nothing failed.
    expect((await retry(again.body.id, { from: "failed" })).status).toBe(409);
  });
});

describe("retrying on a newer version", () => {
  const soon = () => new Date(Date.now() + 1500).toISOString();
  const retry = (id: string, body: object) => alice.post(`${ws()}/flow-runs/${id}/retry`, body);
  /** The bundle with the "retrying" flow's node changed, uploaded and not made active. */
  async function uploadWith(
    node: string,
    changed: object,
  ): Promise<{ id: string; version: number }> {
    const uploaded = await alice.post(
      `${ws()}/bundles`,
      bundle("one", (manifests) =>
        manifests.map((one) =>
          one.kind === "flow" && one.path === "retrying"
            ? {
                ...one,
                body: {
                  ...one.body,
                  nodes: { ...(one.body.nodes as Record<string, object>), [node]: changed },
                },
              }
            : one,
        ),
      ),
    );
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    return { id: uploaded.body.id, version: uploaded.body.version };
  }

  test("from the failed step on a fix: what is kept stays, the rest runs on the fix", async () => {
    const id = await start("retrying", { n: 4, failUntil: soon() });
    const failed = await finished(id);
    expect(failed.state).toBe("failed");
    // Only c changes in the fix: a is kept as it was.
    const fix = await uploadWith("c", set({ total: "steps.a.output.n + 1.0" }));
    const plan = (await alice.get(`${ws()}/flow-runs/${id}/retry-plan?bundle=${fix.id}`)).body;
    expect(plan).toMatchObject({ bundleVersion: fix.version, changed: [], kept: ["a"] });
    await new Promise((resolve) => setTimeout(resolve, 1600));
    const started = await retry(id, { from: "failed", bundleId: fix.id });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.bundleId).toBe(fix.id);
    const done = await finished(started.body.id);
    expect(
      done.state,
      JSON.stringify(done.steps.map((one: Any) => [one.node, one.status, one.error])),
    ).toBe("succeeded");
    expect(step(done, "a").copiedFrom).toMatchObject({ flowRunId: id });
    expect(step(done, "c").output).toEqual({ total: 9 });
  });

  test("a fix that changes a step the retry would keep is refused, naming it", async () => {
    const id = await start("retrying", { n: 2, failUntil: soon() });
    await finished(id);
    const changed = await uploadWith("a", run("double", "{'n': trigger.n + 1}"));
    expect(
      (await alice.get(`${ws()}/flow-runs/${id}/retry-plan?bundle=${changed.id}`)).body.changed,
    ).toEqual(["a"]);
    const refused = await retry(id, { from: "failed", bundleId: changed.id });
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toContain("(a)");
  });
});

describe("events and triggers", () => {
  test("a flow with several triggers: each one walks only its own part of the graph", async () => {
    const byHand = await finished(await start("many-triggers"));
    expect(byHand.output).toEqual({ hand_path: { via: "hand" } });
    expect(byHand.steps.map((s: Any) => s.node).sort()).toEqual(["by_hand", "hand_path"]);

    const detail = (await alice.get(`${ws()}/flows/many-triggers`)).body;
    expect(detail.triggers.map((x: Any) => [x.node, x.type]).sort()).toEqual([
      ["by_event", "event"],
      ["by_hook", "webhook"],
      ["nightly", "schedule"],
    ]);
    const hook = detail.triggers.find((x: Any) => x.type === "webhook");
    expect(
      (await bob.get(`${ws()}/flows/many-triggers`)).body.triggers.find(
        (x: Any) => x.type === "webhook",
      ).url,
    ).toBeNull();

    const delivered = await t.anonymous.post(new URL(hook.url).pathname.replace("/api/v1", ""), {
      name: "Ada",
    });
    expect(delivered.status).toBe(202);
    const byHook = await finished(delivered.body.runId);
    expect(byHook).toMatchObject({
      triggerNode: "by_hook",
      trigger: { type: "webhook", trigger: "many-triggers#by_hook" },
      output: { hook_path: { via: "hook", name: "Ada" } },
    });

    // A flow's own schedule can be fired now, from its page, by its node.
    const fired = await alice.post(`${ws()}/schedule-firings`, {
      path: "many-triggers",
      node: "nightly",
    });
    expect(fired.status, JSON.stringify(fired.body)).toBe(201);
    expect(fired.body.kind).toBe("flow");
    // Fired by hand, the run was due when it was asked for.
    const asked = Date.now();
    const firedRun = await finished(fired.body.id);
    expect(firedRun).toMatchObject({
      triggerNode: "nightly",
      output: { night_path: { via: "schedule" } },
    });
    expect(Math.abs(Date.parse(firedRun.output.night_path.due) - asked)).toBeLessThan(60_000);

    // Paused past its time, the schedule fires once when resumed, and its run is given the time it
    // was due, not the time it started.
    const night = new Date(detail.triggers.find((x: Any) => x.type === "schedule").nextFireAt);
    expect(night.getUTCHours()).toBe(2);
    await t.kernel.db
      .updateTable("workspace")
      .set({ triggers_paused: true })
      .where("id", "=", dev)
      .execute();
    expect(await fireDueSchedules(t.kernel, new Date(night.getTime() + 1000))).toBe(0);
    await t.kernel.db
      .updateTable("workspace")
      .set({ triggers_paused: false })
      .where("id", "=", dev)
      .execute();
    expect(await fireDueSchedules(t.kernel, new Date(night.getTime() + 3 * 3600_000))).toBe(1);
    const scheduled = await until(
      async () => (await alice.get(`${ws()}/flow-runs?flow=many-triggers`)).body.items,
      (items) => items.some((r: Any) => r.triggerNode === "nightly" && r.id !== fired.body.id),
    );
    const late = await finished(
      scheduled.find((r: Any) => r.triggerNode === "nightly" && r.id !== fired.body.id).id,
    );
    expect(late.output).toEqual({
      night_path: {
        via: "schedule",
        due: night.toISOString(),
        day_before: new Date(night.getTime() - 86_400_000).toISOString(),
      },
    });
  });

  test("publishing an event starts every subscriber once, and a filter decides who hears it", async () => {
    const small = await alice.post(`${ws()}/events`, {
      name: "orders/placed",
      payload: { id: "o-1", total: 20 },
    });
    // The flow listens to every order. The script trigger only to large ones.
    expect(small.body).toMatchObject({ started: 1 });
    const large = await alice.post(`${ws()}/events`, {
      name: "orders/placed",
      payload: { id: "o-2", total: 900 },
    });
    expect(large.body).toMatchObject({ started: 2 });

    const flows = await until(
      async () =>
        (await alice.get(`${ws()}/flow-runs?flow=many-triggers&limit=50`)).body.items.filter(
          (r: Any) => r.triggerNode === "by_event",
        ),
      (items) => items.length === 2 && items.every((r: Any) => r.status !== "running"),
    );
    expect(flows.map((r: Any) => r.trigger.eventId).sort()).toEqual(
      [small.body.id, large.body.id].sort(),
    );
    expect(
      (await read(flows.find((r: Any) => r.trigger.eventId === large.body.id).id)).output,
    ).toEqual({ event_path: { via: "event", order: "o-2" } });

    const sinks = (await alice.get(`${ws()}/runs?script=sink`)).body.items.filter(
      (r: Any) => r.trigger.type === "event" && r.trigger.event === "orders/placed",
    );
    expect(sinks).toHaveLength(1);
    expect(sinks[0].trigger).toMatchObject({
      event: "orders/placed",
      eventId: large.body.id,
      depth: 1,
    });

    const listed = (await alice.get(`${ws()}/events?name=orders/placed`)).body.items;
    expect(listed.map((e: Any) => e.payload.id)).toEqual(["o-2", "o-1"]);
    expect(listed[0].source).toMatchObject({ type: "api" });
  });

  test("an event is listed as the run it started shows it: masked by key name", async () => {
    const sent = await alice.post(`${ws()}/events`, {
      name: "orders/placed",
      payload: { id: "o-3", total: 5, apiKey: "k-live-98765", password: "hunter22" },
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const listed = (await alice.get(`${ws()}/events?id=${sent.body.id}`)).body.items;
    expect(JSON.stringify(listed)).not.toContain("k-live-98765");
    expect(listed[0].payload).toEqual({
      id: "o-3",
      total: 5,
      apiKey: "[redacted]",
      password: "[redacted]",
    });
  });

  test("the flow run an event started shows its input and trigger masked by the event's schema", async () => {
    const sent = await alice.post(`${ws()}/events`, {
      name: "orders/placed",
      payload: { id: "o-4", total: 5, card: "4111-2468-0000" },
    });
    const runs = await until(
      async () =>
        (await alice.get(`${ws()}/flow-runs?flow=many-triggers&limit=50`)).body.items.filter(
          (r: Any) => r.trigger.eventId === sent.body.id,
        ),
      (items) => items.length === 1,
    );
    const run = (await alice.get(`${ws()}/flow-runs/${runs[0].id}`)).body;
    expect(JSON.stringify(run)).not.toContain("4111-2468-0000");
    expect(run.input.card).toBe("[redacted]");
  });

  test("the flow run page and the approval queue hold what a step was served, wherever it turns up", async () => {
    const id = await start("leaks", { say: LEAK_VALUE });
    const waiting = await until(
      async () => (await alice.get(`${ws()}/approvals`)).body.items,
      (items) => items.some((one: Any) => one.flowRunId === id),
    );
    const page = await read(id);
    const queue = (await alice.get(`/tenants/${tenant}/approvals`)).body;
    const everything = JSON.stringify([page, waiting, queue]);
    await alice.post(`${ws()}/flow-runs/${id}/cancel`, {});
    expect(everything).not.toContain(LEAK_VALUE);
    expect(step(page, "show").output.echo).toBe("[redacted]");
    expect(step(page, "show").input.say).toBe("[redacted]");
    expect(waiting.find((one: Any) => one.flowRunId === id).detail).toBe("Sent [redacted] on");
  });

  test("a payload that breaks the schema, an unknown event and a platform name are refused", async () => {
    const wrong = await alice.post(`${ws()}/events`, {
      name: "orders/placed",
      payload: { id: "o-3" },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.errors).toEqual([
      { path: "/payload", message: "must have required property 'total'" },
    ]);
    expect(
      (await alice.post(`${ws()}/events`, { name: "orders/unknown", payload: {} })).status,
    ).toBe(404);
    expect(
      (await alice.post(`${ws()}/events`, { name: "platform/run-failed", payload: {} })).status,
    ).toBe(400);
  });

  test("a script publishes the events it declared, and no others", async () => {
    const before = (await alice.get(`${ws()}/events?name=orders/placed`)).body.items.length;
    const publish = (event: string) =>
      alice.post(`${ws()}/runs`, {
        script: "publisher",
        input: { event, payload: { id: "o-9", total: 150 } },
      });
    const ended = (id: string) =>
      until(
        async () => (await alice.get(`${ws()}/runs/${id}`)).body,
        (r) => r.status !== "queued" && r.status !== "running",
      );
    const ok = await ended((await publish("orders/placed")).body.id);
    expect(ok.status).toBe("succeeded");
    const after = (await alice.get(`${ws()}/events?name=orders/placed`)).body.items;
    expect(after).toHaveLength(before + 1);
    expect(after[0].source).toEqual({ type: "script", id: ok.id });

    const denied = await ended((await publish("orders/secret")).body.id);
    expect(denied.status).toBe("failed");
    expect(denied.error.message).toContain('a declared use of the event "orders/secret"');
  });

  test("the events log is narrowed by time, name, source and what each one started", async () => {
    // A run of the publisher: an event from a script, which the flow listens for.
    const run = (
      await alice.post(`${ws()}/runs`, {
        script: "publisher",
        input: { event: "orders/placed", payload: { id: "o-log", total: 150 } },
      })
    ).body.id;
    await until(
      async () => (await alice.get(`${ws()}/runs/${run}`)).body,
      (r) => r.status === "succeeded",
    );
    // An event nothing listens for, from a week ago, from Volvel itself.
    const old = new Date(Date.now() - 7 * 86_400_000);
    // Its ID is new, so it is on the first page however many events the suite made before.
    const quiet = newId();
    await t.db
      .insertInto("event")
      .values({
        id: quiet,
        tenant_id: tenant,
        workspace_id: dev,
        name: "platform/nobody-listens",
        payload: JSON.stringify({}),
        source_type: "platform",
        source_id: null,
        occurred_at: old,
      })
      .execute();
    const ids = async (query: string) =>
      (await alice.get(`${ws()}/events?limit=200&${query}`)).body.items.map((e: Any) => e.id);
    const fromScript = (await alice.get(`${ws()}/events?run=${run}`)).body.items[0].id;

    expect(await ids("source=script")).toContain(fromScript);
    expect(await ids("source=script")).not.toContain(quiet);
    expect(await ids("source=platform")).toContain(quiet);
    expect(await ids("script=publisher")).toContain(fromScript);
    expect(await ids("script=sink")).toEqual([]);
    // A part of the name, in any case.
    expect(await ids("q=NOBODY")).toEqual([quiet]);
    // The window.
    const day = new Date(Date.now() - 86_400_000).toISOString();
    expect(await ids(`from=${day}`)).toContain(fromScript);
    expect(await ids(`from=${day}`)).not.toContain(quiet);
    expect(await ids(`to=${day}`)).toContain(quiet);
    expect(await ids(`to=${day}`)).not.toContain(fromScript);
    // What each started: the flow listens for orders/placed, and nothing for the other.
    await until(
      () => ids("started=run"),
      (found) => found.includes(fromScript),
    );
    expect(await ids("started=run")).not.toContain(quiet);
    expect(await ids("started=none")).toContain(quiet);
    expect(await ids("started=none")).not.toContain(fromScript);
    // An event that started nothing, but that a trigger listens for, is not "nothing listens".
    const deep = await t.db.transaction().execute((trx) =>
      publishEvent(t.kernel, trx, {
        tenantId: tenant,
        workspaceId: dev,
        name: "orders/placed",
        payload: { id: "deep-log", total: 1 },
        source: { type: "api" },
        depth: 10,
      }),
    );
    expect(await ids("started=none")).not.toContain(deep.event.id);
    expect(await ids("started=run")).not.toContain(deep.event.id);
    // Rows are never merged: each event is its own row.
    const all = (await alice.get(`${ws()}/events?limit=200`)).body.items;
    expect(new Set(all.map((e: Any) => e.id)).size).toBe(all.length);
    await t.db.deleteFrom("event").where("id", "=", quiet).execute();
  });

  test("a publish that rolls back starts nothing", async () => {
    const count = async () =>
      (await alice.get(`${ws()}/events?name=orders/placed&limit=200`)).body.items.length;
    const runs = async () =>
      (await alice.get(`${ws()}/flow-runs?flow=many-triggers&limit=200`)).body.items.length;
    const [events, flows] = [await count(), await runs()];
    await expect(
      t.db.transaction().execute(async (trx) => {
        await publishEvent(t.kernel, trx, {
          tenantId: tenant,
          workspaceId: dev,
          name: "orders/placed",
          payload: { id: "o-x", total: 1 },
          source: { type: "api" },
        });
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    expect([await count(), await runs()]).toEqual([events, flows]);
  });

  test("an event too deep in a chain of events is stored but starts nothing", async () => {
    const published = await t.db.transaction().execute((trx) =>
      publishEvent(t.kernel, trx, {
        tenantId: tenant,
        workspaceId: dev,
        name: "orders/placed",
        payload: { id: "deep", total: 999 },
        source: { type: "api" },
        depth: 10,
      }),
    );
    expect(published.started).toEqual([]);
    expect((await alice.get(`${ws()}/events?name=orders/placed`)).body.items[0].payload.id).toBe(
      "deep",
    );
  });

  test("a platform event whose payload breaks its schema is refused, and one that fits is not", async () => {
    const base = {
      tenantId: tenant,
      workspaceId: dev,
      sourceId: "test",
      depth: 0,
    };
    await expect(
      publishPlatformEvent(t.kernel, {
        ...base,
        name: "platform/run-failed",
        payload: { runId: "r1" },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      publishPlatformEvent(t.kernel, {
        ...base,
        name: "platform/deployment-created",
        payload: { deploymentId: "d1", bundleVersion: "3" },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      publishPlatformEvent(t.kernel, {
        ...base,
        name: "platform/deployment-created",
        payload: { deploymentId: "d1", bundleVersion: 3 },
      }),
    ).resolves.toBeUndefined();
  });

  test("the platform's own events reach their subscribers", async () => {
    const failing = (await alice.post(`${ws()}/runs`, { script: "risky", input: { fail: true } }))
      .body.id;
    // Other runs have failed in this suite too, each with its own event. Find the one for this run.
    const detail = await until(
      async () => {
        const heard = (await alice.get(`${ws()}/runs?script=sink&limit=100`)).body.items.filter(
          (r: Any) => r.trigger.event === "platform/run-failed" && r.status === "succeeded",
        );
        for (const candidate of heard) {
          const found = (await alice.get(`${ws()}/runs/${candidate.id}`)).body;
          if (found.input.runId === failing) return found;
        }
        return undefined;
      },
      (found) => found !== undefined,
    );
    expect(detail.input).toMatchObject({
      runId: failing,
      script: "risky",
      error: "The ERP said no",
    });
    expect(detail.trigger).toMatchObject({ type: "event", event: "platform/run-failed" });
    // Nothing listens for runs that succeed, so no such event is stored.
    expect((await alice.get(`${ws()}/events?name=platform/run-succeeded`)).body.items).toEqual([]);
  });

  test("one event says how any run ended, a canceled one too, and the two older events stay", async () => {
    const heardOf = async (runId: string) =>
      until(
        async () => {
          const heard = (
            await alice.get(`${ws()}/runs?script=finished-sink&limit=100`)
          ).body.items.filter((r: Any) => r.status === "succeeded");
          for (const candidate of heard) {
            const found = (await alice.get(`${ws()}/runs/${candidate.id}`)).body;
            if (found.input.runId === runId) return found;
          }
          return undefined;
        },
        (found) => found !== undefined,
      );
    const failing = (await alice.post(`${ws()}/runs`, { script: "risky", input: { fail: true } }))
      .body.id;
    expect((await heardOf(failing))?.input).toMatchObject({
      runId: failing,
      script: "risky",
      status: "failed",
      error: "The ERP said no",
    });
    const slow = (await alice.post(`${ws()}/runs`, { script: "slow", input: { ms: 1500 } })).body
      .id;
    expect((await alice.post(`${ws()}/runs/${slow}/cancel`)).body.status).toBe("cancelled");
    expect((await heardOf(slow))?.input).toMatchObject({
      runId: slow,
      script: "slow",
      status: "cancelled",
    });
  });
});

describe("durability", () => {
  const runsOf = async (flowRunId: string) =>
    (
      await t.db
        .selectFrom("run")
        .select(["step_node", "id"])
        .where("flow_run_id", "=", flowRunId)
        .execute()
    )
      .map((r) => r.step_node)
      .sort();

  test("a flow run that was started when the control plane stopped is picked up when it starts again", async () => {
    // The run is committed, and then nothing advances it: the process is gone.
    const started = await t.db.transaction().execute((trx) =>
      startFlowRun(t.kernel, trx, {
        tenantId: tenant,
        workspaceId: dev,
        flow: "linear",
        input: { n: 1 },
        trigger: { type: "manual" },
        startedBy: { type: "system", id: null },
      }),
    );
    await sleep(500);
    expect((await read(started.flowRun.id)).steps.map((s: Any) => s.node)).toEqual(["start"]);
    // On start, the control plane looks for flow runs with something to do.
    expect(await advanceDueFlows(t.kernel)).toBeGreaterThanOrEqual(1);
    expect((await finished(started.flowRun.id)).output).toEqual({ c: { result: 4, label: "one" } });
    expect(await runsOf(started.flowRun.id)).toEqual(["a", "b"]);
  });

  test("a step that finished while nothing was watching is noticed, and no step runs twice", async () => {
    const id = await start("slow-flow", { ms: 20_000 });
    const running = await until(
      () => read(id),
      (r) => step(r, "work")?.runId != null,
    );
    const runId = step(running, "work").runId;
    await until(
      async () => (await alice.get(`${ws()}/runs/${runId}`)).body,
      (r) => r.status === "running",
    );
    // The step's result reaches the database, and the control plane dies before acting on it.
    await t.db
      .updateTable("run")
      .set({
        status: "succeeded",
        output: JSON.stringify({ label: "recorded" }),
        finished_at: new Date(),
      })
      .where("id", "=", runId)
      .execute();
    expect(step(await read(id), "work").status).toBe("running");

    expect(await advanceDueFlows(t.kernel)).toBe(1);
    const done = await read(id);
    expect(done).toMatchObject({
      status: "succeeded",
      output: { after: { label: "recorded", version: "one" } },
    });
    // Advancing again, any number of times, changes nothing and starts nothing.
    await advanceDueFlows(t.kernel);
    await advanceDueFlows(t.kernel);
    expect(await runsOf(id)).toEqual(["work"]);
    expect((await read(id)).steps).toHaveLength(3);
  });

  test("a flow run in progress finishes on the bundle it started with", async () => {
    const id = await start("slow-flow", { ms: 2500 });
    await until(
      () => read(id),
      (r) => step(r, "work")?.runId != null,
    );
    expect((await deploy(bundle("two"))).status).toBe(201);
    const done = await finished(id);
    expect(done.output).toEqual({ after: { label: "one", version: "one" } });
    expect((await finished(await start("slow-flow", { ms: 10 }))).output).toEqual({
      after: { label: "two", version: "two" },
    });
  }, 60_000);
});

describe("layout, isolation and guards", () => {
  test("moving nodes saves their positions and changes nothing about the flow", async () => {
    const before = (await alice.get(`${ws()}/flows/linear`)).body;
    expect(before.layout).toEqual({});
    expect(Object.keys(before.nodes).sort()).toEqual(["a", "b", "c", "start"]);
    const saved = await alice.put(`${ws()}/flow-layouts/linear`, {
      positions: { a: { x: 120, y: 40 }, gone: { x: 1, y: 1 } },
    });
    expect(saved.status).toBe(204);
    const after = (await alice.get(`${ws()}/flows/linear`)).body;
    expect(after.layout).toEqual({ a: { x: 120, y: 40 } });
    expect(after.version).toBe(before.version);
    expect((await alice.get(`${ws()}/resources/linear`)).body.version).toBe(before.version);
    expect((await bob.put(`${ws()}/flow-layouts/linear`, { positions: {} })).status).toBe(403);
    expect((await alice.put(`${ws()}/flow-layouts/nope`, { positions: {} })).status).toBe(404);
  });

  test("the flow editor's two reads: a flow that is not deployed, one renamed, and a person who may read only the resource", async () => {
    const answers = async (who: typeof alice, path: string) => ({
      resource: (await who.get(`${ws()}/resources/${path}`)).status,
      flow: (await who.get(`${ws()}/flows/${path}`)).status,
    });
    expect(await answers(alice, "nope")).toEqual({ resource: 404, flow: 404 });
    expect(await answers(alice, "cutting")).toEqual({ resource: 200, flow: 200 });

    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "resource_reader",
      permissions: ["resource:read"],
    });
    const reader = await alice.post(`/tenants/${tenant}/members`, {
      email: "reader@acme.example",
      name: "Reader",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: dev,
      principalType: "member",
      principalId: reader.body.id,
      roleId: role.body.id,
    });
    const reader_ = await t.signIn("reader@acme.example", PASSWORD);
    expect(await answers(reader_, "cutting")).toEqual({ resource: 200, flow: 403 });

    // Renamed: the resource is found by the path it had, and says the one it has. The flow is not.
    const moved = await deploy(
      bundle("renamed-flow", (m) =>
        m.map((one) =>
          one.kind === "flow" && one.path === "cutting"
            ? { ...one, path: "cutting-renamed", key: "cutting" }
            : one,
        ),
      ),
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(201);
    expect(await answers(alice, "cutting")).toEqual({ resource: 200, flow: 404 });
    expect((await alice.get(`${ws()}/resources/cutting`)).body.path).toBe("cutting-renamed");
    expect(await answers(alice, "cutting-renamed")).toEqual({ resource: 200, flow: 200 });
    expect((await deploy(bundle())).status).toBe(201);
  });

  test("the flow list shows each flow with its triggers and latest run", async () => {
    const flows = (await alice.get(`${ws()}/flows`)).body.items;
    const many = flows.find((f: Any) => f.path === "many-triggers");
    expect(many).toMatchObject({
      nodeCount: 8,
      triggers: ["event", "manual", "schedule", "webhook"],
    });
    // A schedule's cron line, for the list to say as a sentence; a UTC one names no zone (#860).
    expect(many.starts).toContainEqual({ type: "schedule", detail: "0 2 * * *" });
    expect(many.lastRun.status).toBe("succeeded");
  });

  test("another tenant sees none of it", async () => {
    for (const path of ["flows", "flow-runs", "approvals", "events", "flows/linear"]) {
      expect((await other.get(`${ws()}/${path}`)).status, path).toBe(404);
    }
    expect((await other.post(`${ws()}/flow-runs`, { flow: "linear" })).status).toBe(404);
    expect((await other.get(`/tenants/${otherTenant}/approvals`)).body.items).toEqual([]);
  });

  test("flow runs are cancelled in bulk only as asked: nothing older than a month runs here", async () => {
    // The bulk cancel itself is tested in trigger-limits.test.ts; here it must touch nothing.
    const done = await alice.post(`${ws()}/flow-runs/cancel`, { olderThanSeconds: 30 * 24 * 3600 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toEqual({ cancelled: 0, more: false });
  });

  test("every change by a principal left an audit entry, and every such route was exercised", () => {
    expect(t.unaudited, JSON.stringify(t.unaudited)).toEqual([]);
    const flows = /\/(flow-runs|flow-layouts|events)(\/|$)/;
    expect(t.unexercised((route) => flows.test(route) && !route.includes("/worker/"))).toEqual([]);
  });
});

describe("schedules that start flows", () => {
  test("a schedule starts a flow from its manual trigger, can skip while its run goes, and can fire now", async () => {
    const schedules = (manifests: BundleManifest[]) => [
      ...manifests,
      manifest("schedule", "typed-hourly", {
        flow: "typed",
        cron: "15 * * * *",
        timezone: "Europe/London",
        input: { sku: "A", quantity: 2 },
      }),
      manifest("schedule", "waiting-hourly", {
        flow: "waiting",
        cron: "0 * * * *",
        overlap: "skip",
      }),
    ];
    const deployed = await deploy(bundle("sched", schedules));
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

    const triggers = (await alice.get(`${ws()}/triggers`)).body.items as Any[];
    const typed = triggers.find((x) => x.path === "typed-hourly");
    expect(typed).toMatchObject({ targetKind: "flow", script: "typed", overlap: "allow" });
    // The preview is worked out as the scheduler works it out.
    const preview = await alice.get(
      `${ws()}/schedule-preview?cron=${encodeURIComponent("15 * * * *")}&timezone=Europe/London`,
    );
    expect(preview.body.times).toHaveLength(5);
    expect(preview.body.times[0]).toBe(typed.nextFireAt);
    const refused = await alice.get(`${ws()}/schedule-preview?cron=nope`);
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0].message).toContain('"nope" is not a usable cron expression');

    // At its time it starts the flow from its manual trigger, with its input.
    expect(
      await fireDueSchedules(t.kernel, new Date(new Date(typed.nextFireAt).getTime() + 1000)),
    ).toBeGreaterThanOrEqual(1);
    const runs = await until(
      async () => (await alice.get(`${ws()}/flow-runs?flow=typed`)).body.items as Any[],
      (items) => items.some((r) => r.trigger?.type === "schedule"),
    );
    const scheduled = await finished(runs.find((r) => r.trigger?.type === "schedule").id);
    expect(scheduled).toMatchObject({
      status: "succeeded",
      triggerNode: "start",
      trigger: { type: "schedule", trigger: "typed-hourly" },
    });

    // Fire now: one run, said to be by hand, and the next time stays where it was.
    const nextOf = async () =>
      (await alice.get(`${ws()}/triggers`)).body.items.find((x: Any) => x.path === "typed-hourly")
        .nextFireAt;
    const before = await nextOf();
    const fired = await alice.post(`${ws()}/schedule-firings`, { path: "typed-hourly" });
    expect(fired.status, JSON.stringify(fired.body)).toBe(201);
    expect(fired.body.kind).toBe("flow");
    expect((await finished(fired.body.id)).trigger).toMatchObject({
      type: "schedule",
      manual: true,
    });
    expect(await nextOf()).toBe(before);
    expect((await alice.post(`${ws()}/schedule-firings`, { path: "nothing" })).status).toBe(404);

    // Skip: while the run it started waits, the next time starts nothing, and says so.
    const waiting = triggers.find((x) => x.path === "waiting-hourly");
    expect(waiting.overlap).toBe("skip");
    const first = new Date(new Date(waiting.nextFireAt).getTime() + 1000);
    await fireDueSchedules(t.kernel, first);
    const going = (await alice.get(`${ws()}/flow-runs?flow=waiting`)).body.items.filter(
      (r: Any) => r.trigger?.type === "schedule",
    );
    expect(going).toHaveLength(1);
    await fireDueSchedules(t.kernel, new Date(first.getTime() + 3600_000));
    expect(
      (await alice.get(`${ws()}/flow-runs?flow=waiting`)).body.items.filter(
        (r: Any) => r.trigger?.type === "schedule",
      ),
    ).toHaveLength(1);
    const skipped = (await alice.get(`${ws()}/triggers`)).body.items.find(
      (x: Any) => x.path === "waiting-hourly",
    );
    expect(skipped.lastSkippedAt).toEqual(expect.any(String));
    expect(skipped.lastRun).toMatchObject({ kind: "flow", id: going[0].id });
    await alice.post(`${ws()}/flow-runs/${going[0].id}/cancel`, {});
  });

  test("a schedule cannot start a flow with no manual trigger, nor name both a script and a flow", async () => {
    const hookOnly = flow(
      "hook-only",
      { hook: { type: "trigger", trigger: { type: "webhook" } }, done: set({ x: "1" }) },
      [["hook", "done"]],
    );
    const noManual = await deploy(
      bundle("sched", (m) => [
        ...m,
        hookOnly,
        manifest("schedule", "bad", { flow: "hook-only", cron: "0 * * * *" }),
      ]),
    );
    expect(noManual.status).toBe(400);
    expect(JSON.stringify(noManual.body)).toContain("has no manual trigger");
    const both = await deploy(
      bundle("sched", (m) => [
        ...m,
        manifest("schedule", "both", { flow: "typed", script: "double", cron: "0 * * * *" }),
      ]),
    );
    expect(both.status).toBe(400);
  });
});

describe("who decides an approval, and what an idempotency key stands for", () => {
  /** The production workspace the first test makes, with the flow `gated` deployed. */
  let at = "";
  test("a deployed flow's approvals are decided only by its approvers", async () => {
    const prod = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "main-prod",
        name: "Prod",
        type: "production",
      })
    ).body.id as string;
    at = `/tenants/${tenant}/workspaces/${prod}`;
    const member = (await alice.get(`/tenants/${tenant}/members`)).body.items.find(
      (one: Any) => one.email === "bob@acme.example",
    );
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: prod,
      principalType: "member",
      principalId: member.id,
      roleId: roles.developer,
    });
    const manifests = [
      flow(
        "gated",
        {
          start: manual,
          hook: { type: "trigger", trigger: { type: "webhook" } },
          gate: { type: "approval", title: "Pay the supplier" },
          paid: set({ paid: "true" }),
        },
        [
          ["start", "gate"],
          ["hook", "gate"],
          ["gate", "paid", { output: "approved" }],
        ],
      ),
    ];
    const unsigned = {
      formatVersion: formatFor(1, manifests),
      sdkVersion: "0.2.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests,
      code: "",
    };
    const uploaded = await alice.post(`${at}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned),
    });
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const live = await alice.post(`${at}/deployments`, { bundleId: uploaded.body.id });
    expect(live.status, JSON.stringify(live.body)).toBe(201);

    const waitingAt = async (id: string) =>
      until(
        async () => (await alice.get(`${at}/flow-runs/${id}`)).body as Any,
        (r) => step(r, "gate")?.status === "waiting",
      );
    // A developer runs the deployed flow from the test route: it is an ordinary run of it.
    const tried = await bob.post(`${at}/test-runs`, { flow: "gated", input: {} });
    expect(tried.status, JSON.stringify(tried.body)).toBe(201);
    const id = tried.body.runId as string;
    const waiting = await waitingAt(id);
    expect(waiting.trigger.draft).not.toBe(true);
    expect(
      (await bob.post(`${at}/flow-runs/${id}/approvals/gate`, { decision: "approve" })).status,
    ).toBe(403);
    expect(
      (
        await bob.post(`${at}/flow-runs/${id}/approvals/gate/test-decision`, {
          decision: "approve",
        })
      ).status,
    ).toBe(409);
    // Tested again from the approval, it is the same.
    const again = await bob.post(`${at}/test-runs`, {
      flow: "gated",
      testFrom: { flowRunId: id, node: "gate" },
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    {
      const second = again.body.runId as string;
      expect((await waitingAt(second)).trigger.draft).not.toBe(true);
      expect(
        (
          await bob.post(`${at}/flow-runs/${second}/approvals/gate/test-decision`, {
            decision: "approve",
          })
        ).status,
      ).toBe(409);
      await alice.post(`${at}/flow-runs/${second}/cancel`, {});
    }
    // Its approver decides it.
    expect(
      (await alice.post(`${at}/flow-runs/${id}/approvals/gate`, { decision: "approve" })).status,
    ).toBe(204);
    expect(
      (
        await until(
          async () => (await alice.get(`${at}/flow-runs/${id}`)).body as Any,
          (r) => r.status !== "running",
        )
      ).status,
    ).toBe("succeeded");
  });

  test("outside a dev workspace a test run starts only at the manual trigger", async () => {
    expect(at).not.toBe("");
    const fromHook = await bob.post(`${at}/test-runs`, {
      flow: "gated",
      triggerNode: "hook",
      input: {},
    });
    expect(fromHook.status, JSON.stringify(fromHook.body)).toBe(409);
    expect(fromHook.body.detail).toMatch(/manual trigger/);
    const fromStart = await bob.post(`${at}/test-runs`, { flow: "gated", input: {} });
    expect(fromStart.status, JSON.stringify(fromStart.body)).toBe(201);
    await alice.post(`${at}/flow-runs/${fromStart.body.runId}/cancel`, {});
  });

  test("a caller's key never stands in for a flow step or a schedule", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    // A step's own key, sent by a caller before the step starts, is refused.
    const id = await start("approved-then-fail", { failUntil: past }, bob);
    await until(
      () => read(id),
      (r) => step(r, "gate")?.status === "waiting",
    );
    const early = await bob.post(`${ws()}/runs`, {
      script: "risky",
      input: { fail: false },
      idempotencyKey: `flow:${id}:b:`,
    });
    expect(early.status).toBe(400);
    expect(
      (await alice.post(`${ws()}/flow-runs/${id}/approvals/gate`, { decision: "approve" })).status,
    ).toBe(204);
    const done = await finished(id);
    expect(done.status).toBe("succeeded");
    const ran = (await alice.get(`${ws()}/runs/${step(done, "b").runId}`)).body;
    expect(ran.trigger.type).toBe("flow");
    expect(ran.id).not.toBe(early.body?.id);

    // A run kept under a step's key before keys from callers had a space of their own is not
    // taken as the step: the step starts its own run, and the flow goes on.
    const second = await start("approved-then-fail", { failUntil: past }, bob);
    await until(
      () => read(second),
      (r) => step(r, "gate")?.status === "waiting",
    );
    const earlier = await t.db.transaction().execute((trx) =>
      startRunDirect(t.kernel, trx, {
        tenantId: tenant,
        workspaceId: dev,
        script: "risky",
        input: { fail: false },
        trigger: { type: "manual" },
        startedBy: { type: "member", id: null },
        idempotencyKey: `flow:${second}:b:`,
      }),
    );
    await alice.post(`${ws()}/flow-runs/${second}/approvals/gate`, { decision: "approve" });
    const after = await finished(second);
    expect(after.status, JSON.stringify(step(after, "b"))).toBe("succeeded");
    const own = step(after, "b").runId;
    expect(own).toBeTruthy();
    expect(own).not.toBe(earlier.run.id);
    const ownRun = (await alice.get(`${ws()}/runs/${own}`)).body;
    expect(ownRun.trigger.type).toBe("flow");

    // A schedule's key for its next time, sent by a caller, is refused, and the schedule starts
    // its own run at that time.
    const deployed = await deploy(
      bundle("keys", (m) => [
        ...m,
        manifest("schedule", "typed-keyed", {
          flow: "typed",
          cron: "45 * * * *",
          input: { sku: "S", quantity: 1 },
        }),
      ]),
    );
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const keyed = (await alice.get(`${ws()}/triggers`)).body.items.find(
      (x: Any) => x.path === "typed-keyed",
    );
    const resource = await t.db
      .selectFrom("resource")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("path", "=", "typed-keyed")
      .executeTakeFirstOrThrow();
    const claimed = await bob.post(`${ws()}/flow-runs`, {
      flow: "typed",
      input: { sku: "Z", quantity: 9 },
      idempotencyKey: `schedule:${resource.id}::${new Date(keyed.nextFireAt).toISOString()}`,
    });
    expect(claimed.status).toBe(400);
    await fireDueSchedules(t.kernel, new Date(new Date(keyed.nextFireAt).getTime() + 1000));
    const runs = await until(
      async () => (await alice.get(`${ws()}/flow-runs?flow=typed`)).body.items as Any[],
      (items) => items.some((r) => r.trigger?.trigger === "typed-keyed"),
    );
    const scheduled = runs.find((r) => r.trigger?.trigger === "typed-keyed");
    expect(scheduled?.trigger.type).toBe("schedule");
    expect(scheduled?.id).not.toBe(claimed.body?.id);
  });

  test("the same key from another caller starts its own run", async () => {
    const script = { script: "double", input: { n: 2 }, idempotencyKey: "nightly-1" };
    const alices = await alice.post(`${ws()}/runs`, script);
    expect(alices.status).toBe(201);
    const bobs = await bob.post(`${ws()}/runs`, script);
    expect(bobs.status).toBe(201);
    expect(bobs.body.id).not.toBe(alices.body.id);
    // The same caller sending it again gets their first run back.
    const repeated = await alice.post(`${ws()}/runs`, script);
    expect(repeated.status).toBe(200);
    expect(repeated.body.id).toBe(alices.body.id);
    expect((await bob.post(`${ws()}/runs`, script)).body.id).toBe(bobs.body.id);

    const flowRun = {
      flow: "typed",
      input: { sku: "K", quantity: 1 },
      idempotencyKey: "nightly-1",
    };
    const alicesFlow = await alice.post(`${ws()}/flow-runs`, flowRun);
    expect(alicesFlow.status).toBe(201);
    const bobsFlow = await bob.post(`${ws()}/flow-runs`, flowRun);
    expect(bobsFlow.status).toBe(201);
    expect(bobsFlow.body.id).not.toBe(alicesFlow.body.id);
    const repeatedFlow = await alice.post(`${ws()}/flow-runs`, flowRun);
    expect(repeatedFlow.status).toBe(200);
    expect(repeatedFlow.body.id).toBe(alicesFlow.body.id);
  });
  test("a caller reads back its key as it sent it, and Volvel's own keys as they are", async () => {
    const sent = { script: "keyed", input: {}, idempotencyKey: "k1" };
    const alices = await alice.post(`${ws()}/runs`, sent);
    expect(alices.status).toBe(201);
    const bobs = await bob.post(`${ws()}/runs`, sent);
    expect(bobs.status).toBe(201);
    expect(bobs.body.id).not.toBe(alices.body.id);
    for (const [who, id] of [
      [alice, alices.body.id],
      [bob, bobs.body.id],
    ] as const) {
      const ran = await until(
        async () => (await who.get(`${ws()}/runs/${id}`)).body as Any,
        (r) => r.status === "succeeded",
      );
      // The API and the script both give the key as sent; Volvel keeps it apart by caller.
      expect(ran.idempotencyKey).toBe("k1");
      expect(ran.output).toEqual({ key: "k1" });
      const kept = await t.db
        .selectFrom("run")
        .select("idempotency_key")
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      expect(kept.idempotency_key).toMatch(/^api:.+:k1$/);
    }
    // A key Volvel made, such as a flow step's, reads back as it is kept.
    const flowRun = await finished(
      await start("retrying", { n: 2, failUntil: new Date(0).toISOString() }),
    );
    expect(flowRun.status).toBe("succeeded");
    const step = await t.db
      .selectFrom("run")
      .select(["id", "idempotency_key"])
      .where("flow_run_id", "=", flowRun.id)
      .where("step_node", "=", "a")
      .executeTakeFirstOrThrow();
    expect(step.idempotency_key.startsWith("flow:")).toBe(true);
    expect((await alice.get(`${ws()}/runs/${step.id}`)).body.idempotencyKey).toBe(
      step.idempotency_key,
    );
  });
  test("a rerun starts the script that ran, not whatever has its old name", async () => {
    const first = await alice.post(`${ws()}/runs`, { script: "sink", input: { n: 1 } });
    expect(first.status).toBe(201);
    await until(
      async () => (await alice.get(`${ws()}/runs/${first.body.id}`)).body as Any,
      (r) => r.status === "succeeded",
    );
    // "sink" is renamed (its key stays), and another script is given its old path.
    const moved = await deploy(
      bundle("moved", (m) => [
        ...m.map((one) =>
          one.kind === "script" && one.path === "sink"
            ? { ...one, path: "sink-moved", key: "sink" }
            : one,
        ),
        { ...script("sink", "leaky"), key: "sink-other" },
      ]),
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(201);
    const other = await t.db
      .selectFrom("resource")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("path", "=", "sink")
      .executeTakeFirstOrThrow();
    // The run says where its script is now, for the question asked before it is run again (#934).
    expect((await alice.get(`${ws()}/runs/${first.body.id}`)).body).toMatchObject({
      script: "sink",
      scriptNow: "sink-moved",
    });
    for (const bundleChoice of ["active", "original"] as const) {
      const again = await alice.post(`${ws()}/runs/${first.body.id}/rerun`, {
        bundle: bundleChoice,
      });
      expect(again.status, `${bundleChoice}: ${JSON.stringify(again.body)}`).toBe(201);
      const row = await t.db
        .selectFrom("run")
        .select(["resource_id", "script_path"])
        .where("id", "=", again.body.id)
        .executeTakeFirstOrThrow();
      expect(row.resource_id, bundleChoice).not.toBe(other.id);
      expect(row.script_path, bundleChoice).toBe(bundleChoice === "active" ? "sink-moved" : "sink");
    }
    expect((await deploy(bundle())).status).toBe(201);
  });

  test("a retry starts the flow that ran, not whatever has its old name", async () => {
    const first = await finished(await start("cutting", { text: "abcd" }));
    expect(first.status).toBe("succeeded");
    const ranAs = await t.db
      .selectFrom("flow_run")
      .select("resource_id")
      .where("id", "=", first.id)
      .executeTakeFirstOrThrow();
    // "cutting" is renamed (its key stays), and another flow is given its old path.
    const other = flow("cutting", { start: manual, leak: run("leaky") }, [["start", "leak"]]);
    const moved = await deploy(
      bundle("moved-flow", (m) => [
        ...m.map((one) =>
          one.kind === "flow" && one.path === "cutting"
            ? { ...one, path: "cutting-moved", key: "cutting" }
            : one,
        ),
        { ...other, key: "cutting-other" },
      ]),
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(201);
    for (const bundleChoice of ["active", "original"] as const) {
      // The plan names the flow as the retry will run it (#934).
      const said = await alice.get(
        `${ws()}/flow-runs/${first.id}/retry-plan?bundle=${bundleChoice}`,
      );
      expect(said.body.flow, bundleChoice).toBe(
        bundleChoice === "active" ? "cutting-moved" : "cutting",
      );
      const again = await alice.post(`${ws()}/flow-runs/${first.id}/retry`, {
        from: "start",
        bundle: bundleChoice,
      });
      expect(again.status, `${bundleChoice}: ${JSON.stringify(again.body)}`).toBe(201);
      const row = await t.db
        .selectFrom("flow_run")
        .select(["resource_id", "flow_path"])
        .where("id", "=", again.body.id)
        .executeTakeFirstOrThrow();
      expect(row.resource_id, bundleChoice).toBe(ranAs.resource_id);
      expect(row.flow_path, bundleChoice).toBe(
        bundleChoice === "active" ? "cutting-moved" : "cutting",
      );
      expect((await finished(again.body.id)).status, bundleChoice).toBe("succeeded");
    }
    // A version where the flow that ran is gone and another has its path: the retry is refused.
    const gone = await deploy(
      bundle("gone-flow", (m) => [
        ...m.filter((one) => !(one.kind === "flow" && one.path === "cutting")),
        { ...other, key: "cutting-other" },
      ]),
    );
    expect(gone.status, JSON.stringify(gone.body)).toBe(201);
    const plan = await alice.get(`${ws()}/flow-runs/${first.id}/retry-plan?bundle=active`);
    expect(plan.status).toBe(409);
    const refused = await alice.post(`${ws()}/flow-runs/${first.id}/retry`, {
      from: "start",
      bundle: "active",
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.detail).toMatch(/another flow/);
    expect((await deploy(bundle())).status).toBe(201);
  });
});
