// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useLoad } from "./api.ts";
import { LiveIndicator } from "./kit/LiveIndicator.tsx";
import { useLiveRun } from "./screens/Execution.tsx";
import { RunsWorkbench } from "./screens/Runs.tsx";
import { useStreamConnected, useTenantStream } from "./stream.ts";
import { show } from "./testing.tsx";

/** A stand-in for the browser's EventSource that the test drives. */
class FakeSource {
  static last: FakeSource | undefined;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  readonly url: string;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  readonly #listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(url: string) {
    this.url = url;
    FakeSource.last = this;
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data: unknown) {
    this.readyState = 1;
    for (const listener of this.#listeners.get(name) ?? []) {
      listener(new MessageEvent(name, { data: JSON.stringify(data) }));
    }
  }
  fail() {
    this.readyState = 0;
    this.onerror?.();
  }
  /** The server refused the stream: the browser gives up, and the page opens a new one later. */
  refuse() {
    this.readyState = FakeSource.CLOSED;
    this.onerror?.();
  }
}

let asked: string[];

beforeEach(() => {
  asked = [];
  FakeSource.last = undefined;
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    const items = address.includes("/activity")
      ? [
          {
            kind: "script",
            id: "r1",
            target: "orders/sync",
            status: "running",
            state: "running",
            trigger: "manual",
            attempt: 1,
            maxAttempts: 1,
            error: null,
            errorSummary: null,
            tags: [],
            bundleVersion: 1,
            createdAt: new Date().toISOString(),
            startedAt: new Date().toISOString(),
            finishedAt: null,
          },
        ]
      : [];
    return Response.json({ items, stateCounts: { running: 1 }, keptDays: 30, n: asked.length });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Watch({ path }: { path: string }) {
  const loaded = useLoad<{ n: number }>(path);
  return <p>{loaded.data ? `read ${path}` : "…"}</p>;
}

function Tab({ children }: { children?: React.ReactNode }) {
  useTenantStream("t1");
  const live = useStreamConnected();
  return (
    <>
      <p>{live ? "connected" : "not connected"}</p>
      {children}
    </>
  );
}

const reads = (path: string) => asked.filter((one) => one === `/api/v1${path}`).length;

test("a change in a workspace has what is shown of it read again, and nothing else", async () => {
  show(
    <Tab>
      <Watch path="/tenants/t1/workspaces/w1/summary" />
      <Watch path="/tenants/t1/workspaces/w2/summary" />
      <Watch path="/tenants/t1/summary" />
    </Tab>,
  );
  expect(FakeSource.last?.url).toBe("/api/v1/tenants/t1/stream");
  await screen.findByText("read /tenants/t1/workspaces/w1/summary");
  expect(screen.getByText("not connected")).toBeTruthy();
  act(() => FakeSource.last?.emit("ready", {}));
  expect(screen.getByText("connected")).toBeTruthy();

  act(() => FakeSource.last?.emit("run", { k: "run", w: "w1", id: "r9", s: "succeeded" }));
  await waitFor(() => expect(reads("/tenants/t1/workspaces/w1/summary")).toBe(2));
  // The tenant's counts follow; the other workspace is left alone.
  await waitFor(() => expect(reads("/tenants/t1/summary")).toBe(2));
  expect(reads("/tenants/t1/workspaces/w2/summary")).toBe(1);

  // Events may have been missed: everything is read again.
  act(() => FakeSource.last?.emit("snapshot", {}));
  await waitFor(() => expect(reads("/tenants/t1/workspaces/w2/summary")).toBe(2));
});

test("what changed while the stream was refused is read again once the page's next stream opens (#939)", async () => {
  // A refused stream (too many open at once, or a control plane that restarts) is one the browser
  // gives up on. The page then opens a new one, which cannot say what it last heard: the server
  // answers `ready`, not `snapshot`.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    show(
      <Tab>
        <Watch path="/tenants/t1/workspaces/w1/models/status" />
      </Tab>,
    );
    const refused = FakeSource.last;
    act(() => refused?.refuse());
    await screen.findByText("read /tenants/t1/workspaces/w1/models/status");
    expect(reads("/tenants/t1/workspaces/w1/models/status")).toBe(1);
    // The model ends here, on the server: no stream is open to say so.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(FakeSource.last).not.toBe(refused);
    act(() => {
      FakeSource.last?.onopen?.();
      FakeSource.last?.emit("ready", {});
    });
    await waitFor(() => expect(reads("/tenants/t1/workspaces/w1/models/status")).toBe(2));
    // Once is enough: a stream that stays open says what changes.
    act(() => FakeSource.last?.emit("ready", {}));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(reads("/tenants/t1/workspaces/w1/models/status")).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("the first stream of a page has nothing read twice", async () => {
  show(
    <Tab>
      <Watch path="/tenants/t1/workspaces/w1/models/status" />
    </Tab>,
  );
  await screen.findByText("read /tenants/t1/workspaces/w1/models/status");
  act(() => {
    FakeSource.last?.onopen?.();
    FakeSource.last?.emit("ready", {});
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(reads("/tenants/t1/workspaces/w1/models/status")).toBe(1);
});

test("the runs list stops polling while events arrive, and starts again when they stop", async () => {
  show(
    <Tab>
      <RunsWorkbench root="/tenants/t1/workspaces/w1" link="/t/t1/workspaces/w1" />
    </Tab>,
  );
  await screen.findByText("orders/sync");
  expect(screen.getByText(/asked again every 5 s/)).toBeTruthy();
  act(() => FakeSource.last?.emit("ready", {}));
  await waitFor(() => expect(screen.queryByText(/asked again every 5 s/)).toBeNull());
  act(() => FakeSource.last?.fail());
  expect(await screen.findByText(/asked again every 5 s/)).toBeTruthy();
});

test("the stream is closed when nothing on screen needs it", async () => {
  const { unmount } = show(<Tab />);
  const source = FakeSource.last;
  unmount();
  expect(source?.closed).toBe(true);
});

test("the shell says Live, then Reconnecting after a few seconds down, then Offline with the time", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    function Header() {
      useTenantStream("t1");
      return <LiveIndicator />;
    }
    show(<Header />);
    act(() => FakeSource.last?.emit("ready", {}));
    expect(screen.getByRole("status").textContent).toBe("Live");
    act(() => FakeSource.last?.fail());
    // A short drop does not flicker.
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getByRole("status").textContent).toBe("Live");
    act(() => vi.advanceTimersByTime(2500));
    expect(screen.getByRole("status").textContent).toBe("Reconnecting…");
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole("status").textContent).toMatch(/^Offline · last updated \d\d:\d\d/);
    act(() => FakeSource.last?.emit("ready", {}));
    expect(screen.getByRole("status").textContent).toBe("Live");
  } finally {
    vi.useRealTimers();
  }
});

function Followed({ runId }: { runId: string }) {
  const { run } = useLiveRun("/tenants/t1/workspaces/w1", runId);
  return <p>{run ? `state ${run.status}` : "…"}</p>;
}

test("a run followed while the stream is up is read again now and then, so a missed event does not leave it running (P32)", async () => {
  // The run ends on the server, and no event about it arrives (it ended before the page asked,
  // or the event was lost): the page asks again on its own, more slowly than when the stream is down.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let ended = false;
    vi.stubGlobal("fetch", async (address: string) => {
      asked.push(address);
      if (address.endsWith("/runs/r1"))
        return Response.json({ id: "r1", status: ended ? "succeeded" : "running" });
      if (address.includes("/runs/r1/logs")) return Response.json({ items: [], done: ended });
      return Response.json({ items: [] });
    });
    show(
      <Tab>
        <Followed runId="r1" />
      </Tab>,
    );
    act(() => FakeSource.last?.emit("ready", {}));
    expect(await screen.findByText("state running")).toBeTruthy();
    ended = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(await screen.findByText("state succeeded")).toBeTruthy();
    // Once it has ended, it is not asked for again.
    const after = reads("/tenants/t1/workspaces/w1/runs/r1");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(reads("/tenants/t1/workspaces/w1/runs/r1")).toBe(after);
  } finally {
    vi.useRealTimers();
  }
});

