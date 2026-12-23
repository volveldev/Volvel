// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Me } from "./api.ts";
import { nextEditorKey } from "./kit/editorKey.ts";
import { applyInEditor, type DraftProposal, openEditorFor } from "./kit/proposals.tsx";
import { usePath } from "./router.tsx";
import { Tenant } from "./screens/Tenant.tsx";
import { answer, show } from "./testing.tsx";

configure({ asyncUtilTimeout: 5000 });

const base = "/tenants/t1/workspaces/w1";
const me: Me = {
  principal: { type: "member", id: "m1", name: "Ada", email: "ada@acme.test" },
  instancePermissions: [],
  tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
};
let routes: Record<string, (body: unknown) => unknown>;
let calls: { method: string; url: string; address?: string }[];

beforeEach(() => {
  calls = [];
  routes = {
    [`GET ${base}`]: () => ({ id: "w1", slug: "dev", name: "Dev", type: "dev" }),
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const path = address.replace("/api/v1", "").split("?")[0] as string;
    calls.push({ method, url: path, address });
    const answer = routes[`${method} ${path}`];
    if (!answer && method === "GET" && path.startsWith(`${base}/drafts/`)) {
      return new Response(JSON.stringify({ title: "Not found" }), { status: 404 });
    }
    // The list has each draft that is served by itself, as the server's does.
    if (!answer && method === "GET" && path === `${base}/drafts`) {
      const at = `GET ${base}/drafts/`;
      const items = Object.keys(routes)
        .filter((one) => one.startsWith(at))
        .map((one) => ({ ...(routes[one]?.(undefined) as object), path: one.slice(at.length) }));
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    const value = answer ? answer(body) : method === "GET" ? { items: [] } : {};
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

/** The workspace screens at whatever the address says, as the console shows them. */
function AtAddress() {
  return <Tenant tenantId="t1" me={me} path={usePath()} />;
}

test("a new script's first save and run keeps the editor, and shows the run it started", async () => {
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => ({
    ...(body as object),
    path: "hello/greet",
    revision: 1,
  });
  routes[`POST ${base}/test-runs`] = () => ({ runId: "r1" });
  routes[`GET ${base}/runs/r1`] = () => ({
    id: "r1",
    script: "hello/greet",
    status: "succeeded",
    state: "succeeded",
    attempt: 1,
    maxAttempts: 1,
    trigger: { type: "manual" },
    startedBy: { type: "member", id: "m1" },
    bundleId: null,
    bundleVersion: null,
    error: null,
    errorSummary: null,
    tags: [],
    rerunOf: null,
    reruns: [],
    createdAt: "2026-11-16T10:00:00.000Z",
    startedAt: "2026-11-16T10:00:01.000Z",
    finishedAt: "2026-11-16T10:00:02.000Z",
    input: {},
    output: { hello: "Ada" },
    alert: null,
    pool: null,
  });
  routes[`GET ${base}/runs/r1/logs`] = () => ({ items: [], done: true });
  routes[`GET ${base}/runs/r1/insight`] = () => ({
    attempts: [],
    worker: null,
    timeoutSeconds: 60,
    uses: [],
    diagnosis: null,
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/new");
  show(<AtAddress />);

  const code = await screen.findByLabelText("Source of the new script");
  fireEvent.change(screen.getByLabelText("Path"), { target: { value: "hello/greet" } });
  // Typing a path renames the code area. It is the same one, not a new editor.
  expect(screen.getByLabelText("Source of hello/greet")).toBe(code);

  // The code and the test pane are side by side; the Test tab is open first.
  const pane = screen.getByRole("region", { name: "Test pane" });
  const brought = vi.fn();
  Element.prototype.scrollIntoView = brought;
  fireEvent.click(within(pane).getByRole("button", { name: /^Run draft/ }));

  // The result shows in the pane, beside the code: its state, then what it returned.
  const result = await within(pane).findByRole("region", { name: "The test run's result" });
  expect(await within(result).findByText("Succeeded")).toBeTruthy();
  // Round 4: the form sits above the result, so a run brings the result into view.
  await waitFor(() => expect(brought).toHaveBeenCalled());
  expect(brought.mock.contexts[0]).toBe(result.closest("div[class*='scroll-mt']"));
  expect(location.pathname).toBe("/t/t1/workspaces/w1/scripts/edit/hello/greet");
  // The editor that saved it is still there, and did not read back what it just saved.
  expect(screen.getByLabelText("Source of hello/greet")).toBe(code);
  await waitFor(() => expect(calls.some((one) => one.url === `${base}/test-runs`)).toBe(true));
  expect(
    calls.filter((one) => one.method === "GET" && one.url === `${base}/drafts/hello/greet`),
  ).toEqual([]);
});

test("a script written in the console can be given a place among the flow's steps (EXT-08)", async () => {
  const puts: { body: { node?: unknown } }[] = [];
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => {
    puts.push({ body: (body as { body: { node?: unknown } }).body });
    return { ...(body as object), path: "hello/greet", revision: 1 };
  };
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/new");
  show(<AtAddress />);
  const code = await screen.findByLabelText("Source of the new script");
  fireEvent.change(screen.getByLabelText("Path"), { target: { value: "hello/greet" } });
  // Settings is a tab of the right panel. "In flows" says it is not a step, with Offer.
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
  expect(screen.getByText("Not offered as a step")).toBeTruthy();
  expect(screen.queryByLabelText("Group")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Offer" }));
  // Offered, it is named from its path to start with.
  expect((screen.getByLabelText("Step name") as HTMLInputElement).value).toBe("Greet");
  fireEvent.change(screen.getByLabelText("Step name"), { target: { value: "Greet someone" } });
  fireEvent.change(await screen.findByLabelText("Group"), { target: { value: "Greetings" } });
  fireEvent.change(screen.getByLabelText("Icon"), { target: { value: "mail" } });
  fireEvent.keyDown(code, { key: "s", metaKey: true });
  await waitFor(() => expect(puts.length).toBeGreaterThan(0));
  expect(puts.at(-1)?.body.node).toEqual({
    label: "Greet someone",
    category: "Greetings",
    icon: "mail",
  });
  // The first save gives the script its address; the editor stays.
  await waitFor(() => expect(location.pathname).toMatch(/scripts\/edit\/hello\/greet$/));
  // Switched off, the script is no longer a step: the draft carries no `node`.
  // Pressed by its words, as a person does: the switch's label holds it.
  fireEvent.click(await screen.findByText("Offer it as a step in the flow editor"));
  await waitFor(() => expect(screen.queryByLabelText("Step name")).toBeNull());
  fireEvent.keyDown(code, { key: "s", metaKey: true });
  await waitFor(() => expect(puts.at(-1)?.body.node).toBeUndefined());
  // On again, it has the icon and group it had.
  fireEvent.click(screen.getByText("Offer it as a step in the flow editor"));
  fireEvent.change(screen.getByLabelText("Step name"), { target: { value: "Greet them" } });
  fireEvent.keyDown(code, { key: "s", metaKey: true });
  await waitFor(() =>
    expect(puts.at(-1)?.body.node).toEqual({
      label: "Greet them",
      category: "Greetings",
      icon: "mail",
    }),
  );
});

test("only a first save keeps the editor: any other address opens a new one", () => {
  const at = (from: string, to: string) => nextEditorKey({ at: from, key: from }, to);
  expect(at("scripts/new", "scripts/edit/hello/greet")).toBe("scripts/new");
  expect(at("extensions/connector/new", "extensions/connector/edit/billing/stripe")).toBe(
    "extensions/connector/new",
  );
  expect(at("scripts/edit/a", "scripts/edit/b")).toBe("scripts/edit/b");
  expect(at("scripts/new", "extensions/connector/edit/a")).toBe("extensions/connector/edit/a");
  expect(at("extensions/connector/new", "extensions/trigger_source/edit/a")).toBe(
    "extensions/trigger_source/edit/a",
  );
});

/** A finished test run as the API gives it. */
const finishedRun = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  script: "hello/greet",
  status: "succeeded",
  state: "succeeded",
  attempt: 1,
  maxAttempts: 1,
  trigger: { type: "manual", draft: true },
  startedBy: { type: "member", id: "m1" },
  bundleId: null,
  bundleVersion: null,
  error: null,
  errorSummary: null,
  tags: [],
  rerunOf: null,
  reruns: [],
  createdAt: "2026-11-16T10:00:00.000Z",
  startedAt: "2026-11-16T10:00:01.000Z",
  finishedAt: "2026-11-16T10:00:02.000Z",
  input: {},
  output: { hello: "Ada" },
  alert: null,
  pool: null,
  ...extra,
});
const draftOf = (code: string) => ({
  path: "hello/greet",
  revision: 1,
  body: {
    description: "",
    input: { type: "object" },
    output: { type: "object" },
    timeoutSeconds: 60,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
    source: { language: "typescript", code },
  },
});

function openSaved(more: Record<string, unknown> = {}) {
  routes[`GET ${base}/drafts/hello/greet`] = () => {
    const draft = draftOf("export default async () => ({});\n");
    return { ...draft, body: { ...draft.body, ...more } };
  };
  routes[`GET ${base}/runs/r1`] = () => finishedRun("r1");
  routes[`GET ${base}/runs/r2`] = () => finishedRun("r2");
  for (const id of ["r1", "r2"]) {
    routes[`GET ${base}/runs/${id}/logs`] = () => ({ items: [], done: true });
    routes[`GET ${base}/runs/${id}/insight`] = () => ({
      attempts: [],
      worker: null,
      timeoutSeconds: 60,
      uses: [],
      diagnosis: null,
    });
  }
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet");
  show(<AtAddress />);
}

test("what the result shows, returned or log, stays as chosen from one run to the next", async () => {
  localStorage.clear();
  let next = 0;
  routes[`POST ${base}/test-runs`] = () => ({ runId: ["r1", "r2"][next++] });
  openSaved();
  const pane = await screen.findByRole("region", { name: "Test pane" });
  fireEvent.click(await within(pane).findByRole("button", { name: /^Run draft/ }));
  fireEvent.click(await within(pane).findByRole("radio", { name: "Log" }));
  fireEvent.click(within(pane).getByRole("button", { name: /^Run draft/ }));
  await waitFor(() => expect(next).toBe(2));
  await waitFor(() =>
    expect((within(pane).getByRole("radio", { name: "Log" }) as HTMLInputElement).checked).toBe(
      true,
    ),
  );
});

test("a trigger source has its own section for what it is handed, and the others that apply", async () => {
  history.replaceState(null, "", "/t/t1/workspaces/w1/extensions/trigger_source/new");
  show(<AtAddress />);
  fireEvent.click(await screen.findByRole("tab", { name: /^Settings/ }));
  const titles = () =>
    screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
  await waitFor(() =>
    expect(titles()).toEqual([
      "What it does",
      "What it is handed",
      "What it can reach",
      "How it runs",
    ]),
  );
  const handed = screen.getByRole("region", { name: "What it is handed" });
  expect(handed.textContent).toContain("Handed each request to a webhook");
  fireEvent.click(within(handed).getByRole("button", { name: "Change what it is handed" }));
  expect(await screen.findByLabelText("It is handed")).toBeTruthy();
  // How it runs no longer holds it.
  expect(screen.getByRole("region", { name: "How it runs" }).textContent).not.toContain("Handed");
});

test("#774: the Runs tab filters, counts and shows who started each run, and runs one again with its input", async () => {
  const failed = finishedRun("r2", {
    state: "failed",
    status: "failed",
    trigger: { type: "flow", flow: "intake/new" },
    startedBy: { type: "flow", id: null },
    scriptVersion: 4,
    input: { name: "Grace" },
  });
  routes[`GET ${base}/runs`] = () => ({
    items: [
      { ...finishedRun("r1"), startedBy: { type: "member", id: "m1", name: "Ada" } },
      failed,
      finishedRun("r3", {
        trigger: { type: "manual" },
        startedBy: { type: "api_key", id: "k1" },
        scriptVersion: 3,
      }),
    ],
    nextCursor: null,
  });
  routes[`GET ${base}/runs/count`] = () => ({ runs: 3, failed: 1 });
  routes["GET /me"] = () => me;
  openSaved();
  routes[`GET ${base}/runs/r2`] = () => failed;
  fireEvent.click(await screen.findByRole("tab", { name: /^Runs/ }));
  const table = await screen.findByRole("table", { name: "Runs of hello/greet" });
  expect(await screen.findByText("3 runs · 1 failed")).toBeTruthy();
  const rows = within(table).getAllByRole("row").slice(1);
  expect(
    rows.map((row) =>
      within(row)
        .getAllByRole("cell")
        .slice(1, 3)
        .map((c) => c.textContent),
    ),
  ).toEqual([
    ["Draft", "You"],
    ["v4", "Flow intake/new"],
    ["v3", "The API"],
  ]);
  // The filter asks the server for a draft's test runs only.
  fireEvent.click(screen.getByText("Drafts"));
  await waitFor(() =>
    expect(
      calls.some((call) => call.address?.includes("/runs?") && call.address.includes("of=drafts")),
    ).toBe(true),
  );
  fireEvent.click(screen.getByText("All"));
  // A run selected shows its input; Run again with this input takes it to the Test tab.
  const again = within(
    await screen.findByRole("table", { name: "Runs of hello/greet" }),
  ).getAllByRole("button")[1] as HTMLElement;
  fireEvent.click(again);
  const run = await screen.findByRole("region", { name: "The selected run" });
  fireEvent.click(await within(run).findByRole("button", { name: "Run again with this input" }));
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: /^Test/ }).getAttribute("aria-selected")).toBe("true"),
  );
  const input = screen.getByRole("region", { name: "Input" });
  await waitFor(() => expect(input.innerHTML).toContain("Grace"));
});

test("Deploy is there before a script has a draft, and is off, so Run draft stays where it is", async () => {
  routes[`GET ${base}/resources/hello/greet`] = () => ({
    ownership: "ui",
    version: 4,
    body: draftOf("export default async () => ({});\n").body,
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet");
  show(<AtAddress />);
  const deploy = await screen.findByRole("button", { name: "Deploy" });
  expect(deploy.hasAttribute("disabled")).toBe(true);
});

test("the header says where the draft stands, and the ⋯ menu holds rename, offer, and both deletions", async () => {
  routes[`GET ${base}/resources/hello/greet`] = () => ({
    ownership: "ui",
    version: 4,
    body: draftOf("export default async () => ({});\n").body,
  });
  routes[`GET ${base}/references`] = () => ({
    items: [
      { target: { kind: "script", name: "hello/greet" }, by: { kind: "flow", path: "a" }, how: "" },
      { target: { kind: "script", name: "hello/greet" }, by: { kind: "flow", path: "b" }, how: "" },
    ],
  });
  routes[`GET ${base}/drafts/hello/greet`] = () => ({
    ...draftOf("export default async () => ({ changed: true });\n"),
    updatedAt: new Date().toISOString(),
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet");
  show(<AtAddress />);
  expect(await screen.findByText("Draft · 1 change")).toBeTruthy();
  expect(screen.getByText("Deployed")).toBeTruthy();
  expect(screen.getByText(/^Saved /)).toBeTruthy();
  // The draft saves itself: there is no Save draft button on one that is saved.
  expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "More for hello/greet" }));
  const items = await screen.findAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Rename or move…hello/greet",
    expect.stringMatching(/^Offer to an agent…/),
    "Delete draftBack to what is deployed, v4",
    "Delete…Asks first. 2 flows use it.",
  ]);
});

