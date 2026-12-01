/**
 * #289's questions that only code settles, answered against a local fake of each provider:
 * - every call goes through the egress guard, by the provider packages' `fetch` option;
 * - Anthropic thinking (and redacted thinking) comes back unchanged on the next request;
 * - OpenAI's Responses API keeps no state (`store: false`) and its encrypted reasoning comes back;
 * - Gemini's thought signature comes back, and tool schemas go as full JSON Schema;
 * - a stream longer than the guard's 10-second default is not cut, and Stop aborts the request;
 * - errors carry the status and retry-after the loop maps to words;
 * - a custom OpenAI-compatible address works with no new code.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { configureEgress } from "../../apps/control-plane/src/kernel/egress.ts";
import { type Message, type ModelSettings, type Part, type ProviderId, listModels, streamTurn, type TurnEvent } from "./adapter.ts";
import { egressFetch } from "./egress-fetch.ts";
import {
  ANTHROPIC_REDACTED,
  ANTHROPIC_SIGNATURE,
  anthropicSlow,
  anthropicText,
  anthropicToolTurn,
  fakeProviders,
  GEMINI_THOUGHT_SIGNATURE,
  geminiToolTurn,
  OPENAI_ENCRYPTED,
  openaiToolTurn,
  type Recorded,
  status,
} from "./fake-providers.ts";

const KEY = "sk-MARKER-never-in-output";
const TOOLS = [
  {
    name: "get_run",
    description: "Reads a run",
    inputSchema: {
      type: "object",
      properties: { runId: { type: "string", pattern: "^01[A-Z0-9]+$", format: "ulid" } },
      required: ["runId"],
      additionalProperties: false,
    },
  },
];

let fake: Awaited<ReturnType<typeof fakeProviders>>;
let calls = 0;
let mode = "";

before(async () => {
  // Loopback is internal: the guard refuses it unless the operator allows it, as e2e does.
  configureEgress({ networks: ["127.0.0.1/32"], hosts: [] });
  fake = await fakeProviders((req: Recorded) => {
    calls += 1;
    if (mode === "slow") return (_r, res) => anthropicSlow(res, 11_500);
    if (mode === "401") return status(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
    if (mode === "429") return status(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "20" });
    if (req.path.startsWith("/anthropic/v1/models")) {
      const page = req.path.includes("after_id") ? 2 : 1;
      return status(200, {
        data: [{ id: page === 1 ? "claude-opus-5-5" : "claude-haiku-5", display_name: page === 1 ? "Claude Opus 5.5" : "Claude Haiku 5", type: "model" }],
        has_more: page === 1,
        last_id: page === 1 ? "claude-opus-5-5" : "claude-haiku-5",
      });
    }
    if (req.path.startsWith("/anthropic/")) return calls % 2 === 1 ? (_r, res) => anthropicToolTurn(res) : (_r, res) => anthropicText(res, "Run 01J succeeded.");
    if (req.path.startsWith("/openai/") || req.path.startsWith("/openai-compatible/")) {
      if (req.path.startsWith("/openai-compatible/")) return status(200, { choices: [] });
      return (_r, res) => openaiToolTurn(res);
    }
    if (req.path.startsWith("/google/")) return (_r, res) => geminiToolTurn(res);
    return status(404, {});
  });
});
after(() => fake.close());

function settings(provider: ProviderId, signal: AbortSignal): ModelSettings {
  const prefix = provider === "gemini" ? "google/v1beta" : provider === "anthropic" ? "anthropic/v1" : `${provider}/v1`;
  return { provider, key: KEY, model: provider === "anthropic" ? "claude-opus-5-5" : provider === "openai" ? "sol" : "neon", baseURL: `${fake.url}/${prefix}`, fetch: egressFetch(signal) };
}

async function collect(it: AsyncIterable<TurnEvent>) {
  const events: TurnEvent[] = [];
  for await (const e of it) events.push(e);
  return events;
}

const ask: Message = { role: "user", parts: [{ type: "text", text: "How did run 01J go?" }] };

/** Plays one tool round: the model calls get_run, we answer, and the second request is returned. */
async function round(provider: ProviderId) {
  const signal = new AbortController().signal;
  const s = settings(provider, signal);
  const first = await collect(streamTurn({ settings: s, system: "You are the assistant.", messages: [ask], tools: TOOLS, maxOutputTokens: 1000 }, signal));
  const parts = first.flatMap((e) => (e.type === "part" ? [e.part] : []));
  const stop = first.at(-1);
  assert.deepEqual(stop && stop.type === "stop" && stop.reason, "tool", JSON.stringify(first));
  const call = parts.find((p): p is Extract<Part, { type: "tool_call" }> => p.type === "tool_call");
  assert.ok(call);
  assert.deepEqual(call.input, { runId: "01J" });
  // What we store is JSON: prove it survives the database round trip byte for byte.
  const stored: Message[] = JSON.parse(
    JSON.stringify([ask, { role: "assistant", parts }, { role: "tool", parts: [{ type: "tool_result", callId: call.id, name: call.name, content: { status: "succeeded" }, isError: false }] }]),
  );
  const before = fake.requests.length;
  await collect(streamTurn({ settings: s, system: "You are the assistant.", messages: stored, tools: TOOLS, maxOutputTokens: 1000 }, signal));
  const second = fake.requests[before];
  assert.ok(second?.body);
  for (const e of first) assert.ok(!JSON.stringify(e).includes("MARKER"), "the key never appears in an event");
  return { first, parts, stored, second: second.body };
}

