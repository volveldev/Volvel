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
let answer: (path: string) => Promise<Response>;
let asked: string[];
let follow: (task: string) => void;
const ended = vi.fn();

function Follow() {
  useTenantStream("t");
  const [task, setTask] = useState<string | undefined>("task-1");
  follow = setTask;
  const { waiting } = useTaskEnd("/tenants/t/workspaces/w", task, (end) => {
    ended(end.status, end.error?.message);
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
  asked = [];
  vi.stubGlobal("EventSource", OpenStream);
  vi.stubGlobal("fetch", (path: string) => {
    asked.push(path);
    return answer(path);
  });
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

test("an answer about a task that is no longer followed is dropped", async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  answer = async (path) => {
    if (path.endsWith("task-2")) return json({ status: "running", result: null, error: null });
    await held;
    return finished();
  };
  render(<Follow />);
  await act(async () => OpenStream.last.say("ready"));
  await act(async () => follow("task-2"));
  await act(async () => {
    release();
    await vi.advanceTimersByTimeAsync(0);
  });
  // The first task's end is not taken for the second one's, which still runs.
  expect(ended).not.toHaveBeenCalled();
  expect(screen.getByText("Testing")).toBeTruthy();
  answer = async () => finished();
  await act(async () => OpenStream.last.say("task", { ...isOver, id: "task-2" }));
  expect(ended).toHaveBeenCalledTimes(1);
});

test.each([404, 403])(
  "a task that answers %i is said to be lost, and not asked for again",
  async (status) => {
    answer = async () => json({ title: "No" }, status);
    render(<Follow />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Done")).toBeTruthy();
    expect(ended).toHaveBeenCalledExactlyOnceWith(
      "failed",
      "The result cannot be found. Try again.",
    );
    const before = asked.length;
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(asked).toHaveLength(before);
  },
);
