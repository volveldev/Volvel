import assert from "node:assert/strict";
import { test } from "node:test";
import { type Message, streamTurn, type TurnEvent } from "./adapter.ts";
import { call, say, scripted } from "./scripted.ts";

test("The scripted model plays a tool round through the same code a provider does", async () => {
  const model = scripted([{ parts: call("c1", "get_run", { runId: "01J" }) }, { when: "succeeded", parts: say("Run 01J succeeded.") }]);
  const signal = new AbortController().signal;
  const settings = { provider: "anthropic" as const, key: "scripted-ok", model: "scripted-1", fetch: fetch };
  const run = async (messages: Message[]) => {
    const out: TurnEvent[] = [];
    for await (const e of streamTurn({ settings, model, system: "s", messages, tools: [], maxOutputTokens: 100 }, signal)) out.push(e);
    return out;
  };
  const ask: Message = { role: "user", parts: [{ type: "text", text: "How did 01J go?" }] };
  const first = await run([ask]);
  assert.deepEqual(first.at(-1), { type: "stop", reason: "tool", raw: "tool" });
  const second = await run([
    ask,
    { role: "assistant", parts: [{ type: "tool_call", id: "c1", name: "get_run", input: { runId: "01J" } }] },
    { role: "tool", parts: [{ type: "tool_result", callId: "c1", name: "get_run", content: { status: "succeeded" }, isError: false }] },
  ]);
  assert.equal(second.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join(""), "Run 01J succeeded.");
  assert.deepEqual(second.at(-1), { type: "stop", reason: "end", raw: "end" });
});
