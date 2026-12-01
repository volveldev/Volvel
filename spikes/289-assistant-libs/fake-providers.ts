/**
 * A local server that answers as Anthropic, OpenAI (Responses) and Gemini would, from
 * hand-written streams in each API's documented event shapes. It records every request, so a
 * test can check what each provider package sent. No key and no network are needed.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Recorded {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown> | undefined;
}

type Handler = (req: Recorded, res: ServerResponse) => void | Promise<void>;

const sse = (res: ServerResponse, events: Array<[string | undefined, unknown]>) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [event, data] of events) {
    res.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
  }
  res.end();
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- Anthropic Messages API ------------------------------------------------------------------

export const ANTHROPIC_SIGNATURE = "EqQBCkYIBxgCKkDsig+/=";
export const ANTHROPIC_REDACTED = "EmwKAhgBEgy3va3pzix/LafPsn4aDFIT2Xlxh0L5L8rLVyIwxtE3rAFBa8cr3qpP";

export function anthropicToolTurn(res: ServerResponse) {
  sse(res, [
    ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1, cache_read_input_tokens: 100 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "The person asks about a run." } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: ANTHROPIC_SIGNATURE } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: ANTHROPIC_REDACTED } }],
    ["content_block_stop", { type: "content_block_stop", index: 1 }],
    ["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "Let me look." } }],
    ["content_block_stop", { type: "content_block_stop", index: 2 }],
    ["content_block_start", { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_1", name: "get_run", input: {} } }],
    ["content_block_delta", { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"runId":' } }],
    ["content_block_delta", { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '"01J"}' } }],
    ["content_block_stop", { type: "content_block_stop", index: 3 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 40 } }],
    ["message_stop", { type: "message_stop" }],
  ]);
}

export function anthropicText(res: ServerResponse, text: string, stop = "end_turn") {
  sse(res, [
    ["message_start", { type: "message_start", message: { id: "msg_2", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }],
    ["message_stop", { type: "message_stop" }],
  ]);
}

/** A reply that streams for `ms`, longer than the guard's 10-second default. */
export async function anthropicSlow(res: ServerResponse, ms: number) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  write("message_start", { type: "message_start", message: { id: "msg_3", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  write("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (res.destroyed) return;
    write("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "." } });
    await sleep(500);
  }
  write("content_block_stop", { type: "content_block_stop", index: 0 });
  write("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
  write("message_stop", { type: "message_stop" });
  res.end();
}

// ---- OpenAI Responses API --------------------------------------------------------------------

export const OPENAI_ENCRYPTED = "gAAAAABencrypted-reasoning==";

export function openaiToolTurn(res: ServerResponse) {
  const reasoning = { id: "rs_1", type: "reasoning", summary: [], encrypted_content: OPENAI_ENCRYPTED };
  const call = { id: "fc_1", type: "function_call", status: "completed", call_id: "call_1", name: "get_run", arguments: '{"runId":"01J"}' };
  const base = { id: "resp_1", object: "response", created_at: 1764590000, model: "sol", status: "in_progress", output: [], incomplete_details: null, service_tier: "default" };
  sse(res, [
    [undefined, { type: "response.created", sequence_number: 0, response: base }],
    [undefined, { type: "response.output_item.added", sequence_number: 1, output_index: 0, item: { ...reasoning, encrypted_content: null } }],
    [undefined, { type: "response.output_item.done", sequence_number: 2, output_index: 0, item: reasoning }],
    [undefined, { type: "response.output_item.added", sequence_number: 3, output_index: 1, item: { ...call, status: "in_progress", arguments: "" } }],
    [undefined, { type: "response.function_call_arguments.delta", sequence_number: 4, item_id: "fc_1", output_index: 1, delta: '{"runId":"01J"}' }],
    [undefined, { type: "response.output_item.done", sequence_number: 5, output_index: 1, item: call }],
    [undefined, { type: "response.completed", sequence_number: 6, response: { ...base, status: "completed", output: [reasoning, call], usage: { input_tokens: 90, input_tokens_details: { cached_tokens: 0 }, output_tokens: 30, output_tokens_details: { reasoning_tokens: 20 }, total_tokens: 120 } } }],
  ]);
}

// ---- Gemini API ------------------------------------------------------------------------------

export const GEMINI_THOUGHT_SIGNATURE = "CiQBVKhc7gemini-thought-signature";

export function geminiToolTurn(res: ServerResponse) {
  sse(res, [
    [undefined, { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "get_run", args: { runId: "01J" } }, thoughtSignature: GEMINI_THOUGHT_SIGNATURE }] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 12, totalTokenCount: 92 }, modelVersion: "neon" }],
  ]);
}

// ---- The server ------------------------------------------------------------------------------

export async function fakeProviders(route: (req: Recorded) => Handler) {
  const requests: Recorded[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString();
    const recorded: Recorded = { path: req.url ?? "", headers: req.headers, body: text ? JSON.parse(text) : undefined };
    requests.push(recorded);
    await route(recorded)(recorded, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export function status(code: number, body: unknown, headers: Record<string, string> = {}): Handler {
  return (_req, res) => {
    res.writeHead(code, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
}
