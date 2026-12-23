// @vitest-environment happy-dom

// Fernhill's own widget has words of its own for each state it is given (#1281).
import { waitFor } from "@testing-library/react";
import { beforeAll, expect, test } from "vitest";

const give = (state: { status: string; message?: string }) =>
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window.parent as unknown as Window,
      data: {
        protocol: "volvel-widget/1",
        from: "host",
        type: "props",
        props: {
          config: { clinic: "northside", perHour: 2, busyAt: 70, fullAt: 90 },
          data: {},
          state,
          size: { w: 4, h: 4, narrow: false },
          theme: { scheme: "light", tokens: {} },
        },
      },
    }),
  );

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const view = new URL(
    "../../../examples/fernhill/src/widgets/clinic-load/view.tsx",
    import.meta.url,
  ).pathname;
  await import(/* @vite-ignore */ view);
});

test.each([
  [{ status: "loading" }, "Loading"],
  [{ status: "empty", message: "No rows." }, "No visits to show."],
  [
    { status: "failed", message: "The database is away." },
    "The visits could not be read. The database is away.",
  ],
  [
    { status: "forbidden", message: "Ask for access." },
    "You may not see these visits. Ask for access.",
  ],
])("%o", async (state, words) => {
  give(state);
  await waitFor(() => expect(document.getElementById("root")?.textContent).toBe(words));
});
