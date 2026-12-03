/**
 * The OpenAI adapter against a fake OpenAI: a local server that answers with the recorded
 * Responses streams in `fixtures/openai/`, so no key and no network are needed.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { FetchFunction, TurnRequest } from "./adapter.js";
import { adapterContract, type ContractCase } from "./contract.js";
import type { Message, Part } from "./conversation.js";
import { errorWords } from "./errors.js";
import type { TurnEvent } from "./events.js";
import { pickerModels } from "./models.js";
import {
  OPENAI_SUGGESTED_MODEL,
  openaiAdapter,
  openaiBodyCode,
  openaiSuggestedModel,
} from "./openai.js";
import { type Script, scriptedAdapter } from "./scripted.js";

const FIXTURES = new URL("./fixtures/openai/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");
/** A recorded stream, one SSE event per chunk. */
const events = (name: string) =>
  fixture(`${name}.sse`)
    .split("\n\n")
    .filter((one) => one.trim() !== "")
    .map((one) => `${one}\n\n`);

const KEY = "sk-contract-MARKER-0000";

type Answer =
  | { stream: string; delayMs?: number }
  | { status: number; body: unknown; headers?: Record<string, string> };

interface Received {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server;
let base = "";
let answers: Answer[] = [];
const received: Received[] = [];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    received.push({
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(fixture("models.json"));
      return;
    }
    const answer = answers.shift();
    if (!answer) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"error":{"message":"no answer left","type":"server_error"}}');
      return;
    }
    if ("status" in answer) {
      res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
      res.end(JSON.stringify(answer.body));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const one of events(answer.stream)) {
      if (res.destroyed) return;
      res.write(one);
      if (answer.delayMs) await new Promise((r) => setTimeout(r, answer.delayMs));
    }
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(
  () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    }),
);

afterEach(() => {
  answers = [];
});

/** The `fetch` the adapter is given, recording each request's signal as the guard's would. */
function recordingFetch() {
  const signals: AbortSignal[] = [];
  const fetch: FetchFunction = (input, init) => {
    if (init?.signal) signals.push(init.signal);
    return globalThis.fetch(input, init);
  };
  return { fetch, signals };
}

const lastResponsesBody = () => received.filter((r) => r.path === "/v1/responses").at(-1)?.body;

const CASES: Record<ContractCase, Answer[]> = {
  text: [{ stream: "text" }],
  tool_round: [{ stream: "tool_call" }, { stream: "tool_answer" }],
  two_tool_calls: [{ stream: "two_tool_calls" }],
  refusal: [{ stream: "refusal" }],
  length: [{ stream: "length" }],
  key_refused: [
    {
      status: 401,
      body: {
        error: {
          message: "Incorrect API key provided.",
          type: "invalid_request_error",
          code: "invalid_api_key",
        },
      },
    },
  ],
  rate_limited: [
    {
      status: 429,
      headers: { "retry-after": "20" },
      body: {
        error: { message: "Rate limit reached.", type: "requests", code: "rate_limit_exceeded" },
      },
    },
  ],
  provider_down: [
    {
      status: 503,
      body: { error: { message: "The server is overloaded.", type: "server_error" } },
    },
  ],
  bad_request: [
    {
      status: 400,
      body: { error: { message: "Invalid schema.", type: "invalid_request_error", code: null } },
    },
  ],
  unreachable: [],
  cancel: [{ stream: "cancel", delayMs: 100 }],
  meta: [{ stream: "meta" }, { stream: "tool_answer" }],
};

adapterContract("The OpenAI adapter", {
  key: KEY,
  model: OPENAI_SUGGESTED_MODEL,
  // The function call's item id: the package sends it only when OpenAI stores the response.
  unsent: ["fc_meta"],
  setup(which, { log }) {
    answers = [...CASES[which]];
    const { fetch, signals } = recordingFetch();
    // A port nothing listens on: the request never reaches a provider.
    const baseURL = which === "unreachable" ? "http://127.0.0.1:9/v1" : base;
    return {
      adapter: openaiAdapter({ fetch, baseURL, log }),
      requestSignals: () => signals,
      lastSent: () => lastResponsesBody() ?? "",
    };
  },
});

