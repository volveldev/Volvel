import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { adapterContract, type ContractCase } from "./contract.js";
import { type Script, scriptedAdapter } from "./scripted.js";

const SCRIPTS: Record<ContractCase, Script> = {
  text: { turns: [{ events: [{ type: "text", text: "Run 01J succeeded at noon." }] }] },
  tool_round: {
    turns: [
      { events: [{ type: "tool_call", name: "get_run", input: { runId: "01J" } }] },
      { events: [{ type: "text", text: "Run 01J succeeded." }] },
    ],
  },
  two_tool_calls: {
    turns: [
      {
        events: [
          { type: "tool_call", name: "get_run", input: { runId: "01J" } },
          { type: "tool_call", name: "get_run", input: { runId: "01K" } },
        ],
      },
    ],
  },
  refusal: { turns: [{ events: [{ type: "stop", reason: "refusal" }] }] },
  length: {
    turns: [
      {
        events: [
          { type: "text", text: "Run 01J" },
          { type: "stop", reason: "length" },
        ],
      },
    ],
  },
  key_refused: { turns: [{ events: [{ type: "error", kind: "key_refused" }] }] },
  rate_limited: { turns: [{ events: [{ type: "error", kind: "rate_limited", retryAfter: 20 }] }] },
  provider_down: {
    turns: [
      {
        events: [
          { type: "text", text: "Run" },
          { type: "error", kind: "provider_down" },
        ],
      },
    ],
  },
  bad_request: { turns: [{ events: [{ type: "error", kind: "bad_request" }] }] },
  unreachable: { turns: [{ events: [{ type: "error", kind: "unreachable" }] }] },
  cancel: {
    turns: [
      {
        delayMs: 100,
        events: [{ type: "text", text: "one two three four five six seven eight nine ten eleven" }],
      },
    ],
  },
  meta: {
    turns: [
      {
        events: [
          {
            type: "reasoning",
            text: "The person asks about a run.",
            meta: { signature: "sig+/=" },
          },
          {
            type: "tool_call",
            name: "get_run",
            input: { runId: "01J" },
            meta: { thoughtSignature: "thought-01" },
          },
        ],
      },
      { events: [{ type: "text", text: "Run 01J succeeded." }] },
    ],
  },
};

adapterContract("The scripted adapter", {
  setup(which, { log }) {
    const calls: LanguageModelV4CallOptions[] = [];
    const adapter = scriptedAdapter({ script: SCRIPTS[which], log, onCall: (c) => calls.push(c) });
    return {
      adapter,
      requestSignals: () => calls.flatMap((c) => (c.abortSignal ? [c.abortSignal] : [])),
      lastSent: () => JSON.stringify(calls.at(-1)?.prompt ?? null),
    };
  },
});
