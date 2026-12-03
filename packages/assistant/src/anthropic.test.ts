/**
 * The Anthropic adapter against a local server that answers as the Messages API does, from the
 * streams in `fixtures/anthropic/`. No key and no network: nothing here reaches Anthropic.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { AdapterOptions, FetchFunction, ProviderAdapter, TurnRequest } from "./adapter.js";
import {
  ANTHROPIC_BASE_URL,
  anthropicAdapter,
  anthropicBodyCode,
  anthropicStop,
  takesAdaptiveThinking,
} from "./anthropic.js";
import { adapterContract, type ContractCase } from "./contract.js";
import type { Message, Part, ToolCallPart } from "./conversation.js";
import { errorWords } from "./errors.js";
import type { TurnEvent } from "./events.js";

const FIXTURES = new URL("../fixtures/anthropic/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");

const KEY = "sk-ant-api03-MARKER-never-in-output-0000";
const MODEL = "claude-opus-5-5";
/** Node's own `fetch`, kept before any test replaces the global one. */
const realFetch = globalThis.fetch;

// ---- The fake Messages API ---------------------------------------------------------------------

interface Seen {
  path: string;
  headers: IncomingHttpHeaders;
  raw: string;
  body: Record<string, unknown> | undefined;
}

type Reply = (res: ServerResponse) => void | Promise<void>;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Plays a recorded stream, each event after `everyMs`. */
const stream =
  (name: string, everyMs = 0): Reply =>
  async (res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_fixture" });
    for (const event of fixture(name).split(/(?<=\n\n)/)) {
      if (res.destroyed) return;
      res.write(event);
      if (everyMs) await sleep(everyMs);
    }
    res.end();
  };

const status =
  (code: number, name: string, headers: Record<string, string> = {}): Reply =>
  (res) => {
    res.writeHead(code, { "content-type": "application/json", ...headers });
    res.end(fixture(name));
  };

