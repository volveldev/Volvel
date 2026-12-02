// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { ApiError } from "../api.ts";
import { fetchStream, type StreamEvent } from "./fetchStream.ts";

afterEach(() => vi.unstubAllGlobals());

/** A stream answer that arrives in these pieces, exactly as cut. */
function pieces(chunks: string[], status = 200) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status, headers: { "content-type": "text/event-stream" } },
  );
}

async function events(chunks: string[]) {
  const seen: StreamEvent[] = [];
  vi.stubGlobal("fetch", async () => pieces(chunks));
  await fetchStream("/x", {}, { onEvent: (event) => seen.push(event) });
  return seen;
}

test("posts the body as JSON and asks for a stream", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return pieces([]);
  });
  await fetchStream(
    "/tenants/t1/assistant/conversations/c1/messages",
    { text: "hi" },
    {
      onEvent: () => {},
    },
  );
  expect(sent[0]?.url).toBe("/api/v1/tenants/t1/assistant/conversations/c1/messages");
  expect(sent[0]?.init.method).toBe("POST");
  expect(sent[0]?.init.body).toBe('{"text":"hi"}');
  expect((sent[0]?.init.headers as Record<string, string> | undefined)?.accept).toBe(
    "text/event-stream",
  );
});

test("an event cut across pieces, even inside a line ending, arrives whole and once", async () => {
  const seen = await events([
    "event: te",
    'xt\ndata: {"delta":"Hel',
    'lo"}\n',
    "\nevent: stop\r",
    '\ndata: {"reason":"end"}\r',
    "\n\r\n",
  ]);
  expect(seen).toEqual([
    { event: "text", data: '{"delta":"Hello"}', id: undefined },
    { event: "stop", data: '{"reason":"end"}', id: undefined },
  ]);
});

test("CRLF and CR line endings, comments, several data lines and ids are read as the standard says", async () => {
  const seen = await events([
    ": ping\r\n\r\n",
    "id: 7\r\nevent: text\r\ndata: one\r\ndata: two\r\n\r\n",
    "data:no space\r\r",
    "event: saved\n\n",
  ]);
  expect(seen).toEqual([
    { event: "text", data: "one\ntwo", id: "7" },
    { event: "message", data: "no space", id: "7" },
    { event: "saved", data: "", id: "7" },
  ]);
});

test("a block left unfinished when the stream ends is not an event", async () => {
  const seen = await events(['event: text\ndata: {"delta":"a"}\n\nevent: text\ndata: half']);
  expect(seen.map((one) => one.data)).toEqual(['{"delta":"a"}']);
});

test("a refusal is an ApiError with the server's words, before any event", async () => {
  const seen: StreamEvent[] = [];
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ code: "forbidden", detail: "This needs the assistant:write permission." }),
        { status: 403 },
      ),
  );
  const failed = await fetchStream("/x", {}, { onEvent: (event) => seen.push(event) }).catch(
    (error: unknown) => error,
  );
  expect(failed).toBeInstanceOf(ApiError);
  expect((failed as ApiError).status).toBe(403);
  expect((failed as ApiError).message).toContain("assistant:write");
  expect(seen).toEqual([]);
});

test("a 429 says its code, so the panel can say why", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ code: "cap_reached", detail: "This tenant has used its allowance." }),
        { status: 429 },
      ),
  );
  const failed = (await fetchStream("/x", {}, { onEvent: () => {} }).catch(
    (error: unknown) => error,
  )) as ApiError;
  expect(failed.status).toBe(429);
  expect(failed.code).toBe("cap_reached");
});

test("Stop aborts the read: what arrived stays delivered and the call rejects as aborted", async () => {
  const controller = new AbortController();
  const encoder = new TextEncoder();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(encoder.encode('event: text\ndata: {"delta":"So far"}\n\n'));
        init.signal?.addEventListener("abort", () =>
          stream.error(new DOMException("Aborted", "AbortError")),
        );
      },
    });
    return new Response(body, { status: 200 });
  });
  const seen: StreamEvent[] = [];
  const done = fetchStream(
    "/x",
    {},
    {
      signal: controller.signal,
      onEvent: (event) => {
        seen.push(event);
        controller.abort();
      },
    },
  );
  const failed = await done.catch((error: unknown) => error);
  expect((failed as DOMException).name).toBe("AbortError");
  expect(seen.map((one) => one.data)).toEqual(['{"delta":"So far"}']);
});