test("Ctrl+Enter runs with what the test pane holds now, as its Run button does (P31)", async () => {
  const sent: unknown[] = [];
  routes[`POST ${base}/test-runs`] = (body) => {
    sent.push(body);
    return { runId: "r1" };
  };
  openSaved();
  routes[`GET ${base}/drafts/hello/greet`] = () => {
    const draft = draftOf("export default async () => ({});\n");
    return {
      ...draft,
      body: {
        ...draft.body,
        input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    };
  };
  const pane = await screen.findByRole("region", { name: "Test pane" });
  fireEvent.change(await within(pane).findByLabelText(/^name/i), { target: { value: "Ada" } });
  fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ script: "hello/greet", input: { name: "Ada" } });
});

test("⌘S saves the draft, and code that does not build lists where, each line a way to it", async () => {
  routes[`PUT ${base}/drafts/hello/greet`] = () => {
    throw new Error("unused");
  };
  openSaved();
  const code = await screen.findByLabelText("Source of hello/greet");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = address.replace("/api/v1", "").split("?")[0] as string;
    calls.push({ method, url: path });
    if (method === "PUT") {
      return new Response(
        JSON.stringify({
          title: "Bad request",
          status: 400,
          detail: "The code written in the console does not build.",
          errors: [{ path: "hello/greet.script.ts:2", message: 'Unexpected ";"' }],
        }),
        { status: 400, headers: { "content-type": "application/problem+json" } },
      );
    }
    return new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  fireEvent.change(code, { target: { value: "export default async () => {\n  return (;\n};\n" } });
  fireEvent.keyDown(code, { key: "s", metaKey: true });
  await waitFor(() => expect(calls.some((one) => one.method === "PUT")).toBe(true));
  const pane = screen.getByRole("region", { name: "Test pane" });
  fireEvent.click(await within(pane).findByRole("tab", { name: /^Problems.*1/ }));
  const problem = within(pane).getByRole("button", { name: /2:1\s*Unexpected ";"/ });
  fireEvent.click(problem);
  // The text box, standing in for the editor, selects line 2.
  const box = code as HTMLTextAreaElement;
  expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe("  return (;");
});

