// @vitest-environment happy-dom
import { DOCS_SCRIPT } from "@volvel/docs-site";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  adoptLegacy,
  forgetPreferences,
  loadPreferences,
  readPreference,
  resetPreferences,
  setPreference,
} from "./prefs.ts";

let calls: { method: string; url: string; body: unknown }[];
let server: { key: string; value: unknown; updatedAt?: string }[];

beforeEach(() => {
  localStorage.clear();
  resetPreferences();
  calls = [];
  server = [];
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(init.body as string) : undefined });
    if (method === "GET") return new Response(JSON.stringify({ items: server }), { status: 200 });
    return new Response(null, { status: 204 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("settings kept the old way move to their new keys, once", () => {
  localStorage.setItem("vx-theme", "dark");
  localStorage.setItem("vx-panel", "closed");
  localStorage.setItem("vx-density:runs", "compact");
  localStorage.setItem("vx-split:script-editor", "64.5");
  localStorage.setItem("vx-editor-pane", "input");
  expect(adoptLegacy().sort()).toEqual([
    "density:runs",
    "editor.pane",
    "panel",
    "split:script-editor",
    "theme",
  ]);
  expect(readPreference("theme", "system")).toBe("dark");
  expect(readPreference("panel", true)).toBe(false);
  expect(readPreference("split:script-editor", 60)).toBe(64.5);
  expect(localStorage.getItem("vx-theme")).toBeNull();
  expect(adoptLegacy()).toEqual([]);
  // One written again later is newer than the moved one, and replaces it.
  localStorage.setItem("vx-theme", "light");
  expect(adoptLegacy()).toEqual(["theme"]);
  expect(readPreference("theme", "system")).toBe("light");
});

test("this browser's copy is read at once; the server's replaces it, and what only this browser had is sent", async () => {
  localStorage.setItem("vx-density:runs", "compact");
  localStorage.setItem("vx-pref:theme", JSON.stringify("light"));
  expect(readPreference("theme", "system")).toBe("light");
  server = [{ key: "theme", value: "dark" }];
  await loadPreferences();
  expect(readPreference("theme", "system")).toBe("dark");
  await vi.advanceTimersByTimeAsync(500);
  // The density moved from the old key, which the server did not have, is sent to it.
  expect(
    calls.filter((call) => call.method === "PUT").map((call) => [call.url, call.body]),
  ).toEqual([["/api/v1/me/preferences/density%3Aruns", { value: "compact" }]]);
});

test("a setting the server no longer keeps is forgotten here too", async () => {
  localStorage.setItem("vx-pref:shortcuts.single-key", "false");
  server = [];
  await loadPreferences();
  expect(readPreference("shortcuts.single-key", true)).toBe(true);
});

test("a change still waiting to be sent is not undone by the server's older copy", async () => {
  setPreference("theme", "light");
  server = [{ key: "theme", value: "dark" }];
  await loadPreferences();
  expect(readPreference("theme", "system")).toBe("light");
});

test("a change is sent once after a moment, and forgetting one deletes it", async () => {
  setPreference("split:flow-editor", 40);
  setPreference("split:flow-editor", 45);
  setPreference("split:flow-editor", 50);
  await vi.advanceTimersByTimeAsync(500);
  expect(calls).toEqual([
    { method: "PUT", url: "/api/v1/me/preferences/split%3Aflow-editor", body: { value: 50 } },
  ]);
  setPreference("split:flow-editor", undefined);
  await vi.advanceTimersByTimeAsync(500);
  expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
  expect(readPreference("split:flow-editor", 60)).toBe(60);
});

// ----- A change the server has not confirmed (#1103) -----

const START = Date.parse("2026-12-22T12:00:00Z");
const VIEW = "pipelines.view:01a29eb6-011b-7211-8711-fb0c077d0211";
const VIEW_URL = `/api/v1/me/preferences/${encodeURIComponent(VIEW)}`;
/** What the server answers to a change: a status, or no answer at all. */
let answer: number | "lost";
/** How far the server's clock is ahead of this browser's, in ms. */
let ahead: number;
const changes = () => calls.filter((call) => call.method !== "GET");
const after = (ms: number) => new Date(START + ms).toISOString();
/** The next page in this browser: what the last one held in memory is gone, storage is not. */
const nextPage = async (member = "maya") => {
  resetPreferences();
  calls = [];
  await loadPreferences(member);
  await vi.advanceTimersByTimeAsync(0);
};
const leave = async () => {
  dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(0);
};
/** A page where Maya is signed in and her settings are read, on a server that keeps changes. */
const signedIn = async () => {
  answer = 204;
  ahead = 0;
  vi.setSystemTime(START);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url, body });
    const headers = { date: new Date(Date.now() + ahead).toUTCString() };
    if (method === "GET") return new Response(JSON.stringify({ items: server }), { headers });
    if (answer === "lost") throw new TypeError("Failed to fetch");
    return new Response(null, { status: answer, headers });
  });
  await loadPreferences("maya");
  calls = [];
};

