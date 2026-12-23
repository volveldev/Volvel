// What the tests of the example apps share. An app is loaded by its path, as its page loads it, with
// the platform's context in the page and an API that answers table by table.
import { waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { AppContext } from "./index.ts";

type Answer = unknown[] | { fail: string; status?: number } | "wait";

/** What each table answers now: its rows, why it is refused, or nothing yet. A table not named has no rows. */
export const tables: Record<string, Answer> = {};

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Loads an app by the path of its `main.tsx`, for this person, and answers its reads from `tables`. */
export async function openApp(main: string, principal: Partial<AppContext["principal"]>) {
  const context: AppContext = {
    api: "/api/v1",
    tenant: { id: "t", slug: "example", name: "Example" },
    workspace: { id: "w", slug: "main" },
    app: { path: "app", title: "App" },
    base: "/apps/example/main/app/",
    portal: "/portal/example",
    principal: { type: "member", id: "u", name: "Ada", email: "ada@example.com", ...principal },
  };
  document.body.innerHTML = '<script type="application/json" id="vx-context"></script>';
  (document.getElementById("vx-context") as HTMLElement).textContent = JSON.stringify(context);
  const root = document.createElement("div");
  root.id = "app";
  document.body.append(root);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const [, read, name] = /\/(rows|aggregate)\/([a-z_]+)/.exec(url) ?? [];
      const now = name === undefined ? { fail: "Not read by this test." } : (tables[name] ?? []);
      if (now === "wait") return new Promise<Response>(() => {});
      if (!Array.isArray(now)) return answer(now.status ?? 500, { detail: now.fail });
      return read === "aggregate"
        ? answer(200, { items: [], truncated: false })
        : answer(200, { items: now, nextCursor: null });
    }),
  );
  await import(/* @vite-ignore */ main);
}

export const text = () => document.getElementById("app")?.textContent ?? "";
/** Waits until the page says this. */
export const says = (words: string) => waitFor(() => expect(text()).toContain(words));