test("a run that ends between the read of the run and of its log is read again, not left running (#648)", async () => {
  // The run is read while it runs; it ends; its log, read next, says it is done. The stream's
  // event about it is missed (the page was still connecting). The page reads the run again, and
  // does not stop asking with the run shown as running.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let ended = false;
    vi.stubGlobal("fetch", async (address: string) => {
      asked.push(address);
      if (address.endsWith("/runs/r1"))
        return Response.json({ id: "r1", status: ended ? "succeeded" : "running" });
      if (address.includes("/runs/r1/logs")) {
        ended = true;
        return Response.json({ items: [], done: true });
      }
      return Response.json({ items: [] });
    });
    show(
      <Tab>
        <Followed runId="r1" />
      </Tab>,
    );
    act(() => FakeSource.last?.emit("ready", {}));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(await screen.findByText("state succeeded")).toBeTruthy();
    // Once it has ended, it is not asked for again.
    const after = reads("/tenants/t1/workspaces/w1/runs/r1");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(reads("/tenants/t1/workspaces/w1/runs/r1")).toBe(after);
  } finally {
    vi.useRealTimers();
  }
});

test("a model run and a pipeline run have the model statuses and the run log read again (#401)", async () => {
  show(
    <Tab>
      <Watch path="/tenants/t1/workspaces/w1/models/status" />
      <Watch path="/tenants/t1/workspaces/w2/models/status" />
    </Tab>,
  );
  await screen.findByText("read /tenants/t1/workspaces/w1/models/status");
  act(() => FakeSource.last?.emit("ready", {}));

  act(() =>
    FakeSource.last?.emit("model_run", {
      k: "model_run",
      w: "w1",
      id: "m1",
      s: "running",
      p: "sales/daily",
      pipeline: "pr1",
    }),
  );
  await waitFor(() => expect(reads("/tenants/t1/workspaces/w1/models/status")).toBe(2));
  expect(reads("/tenants/t1/workspaces/w2/models/status")).toBe(1);

  // Past the debounce, a pipeline run's end reads them again.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  act(() =>
    FakeSource.last?.emit("pipeline_run", {
      k: "pipeline_run",
      w: "w1",
      id: "pr1",
      s: "succeeded",
      p: "sales/daily",
    }),
  );
  await waitFor(() => expect(reads("/tenants/t1/workspaces/w1/models/status")).toBe(3));
});
