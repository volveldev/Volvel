// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError } from "../api.ts";
import { DeployUnknown, useDraftSave } from "./draftSave.ts";

afterEach(cleanup);

/** A save that waits until the test lets it answer. */
function server() {
  const sent: { value: string; revision: number | undefined }[] = [];
  const waiting: (() => void)[] = [];
  let revision = 0;
  return {
    sent,
    send: (value: string, at: number | undefined) => {
      sent.push({ value, revision: at });
      return new Promise<{ revision: number; value: string }>((resolve) => {
        waiting.push(() => {
          revision += 1;
          resolve({ revision, value });
        });
      });
    },
    answer: () => waiting.shift()?.(),
  };
}

test("an edit during a save in flight stays unsaved and is saved again after it", async () => {
  const api = server();
  const echoes: [string, boolean][] = [];
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number; value: string }>({
      send: api.send,
      applied: (answer, _sent, current) => echoes.push([answer.value, current]),
    }),
  );
  act(() => result.current.edit("one"));
  let done: Promise<boolean> = Promise.resolve(false);
  act(() => {
    done = result.current.save();
  });
  act(() => result.current.edit("one two"));
  await act(async () => api.answer());
  // The first answer does not clear what was typed since, and does not count as the newest.
  expect(result.current.dirty).toBe(true);
  expect(echoes[0]).toEqual(["one", false]);
  expect(api.sent).toEqual([
    { value: "one", revision: undefined },
    { value: "one two", revision: 1 },
  ]);
  await act(async () => api.answer());
  expect(await done).toBe(true);
  expect(result.current.dirty).toBe(false);
  expect(result.current.revision).toBe(2);
  expect(echoes[1]).toEqual(["one two", true]);
});

test("a save pressed with nothing changed sends nothing, and a forced one sends", async () => {
  const api = server();
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: api.send }),
  );
  act(() => result.current.reset("loaded", 4));
  await act(async () => {
    await result.current.save();
  });
  expect(api.sent).toEqual([]);
  act(() => {
    void result.current.save(true);
  });
  expect(api.sent).toEqual([{ value: "loaded", revision: 4 }]);
  // The server's answer is older than the revision it was given: the newest is kept.
  await act(async () => api.answer());
  expect(result.current.revision).toBe(4);
});

test("the revision of a save is the one the next save sends, and a refused save stays unsaved", async () => {
  let fail = false;
  const sent: (number | undefined)[] = [];
  const failures: unknown[] = [];
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({
      send: async (_value, revision) => {
        sent.push(revision);
        if (fail) throw new Error("refused");
        return { revision: (revision ?? 0) + 1 };
      },
      failed: (error) => failures.push(error),
    }),
  );
  act(() => result.current.edit("a"));
  await act(async () => {
    await result.current.save();
  });
  act(() => result.current.edit("b"));
  fail = true;
  let ok = true;
  await act(async () => {
    ok = await result.current.save();
  });
  expect(sent).toEqual([undefined, 1]);
  expect(ok).toBe(false);
  expect(failures).toHaveLength(1);
  expect(result.current.dirty).toBe(true);
  expect(result.current.revision).toBe(1);
});

test("a save refused because someone else saved first is a clash: not retried, not reported as a failure, cleared by their version (BLD-01)", async () => {
  const failures: unknown[] = [];
  let sends = 0;
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({
      send: async () => {
        sends += 1;
        throw new ApiError(409, {
          code: "draft_changed",
          detail: "Someone else saved this draft.",
        });
      },
      failed: (error) => failures.push(error),
    }),
  );
  act(() => result.current.reset("mine", 1));
  act(() => result.current.edit("mine, changed"));
  await act(async () => {
    expect(await result.current.save()).toBe(false);
  });
  expect(result.current.clashed).toBe(true);
  expect(failures).toEqual([]);
  await act(async () => {
    expect(await result.current.save()).toBe(false);
  });
  expect(sends).toBe(1);
  act(() => result.current.reset("theirs", 2));
  expect(result.current.clashed).toBe(false);
});

test("a deploy takes the draft: saves wait for it, and the next one makes a new draft with what was typed (#1086, #1091)", async () => {
  const api = server();
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: api.send }),
  );
  act(() => result.current.reset("deployed", 4));
  let answer = () => {};
  let done: Promise<string | undefined> = Promise.resolve(undefined);
  act(() => {
    done = result.current.deploying({
      read: async () => ({ revision: 4 }),
      live: async () => undefined,
      deploy: async () => {
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return "version 7";
      },
      found: () => {},
    });
  });
  let forced: Promise<boolean> = Promise.resolve(false);
  await act(async () => {
    forced = result.current.save(true);
  });
  act(() => result.current.edit("typed meanwhile"));
  await act(async () => {
    void result.current.save();
  });
  expect(api.sent).toEqual([]);
  await act(async () => answer());
  expect(await done).toBe("version 7");
  expect(api.sent).toEqual([{ value: "typed meanwhile", revision: undefined }]);
  await act(async () => api.answer());
  expect(await forced).toBe(true);
  expect(result.current.dirty).toBe(false);
});