const json =
  (body: unknown): Reply =>
  (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

/** Each prefix has its own queue of replies, so cases never answer each other. */
const queues = new Map<string, Reply[]>();
const seen = new Map<string, Seen[]>();
let server: ReturnType<typeof createServer>;
let url = "";
let closedUrl = "";
let next = 0;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const path = req.url ?? "";
    const prefix = `/${path.split("/")[1] ?? ""}`;
    const one: Seen = {
      path,
      headers: req.headers,
      raw,
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined,
    };
    seen.set(prefix, [...(seen.get(prefix) ?? []), one]);
    const reply = queues.get(prefix)?.shift();
    if (!reply) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "no reply" } }));
      return;
    }
    await reply(res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // A port nothing listens on, for a provider that cannot be reached.
  const gone = createServer();
  await new Promise<void>((done) => gone.listen(0, "127.0.0.1", done));
  closedUrl = `http://127.0.0.1:${(gone.address() as AddressInfo).port}/v1`;
  await new Promise<void>((done) => gone.close(() => done()));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

/** An adapter on its own queue, with a `fetch` that records every call it is given. */
function fake(
  replies: Reply[],
  options: { unreachable?: boolean; log?: AdapterOptions["log"] } = {},
) {
  next += 1;
  const prefix = `/c${next}`;
  queues.set(prefix, [...replies]);
  const calls: { url: string; signal: AbortSignal | undefined }[] = [];
  const fetch: FetchFunction = (input, init) => {
    calls.push({ url: String(input), signal: init?.signal ?? undefined });
    return realFetch(input, init);
  };
  const adapter = anthropicAdapter({
    fetch,
    baseURL: options.unreachable ? closedUrl : `${url}${prefix}/v1`,
    ...(options.log ? { log: options.log } : {}),
  });
  return {
    adapter,
    calls,
    requests: () => seen.get(prefix) ?? [],
    replies: () => queues.get(prefix) ?? [],
  };
}

const ask: Message = { role: "user", parts: [{ type: "text", text: "How did run 01J go?" }] };
const TOOLS: TurnRequest["tools"] = [
  {
    name: "get_run",
    description: "Reads a run",
    inputSchema: {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: { runId: { type: "string", pattern: "^01[A-Z0-9]+$", format: "ulid" } },
      required: ["runId"],
      additionalProperties: false,
    },
  },
];

const request = (messages: Message[], model = MODEL): TurnRequest => ({
  key: KEY,
  model,
  system: "You are the assistant.",
  messages,
  tools: TOOLS,
  maxOutputTokens: 1000,
});

async function run(adapter: ProviderAdapter, messages: Message[], model = MODEL) {
  const events: TurnEvent[] = [];
  for await (const event of adapter.stream(request(messages, model), new AbortController().signal))
    events.push(event);
  return events;
}

const kept = (events: TurnEvent[]): Part[] =>
  events.flatMap((e): Part[] =>
    e.type === "part" ? [e.part] : e.type === "tool_call" ? [e.call] : [],
  );
const lastStop = (events: TurnEvent[]) => events.at(-1) as Extract<TurnEvent, { type: "stop" }>;

// ---- The contract, on recorded streams ---------------------------------------------------------

const CASES: Record<ContractCase, Reply[] | "unreachable"> = {
  text: [stream("text.sse")],
  tool_round: [stream("tool_use.sse"), stream("after_tool.sse")],
  two_tool_calls: [stream("two_tool_calls.sse")],
  refusal: [stream("refusal.sse")],
  length: [stream("max_tokens.sse")],
  key_refused: [status(401, "401.json")],
  rate_limited: [status(429, "429.json", { "retry-after": "20" })],
  provider_down: [status(529, "529.json")],
  bad_request: [status(400, "400.json")],
  unreachable: "unreachable",
  // The text reply, an event every 200 ms: well over a second.
  cancel: [stream("text.sse", 200)],
  meta: [stream("thinking_tool_use.sse"), stream("after_tool.sse")],
};

adapterContract("The Anthropic adapter", {
  key: KEY,
  model: MODEL,
  setup(which, { log }) {
    const replies = CASES[which];
    const made =
      replies === "unreachable" ? fake([], { unreachable: true, log }) : fake(replies, { log });
    return {
      adapter: made.adapter,
      requestSignals: () => made.calls.flatMap((c) => (c.signal ? [c.signal] : [])),
      lastSent: () => made.requests().at(-1)?.raw ?? "",
    };
  },
});

// ---- What is Anthropic's own --------------------------------------------------------------------

describe("The Anthropic adapter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test("a request is a streamed Messages API call with the tenant's key, adaptive thinking and the tools, and no tool_choice", async () => {
    const made = fake([stream("text.sse")]);
    await run(made.adapter, [ask]);
    const [sent] = made.requests();
    expect(sent?.path).toMatch(/\/v1\/messages$/);
    expect(sent?.headers["x-api-key"]).toBe(KEY);
    expect(sent?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(sent?.body).toMatchObject({
      model: MODEL,
      stream: true,
      max_tokens: 1000,
      thinking: { type: "adaptive" },
      system: [{ type: "text", text: "You are the assistant." }],
      messages: [{ role: "user", content: [{ type: "text", text: "How did run 01J go?" }] }],
      tools: [
        {
          name: "get_run",
          description: "Reads a run",
          input_schema: {
            type: "object",
            properties: { runId: { type: "string", format: "ulid" } },
            required: ["runId"],
            additionalProperties: false,
          },
        },
      ],
    });
    expect(sent?.body).not.toHaveProperty("tool_choice");
    expect(sent?.body).not.toHaveProperty("temperature");
  });

  test("an older model that takes no adaptive thinking is sent no thinking setting", async () => {
    const made = fake([stream("text.sse")]);
    await run(made.adapter, [ask], "claude-sonnet-4-5-20250929");
    expect(made.requests()[0]?.body).not.toHaveProperty("thinking");
    for (const older of [
      "claude-3-haiku-20240307",
      "claude-3-5-sonnet-latest",
      "claude-2.1",
      "claude-opus-4-0",
      "claude-opus-4-1-20250805",
      "claude-opus-4-20250514",
      "claude-haiku-4-5",
      "claude-sonnet-4-5",
    ]) {
      expect(takesAdaptiveThinking(older), older).toBe(false);
    }
    for (const later of [
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-opus-4-8",
      "claude-fable-5-2",
      "claude-something-new",
    ]) {
      expect(takesAdaptiveThinking(later), later).toBe(true);
    }
  });

  test("the thinking setting is Claude's effort, sent only to a model that thinks adaptively (#375)", async () => {
    const sentWith = async (thinking: TurnRequest["thinking"], model = MODEL) => {
      const made = fake([stream("text.sse")]);
      const asked = { ...request([ask], model), ...(thinking ? { thinking } : {}) };
      for await (const _ of made.adapter.stream(asked, new AbortController().signal));
      return made.requests()[0]?.body as Record<string, unknown>;
    };
    for (const [level, effort] of [
      ["light", "low"],
      ["standard", "medium"],
      ["thorough", "high"],
    ] as const) {
      const body = await sentWith(level);
      expect(body.output_config, level).toEqual({ effort });
      // The effort goes with adaptive thinking, never in place of it.
      expect(body.thinking, level).toEqual({ type: "adaptive" });
    }
    // No setting: the API's default, as before.
    expect(await sentWith(undefined)).not.toHaveProperty("output_config");
    // A model before adaptive thinking is sent neither: some of them refuse an effort.
    const older = await sentWith("thorough", "claude-sonnet-4-5-20250929");
    expect(older).not.toHaveProperty("output_config");
    expect(older).not.toHaveProperty("thinking");
  });

  test("thinking and redacted thinking go back byte for byte, in their place, after the stored JSON round trip", async () => {
    const made = fake([stream("thinking_tool_use.sse"), stream("after_tool.sse")]);
    const first = await run(made.adapter, [ask]);
    expect(lastStop(first).reason).toBe("tool");
    // Reasoning is never shown: no text delta carries it.
    const shown = first.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
    expect(shown).toBe("Let me look.");
    const call = kept(first).find((p): p is ToolCallPart => p.type === "tool_call");
    const stored = JSON.parse(
      JSON.stringify([
        ask,
        { role: "assistant", parts: kept(first) },
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId: call?.id,
              name: "get_run",
              content: { status: "succeeded" },
              isError: false,
            },
          ],
        },
      ]),
    ) as Message[];
    await run(made.adapter, stored);

    // What was received, block by block, from the recording.
    const received: Record<number, Record<string, unknown>> = {};
    for (const block of fixture("thinking_tool_use.sse").split("\n\n")) {
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      if (!data) continue;
      const event = JSON.parse(data.slice(6)) as {
        type: string;
        index: number;
        content_block?: Record<string, unknown>;
        delta?: Record<string, string>;
      };
      if (event.type === "content_block_start" && event.content_block) {
        received[event.index] = { ...event.content_block };
      } else if (event.type === "content_block_delta" && event.delta) {
        const block = received[event.index] as Record<string, string>;
        if (event.delta.type === "thinking_delta") block.thinking += event.delta.thinking ?? "";
        if (event.delta.type === "signature_delta") block.signature += event.delta.signature ?? "";
      }
    }
    const raw = made.requests()[1]?.raw ?? "";
    const sent = JSON.parse(raw) as {
      messages: { role: string; content: Record<string, unknown>[] }[];
    };
    const turn = sent.messages[1];
    expect(turn?.role).toBe("assistant");
    expect(turn?.content.map((c) => c.type)).toEqual([
      "thinking",
      "redacted_thinking",
      "text",
      "tool_use",
    ]);
    // Byte-equal: each block as it is written in the request is each block as it was received.
    expect(JSON.stringify(turn?.content[0])).toBe(JSON.stringify(received[0]));
    expect(JSON.stringify(turn?.content[1])).toBe(JSON.stringify(received[1]));
    expect(raw).toContain(JSON.stringify(received[0]));
    expect(raw).toContain(JSON.stringify(received[1]));
    expect(turn?.content[3]).toMatchObject({
      type: "tool_use",
      id: "toolu_01Think",
      name: "get_run",
      input: { runId: "01J" },
    });
  });

  test("usage counts cache reads, and says them apart", async () => {
    const made = fake([stream("after_tool.sse")]);
    const events = await run(made.adapter, [ask]);
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      input: 268 + 512,
      output: 8,
      cached: 512,
    });
  });

  test("usage counts a cache write as input, and only a cache read as cached", async () => {
    const made = fake([stream("cached.sse")]);
    const events = await run(made.adapter, [ask]);
    // Input is the whole prompt: full price, written to the cache, and read from it.
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      input: 46 + 1210 + 8320,
      output: 9,
      cached: 8320,
    });
  });

  test("the prompt cache is marked on the last tool, the system text and the last message, and nowhere else", async () => {
    const tools: TurnRequest["tools"] = [
      ...TOOLS,
      {
        name: "list_runs",
        description: "Lists runs",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    ];
    const made = fake([stream("thinking_tool_use.sse"), stream("after_tool.sse")]);
    const step = async (messages: Message[]) => {
      const events: TurnEvent[] = [];
      for await (const event of made.adapter.stream(
        { ...request(messages), tools },
        new AbortController().signal,
      ))
        events.push(event);
      return events;
    };
    const first = await step([ask]);
    const call = kept(first).find((p): p is ToolCallPart => p.type === "tool_call");
    const history = JSON.parse(
      JSON.stringify([
        ask,
        { role: "assistant", parts: kept(first) },
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId: call?.id,
              name: "get_run",
              content: { status: "succeeded", finishedAt: "12:00" },
              isError: false,
            },
          ],
        },
      ]),
    ) as Message[];
    await step(history);

    type Block = Record<string, unknown>;
    interface Body {
      tools: Block[];
      system: Block[];
      messages: { role: string; content: Block[] }[];
    }
    const [one, two] = made.requests().map((r) => JSON.parse(r.raw) as Body);
    const ephemeral = { type: "ephemeral" };
    for (const body of [one, two] as Body[]) {
      expect(body.tools.map((t) => t.cache_control)).toEqual([undefined, ephemeral]);
      expect(body.system).toEqual([
        { type: "text", text: "You are the assistant.", cache_control: ephemeral },
      ]);
      const blocks = body.messages.flatMap((m) => m.content);
      expect(blocks.at(-1)?.cache_control).toEqual(ephemeral);
      for (const block of blocks.slice(0, -1)) expect(block).not.toHaveProperty("cache_control");
    }
    // Three breakpoints a request, of the four Anthropic takes.
    for (const sent of made.requests()) expect(sent.raw.match(/"cache_control"/g)).toHaveLength(3);
    // The second step's last block is the tool result, and its thinking went back unmarked.
    expect((two as Body).messages.at(-1)?.content.at(-1)?.type).toBe("tool_result");
    expect((two as Body).messages[1]?.content[0]?.type).toBe("thinking");

    // What the first step sent is, without its markers, the start of what the second sent, to
    // the byte: the second step reads the first's cache.
    const unmarked = (raw: string) =>
      JSON.parse(raw.replaceAll(/,"cache_control":\{"type":"ephemeral"\}/g, "")) as Body;
    const [was, now] = made.requests().map((r) => unmarked(r.raw)) as [Body, Body];
    expect(JSON.stringify(now.tools)).toBe(JSON.stringify(was.tools));
    expect(JSON.stringify(now.system)).toBe(JSON.stringify(was.system));
    expect(JSON.stringify(now.messages.slice(0, was.messages.length))).toBe(
      JSON.stringify(was.messages),
    );
  });

  test("a refusal ends as a refusal; its category goes to the log and never to an event", async () => {
    const lines: { message: string; details: Record<string, unknown> }[] = [];
    const made = fake([stream("refusal.sse")], {
      log: (message, details) => lines.push({ message, details }),
    });
    const events = await run(made.adapter, [ask]);
    expect(lastStop(events)).toEqual({ type: "stop", reason: "refusal", raw: "refusal" });
    const said = JSON.stringify(events);
    expect(said).not.toContain("cyber");
    expect(said).not.toContain("FIXTURE-STOP-DETAILS");
    expect(lines).toEqual([
      { message: "Claude declined to answer", details: { category: "cyber" } },
    ]);
  });

  test("each stop_reason Anthropic documents is mapped, and an unknown one is an error in words", async () => {
    expect(anthropicStop("end_turn")).toBe("end");
    expect(anthropicStop("tool_use")).toBe("tool");
    expect(anthropicStop("max_tokens")).toBe("length");
    expect(anthropicStop("model_context_window_exceeded")).toBe("length");
    expect(anthropicStop("refusal")).toBe("refusal");
    expect(anthropicStop("stop_sequence")).toBe("end");
    expect(anthropicStop("pause_turn")).toBe("end");
    expect(anthropicStop("some_future_reason")).toBe("error");
    expect(anthropicStop(undefined)).toBeUndefined();

    const paused = await run(fake([stream("pause_turn.sse")]).adapter, [ask]);
    expect(lastStop(paused)).toMatchObject({ reason: "end", raw: "pause_turn" });
    const unknown = await run(fake([stream("unknown_stop.sse")]).adapter, [ask]);
    expect(lastStop(unknown)).toMatchObject({
      reason: "error",
      raw: "some_future_reason",
      error: { kind: "provider_down", words: errorWords("provider_down") },
    });
  });

  test("an error streamed after Claude answered is read from its type: overloaded, or a rate limit", async () => {
    const overloaded = await run(fake([stream("overloaded_mid_stream.sse")]).adapter, [ask]);
    expect(lastStop(overloaded).error?.kind).toBe("provider_down");
    const limited = await run(fake([stream("rate_limited_mid_stream.sse")]).adapter, [ask]);
    expect(lastStop(limited).error?.kind).toBe("rate_limited");
    expect(anthropicBodyCode(undefined, JSON.stringify({ type: "authentication_error" }))).toBe(
      "key_refused",
    );
    expect(anthropicBodyCode(401, "{}")).toBeUndefined();
  });

  test("an account out of credit says so, with no wait, since waiting does not fix it", async () => {
    const low = lastStop(await run(fake([status(400, "400-credit.json")]).adapter, [ask]));
    expect(low.error).toEqual({
      kind: "bad_request",
      status: 400,
      cause: "out_of_credit",
      words: errorWords("bad_request", undefined, "out_of_credit"),
    });
    expect(low.error?.words).toContain("run out of credit");
    expect(JSON.stringify(low)).not.toContain("Plans & Billing");
    const billing = JSON.stringify({
      type: "error",
      error: { type: "billing_error", message: "Billing issue" },
    });
    expect(anthropicBodyCode(402, billing)).toEqual({
      kind: "bad_request",
      cause: "out_of_credit",
    });
    // A plain 400 is still the status's.
    expect(anthropicBodyCode(400, fixture("400.json"))).toBeUndefined();
  });

  test("errors say who can fix them: a refused key names the tenant admin, a rate limit says when", async () => {
    const refused = lastStop(await run(fake([status(401, "401.json")]).adapter, [ask]));
    expect(refused.error).toMatchObject({ kind: "key_refused", status: 401 });
    expect(refused.error?.words).toContain("A tenant admin can change it");
    const forbidden = lastStop(await run(fake([status(403, "401.json")]).adapter, [ask]));
    expect(forbidden.error?.kind).toBe("key_refused");
    const limited = lastStop(
      await run(fake([status(429, "429.json", { "retry-after": "20" })]).adapter, [ask]),
    );
    expect(limited.error).toMatchObject({ kind: "rate_limited", retryAfter: 20 });
    expect(limited.error?.words).toBe("The provider is busy. Try again in 20 seconds.");
    const down = lastStop(await run(fake([status(500, "529.json")]).adapter, [ask]));
    expect(down.error?.kind).toBe("provider_down");
    const overloaded = lastStop(await run(fake([status(529, "529.json")]).adapter, [ask]));
    expect(overloaded.error?.kind).toBe("provider_down");
    for (const stop of [refused, limited, down, overloaded]) {
      expect(JSON.stringify(stop)).not.toContain("req_011C");
      expect(JSON.stringify(stop)).not.toContain("x-api-key");
    }
  });

  test("the egress guard's refusal is unreachable, with the guard's words only in the log", async () => {
    const lines: { message: string; details: Record<string, unknown> }[] = [];
    const refusing: FetchFunction = async () => {
      const error = new Error(
        "api.anthropic.com resolves to a private or internal address, which the instance does not reach for a tenant.",
      );
      error.name = "EgressRefused";
      throw error;
    };
    const adapter = anthropicAdapter({
      fetch: refusing,
      log: (message, details) => lines.push({ message, details }),
    });
    const events = [];
    for await (const event of adapter.stream(request([ask]), new AbortController().signal))
      events.push(event);
    expect(lastStop(events).error).toEqual({
      kind: "unreachable",
      words: errorWords("unreachable"),
    });
    expect(JSON.stringify(events)).not.toContain("internal address");
    expect(lines[0]?.message).toBe("The instance did not reach Anthropic");
    expect(String(lines[0]?.details.reason)).toContain("internal address");
  });

  test("the adapter says its reasoning is bound to the history, so the loop never trims the reply in progress (#374)", () => {
    const fetch: FetchFunction = async () => {
      throw new Error("not called");
    };
    expect(anthropicAdapter({ fetch }).onlyCurrentReasoning).toBe(true);
  });

  test("every request goes through the fetch passed in, and ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL are never read", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-from-the-environment");
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9/v1");
    const elsewhere = vi.fn(async () => {
      throw new Error("the global fetch was used");
    });
    vi.stubGlobal("fetch", elsewhere);
    const made = fake([
      stream("tool_use.sse"),
      json({ data: [{ id: MODEL, display_name: "Claude Opus 5.5" }], has_more: false }),
    ]);
    const first = await run(made.adapter, [ask]);
    expect(lastStop(first).reason).toBe("tool");
    await made.adapter.listModels(KEY);
    expect(elsewhere).not.toHaveBeenCalled();
    expect(made.calls).toHaveLength(made.requests().length);
    expect(made.calls.map((c) => new URL(c.url).pathname)).toEqual(
      made.requests().map((r) => r.path.split("?")[0]),
    );
    for (const one of made.requests()) expect(one.headers["x-api-key"]).toBe(KEY);

    // With no address in settings, Anthropic's own, never the environment's.
    const urls: string[] = [];
    const adapter = anthropicAdapter({
      fetch: async (input) => {
        urls.push(String(input));
        throw new TypeError("fetch failed");
      },
    });
    for await (const _ of adapter.stream(request([ask]), new AbortController().signal)) {
      // drained
    }
    await adapter.checkKey(KEY);
    expect(urls).toHaveLength(2);
    for (const one of urls) expect(one.startsWith(`${ANTHROPIC_BASE_URL}/`)).toBe(true);
  });

  test("why Anthropic refused a request goes to the log, and the person's words stay as they are", async () => {
    const lines: { message: string; details: Record<string, unknown> }[] = [];
    const log = (message: string, details: Record<string, unknown>) =>
      lines.push({ message, details });
    const refused = lastStop(await run(fake([status(400, "400.json")], { log }).adapter, [ask]));
    expect(refused.error).toEqual({
      kind: "bad_request",
      status: 400,
      words: errorWords("bad_request"),
    });
    expect(lines).toEqual([
      {
        message: "The provider answered with an error",
        details: {
          kind: "bad_request",
          status: 400,
          errorType: "invalid_request_error",
          error: "messages: text content blocks must be non-empty",
        },
      },
    ]);

    // An error streamed after Claude answered: the status its type stands for.
    lines.length = 0;
    const overloaded = await run(fake([stream("overloaded_mid_stream.sse")], { log }).adapter, [
      ask,
    ]);
    expect(lastStop(overloaded).error?.words).toBe(errorWords("provider_down"));
    expect(lines).toEqual([
      {
        message: "The provider answered with an error",
        details: {
          kind: "provider_down",
          status: 529,
          errorType: "overloaded_error",
          error: "Overloaded",
        },
      },
    ]);

    // Stopped by the person, or never answered: nothing the provider said to log.
    lines.length = 0;
    const stopping = new AbortController();
    const slow = fake([stream("text.sse", 200)], { log });
    for await (const event of slow.adapter.stream(request([ask]), stopping.signal)) {
      if (event.type === "text") stopping.abort();
    }
    await run(fake([], { unreachable: true, log }).adapter, [ask]);
    expect(lines).toEqual([]);
  });

  test("the key, the request and the person's words never reach the log, even when a provider names the key back", async () => {
    const lines: unknown[] = [];
    const log = (message: string, details: Record<string, unknown>) =>
      lines.push({ message, details });
    const echoes =
      (message: string): Reply =>
      (res) => {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ type: "error", error: { type: "authentication_error", message } }),
        );
      };
    for (const message of [
      `invalid x-api-key: ${KEY}`,
      "Incorrect API key provided: sk-ant-api03-****************0000.",
      `Key ${KEY.slice(0, 12)}…${KEY.slice(-4)} was revoked`,
    ]) {
      const events = await run(fake([echoes(message)], { log }).adapter, [ask]);
      expect(lastStop(events).error?.words).toBe(errorWords("key_refused"));
    }
    expect(lines).toHaveLength(3);
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain("MARKER");
    expect(logged).not.toMatch(/sk-ant-[a-z0-9]/i);
    expect(logged).not.toContain("How did run 01J go?");
    expect(logged).not.toContain("You are the assistant.");
    expect(logged).not.toContain("get_run");
    expect(lines[0]).toEqual({
      message: "The provider answered with an error",
      details: {
        kind: "key_refused",
        status: 401,
        errorType: "authentication_error",
        error: "invalid x-api-key: [key]",
      },
    });
  });

  test("a tool whose schema cannot be given is logged once for the adapter, not at every step", async () => {
    const lines: { message: string; details: Record<string, unknown> }[] = [];
    const made = fake([stream("tool_use.sse"), stream("after_tool.sse")], {
      log: (message, details) => lines.push({ message, details }),
    });
    const tools: TurnRequest["tools"] = [
      ...TOOLS,
      {
        name: "refers_elsewhere",
        description: "Has a $ref",
        inputSchema: { type: "object", properties: { a: { $ref: "#/definitions/a" } } },
      },
    ];
    for (let step = 0; step < 2; step += 1) {
      for await (const _ of made.adapter.stream(
        { ...request([ask]), tools },
        new AbortController().signal,
      )) {
        // drained
      }
    }
    expect(made.requests()).toHaveLength(2);
    expect(lines).toEqual([
      {
        message: "A tool was left out: its schema cannot be given to this provider",
        details: { tool: "refers_elsewhere", losses: ["$ref"] },
      },
    ]);
  });

  test("the key never appears in an event, an error, a log line or a fixture", async () => {
    const lines: unknown[] = [];
    const log = (message: string, details: Record<string, unknown>) =>
      lines.push({ message, details });
    const everything: unknown[] = [];
    for (const replies of [
      [stream("thinking_tool_use.sse")],
      [stream("refusal.sse")],
      [status(401, "401.json")],
      [status(429, "429.json", { "retry-after": "20" })],
      [status(400, "400.json")],
      [stream("rate_limited_mid_stream.sse")],
    ]) {
      const made = fake(replies, { log });
      everything.push(await run(made.adapter, [ask]));
    }
    const listed = fake([status(401, "401.json")], { log });
    everything.push(await listed.adapter.checkKey(KEY));
    await listed.adapter.listModels(KEY).catch((error: unknown) => {
      everything.push(String(error), JSON.stringify(error), (error as Error).stack);
    });
    const marker = "MARKER";
    expect(JSON.stringify(everything)).not.toContain(marker);
    expect(JSON.stringify(lines)).not.toContain(marker);
    for (const name of readdirSync(FIXTURES)) {
      const text = fixture(name);
      expect(text, name).not.toContain(marker);
      expect(text, name).not.toMatch(/sk-ant-[a-z0-9]/i);
    }
  });

  test("the model list pages through every page and suggests claude-opus-5-5 only when listed", async () => {
    const made = fake([
      json({
        data: [
          { type: "model", id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" },
          { type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5" },
        ],
        has_more: true,
        first_id: "claude-sonnet-5-5",
        last_id: "claude-opus-5-5",
      }),
      json({
        data: [{ type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }],
        has_more: true,
        first_id: "claude-haiku-5-5",
        last_id: "claude-haiku-5-5",
      }),
      json({
        data: [{ type: "model", id: "claude-opus-4-6" }],
        has_more: false,
        first_id: "claude-opus-4-6",
        last_id: "claude-opus-4-6",
      }),
    ]);
    const models = await made.adapter.listModels(KEY);
    expect(models).toEqual([
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      { id: "claude-opus-5-5", name: "Claude Opus 5.5", suggested: true },
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
      { id: "claude-opus-4-6", name: "claude-opus-4-6" },
    ]);
    expect(made.requests().map((r) => r.path.replace(/^\/c\d+/, ""))).toEqual([
      "/v1/models?limit=100",
      "/v1/models?limit=100&after_id=claude-opus-5-5",
      "/v1/models?limit=100&after_id=claude-haiku-5-5",
    ]);
    for (const one of made.requests()) {
      expect(one.headers["x-api-key"]).toBe(KEY);
      expect(one.headers["anthropic-version"]).toBe("2023-06-01");
    }

    const without = fake([
      json({
        data: [{ id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }],
        has_more: false,
      }),
    ]);
    const none = await without.adapter.listModels(KEY);
    expect(none.some((m) => m.suggested)).toBe(false);
  });

  test("a key check answers ok, refused or unreachable, with words", async () => {
    const ok = fake([json({ data: [{ id: MODEL }], has_more: false })]);
    expect(await ok.adapter.checkKey(KEY)).toEqual({ status: "ok" });
    const refused = fake([status(401, "401.json")]);
    expect(await refused.adapter.checkKey(KEY)).toEqual({
      status: "refused",
      words: errorWords("key_refused"),
    });
    const gone = fake([], { unreachable: true });
    expect(await gone.adapter.checkKey(KEY)).toEqual({
      status: "unreachable",
      words: errorWords("unreachable"),
    });
  });
});
