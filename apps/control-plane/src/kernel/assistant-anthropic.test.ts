/**
 * The Anthropic adapter (#257) through the control plane's egress guard, against a local server
 * that answers as the Messages API does. No key and no network.
 */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { anthropicAdapter, errorWords, type TurnEvent, type TurnRequest } from "@volvel/assistant";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { assistantAdapter, guarded, PROVIDER_ADAPTERS } from "./assistant.js";
import { configureEgress } from "./egress.js";
import type { Kernel } from "./kernel.js";

const KEY = "sk-ant-api03-MARKER-guarded-0000";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const write = (res: ServerResponse, event: string, data: unknown) =>
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

/** A text reply that streams a dot every half second for `ms`. */
async function slowReply(res: ServerResponse, ms: number) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  write(res, "message_start", {
    type: "message_start",
    message: {
      id: "msg_slow",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  });
  write(res, "content_block_start", {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (res.destroyed) return;
    write(res, "content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "." },
    });
    await sleep(500);
  }
  write(res, "content_block_stop", { type: "content_block_stop", index: 0 });
  write(res, "message_delta", {
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 30 },
  });
  write(res, "message_stop", { type: "message_stop" });
  res.end();
}

let server: ReturnType<typeof createServer>;
let baseURL = "";

beforeAll(async () => {
  server = createServer(async (req, res) => {
    for await (const _ of req) {
      // drained
    }
    await slowReply(res, 11_000);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  configureEgress({ networks: [], hosts: [] });
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

const request: TurnRequest = {
  key: KEY,
  model: "claude-opus-5-5",
  system: "You are the assistant.",
  messages: [{ role: "user", parts: [{ type: "text", text: "Write slowly." }] }],
  tools: [],
  maxOutputTokens: 100,
};

test("Anthropic can be chosen: its adapter is registered", () => {
  expect(PROVIDER_ADAPTERS.anthropic).toBe(anthropicAdapter);
});

test("a reply longer than the guard's 10 seconds is not cut: the loop's signal ends it, not the guard", {
  timeout: 30_000,
}, async () => {
  // Loopback is internal: the guard refuses it unless the operator allows it.
  configureEgress({ networks: ["127.0.0.0/8"], hosts: [] });
  const loop = new AbortController();
  const adapter = anthropicAdapter({ fetch: guarded(loop.signal), baseURL });
  const started = Date.now();
  const events: TurnEvent[] = [];
  for await (const event of adapter.stream(request, loop.signal)) events.push(event);
  expect(Date.now() - started).toBeGreaterThan(10_500);
  expect(events.at(-1)).toMatchObject({ type: "stop", reason: "end" });
  expect(events.filter((e) => e.type === "text").length).toBeGreaterThanOrEqual(20);
  expect(JSON.stringify(events)).not.toContain("MARKER");
});

test("Stop aborts the guarded request mid-reply and ends with canceled", async () => {
  configureEgress({ networks: ["127.0.0.0/8"], hosts: [] });
  const loop = new AbortController();
  const adapter = anthropicAdapter({ fetch: guarded(loop.signal), baseURL });
  const events: TurnEvent[] = [];
  let stoppedAt = 0;
  for await (const event of adapter.stream(request, loop.signal)) {
    events.push(event);
    if (event.type === "text" && !stoppedAt) {
      stoppedAt = Date.now();
      loop.abort();
    }
  }
  expect(Date.now() - stoppedAt).toBeLessThan(1000);
  expect(events.at(-1)).toMatchObject({
    type: "stop",
    reason: "error",
    error: { kind: "canceled" },
  });
});

test("an address the guard refuses ends as unreachable, and its words go only to the log", async () => {
  configureEgress({ networks: [], hosts: [] });
  const lines: { message: string; details: Record<string, unknown> }[] = [];
  const loop = new AbortController();
  const adapter = anthropicAdapter({
    fetch: guarded(loop.signal),
    baseURL,
    log: (message, details) => lines.push({ message, details }),
  });
  const events: TurnEvent[] = [];
  for await (const event of adapter.stream(request, loop.signal)) events.push(event);
  expect(events).toEqual([
    {
      type: "stop",
      reason: "error",
      error: { kind: "unreachable", words: expect.stringContaining("could not reach") },
    },
  ]);
  expect(lines).toEqual([
    {
      message: "The instance did not reach Anthropic",
      details: { reason: expect.stringContaining("EGRESS_ALLOW") },
    },
  ]);
  expect(await adapter.checkKey(KEY, loop.signal)).toMatchObject({ status: "unreachable" });
});

test("why a provider refused a request is logged at warn with the tenant and conversation, never the key or what was sent", async () => {
  configureEgress({ networks: ["127.0.0.0/8"], hosts: [] });
  const refusing = createServer(async (req, res) => {
    for await (const _ of req) {
      // drained
    }
    res.writeHead(400, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        type: "error",
        error: {
          type: "invalid_request_error",
          message: `tools.3.custom.input_schema: JSON schema is invalid (key ${KEY})`,
        },
      }),
    );
  });
  await new Promise<void>((done) => refusing.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${(refusing.address() as AddressInfo).port}/v1`;
  const warn = vi.fn();
  const kernel = { config: {}, log: { warn } } as unknown as Kernel;
  const registered = PROVIDER_ADAPTERS.anthropic ?? anthropicAdapter;
  PROVIDER_ADAPTERS.anthropic = (options) => anthropicAdapter({ ...options, baseURL: at });
  try {
    const loop = new AbortController();
    const adapter = assistantAdapter(kernel, "anthropic", loop.signal, {
      tenantId: "ten_1",
      conversationId: "conv_1",
    });
    const events: TurnEvent[] = [];
    for await (const event of adapter.stream(request, loop.signal)) events.push(event);
    // The person reads the same words as before.
    expect(events.at(-1)).toMatchObject({
      type: "stop",
      reason: "error",
      error: { kind: "bad_request", words: errorWords("bad_request") },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      {
        kind: "bad_request",
        status: 400,
        errorType: "invalid_request_error",
        error: "tools.3.custom.input_schema: JSON schema is invalid (key [key])",
        provider: "anthropic",
        tenantId: "ten_1",
        conversationId: "conv_1",
      },
      "The provider answered with an error",
    );
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain("MARKER");
    expect(logged).not.toContain("Write slowly.");
    expect(logged).not.toContain("You are the assistant.");
  } finally {
    PROVIDER_ADAPTERS.anthropic = registered;
    refusing.closeAllConnections();
    await new Promise<void>((done) => refusing.close(() => done()));
  }
});
