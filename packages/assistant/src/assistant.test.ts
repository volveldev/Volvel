import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APICallError,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { Ajv } from "ajv";
import { describe, expect, test } from "vitest";
import type { ProviderAdapter, TurnRequest } from "./adapter.js";
import {
  CONTEXT_CLOSE,
  CONTEXT_OPEN,
  conversationSchema,
  type Message,
  type Part,
} from "./conversation.js";
import { modelAdapter, streamTurn, toPrompt } from "./convert.js";
import { errorWords, mapError, retryAfterOf } from "./errors.js";
import { ERROR_KINDS, type TurnEvent } from "./events.js";
import { leanSchema, prepareTools, translateSchema } from "./schema.js";
import {
  loadScripts,
  resolveInput,
  SCRIPTED_KEY,
  type Script,
  scriptedAdapter,
  scriptedModel,
  scriptProblems,
  turnFor,
} from "./scripted.js";

const KEY = "sk-test-MARKER-1234";

const request = (messages: Message[], tools: TurnRequest["tools"] = []): TurnRequest => ({
  key: KEY,
  model: "scripted-quick",
  system: "You are the assistant.",
  messages,
  tools,
  maxOutputTokens: 500,
});

async function collect(adapter: ProviderAdapter, messages: Message[], signal?: AbortSignal) {
  const events: TurnEvent[] = [];
  for await (const e of adapter.stream(request(messages), signal ?? new AbortController().signal)) {
    events.push(e);
  }
  expect(JSON.stringify(events)).not.toContain(KEY);
  return events;
}

const kept = (events: TurnEvent[]): Part[] =>
  events.flatMap((e): Part[] =>
    e.type === "part" ? [e.part] : e.type === "tool_call" ? [e.call] : [],
  );

const ask = (text: string): Message => ({ role: "user", parts: [{ type: "text", text }] });