const ask: Message = { role: "user", parts: [{ type: "text", text: "How did run 01J go?" }] };

async function run(
  messages: Message[],
  options: { key?: string; model?: string; thinking?: TurnRequest["thinking"] } = {},
) {
  const { fetch } = recordingFetch();
  const adapter = openaiAdapter({ fetch, baseURL: base });
  const request: TurnRequest = {
    ...(options.thinking ? { thinking: options.thinking } : {}),
    key: options.key ?? KEY,
    model: options.model ?? OPENAI_SUGGESTED_MODEL,
    system: "You are the assistant.",
    messages,
    tools: [
      {
        name: "get_run",
        description: "Reads a run",
        inputSchema: {
          type: "object",
          properties: { runId: { type: "string" } },
          required: ["runId"],
          additionalProperties: false,
        },
      },
    ],
    maxOutputTokens: 200,
  };
  const out: TurnEvent[] = [];
  for await (const event of adapter.stream(request, new AbortController().signal)) out.push(event);
  return out;
}

describe("The OpenAI adapter's requests", () => {
  test("go to the Responses API with the tenant's key, unstored, with tools non-strict", async () => {
    answers = [{ stream: "text" }];
    await run([ask]);
    const sent = received.filter((r) => r.path === "/v1/responses").at(-1);
    expect(sent?.method).toBe("POST");
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(sent?.body ?? "{}");
    expect(body).toMatchObject({ model: OPENAI_SUGGESTED_MODEL, stream: true, store: false });
    expect(body.include).toContain("reasoning.encrypted_content");
    expect(body.previous_response_id).toBeUndefined();
    expect(body.conversation).toBeUndefined();
    expect(body.tools).toEqual([
      expect.objectContaining({ type: "function", name: "get_run", strict: false }),
    ]);
  });

  test("carry the thinking setting as the reasoning effort, only to a model that reasons, and one it takes (#375)", async () => {
    const reasoningOf = async (thinking?: TurnRequest["thinking"], model?: string) => {
      answers = [{ stream: "text" }];
      await run([ask], { ...(thinking ? { thinking } : {}), ...(model ? { model } : {}) });
      const sent = received.filter((r) => r.path === "/v1/responses").at(-1);
      return JSON.parse(sent?.body ?? "{}").reasoning;
    };
    // The effort alone: no reasoning summary is asked for, as none was before, and none is shown.
    expect(await reasoningOf("light", "gpt-5.2")).toEqual({ effort: "low" });
    expect(await reasoningOf("standard", "gpt-5.2")).toEqual({ effort: "medium" });
    expect(await reasoningOf("thorough", "gpt-5.2")).toEqual({ effort: "high" });
    // A model that takes one effort only is sent that one, not refused.
    expect(await reasoningOf("light", "gpt-5-pro")).toEqual({ effort: "high" });
    // A model that does not reason is sent no reasoning at all.
    expect(await reasoningOf("thorough", "gpt-4.1")).toBeUndefined();
    // No setting: OpenAI's default, as before.
    expect(await reasoningOf(undefined, "gpt-5.2")).toBeUndefined();
  });

  test("never use OPENAI_API_KEY or OPENAI_BASE_URL from the environment", async () => {
    const before = { key: process.env.OPENAI_API_KEY, url: process.env.OPENAI_BASE_URL };
    process.env.OPENAI_API_KEY = "sk-environment-0000";
    process.env.OPENAI_BASE_URL = "http://127.0.0.1:9/elsewhere";
    try {
      answers = [{ stream: "text" }];
      const out = await run([ask]);
      expect(out.at(-1)).toMatchObject({ type: "stop", reason: "end" });
      const sent = received.filter((r) => r.path === "/v1/responses").at(-1);
      expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(JSON.stringify(received)).not.toContain("sk-environment");
      // Without an address in settings, OpenAI's own is used, never the environment's.
      const seen: string[] = [];
      const adapter = openaiAdapter({
        fetch: (input) => {
          seen.push(String(input instanceof Request ? input.url : input));
          return Promise.reject(new TypeError("fetch failed"));
        },
      });
      await adapter.checkKey(KEY);
      expect(seen).toEqual(["https://api.openai.com/v1/models"]);
    } finally {
      for (const [name, value] of [
        ["OPENAI_API_KEY", before.key],
        ["OPENAI_BASE_URL", before.url],
      ] as const) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
    }
  });

  test("turn three is sent whole from the stored copy alone, with nothing kept by OpenAI", async () => {
    answers = [{ stream: "meta" }, { stream: "tool_answer" }];
    const first = await run([ask]);
    const parts = first.flatMap((e): Part[] =>
      e.type === "part" ? [e.part] : e.type === "tool_call" ? [e.call] : [],
    );
    const call = first.find((e) => e.type === "tool_call");
    const callId = call?.type === "tool_call" ? call.call.id : "";
    const turnTwo: Message[] = [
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
    ];
    const second = await run(turnTwo);
    const answer = second.flatMap((e): Part[] => (e.type === "part" ? [e.part] : []));
    // Stored as JSON, read back in a new process: only our copy carries the conversation.
    const stored = JSON.parse(
      JSON.stringify([
        ...turnTwo,
        { role: "assistant", parts: answer },
        { role: "user", parts: [{ type: "text", text: "And run 01K?" }] },
      ]),
    ) as Message[];
    answers = [{ stream: "turn_three" }];
    const third = await run(stored);
    expect(third.at(-1)).toMatchObject({ type: "stop", reason: "end" });
    const body = JSON.parse(lastResponsesBody() ?? "{}");
    expect(body.store).toBe(false);
    expect(body.previous_response_id).toBeUndefined();
    expect(JSON.stringify(body.input)).not.toContain("item_reference");
    const sent = JSON.stringify(body.input);
    for (const piece of [
      "How did run 01J go?",
      "gAAAAABpZ3Vtb3JlYXNvbmluZy1lbmNyeXB0ZWQ+/=",
      '\\"runId\\":\\"01J\\"',
      "succeeded",
      "Run 01J succeeded.",
      "And run 01K?",
    ]) {
      expect(sent).toContain(piece);
    }
  });

  test("the same Fernhill question gives the loop the same events as the scripted adapter", async () => {
    const question: Message = {
      role: "user",
      parts: [{ type: "text", text: "Did the restock alert run this morning?" }],
    };
    const script: Script = {
      turns: [
        {
          events: [
            { type: "reasoning", text: "", meta: { itemId: "rs_fern" } },
            { type: "text", text: "Let me look at the latest run." },
            {
              type: "tool_call",
              name: "list_runs",
              input: { flow: "restock-alerts", limit: 1 },
            },
            { type: "usage", input: 412, output: 38, cached: 128 },
          ],
        },
        {
          events: [
            { type: "text", text: "The restock alert ran at 06:00 and succeeded." },
            { type: "usage", input: 412, output: 38, cached: 128 },
          ],
        },
      ],
    };
    const shape = (steps: TurnEvent[][]) =>
      steps.map((step) => {
        const out: unknown[] = [];
        for (const e of step) {
          if (e.type === "text") {
            const last = out.at(-1) as { type: string; text: string } | undefined;
            if (last?.type === "text") last.text += e.delta;
            else out.push({ type: "text", text: e.delta });
          } else if (e.type === "part") out.push({ type: e.part.type, text: e.part.text });
          else if (e.type === "tool_call")
            out.push({ type: "tool_call", name: e.call.name, input: e.call.input });
          else if (e.type === "stop") out.push({ type: "stop", reason: e.reason });
          else out.push(e);
        }
        return out;
      });
    const asked = async (stream: (messages: Message[]) => Promise<TurnEvent[]>) => {
      const first = await stream([question]);
      const call = first.find((e) => e.type === "tool_call");
      const callId = call?.type === "tool_call" ? call.call.id : "";
      const kept = first.flatMap((e): Part[] =>
        e.type === "part" ? [e.part] : e.type === "tool_call" ? [e.call] : [],
      );
      const second = await stream([
        question,
        { role: "assistant", parts: kept },
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId,
              name: "list_runs",
              content: [{ status: "succeeded", at: "06:00" }],
              isError: false,
            },
          ],
        },
      ]);
      return shape([first, second]);
    };
    answers = [{ stream: "fernhill_1" }, { stream: "fernhill_2" }];
    const openai = await asked((messages) => run(messages));
    const scripted = scriptedAdapter({ script });
    const fromScript = await asked(async (messages) => {
      const out: TurnEvent[] = [];
      for await (const e of scripted.stream(
        {
          key: "scripted-ok",
          model: "scripted-quick",
          system: "",
          messages,
          tools: [],
          maxOutputTokens: 200,
        },
        new AbortController().signal,
      ))
        out.push(e);
      return out;
    });
    expect(openai).toEqual(fromScript);
  });
});