test("the divider between code and tests moves by keyboard, and stays where it was left", async () => {
  localStorage.clear();
  openSaved();
  const divider = await screen.findByRole("separator", {
    name: "Resize the code and the right panel",
  });
  expect(divider.getAttribute("aria-valuenow")).toBe("62");
  fireEvent.keyDown(divider, { key: "ArrowLeft", shiftKey: true });
  expect(divider.getAttribute("aria-valuenow")).toBe("52");
  cleanup();
  openSaved();
  expect(
    (
      await screen.findByRole("separator", { name: "Resize the code and the right panel" })
    ).getAttribute("aria-valuenow"),
  ).toBe("52");
});

test("opened from a failed run elsewhere, the editor carries its input and says what is edited", async () => {
  routes["GET /tenants/t1/workspaces/w9/runs/r7"] = () =>
    finishedRun("r7", { bundleVersion: 7, input: { sku: "A-1", apiKey: "[redacted]" } });
  routes["GET /tenants/t1/workspaces/w9"] = () => ({
    id: "w9",
    name: "Production",
    type: "production",
  });
  routes[`GET ${base}/drafts/hello/greet`] = () => draftOf("export default async () => ({});\n");
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet?fromRun=w9%3Ar7");
  show(<AtAddress />);
  const said = await screen.findByText(/is in the test pane/);
  expect(said.textContent).toContain("enter again: apiKey");
  expect(said.textContent).toContain("Production runs version 7");
  expect(
    within(said).getByRole("link", { name: "the run in Production" }).getAttribute("href"),
  ).toBe("/t/t1/workspaces/w9/runs/r7");
});