describe("a scripted conversation", () => {
  test.only("the person asks, the adapter calls get_run, the loop answers, the adapter replies", async () => {
    const script: Script = {
      turns: [
        { events: [{ type: "tool_call", id: "c1", name: "get_run", input: { runId: "01J" } }] },
        {
          events: [
            { type: "text", text: "Run 01J succeeded." },
            { type: "usage", input: 40, output: 4, cached: 30 },
          ],
        },
      ],
    };
    const adapter = scriptedAdapter({ script });
    const messages: Message[] = [ask("How did run 01J go?")];

    // The loop's stand-in: run each step, answer its tool calls, until the step ends otherwise.
    const steps: TurnEvent[][] = [];
    for (;;) {
      const events = await collect(adapter, messages);
      steps.push(events);
      messages.push({ role: "assistant", parts: kept(events) });
      const stop = events.at(-1);
      if (stop?.type !== "stop" || stop.reason !== "tool") break;
      messages.push({
        role: "tool",
        parts: events.flatMap((e): Part[] =>
          e.type === "tool_call"
            ? [
                {
                  type: "tool_result",
                  callId: e.call.id,
                  name: e.call.name,
                  content: { status: "succeeded" },
                  isError: false,
                },
              ]
            : [],
        ),
      });
    }

    expect(steps.map((s) => s.map((e) => e.type))).toEqual([
      ["tool_call", "usage", "stop"],
      ["text", "text", "text", "part", "usage", "stop"],
    ]);
    expect(steps[0]?.[0]).toEqual({
      type: "tool_call",
      call: { type: "tool_call", id: "c1", name: "get_run", input: { runId: "01J" } },
    });
    expect(steps[0]?.at(-1)).toEqual({ type: "stop", reason: "tool", raw: "tool_use" });
    expect(steps[1]?.at(-2)).toEqual({ type: "usage", input: 40, output: 4, cached: 30 });
    expect(steps[1]?.at(-1)).toEqual({ type: "stop", reason: "end", raw: "end_turn" });
    expect(steps[1]?.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("")).toBe(
      "Run 01J succeeded.",
    );
    expect(messages.at(-1)).toEqual({
      role: "assistant",
      parts: [{ type: "text", text: "Run 01J succeeded." }],
    });
  });

  test("a rule on the last message picks the turns of that reply, in order", () => {
    const script: Script = {
      turns: [
        { events: [{ type: "text", text: "first" }] },
        { when: "contains", text: "reorder", events: [{ type: "tool_call", name: "start" }] },
        { when: "contains", text: "reorder", events: [{ type: "text", text: "Started." }] },
        { events: [{ type: "text", text: "second" }] },
      ],
    };
    const prompt = (messages: Message[]) => toPrompt("s", messages, "scripted");
    const said = (turn: [{ events: unknown[] }, number]) => JSON.stringify(turn[0].events[0]);
    expect(said(turnFor(script, prompt([ask("Hello")])))).toContain("first");
    expect(said(turnFor(script, prompt([ask("Please REORDER the stock")])))).toContain("start");
    const afterCall: Message[] = [
      ask("Please reorder the stock"),
      { role: "assistant", parts: [{ type: "tool_call", id: "a", name: "start", input: {} }] },
      {
        role: "tool",
        parts: [{ type: "tool_result", callId: "a", name: "start", content: {}, isError: false }],
      },
    ];
    expect(said(turnFor(script, prompt(afterCall)))).toContain("Started.");
    const later: Message[] = [
      ask("Hello"),
      { role: "assistant", parts: [{ type: "text", text: "first" }] },
      ask("And then?"),
    ];
    expect(said(turnFor(script, prompt(later)))).toContain("second");
    expect(said(turnFor(script, prompt([...later, ...later.slice(1)])))).toContain(
      "no turn for this message",
    );
  });

  test("the platform's context block before the person's words is never matched, only their words (#369)", () => {
    const script: Script = {
      turns: [
        { events: [{ type: "text", text: "first" }] },
        { when: "contains", text: "reorder", events: [{ type: "text", text: "Reordering." }] },
      ],
    };
    const withContext = (text: string): Message => ({
      role: "user",
      parts: [
        {
          type: "text",
          text: `${CONTEXT_OPEN}\nThe person is in the editor of the flow \`inventory/reorder\`.\n${CONTEXT_CLOSE}`,
        },
        { type: "text", text },
      ],
    });
    const said = (messages: Message[]) =>
      JSON.stringify(turnFor(script, toPrompt("s", messages, "scripted"))[0].events[0]);
    expect(said([withContext("Hello")])).toContain("first");
    expect(said([withContext("Please reorder it")])).toContain("Reordering.");
  });

  test("a tool call's input can name what an earlier tool returned", () => {
    const messages: Message[] = [
      ask("Reorder the low line"),
      { role: "assistant", parts: [{ type: "tool_call", id: "a", name: "read_rows", input: {} }] },
      {
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: "a",
            name: "read_rows",
            content: { rows: [{ id: "row-1", on_hand: 2 }] },
            isError: false,
          },
        ],
      },
      { role: "assistant", parts: [{ type: "tool_call", id: "b", name: "start", input: {} }] },
      {
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: "b",
            name: "start",
            content: JSON.stringify({ flowRunId: "fr-9" }),
            isError: false,
          },
        ],
      },
    ];
    const prompt = toPrompt("s", messages, "scripted");
    expect(
      resolveInput(
        {
          line: "{{read_rows.rows.0.id}}",
          on_hand: "{{read_rows.rows.0.on_hand}}",
          run: ["{{start.flowRunId}}"],
          missing: "{{read_rows.rows.5.id}}",
          unknown: "{{get_run.id}}",
          plain: "SKU-118",
        },
        prompt,
      ),
    ).toEqual({
      line: "row-1",
      on_hand: 2,
      run: ["fr-9"],
      missing: "{{read_rows.rows.5.id}}",
      unknown: "{{get_run.id}}",
      plain: "SKU-118",
    });
  });

  test("aborting mid-reply ends with canceled within 100 ms and aborts the model's request", async () => {
    let seen: AbortSignal | undefined;
    const adapter = scriptedAdapter({
      script: { turns: [{ delayMs: 2_000, events: [{ type: "text", text: "slow reply here" }] }] },
      onCall: (c) => {
        seen = c.abortSignal;
      },
    });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    const started = performance.now();
    const events = await collect(adapter, [ask("hi")], stop.signal);
    expect(performance.now() - started).toBeLessThan(130);
    expect(events).toEqual([
      { type: "stop", reason: "error", error: { kind: "canceled", words: errorWords("canceled") } },
    ]);
    expect(seen?.aborted).toBe(true);
  });

  test("a step whose signal is already aborted makes no request", async () => {
    let calls = 0;
    const adapter = scriptedAdapter({ script: { turns: [] }, onCall: () => calls++ });
    const stop = new AbortController();
    stop.abort();
    const events = await collect(adapter, [ask("hi")], stop.signal);
    expect(events.at(-1)).toMatchObject({ error: { kind: "canceled" } });
    expect(calls).toBe(0);
  });
});