describe("The OpenAI adapter's errors", () => {
  const quota = {
    error: {
      message: "You exceeded your current quota, please check your plan and billing details.",
      type: "insufficient_quota",
      code: "insufficient_quota",
    },
  };

  test("an account out of credit says so, and does not say to try again", async () => {
    answers = [{ status: 429, headers: { "retry-after": "20" }, body: quota }];
    const out = await run([ask]);
    const stop = out.at(-1);
    expect(stop).toMatchObject({
      type: "stop",
      reason: "error",
      error: { kind: "rate_limited", status: 429, cause: "out_of_credit" },
    });
    const words = stop?.type === "stop" ? (stop.error?.words ?? "") : "";
    expect(words).toBe(errorWords("rate_limited", undefined, "out_of_credit"));
    expect(words).toContain("out of credit");
    expect(words).toContain("A tenant admin");
    expect(words).not.toMatch(/try again/i);
    expect(stop?.type === "stop" && stop.error?.retryAfter).toBeUndefined();
  });

  test("so does a quota error OpenAI streams after answering", async () => {
    answers = [{ stream: "stream_quota" }];
    const out = await run([ask]);
    expect(out.at(-1)).toMatchObject({
      type: "stop",
      reason: "error",
      error: { kind: "rate_limited", cause: "out_of_credit" },
    });
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  test("each kind keeps the words that say who can fix it", async () => {
    const cases: [number, unknown, string][] = [
      [
        401,
        CASES.key_refused[0] && "body" in CASES.key_refused[0] ? CASES.key_refused[0].body : {},
        "key_refused",
      ],
      [
        403,
        { error: { message: "Project not allowed.", type: "invalid_request_error" } },
        "key_refused",
      ],
      [
        404,
        { error: { message: "The model does not exist.", code: "model_not_found" } },
        "bad_request",
      ],
      [500, { error: { message: "Server error.", type: "server_error" } }, "provider_down"],
    ];
    for (const [status, body, kind] of cases) {
      answers = [{ status, body }];
      const out = await run([ask]);
      const stop = out.at(-1);
      expect(stop).toMatchObject({ type: "stop", reason: "error", error: { kind, status } });
      if (stop?.type === "stop" && stop.error) {
        expect(stop.error.words).toBe(errorWords(stop.error.kind, stop.error.retryAfter));
      }
    }
  });

  test("a streamed error's code says its kind", () => {
    const streamed = (code: string, statusCode?: number) =>
      openaiBodyCode(undefined, JSON.stringify({ message: "m", code, statusCode, data: {} }));
    expect(streamed("insufficient_quota")).toEqual({
      kind: "rate_limited",
      cause: "out_of_credit",
    });
    expect(streamed("rate_limit_exceeded")).toBe("rate_limited");
    expect(streamed("invalid_api_key")).toBe("key_refused");
    expect(streamed("context_length_exceeded")).toBe("bad_request");
    expect(streamed("server_error", 500)).toBeUndefined();
    expect(openaiBodyCode(429, "not json")).toBeUndefined();
    expect(openaiBodyCode(429, JSON.stringify(quota))).toEqual({
      kind: "rate_limited",
      cause: "out_of_credit",
    });
  });
});

describe("The OpenAI adapter's models", () => {
  test("are listed live with the key, without the models that cannot chat, Sol suggested", async () => {
    const { fetch } = recordingFetch();
    const models = await openaiAdapter({ fetch, baseURL: base }).listModels(KEY);
    const sent = received.filter((r) => r.path === "/v1/models").at(-1);
    expect(sent?.method).toBe("GET");
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    // Every model is listed, newest first; those that cannot chat are marked.
    expect(models.filter((one) => one.chat !== false).map((one) => one.id)).toEqual([
      "gpt-6.2-astra",
      "gpt-6.2-sol",
      "gpt-6.1-sol",
      "o4-mini",
    ]);
    expect(
      models
        .filter((one) => one.chat === false)
        .map((one) => one.id)
        .sort(),
    ).toEqual([
      "gpt-4o-mini-transcribe",
      "gpt-6.2-sol-search-api",
      "gpt-audio-mini",
      "gpt-image-1",
      "gpt-live",
      "gpt-realtime",
      "omni-moderation-latest",
      "text-embedding-3-large",
      "tts-1",
      "whisper-1",
    ]);
    // The picker: those that chat, the suggested one first.
    expect(pickerModels(models)).toEqual([
      { id: "gpt-6.2-sol", name: "gpt-6.2-sol", suggested: true },
      { id: "gpt-6.2-astra", name: "gpt-6.2-astra" },
      { id: "gpt-6.1-sol", name: "gpt-6.1-sol" },
      { id: "o4-mini", name: "o4-mini" },
    ]);
    // A tenant that chose a realtime model keeps it listed.
    expect(pickerModels(models, "gpt-live").map((one) => one.id)).toEqual([
      "gpt-6.2-sol",
      "gpt-live",
      "gpt-6.2-astra",
      "gpt-6.1-sol",
      "o4-mini",
    ]);
  });

  test("suggest the newest Sol the key can use when it cannot use the default", () => {
    expect(openaiSuggestedModel(["gpt-6-sol", "gpt-6.1-sol", "gpt-5.6-sol", "gpt-6.2-astra"])).toBe(
      "gpt-6.1-sol",
    );
    expect(openaiSuggestedModel(["gpt-7-sol", OPENAI_SUGGESTED_MODEL])).toBe(
      OPENAI_SUGGESTED_MODEL,
    );
    expect(openaiSuggestedModel(["gpt-6.2-astra", "o4-mini"])).toBeUndefined();
  });

  test("checking a key answers ok, refused or unreachable, in the shared words", async () => {
    const ok = await openaiAdapter({ fetch: globalThis.fetch, baseURL: base }).checkKey(KEY);
    expect(ok).toEqual({ status: "ok" });
    const refusing: FetchFunction = async () =>
      new Response(
        JSON.stringify({
          error: { message: "Incorrect API key provided.", code: "invalid_api_key" },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    expect(await openaiAdapter({ fetch: refusing, baseURL: base }).checkKey(KEY)).toEqual({
      status: "refused",
      words: errorWords("key_refused"),
    });
    const away = await openaiAdapter({
      fetch: globalThis.fetch,
      baseURL: "http://127.0.0.1:9/v1",
    }).checkKey(KEY);
    expect(away).toEqual({ status: "unreachable", words: errorWords("unreachable") });
  });
});

test("the recorded streams hold no key", () => {
  for (const name of readdirSync(FIXTURES)) {
    expect(readFileSync(new URL(name, FIXTURES), "utf8")).not.toMatch(/sk-[A-Za-z0-9]/);
  }
});