test("a setting whose last request is lost as one leaves survives the next page, and is sent again", async () => {
  server = [{ key: VIEW, value: "list", updatedAt: after(-60_000) }];
  await signedIn();
  answer = "lost";
  setPreference(VIEW, "lineage");
  await leave();
  expect(changes()).toHaveLength(1);
  answer = 204;
  await nextPage();
  expect(readPreference(VIEW, "list")).toBe("lineage");
  expect(changes()).toEqual([{ method: "PUT", url: VIEW_URL, body: { value: "lineage" } }]);
  // Confirmed now: it is not sent a third time.
  server = [{ key: VIEW, value: "lineage", updatedAt: after(1000) }];
  await nextPage();
  expect(changes()).toEqual([]);
});

test("a first setting the server has none of yet is not dropped by the next page", async () => {
  await signedIn();
  answer = "lost";
  setPreference(VIEW, "lineage");
  await leave();
  await nextPage();
  expect(readPreference(VIEW, "list")).toBe("lineage");
  expect(changes()).toHaveLength(1);
});

test("a setting forgotten as one leaves stays forgotten, and is deleted again", async () => {
  server = [{ key: VIEW, value: "lineage", updatedAt: after(-60_000) }];
  await signedIn();
  answer = "lost";
  setPreference(VIEW, undefined);
  await leave();
  answer = 204;
  await nextPage();
  expect(readPreference(VIEW, "list")).toBe("list");
  expect(changes()).toEqual([{ method: "DELETE", url: VIEW_URL, body: undefined }]);
});

test("a later change in another browser wins, and the older one here is not sent", async () => {
  await signedIn();
  answer = "lost";
  setPreference(VIEW, "lineage");
  await leave();
  server = [{ key: VIEW, value: "list", updatedAt: after(60_000) }];
  vi.setSystemTime(START + 120_000);
  await nextPage();
  expect(readPreference(VIEW, "")).toBe("list");
  expect(changes()).toEqual([]);
});

test("which change is later is told by the server's clock, not by a wrong clock here", async () => {
  await signedIn();
  answer = "lost";
  // The server is an hour ahead: a change made elsewhere before this one has a later time on it.
  ahead = 3_600_000;
  setPreference(VIEW, "lineage");
  await leave();
  server = [{ key: VIEW, value: "list", updatedAt: after(ahead - 60_000) }];
  await nextPage();
  expect(readPreference(VIEW, "")).toBe("lineage");
  // An hour behind: one made elsewhere after this one has an earlier time on it.
  ahead = -3_600_000;
  server = [{ key: VIEW, value: "list", updatedAt: after(ahead + 60_000) }];
  vi.setSystemTime(START + 120_000);
  await nextPage();
  expect(readPreference(VIEW, "")).toBe("list");
});

test("a value the server refuses is not sent again, and the server's own stands", async () => {
  server = [{ key: VIEW, value: "list", updatedAt: after(-60_000) }];
  await signedIn();
  answer = 400;
  setPreference(VIEW, "sideways");
  await vi.advanceTimersByTimeAsync(400);
  expect(changes()).toHaveLength(1);
  await nextPage();
  expect(changes()).toEqual([]);
  expect(readPreference(VIEW, "")).toBe("list");
});

test("a server in trouble is asked once by each page, not again and again", async () => {
  await signedIn();
  answer = 503;
  setPreference(VIEW, "lineage");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(changes()).toHaveLength(1);
  await nextPage();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(changes()).toHaveLength(1);
  expect(readPreference(VIEW, "")).toBe("lineage");
});