describe("provider data", () => {
  const script: Script = {
    turns: [
      {
        events: [
          { type: "reasoning", text: "Thinking privately.", meta: { signature: "EqQB+/=é" } },
          { type: "text", text: "Let me look.", meta: { thoughtSignature: "t-1" } },
          { type: "tool_call", id: "c1", name: "get_run", input: { runId: "01J" }, meta: { s: 1 } },
        ],
      },
      { events: [{ type: "text", text: "Done." }] },
    ],
  };

  async function firstStep() {
    const calls: LanguageModelV4CallOptions[] = [];
    const adapter = scriptedAdapter({ script, onCall: (c) => calls.push(c) });
    const events = await collect(adapter, [ask("How did 01J go?")]);
    const conversation: Message[] = [
      ask("How did 01J go?"),
      { role: "assistant", parts: kept(events) },
      {
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: "c1",
            name: "get_run",
            content: { status: "succeeded" },
            isError: false,
          },
        ],
      },
    ];
    return { adapter, calls, conversation };
  }

  test("survives the stored JSON form byte for byte and goes back to its own provider", async () => {
    const { adapter, calls, conversation } = await firstStep();
    expect(conversation[1]?.parts).toEqual([
      {
        type: "reasoning",
        text: "Thinking privately.",
        meta: { scripted: { signature: "EqQB+/=é" } },
      },
      { type: "text", text: "Let me look.", meta: { scripted: { thoughtSignature: "t-1" } } },
      {
        type: "tool_call",
        id: "c1",
        name: "get_run",
        input: { runId: "01J" },
        meta: { scripted: { s: 1 } },
      },
    ]);
    const stored = JSON.stringify(conversation);
    const restored = JSON.parse(stored) as Message[];
    expect(JSON.stringify(restored)).toBe(stored);
    await collect(adapter, restored);
    const sent = calls.at(-1)?.prompt[2];
    expect(sent).toEqual({
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "Thinking privately.",
          providerOptions: { scripted: { signature: "EqQB+/=é" } },
        },
        {
          type: "text",
          text: "Let me look.",
          providerOptions: { scripted: { thoughtSignature: "t-1" } },
        },
        {
          type: "tool-call",
          toolCallId: "c1",
          toolName: "get_run",
          input: { runId: "01J" },
          providerOptions: { scripted: { s: 1 } },
        },
      ],
    });
  });

  test("goes back as the same bytes when the store gives a call's input and a result in another key order", () => {
    // Postgres `jsonb` keeps keys in its own order, and Anthropic refuses a thinking block whose
    // history before it changed ("bound to a different conversation").
    const history = (input: Record<string, unknown>, content: Record<string, unknown>) =>
      [
        ask("Read the flow"),
        {
          role: "assistant",
          parts: [{ type: "tool_call", id: "c1", name: "read_resource", input }],
        },
        {
          role: "tool",
          parts: [
            { type: "tool_result", callId: "c1", name: "read_resource", content, isError: false },
          ],
        },
      ] as Message[];
    const first = toPrompt(
      "s",
      history(
        { workspace: "sandbox", path: "billing/chase-unpaid" },
        { workspace: "sandbox", path: "p", kind: "flow", deployed: [{ file: "f", content: "c" }] },
      ),
      "anthropic",
    );
    const replayed = toPrompt(
      "s",
      history(
        { path: "billing/chase-unpaid", workspace: "sandbox" },
        { kind: "flow", path: "p", deployed: [{ content: "c", file: "f" }], workspace: "sandbox" },
      ),
      "anthropic",
    );
    expect(JSON.stringify(replayed)).toBe(JSON.stringify(first));
  });

  test("with onlyCurrentReasoning (Anthropic), reasoning goes back for the reply in progress only", () => {
    const thought = (text: string) =>
      ({ type: "reasoning", text, meta: { anthropic: { signature: text } } }) as Part;
    const prompt = toPrompt(
      "s",
      [
        ask("First"),
        { role: "assistant", parts: [thought("old"), { type: "text", text: "One." }] },
        ask("Second"),
        {
          role: "assistant",
          parts: [thought("new"), { type: "tool_call", id: "c1", name: "get_run", input: {} }],
        },
        {
          role: "tool",
          parts: [
            { type: "tool_result", callId: "c1", name: "get_run", content: {}, isError: false },
          ],
        },
      ],
      "anthropic",
      true,
    );
    const reasoning = prompt.flatMap((m) =>
      m.role === "assistant" ? m.content.filter((p) => p.type === "reasoning") : [],
    );
    expect(reasoning.map((p) => (p as { text: string }).text)).toEqual(["new"]);
  });

  test("is dropped when the conversation goes to another provider; calls and results still go", async () => {
    const { conversation } = await firstStep();
    const calls: LanguageModelV4CallOptions[] = [];
    const other = modelAdapter(
      {
        id: "other",
        metaKey: "other",
        model: () => scriptedModel(script, { onCall: (c) => calls.push(c) }),
        listModels: async () => [],
      },
      { fetch: fetch },
    );
    await collect(other, JSON.parse(JSON.stringify(conversation)));
    const prompt = calls.at(-1)?.prompt ?? [];
    const sent = JSON.stringify(prompt);
    expect(sent).not.toContain("EqQB");
    expect(sent).not.toContain("Thinking privately");
    expect(sent).not.toContain("t-1");
    expect(sent).not.toContain("scripted");
    expect(prompt[2]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "Let me look." },
        { type: "tool-call", toolCallId: "c1", toolName: "get_run", input: { runId: "01J" } },
      ],
    });
    expect(prompt[3]).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "get_run",
          output: { type: "json", value: { status: "succeeded" } },
        },
      ],
    });
  });

  test("the stored form is checked by the conversation's JSON Schema", async () => {
    const { conversation } = await firstStep();
    const check = new Ajv({ strict: true }).compile(conversationSchema);
    expect(check(JSON.parse(JSON.stringify(conversation))), JSON.stringify(check.errors)).toBe(
      true,
    );
    expect(check([{ role: "assistant", parts: [{ type: "private", data: "x" }] }])).toBe(false);
    expect(check([{ role: "system", parts: [] }])).toBe(false);
    expect(
      check([
        { role: "tool", parts: [{ type: "tool_result", callId: "a", name: "b", content: 1 }] },
      ]),
    ).toBe(false);
  });
});

