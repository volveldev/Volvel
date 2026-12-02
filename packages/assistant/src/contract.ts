/**
 * The contract every adapter is held to, as a vitest suite any adapter can run against recorded
 * or scripted streams. The scripted adapter runs it in this package (`contract.test.ts`); each
 * provider's adapter runs it against its provider's recorded streams (#257 to #259).
 *
 * The harness answers each case with an adapter that will play it. What each case must play is
 * in `CONTRACT_CASES`.
 */
import { describe, expect, test } from "vitest";
import type { ProviderAdapter, TurnRequest } from "./adapter.js";
import type { Message, Part, ToolCallPart } from "./conversation.js";
import { errorWords } from "./errors.js";
import type { ErrorKind, TurnEvent } from "./events.js";
import type { Log, ToolSpec } from "./schema.js";

export const CONTRACT_CASES = {
  text: "A text reply, a few words long, ending the reply.",
  tool_round:
    "Step 1: one call to `get_run` with `{ runId: '01J' }`. Step 2, after its result: a text reply.",
  two_tool_calls: "Two tool calls in one step, each with its own id.",
  refusal: "The provider declines to answer.",
  length: "Some text, then the reply is cut at the token limit.",
  key_refused: "The provider refuses the key (401).",
  rate_limited: "The provider is rate limited (429) with `retry-after: 20`.",
  provider_down: "The provider fails (a 5xx).",
  bad_request: "The provider refuses the request (400).",
  unreachable: "The request never reaches the provider (a refused connection).",
  cancel: "A slow text reply, taking at least a second.",
  meta: "Step 1: reasoning or text carrying the provider's data, and a tool call. Step 2: text.",
} as const;

export type ContractCase = keyof typeof CONTRACT_CASES;

export interface ContractSetup {
  adapter: ProviderAdapter;
  /** The signal of each request the adapter made: its `fetch`'s, or the scripted model's. */
  requestSignals(): AbortSignal[];
  /** What the adapter sent in its last request, as text, to check what was sent back. */
  lastSent(): string;
}

export interface ContractHarness {
  /** Must contain `MARKER`. */
  key?: string;
  model?: string;
  /** How soon a canceled step must end. */
  cancelWithinMs?: number;
  /**
   * Provider data the provider package keeps on a part but deliberately does not send back, such
   * as OpenAI's function-call item ids, which with `store: false` refer to nothing OpenAI kept.
   * Everything else in a part's `meta` must be sent back.
   */
  unsent?: readonly string[];
  setup(which: ContractCase, context: { log: Log }): ContractSetup | Promise<ContractSetup>;
}

const TOOLS: ToolSpec[] = [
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
];

const ask: Message = { role: "user", parts: [{ type: "text", text: "How did run 01J go?" }] };

/** Strings anywhere in a value, to look for them in what was sent. */
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];