test("Anthropic: thinking and redacted thinking go back unchanged, through the guard", async () => {
  mode = "";
  calls = 0;
  const { first, second, stored } = await round("anthropic");
  const usage = first.find((e) => e.type === "usage");
  // The total counts cache reads, which Anthropic reports apart: 120 + 100.
  assert.deepEqual(usage, { type: "usage", input: 220, output: 40, cached: 100 });
  const sent = (second.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>)[1];
  assert.equal(sent?.role, "assistant");
  assert.deepEqual(sent?.content[0], { type: "thinking", thinking: "The person asks about a run.", signature: ANTHROPIC_SIGNATURE });
  assert.deepEqual(sent?.content[1], { type: "redacted_thinking", data: ANTHROPIC_REDACTED });
  assert.equal(sent?.content[3]?.type, "tool_use");
  // The same stored conversation sent to another provider drops Anthropic's private parts.
  assert.ok(JSON.stringify(stored).includes(ANTHROPIC_SIGNATURE));
  const signal = new AbortController().signal;
  const at = fake.requests.length;
  await collect(streamTurn({ settings: settings("gemini", signal), system: "s", messages: stored, tools: TOOLS, maxOutputTokens: 100 }, signal));
  const elsewhere = JSON.stringify(fake.requests[at]?.body);
  assert.ok(!elsewhere.includes(ANTHROPIC_SIGNATURE) && !elsewhere.includes(ANTHROPIC_REDACTED) && !elsewhere.includes("The person asks"));
  assert.ok(elsewhere.includes("get_run"), "calls and results still go");
  const first2 = fake.requests.find((r) => r.path.startsWith("/anthropic/v1/messages"));
  assert.equal(first2?.headers["x-api-key"], KEY, "the key goes only in the provider's header");
  assert.deepEqual((first2?.body?.thinking as object) ?? null, { type: "adaptive" });
  // Full JSON Schema goes to Anthropic, pattern and all.
  const tool = (first2?.body?.tools as Array<{ input_schema: { properties: { runId: Record<string, unknown> } } }>)[0];
  assert.equal(tool?.input_schema.properties.runId.pattern, "^01[A-Z0-9]+$");
});

test("OpenAI Responses: nothing stored at OpenAI, encrypted reasoning goes back, no other provider's parts", async () => {
  mode = "";
  const { second } = await round("openai");
  assert.equal(second.store, false);
  const input = second.input as Array<Record<string, unknown>>;
  const reasoning = input.find((i) => i.type === "reasoning");
  assert.equal(reasoning?.encrypted_content, OPENAI_ENCRYPTED);
  assert.ok(input.find((i) => i.type === "function_call_output" && i.call_id === "call_1"));
  assert.ok(!JSON.stringify(second).includes(ANTHROPIC_SIGNATURE));
});