test("two tabs: one that loads keeps what the other has not sent, and the later choice is the one sent", async () => {
  server = [{ key: VIEW, value: "list", updatedAt: after(-60_000) }];
  await signedIn();
  vi.resetModules();
  const other = await import("./prefs.ts");
  setPreference(VIEW, "lineage");
  await other.loadPreferences("maya");
  expect(other.readPreference(VIEW, "")).toBe("lineage");
  calls = [];
  // Both change it before either sends: this tab's older choice does not go out over the later one.
  setPreference(VIEW, "lineage");
  other.setPreference(VIEW, "table");
  await vi.advanceTimersByTimeAsync(500);
  expect(changes().map((call) => call.body)).toEqual([{ value: "table" }]);
  other.resetPreferences();
});

test("a choice made and confirmed while the settings are being read is not undone by that read", async () => {
  await signedIn();
  const normal = globalThis.fetch;
  let finish = () => {};
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    init?.method
      ? normal(url, init)
      : new Promise<Response>((resolve) => {
          finish = () =>
            resolve(
              new Response(
                JSON.stringify({ items: [{ key: VIEW, value: "list", updatedAt: after(-1) }] }),
              ),
            );
        }),
  );
  resetPreferences();
  const read = loadPreferences("maya");
  setPreference(VIEW, "lineage");
  await vi.advanceTimersByTimeAsync(500);
  finish();
  await read;
  expect(readPreference(VIEW, "")).toBe("lineage");
});

test("without storage a change is still sent, and nothing throws", async () => {
  await signedIn();
  const refuse = () => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
  setPreference(VIEW, "lineage");
  await vi.advanceTimersByTimeAsync(400);
  expect(changes()).toEqual([{ method: "PUT", url: VIEW_URL, body: { value: "lineage" } }]);
  await nextPage();
  expect(changes()).toEqual([]);
});

test("after a sign-out nothing of the last member is kept or sent, not even by a second tab", async () => {
  await signedIn();
  answer = "lost";
  setPreference("theme", "dark");
  await leave();
  vi.resetModules();
  const other = await import("./prefs.ts");
  await other.loadPreferences("maya");
  other.setPreference(VIEW, "lineage");
  forgetPreferences();
  expect(Object.keys(localStorage)).toEqual([]);
  answer = 204;
  await nextPage("rowan");
  await vi.advanceTimersByTimeAsync(500);
  expect(changes()).toEqual([]);
  other.resetPreferences();
});

test("a session that ended without a sign-out: the next member gets nothing of the last one", async () => {
  await signedIn();
  answer = 401;
  setPreference(VIEW, "lineage");
  await leave();
  answer = 204;
  await nextPage("rowan");
  expect(changes()).toEqual([]);
  expect(readPreference(VIEW, "list")).toBe("list");
  await nextPage("maya");
  expect(changes()).toEqual([]);
});

test("settings still being read as one signs out are not written for the next member", async () => {
  await signedIn();
  let finish = () => {};
  vi.stubGlobal(
    "fetch",
    () =>
      new Promise<Response>((resolve) => {
        finish = () =>
          resolve(new Response(JSON.stringify({ items: [{ key: "theme", value: "dark" }] })));
      }),
  );
  resetPreferences();
  const read = loadPreferences("maya");
  forgetPreferences();
  finish();
  await read;
  expect(readPreference("theme", "system")).toBe("system");
});

test("a theme picked on the documentation's pages is newer than one the console has not sent", async () => {
  server = [{ key: "theme", value: "light", updatedAt: after(-60_000) }];
  await signedIn();
  answer = "lost";
  setPreference("theme", "dark");
  await leave();
  answer = 204;
  // The documentation keeps the console's theme itself, with a script of its own.
  document.body.innerHTML = `<div data-themes hidden><button type="button" data-theme-choice="system"></button></div>
    <script type="application/json" id="docs-data">{"base":"/","collections":[],"themeKey":"vx-pref:theme"}</script>`;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
  new Function(DOCS_SCRIPT)();
  document.querySelector<HTMLElement>("[data-theme-choice=system]")?.click();
  expect(changes().at(-1)).toMatchObject({ method: "DELETE" });
  server = [];
  await nextPage();
  expect(readPreference("theme", "system")).toBe("system");
  expect(changes()).toEqual([]);
  document.body.replaceChildren();
});