describe("tool schemas", () => {
  const withRef = {
    type: "object",
    properties: { item: { $ref: "#/$defs/item" } },
    $defs: { item: { type: "string" } },
  };

  test("losses are data, and a tool whose schema cannot be given is left out with its name logged", async () => {
    expect(translateSchema(withRef)).toEqual({ losses: ["$ref"] });
    const lines: unknown[] = [];
    const prepared = prepareTools(
      [
        { name: "get_run", description: "Reads a run", inputSchema: { type: "object" } },
        { name: "order_item", description: "Orders", inputSchema: withRef },
      ],
      translateSchema,
      (message, details) => lines.push({ message, details }),
    );
    expect(prepared.tools.map((t) => t.name)).toEqual(["get_run"]);
    expect(prepared.omitted).toEqual([{ name: "order_item", losses: ["$ref"] }]);
    expect(lines).toEqual([
      {
        message: "A tool was left out: its schema cannot be given to this provider",
        details: { tool: "order_item", losses: ["$ref"] },
      },
    ]);

    // The same through an adapter: the provider is never told of the tool.
    const calls: LanguageModelV4CallOptions[] = [];
    const logged: unknown[] = [];
    const adapter = scriptedAdapter({
      script: { turns: [{ events: [{ type: "text", text: "ok" }] }] },
      onCall: (c) => calls.push(c),
      log: (message, details) => logged.push({ message, details }),
    });
    const events: TurnEvent[] = [];
    for await (const e of adapter.stream(
      request(
        [ask("hi")],
        [
          { name: "get_run", description: "Reads a run", inputSchema: { type: "object" } },
          { name: "order_item", description: "Orders", inputSchema: withRef },
        ],
      ),
      new AbortController().signal,
    )) {
      events.push(e);
    }
    expect(calls[0]?.tools?.map((t) => t.name)).toEqual(["get_run"]);
    expect(JSON.stringify(logged)).toContain("order_item");
    expect(JSON.stringify(logged)).not.toContain(KEY);
  });

  test("a provider's own translation reports what it dropped", () => {
    const strict = (schema: Record<string, unknown>) => {
      const { format: _format, ...rest } = schema;
      return { schema: rest, losses: "format" in schema ? ["format"] : [] };
    };
    const prepared = prepareTools(
      [{ name: "t", description: "d", inputSchema: { type: "string", format: "date" } }],
      strict,
    );
    expect(prepared.lossy).toEqual([{ name: "t", losses: ["format"] }]);
    expect(prepared.tools[0]?.inputSchema).toEqual({ type: "string" });
  });

  test("the default trims as MCP does", () => {
    const zod = {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: {
        n: { type: "integer", minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
        at: { type: "string", format: "date-time", pattern: "^long$" },
      },
    };
    expect(translateSchema(zod)).toEqual({ schema: leanSchema(zod), losses: [] });
    expect(translateSchema(zod).schema).toEqual({
      type: "object",
      properties: { n: { type: "integer" }, at: { type: "string", format: "date-time" } },
    });
  });

  test("the default leaves out the console's keywords and titles, and keeps fields named so", () => {
    const form = {
      type: "object",
      title: "Restock",
      "x-order": ["line", "title"],
      properties: {
        line: { type: "string", "x-row-of": "stock_lines", title: "Stock line" },
        title: { type: "string", description: "What the order is called." },
        source: { type: "string", "x-pick": "connection" },
        lines: { type: "array", items: { type: "object", title: "A line", properties: {} } },
      },
    };
    expect(translateSchema(form).schema).toEqual({
      type: "object",
      properties: {
        line: { type: "string" },
        title: { type: "string", description: "What the order is called." },
        source: { type: "string" },
        lines: { type: "array", items: { type: "object", properties: {} } },
      },
    });
    // MCP's trimming keeps them: an outside agent may draw a form from them.
    expect(leanSchema(form)).toEqual(form);
  });

  test("a tool's effect never reaches the provider", () => {
    const prepared = prepareTools(
      [{ name: "t", description: "d", inputSchema: { type: "object" }, effect: "remove" } as never],
      translateSchema,
    );
    expect(prepared.tools).toEqual([
      { name: "t", description: "d", inputSchema: { type: "object" } },
    ]);
  });
});

describe("errors", () => {
  const signal = new AbortController().signal;
  const apiError = (status: number, headers: Record<string, string> = {}, body = "{}") =>
    new APICallError({
      message: `failed with key ${KEY}`,
      url: `https://provider.example/v1?key=${KEY}`,
      requestBodyValues: { key: KEY },
      statusCode: status,
      responseHeaders: headers,
      responseBody: body,
    });

  test("are mapped once, from the status, retry-after and the provider's body code", () => {
    expect(mapError(apiError(401), signal)).toMatchObject({ kind: "key_refused", status: 401 });
    expect(mapError(apiError(403), signal)).toMatchObject({ kind: "key_refused", status: 403 });
    expect(mapError(apiError(429, { "retry-after": "20" }), signal)).toEqual({
      kind: "rate_limited",
      status: 429,
      retryAfter: 20,
      words: "The provider is busy. Try again in 20 seconds.",
    });
    expect(mapError(apiError(429, { "retry-after-ms": "1500" }), signal)).toMatchObject({
      retryAfter: 2,
    });
    expect(mapError(apiError(503), signal)).toMatchObject({ kind: "provider_down", status: 503 });
    expect(mapError(apiError(400), signal)).toMatchObject({ kind: "bad_request", status: 400 });
    // Gemini answers a bad key with 400 and a code in the body.
    const gemini = (_status: number | undefined, body: string) =>
      body.includes("API_KEY_INVALID") ? ("key_refused" as const) : undefined;
    expect(
      mapError(apiError(400, {}, '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}'), signal, {
        bodyCode: gemini,
      }),
    ).toMatchObject({ kind: "key_refused", status: 400 });
    expect(mapError(new TypeError("fetch failed"), signal)).toMatchObject({ kind: "unreachable" });
    expect(mapError({ type: "overloaded_error" }, signal, { answered: true })).toMatchObject({
      kind: "provider_down",
    });
    const stopped = new AbortController();
    stopped.abort();
    expect(mapError(apiError(500), stopped.signal)).toMatchObject({ kind: "canceled" });
  });

  test("never carry the key, the address or the body", () => {
    for (const status of [400, 401, 429, 500]) {
      expect(JSON.stringify(mapError(apiError(status), signal))).not.toContain("MARKER");
    }
  });

  test("retry-after is read as seconds or as a date", () => {
    expect(retryAfterOf({ "retry-after": "7" })).toBe(7);
    expect(
      retryAfterOf({ "retry-after": new Date(Date.now() + 30_000).toUTCString() }),
    ).toBeGreaterThan(27);
    expect(retryAfterOf({ "retry-after": "soon" })).toBeUndefined();
    expect(retryAfterOf(undefined)).toBeUndefined();
  });

  test("the words for each kind say what to do next and who can do it", () => {
    for (const kind of ERROR_KINDS) expect(errorWords(kind)).toMatch(/\.$/);
    expect(errorWords("key_refused")).toContain(
      "A tenant admin can change it in Governance › AI assistant",
    );
    expect(errorWords("bad_request")).toContain("a tenant admin");
    expect(errorWords("unreachable")).toContain("an operator");
    expect(errorWords("rate_limited", 20)).toBe("The provider is busy. Try again in 20 seconds.");
    expect(errorWords("rate_limited", 1)).toContain("1 second.");
    expect(errorWords("rate_limited", 600)).toContain("10 minutes");
    expect(errorWords("rate_limited")).toContain("Try again");
  });
});

describe("the shared conversion", () => {
  const model = (parts: LanguageModelV4StreamPart[]): LanguageModelV4 => ({
    specificationVersion: "v4",
    provider: "test",
    modelId: "test",
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error("no")),
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });
  const run = async (parts: LanguageModelV4StreamPart[], stopOf?: () => "end" | undefined) => {
    const events: TurnEvent[] = [];
    for await (const e of streamTurn(
      model(parts),
      request([ask("hi")]),
      new AbortController().signal,
      {
        metaKey: "test",
        stopOf,
      },
    )) {
      events.push(e);
    }
    return events;
  };
  const usage = {
    inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 2, text: 2, reasoning: undefined },
  };

  test("a stream that closes without finishing ends with an error", async () => {
    const events = await run([
      { type: "text-start", id: "a" },
      { type: "text-delta", id: "a", delta: "x" },
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "stop",
      reason: "error",
      error: { kind: "provider_down" },
    });
  });

  test("a refusal is read from the provider's raw reason, and an adapter can say what a raw reason means", async () => {
    const finish = (unified: "stop" | "other", raw: string): LanguageModelV4StreamPart => ({
      type: "finish",
      usage,
      finishReason: { unified, raw },
    });
    expect((await run([finish("stop", "refusal")])).at(-1)).toMatchObject({ reason: "refusal" });
    expect((await run([finish("other", "pause_turn")])).at(-1)).toMatchObject({
      reason: "error",
      error: { kind: "provider_down" },
    });
    expect((await run([finish("other", "pause_turn")], () => "end")).at(-1)).toMatchObject({
      reason: "end",
    });
  });

  test("a tool input that is not JSON is kept as the string sent", async () => {
    const events = await run([
      { type: "tool-call", toolCallId: "c", toolName: "t", input: "{not json" },
      { type: "finish", usage, finishReason: { unified: "tool-calls", raw: "tool_use" } },
    ]);
    expect(events[0]).toMatchObject({ type: "tool_call", call: { input: "{not json" } });
  });

  test("an error result goes back as an error", () => {
    const prompt = toPrompt(
      "s",
      [
        {
          role: "tool",
          parts: [
            { type: "tool_result", callId: "a", name: "t", content: "Refused", isError: true },
            { type: "tool_result", callId: "b", name: "t", content: { code: 409 }, isError: true },
          ],
        },
      ],
      "x",
    );
    expect(prompt[1]).toMatchObject({
      content: [
        { output: { type: "error-text", value: "Refused" } },
        { output: { type: "error-json", value: { code: 409 } } },
      ],
    });
  });
});

