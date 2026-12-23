// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useTenantStream } from "./stream.ts";
import { useTaskEnd } from "./tasks.ts";

/** A stream that is open from the start, as a browser holds it, whose events the test sends. */
class OpenStream {
  static last: OpenStream;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = OpenStream.OPEN;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly #heard = new Map<string, (message: { data: string }) => void>();
  constructor() {
    OpenStream.last = this;
  }
  addEventListener(kind: string, listener: (message: { data: string }) => void) {
    this.#heard.set(kind, listener);
  }
  say(kind: string, data: object = {}) {
    this.#heard.get(kind)?.({ data: JSON.stringify(data) });
  }
  close() {}
}

/** How the server answers a read of the task now. */
let answer: () => Promise<Response>;
const ended = vi.fn();

function Follow() {
  useTenantStream("t");
  const [task, setTask] = useState<string | undefined>("task-1");
  const { waiting } = useTaskEnd("/tenants/t/workspaces/w", task, (end) => {
    ended(end.status);
    setTask(undefined);
  });
  return <p>{waiting ? "Testing" : "Done"}</p>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const finished = () => json({ status: "succeeded", result: null, error: null });
const isOver = { k: "task", t: "t", w: "w", id: "task-1", s: "succeeded" };

beforeEach(() => {
  vi.useFakeTimers();
  ended.mockClear();
  vi.stubGlobal("EventSource", OpenStream);
  vi.stubGlobal("fetch", () => answer());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("a task whose end could not be read once is asked for again, while the stream is up", async () => {
  answer = async () => json({ status: "running", result: null, error: null });
  render(<Follow />);
  await act(async () => OpenStream.last.say("ready"));
  // The one event that says it ended, whose read fails.
  answer = async () => json({ title: "Bad gateway" }, 502);
  await act(async () => OpenStream.last.say("task", isOver));
  expect(screen.getByText("Testing")).toBeTruthy();
  answer = async () => finished();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText("Done")).toBeTruthy();
  expect(ended).toHaveBeenCalledTimes(1);
});

test("a task's end is told once, when two reads both see it", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  answer = async () => {
    await held;
    return finished();
  };
  render(<Follow />);
  await act(async () => OpenStream.last.say("ready"));
  await act(async () => OpenStream.last.say("task", isOver));
  await act(async () => {
    release();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText("Done")).toBeTruthy();
  expect(ended).toHaveBeenCalledTimes(1);
});
