/**
 * The Gemini adapter (#259) against a local fake of the Gemini API, which answers from the
 * streams in `fixtures/gemini`. No key and no network: every request goes to the fake through
 * the `fetch` the adapter is given.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { Ajv } from "ajv";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { FetchFunction, TurnRequest } from "./adapter.js";
import { adapterContract, type ContractCase } from "./contract.js";
import type { Message, Part } from "./conversation.js";
import { errorWords } from "./errors.js";
import type { TurnEvent } from "./events.js";
import { GEMINI_SUGGESTED_MODEL, geminiAdapter, geminiThinking } from "./gemini.js";
import { pickerModels } from "./models.js";
import { type JsonSchema, type Log, modelSchema, type ToolSpec } from "./schema.js";

const FIXTURES = new URL("./fixtures/gemini/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");
const KEY = "AIza-gemini-MARKER-0000";

interface Recorded {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * What the fake answers with: a stream played from the fixtures (`<name>.sse`, or
 * `<name>.<step>.sse` for the step-th request of a conversation), or an error from
 * `<name>.json`. `delayMs` waits between the stream's chunks.
 */
interface Play {
  stream?: string;
  error?: string;
  delayMs?: number;
}

let server: Server;
let base: string;
let play: Play = {};
let requests: Recorded[] = [];
let streams = 0;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const recorded: Recorded = {
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    };
    requests.push(recorded);
    if (recorded.path.startsWith("/v1beta/models?")) {
      if (play.error) return answerError(res, play.error);
      const page = new URL(recorded.path, "http://fake").searchParams.get("pageToken");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(fixture(page === "page/2==" ? "models.2.json" : "models.1.json"));
      return;
    }
    if (play.error) return answerError(res, play.error);
    streams++;
    const name = play.stream ?? "text";
    const file = readdirSync(FIXTURES).includes(`${name}.${streams}.sse`)
      ? `${name}.${streams}.sse`
      : `${name}.sse`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of fixture(file)
      .split("\n\n")
      .filter((one) => one.trim())) {
      if (res.destroyed) return;
      res.write(`${event}\n\n`);
      if (play.delayMs) await sleep(play.delayMs);
    }
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1beta`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

afterEach(() => {
  play = {};
  requests = [];
  streams = 0;
});

function answerError(res: import("node:http").ServerResponse, name: string) {
  const { status, headers, body } = JSON.parse(fixture(`${name}.json`)) as {
    status: number;
    headers: Record<string, string>;
    body: unknown;
  };
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** A `fetch` that records each call it is given, as the egress guard's would be called. */
function recordingFetch(refuse?: () => Error) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch: FetchFunction = async (input, init) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    calls.push({ url, init });
    if (refuse) throw refuse();
    return globalThis.fetch(input, init);
  };
  return { fetch, calls };
}

/** Refused before it leaves, as the egress guard refuses an address it may not reach. */
class EgressRefused extends Error {
  override name = "EgressRefused";
}

const PLAYS: Record<ContractCase, Play> = {
  text: { stream: "text" },
  tool_round: { stream: "tool_round" },
  two_tool_calls: { stream: "two_tool_calls" },
  refusal: { stream: "refusal" },
  length: { stream: "length" },
  key_refused: { error: "key_refused" },
  rate_limited: { error: "rate_limited" },
  provider_down: { error: "provider_down" },
  bad_request: { error: "bad_request" },
  unreachable: {},
  cancel: { stream: "cancel", delayMs: 400 },
  meta: { stream: "meta" },
};

adapterContract("The Gemini adapter", {
  key: KEY,
  model: GEMINI_SUGGESTED_MODEL,
  setup(which, { log }) {
    play = PLAYS[which];
    requests = [];
    streams = 0;
    const { fetch, calls } = recordingFetch(
      which === "unreachable" ? () => new EgressRefused("refused") : undefined,
    );
    return {
      adapter: geminiAdapter({ fetch, baseURL: base, log }),
      requestSignals: () => calls.flatMap((c) => (c.init?.signal ? [c.init.signal] : [])),
      lastSent: () => requests.at(-1)?.body ?? "",
    };
  },
});

const ask: Message = { role: "user", parts: [{ type: "text", text: "How did run 01J go?" }] };

async function turn(
  options: {
    stream?: string;
    error?: string;
    tools?: ToolSpec[];
    messages?: Message[];
    log?: Log;
    fetch?: FetchFunction;
    model?: string;
    thinking?: TurnRequest["thinking"];
  } = {},
) {
  play = {
    ...(options.stream ? { stream: options.stream } : {}),
    ...(options.error ? { error: options.error } : {}),
  };
  const recording = recordingFetch();
  const adapter = geminiAdapter({
    fetch: options.fetch ?? recording.fetch,
    baseURL: base,
    ...(options.log ? { log: options.log } : {}),
  });
  const request: TurnRequest = {
    ...(options.thinking ? { thinking: options.thinking } : {}),
    key: KEY,
    model: options.model ?? GEMINI_SUGGESTED_MODEL,
    system: "You are the assistant.",
    messages: options.messages ?? [ask],
    tools: options.tools ?? [],
    maxOutputTokens: 200,
  };
  const events: TurnEvent[] = [];
  for await (const event of adapter.stream(request, new AbortController().signal)) {
    events.push(event);
  }
  return { events, calls: recording.calls };
}

const stopOf = (events: TurnEvent[]) =>
  events.find((e) => e.type === "stop") as Extract<TurnEvent, { type: "stop" }>;

interface GeminiBody {
  systemInstruction?: { parts: { text: string }[] };
  contents: { role: string; parts: Record<string, unknown>[] }[];
  tools?: { functionDeclarations: { name: string; parametersJsonSchema?: unknown }[] }[];
  generationConfig?: { maxOutputTokens?: number; thinkingConfig?: unknown };
}
const sent = (index = -1) => JSON.parse(requests.at(index)?.body ?? "{}") as GeminiBody;

describe("the thinking setting (#375)", () => {
  const configOf = async (thinking: TurnRequest["thinking"], model?: string) => {
    await turn({ ...(thinking ? { thinking } : {}), ...(model ? { model } : {}) });
    return sent().generationConfig?.thinkingConfig;
  };

  test("is a thinking level for Gemini 3 and later", async () => {
    expect(await configOf("light")).toEqual({ thinkingLevel: "low" });
    expect(await configOf("standard")).toEqual({ thinkingLevel: "medium" });
    expect(await configOf("thorough")).toEqual({ thinkingLevel: "high" });
    for (const model of ["gemini-3-pro-preview", "gemini-3.5-flash", "gemini-pro-latest"]) {
      expect(geminiThinking("light", model), model).toEqual({
        providerOptions: { google: { thinkingConfig: { thinkingLevel: "low" } } },
      });
    }
  });

  test("is a budget of thinking tokens for Gemini 2.5, within the step's output", async () => {
    expect(await configOf("light", "gemini-2.5-flash")).toEqual({ thinkingBudget: 1024 });
    expect(await configOf("thorough", "gemini-2.5-pro")).toEqual({ thinkingBudget: 4096 });
  });

  test("is not sent to a model that does not think, or when none is set", async () => {
    expect(await configOf("thorough", "gemini-2.0-flash")).toBeUndefined();
    expect(await configOf(undefined)).toBeUndefined();
    for (const model of ["gemini-1.5-pro", "gemma-3-27b-it", "gemini-3-pro-image-preview"]) {
      expect(geminiThinking("thorough", model), model).toEqual({});
    }
  });
});

describe("a request to Gemini", () => {
  test("streams content with the platform's instructions, the conversation and the key in its header", async () => {
    await turn();
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe(
      `/v1beta/models/${GEMINI_SUGGESTED_MODEL}:streamGenerateContent?alt=sse`,
    );
    expect(request?.headers["x-goog-api-key"]).toBe(KEY);
    // The key goes only in its header: never in the address or the body.
    expect(request?.path).not.toContain(KEY);
    expect(request?.body).not.toContain(KEY);
    const body = sent();
    expect(body.systemInstruction?.parts[0]?.text).toBe("You are the assistant.");
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "How did run 01J go?" }] }]);
    expect(body.generationConfig?.maxOutputTokens).toBe(200);
  });

  test("goes only through the fetch it is given, and never uses a key from the environment", async () => {
    const before = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = "AIza-environment-MARKER";
    try {
      const { calls } = await turn();
      const adapter = geminiAdapter({ fetch: recordingFetch().fetch, baseURL: base });
      const listing = recordingFetch();
      await geminiAdapter({ fetch: listing.fetch, baseURL: base }).listModels(KEY);
      expect(adapter.id).toBe("gemini");
      // Every request the fake saw came through a fetch the test gave.
      expect(calls.length + listing.calls.length).toBe(requests.length);
      for (const request of requests) {
        expect(request.headers["x-goog-api-key"]).toBe(KEY);
        expect(JSON.stringify(request)).not.toContain("AIza-environment-MARKER");
      }
    } finally {
      if (before === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      else process.env.GOOGLE_GENERATIVE_AI_API_KEY = before;
    }
  });

  test("the thought signature is kept as meta.google on its part and sent back unchanged", async () => {
    const first = await turn({ stream: "meta" });
    const call = first.events.find((e) => e.type === "tool_call");
    const text = first.events.find((e) => e.type === "part" && e.part.type === "text");
    expect(call?.type === "tool_call" && call.call.meta).toEqual({
      google: { thoughtSignature: "CiQBVKhc7call-thought-signature+/=" },
    });
    expect(text?.type === "part" && text.part.meta).toEqual({
      google: { thoughtSignature: "CiQBVKhc7text-thought-signature+/=" },
    });
    expect(first.events.find((e) => e.type === "usage")).toMatchObject({
      type: "usage",
      input: 80,
      output: 12,
    });
    // The next step sends each signature back on the part it came with.
    const parts = first.events.flatMap((e): Part[] =>
      e.type === "part" ? [e.part] : e.type === "tool_call" ? [e.call] : [],
    );
    const callId = call?.type === "tool_call" ? call.call.id : "";
    await turn({
      stream: "meta",
      messages: JSON.parse(
        JSON.stringify([
          ask,
          { role: "assistant", parts },
          {
            role: "tool",
            parts: [
              {
                type: "tool_result",
                callId,
                name: "get_run",
                content: { status: "succeeded" },
                isError: false,
              },
            ],
          },
        ]),
      ) as Message[],
    });
    const model = sent().contents.find((content) => content.role === "model");
    expect(model?.parts).toEqual([
      { text: "Let me look.", thoughtSignature: "CiQBVKhc7text-thought-signature+/=" },
      {
        // The id is the one the package gave the call, sent back with its result.
        functionCall: { id: callId, name: "get_run", args: { runId: "01J" } },
        thoughtSignature: "CiQBVKhc7call-thought-signature+/=",
      },
    ]);
    const answer = sent().contents.at(-1);
    expect(JSON.stringify(answer)).toContain("succeeded");
  });
});

describe("tool schemas go to Gemini as JSON Schema", () => {
  const fernhill = JSON.parse(fixture("fernhill-tools.json")) as {
    tools: { name: string; inputSchema: JsonSchema }[];
  };

  test("every Fernhill script's and flow start's input, and every fixed MCP tool, is sent as parametersJsonSchema, less the keywords no model uses", async () => {
    const names = fernhill.tools.map((tool) => tool.name);
    // The recording holds Fernhill's scripts and flow starts and the fixed tools.
    expect(names.filter((name) => name.startsWith("run_")).length).toBeGreaterThan(20);
    expect(names.filter((name) => name.startsWith("start_")).length).toBeGreaterThan(0);
    for (const fixed of [
      "get_run",
      "get_flow_run",
      "list_approvals",
      "decide_approval",
      "get_health",
      "get_figures",
    ]) {
      expect(names).toContain(fixed);
    }
    const lines: unknown[] = [];
    await turn({
      tools: fernhill.tools.map((tool) => ({
        name: tool.name,
        description: `The tool ${tool.name}.`,
        inputSchema: tool.inputSchema,
      })),
      log: (message, details) => lines.push({ message, details }),
    });
    const declared = sent().tools?.[0]?.functionDeclarations ?? [];
    expect(declared.map((one) => one.name)).toEqual(names);
    for (const tool of fernhill.tools) {
      const one = declared.find((d) => d.name === tool.name);
      expect(one, tool.name).toBeDefined();
      expect(one?.parametersJsonSchema, tool.name).toEqual(modelSchema(tool.inputSchema));
      expect(one, tool.name).not.toHaveProperty("parameters");
    }
    expect(JSON.stringify(declared)).not.toContain("x-order");
    // Nothing was left out or lost.
    expect(lines).toEqual([]);
  });

  test("pattern, format, enum, nested objects and an untyped object go as they are", async () => {
    const schema: JsonSchema = {
      type: "object",
      properties: {
        at: { type: "string", format: "date-time" },
        code: { type: "string", pattern: "^[A-Z]{3}-\\d{4}$" },
        status: { type: "string", enum: ["booked", "checked-in", "completed"] },
        owner: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1 },
            pets: {
              type: "array",
              items: { type: "object", properties: { species: { type: "string" } } },
            },
          },
          required: ["name"],
        },
        extra: { type: "object", additionalProperties: true },
      },
      required: ["code"],
      additionalProperties: false,
    };
    await turn({
      tools: [{ name: "smoke", description: "Everything at once.", inputSchema: schema }],
    });
    expect(sent().tools?.[0]?.functionDeclarations[0]?.parametersJsonSchema).toEqual(schema);
  });

  test("a schema with $ref is left out, and the log says why", async () => {
    const lines: { message: string; details: Record<string, unknown> }[] = [];
    await turn({
      tools: [
        {
          name: "refers",
          description: "Refers elsewhere.",
          inputSchema: { type: "object", properties: { a: { $ref: "#/$defs/a" } } },
        },
        {
          name: "plain",
          description: "Plain.",
          inputSchema: { type: "object", properties: { a: { type: "string" } } },
        },
      ],
      log: (message, details) => lines.push({ message, details }),
    });
    expect(sent().tools?.[0]?.functionDeclarations.map((d) => d.name)).toEqual(["plain"]);
    expect(lines).toEqual([
      {
        message: "A tool was left out: its schema cannot be given to this provider",
        details: { tool: "refers", losses: ["$ref"] },
      },
    ]);
  });

  test("the arguments Gemini gives come back as given, for the loop to check against the original schema", async () => {
    // The loop (#262) checks a call's input against the tool's own schema before it runs, so
    // whatever Gemini ignores in a schema cannot let an input through. The adapter's part is
    // to hand the input on untouched: it neither repairs nor drops what breaks the schema.
    const original: JsonSchema = {
      type: "object",
      properties: { runId: { type: "string", pattern: "^01[A-Z0-9]{24}$" } },
      required: ["runId"],
      additionalProperties: false,
    };
    const { events } = await turn({
      stream: "tool_round",
      tools: [{ name: "get_run", description: "Reads a run", inputSchema: original }],
    });
    const call = events.find((e) => e.type === "tool_call");
    expect(call?.type === "tool_call" && call.call.input).toEqual({ runId: "01J" });
    const check = new Ajv({ strict: true }).compile(original);
    expect(check(call?.type === "tool_call" ? call.call.input : undefined)).toBe(false);
    expect(check.errors?.[0]?.keyword).toBe("pattern");
  });
});

describe("how a Gemini step ends", () => {
  test("a prompt blocked before any output is a refusal", async () => {
    const { events } = await turn({ stream: "blocked_prompt" });
    const stop = stopOf(events);
    expect(stop).toMatchObject({ reason: "refusal", raw: "PROHIBITED_CONTENT" });
    expect(stop.error).toBeUndefined();
    expect(events.some((e) => e.type === "text")).toBe(false);
  });

  test("a safety stop is a refusal, with the raw reason kept for the log", async () => {
    const { events } = await turn({ stream: "refusal" });
    expect(stopOf(events)).toMatchObject({ reason: "refusal", raw: "SAFETY" });
  });

  test("MALFORMED_FUNCTION_CALL is an error, in words", async () => {
    const { events } = await turn({ stream: "malformed" });
    const stop = stopOf(events);
    expect(stop).toMatchObject({ reason: "error", raw: "MALFORMED_FUNCTION_CALL" });
    expect(stop.error?.words).toBe(errorWords("provider_down"));
  });

  test("the output limit is length", async () => {
    const { events } = await turn({ stream: "length" });
    expect(stopOf(events)).toMatchObject({ reason: "length", raw: "MAX_TOKENS" });
  });
});

describe("Gemini's errors in our words", () => {
  test.each([
    ["key_refused", "key_refused", 400],
    ["forbidden", "key_refused", 403],
    ["rate_limited", "rate_limited", 429],
    ["provider_down", "provider_down", 503],
    ["bad_request", "bad_request", 400],
  ] as const)("%s is %s", async (name, kind, status) => {
    const { events } = await turn({ error: name });
    const stop = stopOf(events);
    expect(stop.error).toMatchObject({
      kind,
      status,
      words: errorWords(kind, stop.error?.retryAfter),
    });
    expect(JSON.stringify(events)).not.toContain(KEY);
    // Never the provider's own message, which may echo what was sent.
    expect(JSON.stringify(events)).not.toContain("Please");
  });

  test("a project with billing off is out of credit, not a refused key", async () => {
    const { events } = await turn({ error: "billing_disabled" });
    expect(stopOf(events).error).toEqual({
      kind: "rate_limited",
      status: 403,
      cause: "out_of_credit",
      words: errorWords("rate_limited", undefined, "out_of_credit"),
    });
  });

  test("a refusal by the egress guard and a refused connection are unreachable", async () => {
    const guarded = recordingFetch(() => new EgressRefused("refused"));
    const refused = await turn({ fetch: guarded.fetch });
    expect(stopOf(refused.events).error?.kind).toBe("unreachable");
    const closed = await turn({
      fetch: (input, init) => globalThis.fetch(String(input).replace(/:\d+\//, ":1/"), init),
    });
    expect(stopOf(closed.events).error).toMatchObject({
      kind: "unreachable",
      words: errorWords("unreachable"),
    });
  });
});

describe("the key's models", () => {
  test("are read live, page by page, keeping those that generate content, with Neon suggested", async () => {
    const { fetch, calls } = recordingFetch();
    const models = await geminiAdapter({ fetch, baseURL: base }).listModels(KEY);
    // Speech, image and music models generate content too: they are listed, marked as not chatting.
    expect(models).toEqual([
      { id: "gemini-4-neon", name: "Gemini 4 Neon", suggested: true },
      { id: "gemini-3.8-flash-preview-tts", name: "Gemini 3.8 Flash Preview TTS", chat: false },
      { id: "gemini-3.8-pro-preview-tts", name: "Gemini 3.8 Pro Preview TTS", chat: false },
      { id: "gemini-3-pro-image-preview", name: "Nano Banana Pro", chat: false },
      { id: "nano-banana-pro-preview", name: "Nano Banana Pro", chat: false },
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
      { id: "gemini-3.8-flash-001", name: "Gemini 3.8 Flash" },
      { id: "gemini-3-pro-image", name: "Nano Banana Pro", chat: false },
      { id: "lyria-3-preview", name: "Lyria 3 Preview", chat: false },
    ]);
    // The picker offers those that chat, a repeated name with its id.
    expect(pickerModels(models)).toEqual([
      { id: "gemini-4-neon", name: "Gemini 4 Neon", suggested: true },
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash (gemini-3.8-flash)" },
      { id: "gemini-3.8-flash-001", name: "Gemini 3.8 Flash (gemini-3.8-flash-001)" },
    ]);
    // A model the tenant chose stays offered, even one that cannot chat.
    expect(pickerModels(models, "nano-banana-pro-preview").map((one) => one.name)).toEqual([
      "Gemini 4 Neon",
      "Nano Banana Pro",
      "Gemini 3.8 Flash (gemini-3.8-flash)",
      "Gemini 3.8 Flash (gemini-3.8-flash-001)",
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      `${base}/models?pageSize=1000`,
      `${base}/models?pageSize=1000&pageToken=page%2F2%3D%3D`,
    ]);
    for (const request of requests) {
      expect(request.method).toBe("GET");
      expect(request.headers["x-goog-api-key"]).toBe(KEY);
      expect(request.path).not.toContain(KEY);
    }
  });

  test("a key is checked by listing them", async () => {
    const adapter = (refuse?: () => Error) =>
      geminiAdapter({ fetch: recordingFetch(refuse).fetch, baseURL: base });
    expect(await adapter().checkKey(KEY)).toEqual({ status: "ok" });
    play = { error: "key_refused" };
    expect(await adapter().checkKey(KEY)).toEqual({
      status: "refused",
      words: errorWords("key_refused"),
    });
    play = { error: "forbidden" };
    expect((await adapter().checkKey(KEY)).status).toBe("refused");
    play = { error: "provider_down" };
    expect((await adapter().checkKey(KEY)).status).toBe("unreachable");
    play = {};
    expect(await adapter(() => new EgressRefused("refused")).checkKey(KEY)).toEqual({
      status: "unreachable",
      words: errorWords("unreachable"),
    });
  });
});

test("no fixture holds a key", () => {
  for (const file of readdirSync(FIXTURES)) {
    const text = fixture(file);
    // Google's API keys start with AIza.
    expect(text, file).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(text, file).not.toContain("MARKER");
  }
});