describe("the scripted adapter's keys, models and scripts", () => {
  const adapter = scriptedAdapter({ script: { turns: [] } });

  test("accepts scripted-ok and refuses any other key", async () => {
    expect(await adapter.checkKey(SCRIPTED_KEY)).toEqual({ status: "ok" });
    expect(await adapter.checkKey("sk-real")).toMatchObject({ status: "refused" });
  });

  test("answers its fixed models, one of which cannot chat", async () => {
    const models = await adapter.listModels(SCRIPTED_KEY);
    expect(models).toHaveLength(3);
    expect(models.filter((m) => m.chat === false)).toHaveLength(1);
    expect(models.filter((m) => m.suggested)).toHaveLength(1);
  });

  test("each error kind can be scripted, before the reply or partway", async () => {
    for (const kind of ERROR_KINDS) {
      for (const partway of [false, true]) {
        const events = await collect(
          scriptedAdapter({
            script: {
              turns: [
                {
                  events: [
                    ...(partway ? [{ type: "text" as const, text: "Partly" }] : []),
                    { type: "error", kind },
                  ],
                },
              ],
            },
          }),
          [ask("hi")],
        );
        const expected = kind === "unreachable" && partway ? "provider_down" : kind;
        expect(events.at(-1), `${kind}, partway ${partway}`).toMatchObject({
          reason: "error",
          error: { kind: expected },
        });
      }
    }
  });

  test("scripts are read from a folder, in the order of their names", () => {
    const dir = mkdtempSync(join(tmpdir(), "assistant-scripts-"));
    try {
      writeFileSync(
        join(dir, "b.json"),
        JSON.stringify({ turns: [{ events: [{ type: "text", text: "second" }] }] }),
      );
      writeFileSync(
        join(dir, "a.json"),
        JSON.stringify({
          turns: [{ when: "contains", text: "hi", events: [{ type: "text", text: "first" }] }],
        }),
      );
      writeFileSync(join(dir, "notes.txt"), "not a script");
      expect(loadScripts(dir).turns.map((t) => JSON.stringify(t.events))).toEqual([
        '[{"type":"text","text":"first"}]',
        '[{"type":"text","text":"second"}]',
      ]);
      writeFileSync(
        join(dir, "c.json"),
        JSON.stringify({ turns: [{ events: [{ type: "say" }] }] }),
      );
      expect(() => loadScripts(dir)).toThrow(/c\.json is not a script\. Turn 1, event 1: `type`/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a script's problems are named", () => {
    expect(scriptProblems({})).toEqual(["A script is an object with a list of `turns`."]);
    expect(
      scriptProblems({
        turns: [
          { when: "contains", events: [] },
          { events: [{ type: "error", kind: "boom" }, { type: "tool_call" }] },
        ],
      }),
    ).toEqual([
      'Turn 1: `when: "contains"` needs the `text` to look for.',
      "Turn 2, event 1: `kind` must be one of key_refused, rate_limited, provider_down, bad_request, unreachable, canceled.",
      "Turn 2, event 2: a tool call needs a `name`.",
    ]);
  });
});

describe("an adapter made from a provider's definition", () => {
  test("checks a key by listing the models with it", async () => {
    const definition = (status: number) => ({
      id: "p",
      metaKey: "p",
      model: () => scriptedModel({ turns: [] }),
      listModels: async () => {
        if (status !== 200) {
          throw new APICallError({
            message: KEY,
            url: "u",
            requestBodyValues: {},
            statusCode: status,
          });
        }
        return [{ id: "m", name: "M" }];
      },
    });
    const options = { fetch: fetch };
    expect(await modelAdapter(definition(200), options).checkKey(KEY)).toEqual({ status: "ok" });
    expect(await modelAdapter(definition(401), options).checkKey(KEY)).toEqual({
      status: "refused",
      words: errorWords("key_refused"),
    });
    const down = await modelAdapter(definition(503), options).checkKey(KEY);
    expect(down).toEqual({ status: "unreachable", words: errorWords("provider_down") });
    expect(JSON.stringify(down)).not.toContain("MARKER");
  });
});
