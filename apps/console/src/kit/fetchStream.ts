import { ApiError, apiFetch, read } from "../api.ts";

/** One event of a `text/event-stream`: its name (`message` when it has none), its data and its id. */
export interface StreamEvent {
  event: string;
  data: string;
  /** The stream's last id so far, when it gives ids. */
  id: string | undefined;
}

/**
 * A POST whose answer is a `text/event-stream`, read as it arrives (#268), or a GET when `body` is
 * `undefined` (a reply read again, #725). `EventSource` cannot send a body, so the assistant's
 * replies are read this way. It goes through `apiFetch`, so an
 * ended session is renewed as for any other request, and the blocks are read as the control
 * plane's `TokenEventSource` reads them: `event:`, `data:` and `id:` lines, comments skipped, any
 * line ending.
 *
 * It resolves when the stream ends. An answer that is not 2xx rejects with its `ApiError`, before
 * any event. Aborting `signal` (Stop) rejects with the abort's error, and the server, seeing the
 * connection close, stops too.
 */
export async function fetchStream(
  path: string,
  body: unknown,
  {
    signal,
    onEvent,
    onOpen,
  }: {
    signal?: AbortSignal;
    onEvent: (event: StreamEvent) => void;
    /** The server took the request and the stream is open: what fails after this was accepted. */
    onOpen?: () => void;
  },
): Promise<void> {
  const response = await apiFetch(path, {
    ...(body === undefined
      ? { method: "GET", headers: { accept: "text/event-stream" } }
      : {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify(body),
        }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) await read<unknown>(response);
  if (!response.body) {
    throw new ApiError(response.status, {
      code: "unreadable_response",
      title: "The server's answer could not be read.",
    });
  }
  onOpen?.();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const blocks = new SseBlocks(onEvent);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      blocks.push(decoder.decode(value, { stream: true }));
    }
    blocks.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

/** Splits text that arrives in pieces into the stream's events. */
export class SseBlocks {
  private buffer = "";
  private lastId: string | undefined;

  constructor(private readonly onEvent: (event: StreamEvent) => void) {}

  push(text: string) {
    this.buffer += text;
    // A CR at the very end may be half of a CRLF whose LF is in the next piece: it waits for it.
    const held = this.buffer.endsWith("\r") ? 1 : 0;
    const ready = this.buffer.slice(0, this.buffer.length - held).replace(/\r\n?/g, "\n");
    this.buffer = ready + this.buffer.slice(this.buffer.length - held);
    let end = this.buffer.indexOf("\n\n");
    while (end >= 0) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      this.block(block);
      end = this.buffer.indexOf("\n\n");
    }
  }

  private block(block: string) {
    let event = "message";
    let named = false;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const at = line.indexOf(":");
      const field = at < 0 ? line : line.slice(0, at);
      const value = at < 0 ? "" : line.slice(at + 1).replace(/^ /, "");
      if (field === "event") {
        event = value;
        named = true;
      } else if (field === "data") data.push(value);
      else if (field === "id" && !value.includes("\0")) this.lastId = value;
    }
    if (data.length > 0 || named) this.onEvent({ event, data: data.join("\n"), id: this.lastId });
  }
}
