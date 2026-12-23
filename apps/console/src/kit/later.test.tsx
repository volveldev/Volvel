// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useLater } from "./later.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

let later: ReturnType<typeof useLater>;
function Screen() {
  later = useLater();
  return null;
}

test("what is asked for is done in its time, also in strict mode, which mounts twice", () => {
  render(
    <StrictMode>
      <Screen />
    </StrictMode>,
  );
  const done: string[] = [];
  later.after(() => done.push("timer"), 100);
  later.onFrame(() => later.onFrame(() => done.push("second frame")));
  vi.advanceTimersByTime(99);
  expect(done).toEqual(["second frame"]);
  vi.advanceTimersByTime(1);
  expect(done).toEqual(["second frame", "timer"]);
});

test("nothing is done once the component has gone, and nothing new can be asked for", () => {
  const { unmount } = render(<Screen />);
  const run = vi.fn();
  later.after(run, 100);
  later.onFrame(run);
  unmount();
  later.after(run, 100);
  later.onFrame(run);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(run).not.toHaveBeenCalled();
});