export function adapterContract(name: string, harness: ContractHarness): void {
  const key = harness.key ?? "sk-contract-MARKER-0000";
  const within = harness.cancelWithinMs ?? 100;

  async function start(which: ContractCase) {
    const lines: unknown[] = [];
    const setup = await harness.setup(which, {
      log: (message, details) => lines.push({ message, details }),
    });
    const run = async (messages: Message[], signal = new AbortController().signal) => {
      const request: TurnRequest = {
        key,
        model: harness.model ?? "contract",
        system: "You are the assistant.",
        messages,
        tools: TOOLS,
        maxOutputTokens: 200,
      };
      const events: TurnEvent[] = [];
      for await (const event of setup.adapter.stream(request, signal)) events.push(event);
      return events;
    };
    const noKey = (events: TurnEvent[]) => {
      expect(JSON.stringify(events)).not.toContain(key);
      expect(JSON.stringify(lines)).not.toContain(key);
    };
    return { setup, run, noKey };
  }

  const stopOf = (events: TurnEvent[]) => {
    const stops = events.filter((e) => e.type === "stop");
    expect(stops).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("stop");
    return stops[0] as Extract<TurnEvent, { type: "stop" }>;
  };

  const kept = (events: TurnEvent[]): Part[] =>
    events.flatMap((e): Part[] =>
      e.type === "part" ? [e.part] : e.type === "tool_call" ? [e.call] : [],
    );

  const calls = (events: TurnEvent[]): ToolCallPart[] =>
    events.flatMap((e) => (e.type === "tool_call" ? [e.call] : []));

  describe(`${name} keeps the adapter contract`, () => {
    test("a text reply: deltas, the whole part, usage, then one stop", async () => {
      const { run, noKey } = await start("text");
      const events = await run([ask]);
      noKey(events);
      expect(stopOf(events).reason).toBe("end");
      const deltas = events.flatMap((e) => (e.type === "text" ? [e.delta] : []));
      const part = events.find((e) => e.type === "part" && e.part.type === "text");
      expect(deltas.join("")).not.toBe("");
      expect(part?.type === "part" && part.part.text).toBe(deltas.join(""));
      // Every delta comes before the part it makes; usage comes last but the stop.
      const lastDelta = events.findLastIndex((e) => e.type === "text");
      expect(events.indexOf(part as TurnEvent)).toBeGreaterThan(lastDelta);
      expect(events.at(-2)?.type).toBe("usage");
      expect(events.filter((e) => e.type === "usage")).toHaveLength(1);
    });

    test("a tool call, then its result goes back and the reply ends in text", async () => {
      const { setup, run, noKey } = await start("tool_round");
      const first = await run([ask]);
      noKey(first);
      expect(stopOf(first).reason).toBe("tool");
      const [call] = calls(first);
      expect(call).toMatchObject({ type: "tool_call", name: "get_run", input: { runId: "01J" } });
      expect(call?.id).toBeTruthy();
      const second = await run([
        ask,
        { role: "assistant", parts: kept(first) },
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId: call?.id ?? "",
              name: "get_run",
              content: { status: "succeeded" },
              isError: false,
            },
          ],
        },
      ]);
      noKey(second);
      expect(setup.lastSent()).toContain("succeeded");
      expect(stopOf(second).reason).toBe("end");
      expect(second.some((e) => e.type === "text")).toBe(true);
    });

    test("two tool calls in one step", async () => {
      const { run, noKey } = await start("two_tool_calls");
      const events = await run([ask]);
      noKey(events);
      expect(stopOf(events).reason).toBe("tool");
      const both = calls(events);
      expect(both).toHaveLength(2);
      expect(new Set(both.map((c) => c.id)).size).toBe(2);
    });

    test("a refusal ends the step as a refusal, not an error", async () => {
      const { run, noKey } = await start("refusal");
      const events = await run([ask]);
      noKey(events);
      const stop = stopOf(events);
      expect(stop.reason).toBe("refusal");
      expect(stop.error).toBeUndefined();
    });

    test("a reply cut at the limit ends with length", async () => {
      const { run, noKey } = await start("length");
      const events = await run([ask]);
      noKey(events);
      expect(stopOf(events).reason).toBe("length");
    });

    const failures: [ContractCase & ErrorKind, number | undefined][] = [
      ["key_refused", undefined],
      ["rate_limited", 20],
      ["provider_down", undefined],
      ["bad_request", undefined],
      ["unreachable", undefined],
    ];
    test.each(failures)("%s ends the step with its kind and its words", async (kind, wait) => {
      const { run, noKey } = await start(kind);
      const events = await run([ask]);
      noKey(events);
      const stop = stopOf(events);
      expect(stop.reason).toBe("error");
      expect(stop.error?.kind).toBe(kind);
      if (wait !== undefined) expect(stop.error?.retryAfter).toBe(wait);
      expect(stop.error?.words).toBe(errorWords(kind, stop.error?.retryAfter));
      if (kind !== "unreachable") expect(stop.error?.status).toBeGreaterThanOrEqual(400);
    });

    test(`Stop mid-reply ends with canceled within ${within} ms and aborts the request`, async () => {
      const { setup, noKey } = await start("cancel");
      const stop = new AbortController();
      let stoppedAt = 0;
      const events: TurnEvent[] = [];
      const request: TurnRequest = {
        key,
        model: harness.model ?? "contract",
        system: "You are the assistant.",
        messages: [ask],
        tools: TOOLS,
        maxOutputTokens: 200,
      };
      for await (const event of setup.adapter.stream(request, stop.signal)) {
        events.push(event);
        if (event.type === "text" && !stoppedAt) {
          stoppedAt = performance.now();
          stop.abort();
        }
      }
      const took = performance.now() - stoppedAt;
      noKey(events);
      expect(stoppedAt).toBeGreaterThan(0);
      expect(took).toBeLessThan(within);
      expect(stopOf(events)).toMatchObject({ reason: "error", error: { kind: "canceled" } });
      const signals = setup.requestSignals();
      expect(signals.length).toBeGreaterThan(0);
      for (const signal of signals) expect(signal.aborted).toBe(true);
    });

    test("provider data comes back unchanged after the stored JSON round trip", async () => {
      const { setup, run, noKey } = await start("meta");
      const first = await run([ask]);
      noKey(first);
      const parts = kept(first);
      const data = parts.flatMap((p) => ("meta" in p && p.meta ? strings(p.meta) : []));
      expect(data.length).toBeGreaterThan(0);
      const call = calls(first)[0];
      const stored = JSON.parse(
        JSON.stringify([
          ask,
          { role: "assistant", parts },
          {
            role: "tool",
            parts: [
              {
                type: "tool_result",
                callId: call?.id ?? "",
                name: call?.name ?? "get_run",
                content: { status: "succeeded" },
                isError: false,
              },
            ],
          },
        ]),
      ) as Message[];
      expect(JSON.stringify(stored.at(1))).toBe(JSON.stringify({ role: "assistant", parts }));
      const second = await run(stored);
      noKey(second);
      const sent = setup.lastSent();
      const unsent = new Set(harness.unsent ?? []);
      const sentBack = data.filter((value) => !unsent.has(value));
      expect(sentBack.length).toBeGreaterThan(0);
      for (const value of sentBack) expect(sent).toContain(JSON.stringify(value).slice(1, -1));
    });
  });
}
