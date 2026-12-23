// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useDraftSave } from "./draftSave.ts";
import { useSaveRetries } from "./saveRetries.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** An editor of a text, whose server refuses while `down`. */
const editor = () => {
  const server = { down: false, sent: [] as string[] };
  const hook = renderHook(
    ({ text }) => {
      const draft = useDraftSave<string, { revision: number }>({
        send: async (value) => {
          server.sent.push(value);
          if (server.down) throw new TypeError("Failed to fetch");
          return { revision: server.sent.length };
        },
      });
      return { draft, ...useSaveRetries(draft, text) };
    },
    { initialProps: { text: "" } },
  );
  const type = async (text: string) => {
    act(() => hook.result.current.draft.edit(text));
    hook.rerender({ text });
    await wait(0);
  };
  return { server, hook, type };
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Longer than all its tries take. In steps: each try is waited for after the one before is drawn. */
const outlast = async () => {
  for (let n = 0; n < 10; n += 1) await wait(30_000);
};

test("a save that failed is tried again, waiting longer each time, and given up after five", async () => {
  const { server, type } = editor();
  server.down = true;
  await type("a");
  expect(server.sent).toHaveLength(1);
  for (const [n, ms] of [1500, 3000, 6000, 12_000].entries()) {
    await wait(ms - 1);
    expect(server.sent).toHaveLength(n + 1);
    await wait(1);
    expect(server.sent).toHaveLength(n + 2);
  }
  await outlast();
  expect(server.sent).toHaveLength(5);
});

test("after it has given up, a change is tried at once, and so is what the person asks for", async () => {
  const { server, hook, type } = editor();
  server.down = true;
  await type("a");
  await outlast();
  await type("b");
  expect(server.sent).toHaveLength(6);
  await outlast();
  const before = server.sent.length;
  server.down = false;
  let saved: boolean | undefined;
  await act(async () => {
    saved = await hook.result.current.again();
  });
  expect(saved).toBe(true);
  expect(server.sent.slice(before)).toEqual(["b"]);
  await outlast();
  expect(server.sent).toHaveLength(before + 1);
});