test("opened from a run whose input is gone, the editor says so and tests with a new input (#1308)", async () => {
  routes["GET /tenants/t1/workspaces/w9/runs/r7"] = () =>
    finishedRun("r7", {
      bundleVersion: 7,
      input: { stored: "runs/r7/input.json", missing: true },
    });
  routes["GET /tenants/t1/workspaces/w9"] = () => ({
    id: "w9",
    name: "Production",
    type: "production",
  });
  routes[`GET ${base}/drafts/hello/greet`] = () => draftOf("export default async () => ({});\n");
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet?fromRun=w9%3Ar7");
  show(<AtAddress />);
  const said = await screen.findByText(/is not in the file storage any more/);
  expect(said.textContent).toContain("Give a new input in the test pane");
  expect(said.textContent).not.toContain("is in the test pane");
  const pane = screen.getByRole("region", { name: "Test pane" });
  expect(pane.innerHTML).not.toContain("runs/r7/input.json");
});

test("a draft of a script is discarded, after saying what that does", async () => {
  routes[`DELETE ${base}/drafts/hello/greet`] = () => ({});
  openSaved();
  fireEvent.click(await screen.findByRole("button", { name: "More for hello/greet" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Delete draft/ }));
  expect(await answer("Delete draft")).toContain("goes back to its deployed version");
  await waitFor(() =>
    expect(
      calls.some((one) => one.method === "DELETE" && one.url === `${base}/drafts/hello/greet`),
    ).toBe(true),
  );
});