test("a forced save of what a deploy took sends nothing, and a refused deploy leaves the draft as it was", async () => {
  const api = server();
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: api.send }),
  );
  act(() => result.current.reset("body", 4));
  const read = async () => ({ revision: 4 });
  const found = () => {};
  await act(async () => {
    await expect(
      result.current.deploying({
        read,
        live: async () => undefined,
        found,
        deploy: async () => {
          throw new ApiError(409, { code: "deploy_refused", detail: "refused" });
        },
      }),
    ).rejects.toThrow("refused");
  });
  expect(result.current.revision).toBe(4);
  await act(async () => {
    const deploy = result.current.deploying({
      read,
      live: async () => undefined,
      found,
      deploy: async () => "done",
    });
    expect(await result.current.save(true)).toBe(true);
    await deploy;
  });
  expect(api.sent).toEqual([]);
  expect(result.current.revision).toBeUndefined();
});

test("a draft that is not the one the editor holds is a clash, and is not deployed (#1090)", async () => {
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: async () => ({ revision: 1 }) }),
  );
  for (const now of [{ revision: 5 }, undefined]) {
    act(() => result.current.reset("mine", 4));
    let ran = false;
    await act(async () => {
      expect(
        await result.current.deploying({
          read: async () => now,
          live: async () => undefined,
          deploy: async () => {
            ran = true;
          },
          found: () => {},
        }),
      ).toBeUndefined();
    });
    expect(ran).toBe(false);
    expect(result.current.clashed).toBe(true);
  }
});

const lost = async () => {
  throw new TypeError("Failed to fetch");
};

test("a deploy that did not go through before its answer was lost leaves the draft, and says the failure", async () => {
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: async () => ({ revision: 1 }) }),
  );
  act(() => result.current.reset("mine", 4));
  await act(async () => {
    await expect(
      result.current.deploying({
        read: async () => ({ revision: 4 }),
        live: async () => undefined,
        deploy: lost,
        found: () => {},
      }),
    ).rejects.toThrow("Failed to fetch");
  });
  expect(result.current.revision).toBe(4);
});

test("while it is not known whether a deploy went through, a save finds out first", async () => {
  const api = server();
  const failed = vi.fn();
  const found = vi.fn();
  let connected = true;
  let there: { revision: number } | undefined = { revision: 4 };
  const read = async () => {
    if (!connected) throw new TypeError("Failed to fetch");
    return there;
  };
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: api.send, failed }),
  );
  act(() => result.current.reset("mine", 4));
  await act(async () => {
    await expect(
      result.current.deploying({
        read,
        live: async () => undefined,
        found,
        deploy: async () => {
          connected = false;
          there = undefined;
          return lost();
        },
      }),
    ).rejects.toThrow(DeployUnknown);
  });
  act(() => result.current.edit("typed since"));
  await act(async () => {
    expect(await result.current.save()).toBe(false);
  });
  expect(api.sent).toEqual([]);
  expect(failed).toHaveBeenCalledWith(expect.any(DeployUnknown));
  expect(result.current.dirty).toBe(true);
  connected = true;
  await act(async () => {
    expect(await result.current.checkAgain()).toBe(true);
  });
  expect(found).toHaveBeenCalledExactlyOnceWith(true);
  expect(api.sent).toEqual([{ value: "typed since", revision: undefined }]);
  await act(async () => api.answer());
});

test("Name and path gives the editor its revision, unless it was saved over someone else's draft", () => {
  const { result } = renderHook(() =>
    useDraftSave<string, { revision: number }>({ send: async () => ({ revision: 1 }) }),
  );
  act(() => result.current.reset("mine", 4));
  act(() => result.current.edit("typed"));
  act(() => result.current.renamed(4, 5));
  expect(result.current.revision).toBe(5);
  expect(result.current.dirty).toBe(true);
  expect(result.current.clashed).toBe(false);
  act(() => result.current.renamed(6, 7));
  expect(result.current.revision).toBe(5);
  expect(result.current.clashed).toBe(true);
});

test.each([
  ["the same, with its keys in another order", { b: { c: 2 }, a: 1 }, null, true],
  [
    "the same, with the order of its fields noted",
    { a: 1, b: { c: 2, "x-order": ["c"] } },
    null,
    true,
  ],
  ["another value", { a: 1, b: { c: 3 } }, null, false],
  ["one value more", { a: 1, b: { c: 2 }, d: 4 }, null, false],
  ["the same with another title", { a: 1, b: { c: 2 } }, "Theirs", false],
])(
  "a deploy that ends after its answer was lost, and what is deployed is %s (#1265)",
  async (_what, body, title, mine) => {
    const sent: (number | undefined)[] = [];
    const found = vi.fn();
    const kept = {
      revision: 4,
      body: { a: 1, b: { c: 2 } },
      title: title === null ? null : "Mine",
    };
    let there: typeof kept | undefined = kept;
    const { result } = renderHook(() =>
      useDraftSave<string, { revision: number }>({
        send: async (_value, at) => {
          sent.push(at);
          if (at !== undefined)
            throw new ApiError(409, { code: "draft_changed", detail: "Someone else saved it." });
          return { revision: 1 };
        },
      }),
    );
    act(() => result.current.reset("mine", 4));
    await act(async () => {
      await expect(
        result.current.deploying({
          read: async () => there,
          live: async () => ({ body, title }),
          found,
          deploy: lost,
        }),
      ).rejects.toThrow("Failed to fetch");
    });
    there = undefined;
    act(() => result.current.edit("typed since"));
    await act(async () => {
      expect(await result.current.save()).toBe(mine);
    });
    expect(result.current.clashed).toBe(!mine);
    expect(sent).toEqual(mine ? [4, undefined] : [4]);
    expect(found.mock.calls).toEqual(mine ? [[true]] : []);
  },
);