test("Gemini: the thought signature goes back, and tools go as full JSON Schema", async () => {
  mode = "";
  const before = fake.requests.length;
  const { second } = await round("gemini");
  const firstReq = fake.requests[before];
  const decl = (firstReq?.body?.tools as Array<{ functionDeclarations: Array<Record<string, unknown>> }>)[0]?.functionDeclarations[0];
  assert.ok(decl?.parametersJsonSchema, "sent as parametersJsonSchema, not the OpenAPI subset");
  assert.equal((decl?.parametersJsonSchema as { properties: { runId: { pattern: string } } }).properties.runId.pattern, "^01[A-Z0-9]+$");
  assert.equal(firstReq?.headers["x-goog-api-key"], KEY);
  const contents = second.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
  const model = contents.find((c) => c.role === "model");
  assert.equal(model?.parts[0]?.thoughtSignature, GEMINI_THOUGHT_SIGNATURE);
});

test("A reply longer than the guard's 10 seconds is not cut: the loop's signal is used", { timeout: 20_000 }, async () => {
  mode = "slow";
  const signal = new AbortController().signal;
  const events = await collect(streamTurn({ settings: settings("anthropic", signal), system: "s", messages: [ask], tools: [], maxOutputTokens: 100 }, signal));
  assert.equal(events.at(-1)?.type, "stop");
  assert.deepEqual((events.at(-1) as { reason: string }).reason, "end");
  assert.ok(events.filter((e) => e.type === "text").length >= 20);
});

test("Stop aborts the request mid-stream and ends with canceled", async () => {
  mode = "slow";
  const stop = new AbortController();
  const started = Date.now();
  const events: TurnEvent[] = [];
  for await (const e of streamTurn({ settings: settings("anthropic", stop.signal), system: "s", messages: [ask], tools: [], maxOutputTokens: 100 }, stop.signal)) {
    events.push(e);
    if (events.length === 2) stop.abort();
  }
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(events.at(-1), { type: "stop", reason: "error", error: { kind: "canceled" } });
});

test("Errors carry what the words need: a refused key, and a rate limit with retry-after", async () => {
  const signal = new AbortController().signal;
  mode = "401";
  let events = await collect(streamTurn({ settings: settings("anthropic", signal), system: "s", messages: [ask], tools: [], maxOutputTokens: 100 }, signal));
  assert.deepEqual(events.at(-1), { type: "stop", reason: "error", error: { kind: "key_refused", status: 401 } });
  mode = "429";
  events = await collect(streamTurn({ settings: settings("gemini", signal), system: "s", messages: [ask], tools: [], maxOutputTokens: 100 }, signal));
  assert.deepEqual(events.at(-1), { type: "stop", reason: "error", error: { kind: "rate_limited", status: 429, retryAfter: 20 } });
  for (const e of events) assert.ok(!JSON.stringify(e).includes("MARKER"));
});

test("The guard still refuses an internal address the operator did not allow", async () => {
  configureEgress({ networks: [], hosts: [] });
  try {
    mode = "";
    const signal = new AbortController().signal;
    const events = await collect(streamTurn({ settings: settings("anthropic", signal), system: "s", messages: [ask], tools: [], maxOutputTokens: 100 }, signal));
    assert.deepEqual(events.at(-1), { type: "stop", reason: "error", error: { kind: "unreachable" } });
  } finally {
    configureEgress({ networks: ["127.0.0.1/32"], hosts: [] });
  }
});

test("Live model lists page through the guard", async () => {
  mode = "";
  const signal = new AbortController().signal;
  const models = await listModels(settings("anthropic", signal), signal);
  assert.deepEqual(models.map((m) => m.id), ["claude-opus-5-5", "claude-haiku-5"]);
});

test("A custom OpenAI-compatible address needs no new adapter (custom providers later)", async () => {
  mode = "";
  const signal = new AbortController().signal;
  const before = fake.requests.length;
  await collect(streamTurn({ settings: settings("openai-compatible", signal), system: "s", messages: [ask], tools: TOOLS, maxOutputTokens: 100 }, signal));
  assert.equal(fake.requests[before]?.path, "/openai-compatible/v1/chat/completions");
});