test("a deployed script is removed as a draft that removes it, and the Changes screen shows it", async () => {
  const saved: unknown[] = [];
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => {
    saved.push(body);
    return {};
  };
  routes[`GET ${base}/resources/hello/greet`] = () => ({
    ownership: "ui",
    version: 2,
    body: draftOf("export default async () => ({});\n").body,
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet");
  show(<AtAddress />);
  fireEvent.click(await screen.findByRole("button", { name: "More for hello/greet" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Delete…/ }));
  expect(await answer("Delete")).toContain("Nothing changes until that draft is deployed");
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({ kind: "script", schemaVersion: 1, body: {}, deleted: true });
  await waitFor(() => expect(location.pathname).toBe("/t/t1/workspaces/w1/changes"));
});

test("a script drafted for removal opens as a removal: its deployed code, read only, and nothing is saved (SCR-11)", async () => {
  const saved: unknown[] = [];
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => {
    saved.push(body);
    return {};
  };
  routes[`GET ${base}/drafts/hello/greet`] = () => ({
    path: "hello/greet",
    kind: "script",
    revision: 2,
    deleted: true,
    body: {},
  });
  routes[`GET ${base}/resources/hello/greet`] = () => ({
    ownership: "ui",
    body: draftOf("export default async () => ({});\n").body,
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet");
  show(<AtAddress />);
  expect(await screen.findByText(/This script is removed in your drafts/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Keep this script" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  // An autosave would have run by now.
  await new Promise((done) => setTimeout(done, 3400));
  expect(saved).toEqual([]);
}, 15_000);

test("a new script gets the SDK's wait between tries and backoff, and both can be changed (SCR-15)", async () => {
  const saved: { body: { retries?: unknown } }[] = [];
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => {
    saved.push(body as { body: { retries?: unknown } });
    return { ...(body as object), path: "hello/greet", revision: 1 };
  };
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/new");
  show(<AtAddress />);
  await screen.findByLabelText("Source of the new script");
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
  expect(screen.getByText("Gives up after 60 s, and is not tried again")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change how it runs" }));
  expect((screen.getByLabelText("Give up after (seconds)") as HTMLInputElement).value).toBe("60");
  // The wait and how it grows show only once it tries again.
  expect(screen.queryByLabelText("Wait between tries (seconds)")).toBeNull();
  fireEvent.input(screen.getByLabelText("Try again (times)"), { target: { value: "3" } });
  expect((screen.getByLabelText("Wait between tries (seconds)") as HTMLInputElement).value).toBe(
    "30",
  );
  expect(
    screen.getByText("It tries again about 0:30, 1:30 and 3:30 after the first try fails."),
  ).toBeTruthy();
  const backoff = screen.getByRole("radio", { name: "longer each time" }) as HTMLInputElement;
  expect(backoff.checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "the same" }));
  expect(
    screen.getByText("It tries again about 0:30, 1:00 and 1:30 after the first try fails."),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Path"), { target: { value: "hello/greet" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saved.length).toBeGreaterThan(0));
  expect(saved[0]?.body.retries).toEqual({ limit: 3, delaySeconds: 30, backoff: false });
});

test("the list's inspector offers a script to an agent only when it is deployed (SCR-12)", async () => {
  const row = (path: string, deployed: boolean) => ({
    path,
    ownership: "ui",
    draft: !deployed,
    deployed,
    lastRun: null,
    failedInARow: 0,
    retries: 0,
    inputSchema: { type: "object" },
    uses: { connections: [], secrets: [], variables: [], tables: [] },
  });
  routes[`GET ${base}/scripts`] = () => ({
    items: [row("hello/live", true), row("hello/new", false)],
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts?item=hello%2Fnew");
  show(<AtAddress />);
  await screen.findByRole("button", { name: "Open editor" });
  expect(screen.queryByRole("button", { name: /Offer to an agent/ })).toBeNull();
  cleanup();
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts?item=hello%2Flive");
  show(<AtAddress />);
  await screen.findByRole("button", { name: "Open editor" });
  expect(screen.getByRole("button", { name: /Offer to an agent/ })).toBeTruthy();
});

test("SCR-08, EXT-MP3: a script's memory, concurrency, worker pool, the rest of what it uses, and what happens when it fails are set in Settings", async () => {
  routes[`GET /tenants/t1/worker-pools`] = () => ({
    items: [
      { id: null, name: null, description: "" },
      { id: "p1", name: "eu-office", description: "" },
    ],
  });
  routes[`GET ${base}/tables`] = () => ({ items: [{ name: "orders", rowCount: 1204 }] });
  routes[`GET ${base}/data-source-bindings`] = () => ({ items: [{ path: "warehouse" }] });
  routes[`GET ${base}/connection-groups`] = () => ({ items: [{ path: "stores" }] });
  routes[`GET ${base}/resources`] = () => ({ items: [{ path: "order/placed", kind: "event" }] });
  routes[`GET ${base}/scripts`] = () => ({ items: [{ path: "ops/alert" }] });
  routes[`GET ${base}/connection-bindings`] = () => ({ items: [{ path: "chat" }] });
  let saved: { body: Record<string, unknown> } | undefined;
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => {
    saved = body as { body: Record<string, unknown> };
    return { path: "hello/greet", revision: 2, body: (body as { body: object }).body };
  };
  openSaved({ input: { type: "object", properties: { customer: { type: "string" } } } });
  const code = await screen.findByLabelText("Source of hello/greet");
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "Change how it runs" }));
  fireEvent.input(await screen.findByLabelText("Memory (MB)"), { target: { value: "1024" } });
  // The lane is picked from the input's fields, and shows only with a number at a time.
  expect(screen.queryByLabelText("One lane for each value of")).toBeNull();
  fireEvent.input(screen.getByLabelText("Runs at once"), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText("One lane for each value of"), {
    target: { value: "input.customer" },
  });
  fireEvent.change(screen.getByLabelText("Runs on"), { target: { value: "eu-office" } });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  fireEvent.click(screen.getByRole("button", { name: "Change if it fails" }));
  fireEvent.change(screen.getByLabelText("Start"), { target: { value: "ops/alert" } });
  fireEvent.change(screen.getByLabelText("and post a summary to"), { target: { value: "chat" } });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  // What it can reach is one picker, with a search and the kinds.
  fireEvent.click(screen.getByRole("button", { name: "Change what it can reach" }));
  expect(screen.getByText("1,204 rows")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /^orders/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /^warehouse/ }));
  fireEvent.click(screen.getByRole("radio", { name: "Events" }));
  expect(screen.queryByRole("checkbox", { name: /^orders/ })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /^order\/placed/ }));
  fireEvent.keyDown(code, { key: "s", metaKey: true });
  await waitFor(() => expect(saved).toBeTruthy());
  expect(saved?.body).toMatchObject({
    memoryMb: 1024,
    concurrency: { key: "input.customer", limit: 4 },
    worker: "eu-office",
    onFailure: { script: "ops/alert", notify: "chat" },
    uses: { tables: ["orders"], sources: ["warehouse"], events: ["order/placed"] },
  });
});

test("a new script opens on its Test tab, with the code at full height beside it", async () => {
  localStorage.clear();
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/new");
  show(<AtAddress />);
  await screen.findByLabelText("Source of the new script");
  expect(screen.getByRole("tab", { name: "Test" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByLabelText("What it does")).toBeNull();
  expect(screen.getByText("TypeScript · Node 26")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Wrap long lines" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
});

test("#269: a proposal for an open script is applied in its editor and saved by autosave, refused when the part changed", async () => {
  const saves: { body: { source: { code: string }; description: string } }[] = [];
  routes[`PUT ${base}/drafts/hello/greet`] = (body) => {
    saves.push(body as never);
    return { ...draftOf(""), revision: 2 };
  };
  openSaved();
  await screen.findByRole("region", { name: "Test pane" });
  await waitFor(() => expect(openEditorFor("script", "hello/greet")).toBe(true));
  const was = draftOf("export default async () => ({});\n").body;
  const proposal = (code: string): DraftProposal => ({
    kind: "script",
    path: "hello/greet",
    file: "hello/greet.script.ts",
    before: "",
    after: "",
    beforeLabel: "Deployed",
    afterLabel: "The assistant's draft",
    base: { revision: null, create: false },
    parts: ["source", "description"],
    body: {
      before: { ...was, source: { language: "typescript", code } },
      after: {
        ...was,
        description: "Greets",
        source: { language: "typescript", code: "// new\n" },
      },
    },
    link: "",
  });
  let result: unknown;
  await act(async () => {
    result = await applyInEditor(proposal("// not what the person has\n"));
  });
  expect(result).toMatchObject({ applied: false, reason: "changed" });
  await act(async () => {
    result = await applyInEditor(proposal("export default async () => ({});\n"));
  });
  expect(result).toEqual({ applied: true });
  // Its own autosave saves it, as it saves the person's typing.
  await waitFor(() => expect(saves.length).toBeGreaterThan(0), { timeout: 8000 });
  expect(saves.at(-1)?.body.source.code).toBe("// new\n");
  expect(saves.at(-1)?.body.description).toBe("Greets");
}, 15_000);

test("#936: a deployed script opens in the editor without asking for a draft that is not there", async () => {
  routes[`GET ${base}/resources/hello/greet`] = () => ({
    path: "hello/greet",
    kind: "script",
    ownership: "ui",
    version: 1,
    body: { source: { language: "typescript", code: "export default async () => ({});\n" } },
  });
  history.replaceState(null, "", "/t/t1/workspaces/w1/scripts/edit/hello/greet");
  show(<AtAddress />);
  await waitFor(() =>
    expect(calls.some((one) => one.url === `${base}/resources/hello/greet`)).toBe(true),
  );
  await screen.findAllByText(/greet/);
  expect(calls.filter((one) => one.url.startsWith(`${base}/drafts/`))).toEqual([]);
});
