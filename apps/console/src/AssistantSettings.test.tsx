// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AssistantSettings } from "./screens/AssistantSettings.tsx";
import { answer, show } from "./testing.tsx";

const base = "/tenants/t1";
const settingsPath = `${base}/assistant/settings`;
let routes: Record<string, (body: unknown) => unknown>;
let calls: { method: string; url: string; body: unknown }[];

const MODELS = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", suggested: true },
  { id: "claude-haiku-5", name: "Claude Haiku 5", suggested: false },
];

type Settings = Record<string, unknown>;
const notSetUp = (): Settings => ({
  provider: null,
  model: null,
  enabled: false,
  monthlyCapTokens: null,
  keySet: false,
  keySetAt: null,
  keySetBy: null,
  lastCheck: null,
  blockedByOperator: false,
  offByInstance: false,
  providers: ["anthropic", "openai", "gemini"],
  members: 0,
  autoAllowed: true,
  thinking: "standard",
  runWithoutAsking: [],
});
const setUp = (more: Settings = {}): Settings => ({
  ...notSetUp(),
  provider: "anthropic",
  model: "claude-opus-5-5",
  enabled: true,
  keySet: true,
  keySetAt: new Date().toISOString(),
  keySetBy: "Ada",
  lastCheck: { result: "ok", at: new Date().toISOString(), words: "The key works." },
  members: 3,
  ...more,
});
const usage = (input = 0, output = 0, people: unknown[] = [], cached: number | null = null) => ({
  month: "2026-12",
  total: { input, output, cached },
  conversations: people.length,
  people,
});

/** What the person holds at the tenant, as the access route answers it. */
const holds = (...permissions: string[]) => ({
  sources: [{ id: "s1", scope: { type: "tenant" } }],
  permissions: permissions.map((permission) => ({ permission, sources: ["s1"] })),
});

let settings: Settings;

beforeEach(() => {
  calls = [];
  settings = notSetUp();
  routes = {
    "GET /me": () => ({
      principal: { type: "member", id: "m1", name: "Ada", email: "ada@acme.test" },
      instancePermissions: [],
      tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
    }),
    [`GET ${base}/access/member/m1`]: () =>
      holds("assistant_settings:read", "assistant_settings:write", "binding:write"),
    [`GET ${settingsPath}`]: () => settings,
    [`GET ${base}/assistant/usage`]: () => usage(),
    [`POST ${settingsPath}/check`]: (body) =>
      (body as { key?: string }).key === "bad"
        ? { result: "refused", words: "invalid x-api-key", models: [] }
        : { result: "ok", words: "The key works. It can use 2 models.", models: MODELS },
    [`PUT ${settingsPath}`]: (body) => {
      const sent = body as Settings & { key?: string | null };
      const { key, ...rest } = sent;
      settings = {
        ...settings,
        ...rest,
        ...(typeof key === "string"
          ? { keySet: true, keySetAt: new Date().toISOString(), keySetBy: "Ada" }
          : key === null
            ? { keySet: false, keySetAt: null, keySetBy: null, enabled: false }
            : {}),
      };
      return settings;
    },
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const path = address.replace("/api/v1", "").split("?")[0] as string;
    const route = routes[`${method} ${path}`];
    const value = route ? route(body) : { title: "Not found", status: 404 };
    if (value instanceof Response) return value;
    return new Response(JSON.stringify(value), {
      status: route ? 200 : 404,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const checks = () => calls.filter((call) => call.url.endsWith("/settings/check"));
const puts = () => calls.filter((call) => call.method === "PUT");
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

test("not set up: a tenant admin chooses Anthropic, tests a key, takes the suggested model, turns it on and saves", async () => {
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText(/The assistant isn't set up yet/)).toBeTruthy();
  // Nothing to test or choose before a provider.
  expect(screen.queryByRole("button", { name: "Test key" })).toBeNull();
  expect((screen.getByLabelText("Model") as HTMLSelectElement).disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "anthropic" } });
  fireEvent.change(screen.getByLabelText("Key"), { target: { value: "sk-ant-good" } });
  fireEvent.click(screen.getByRole("button", { name: "Test key" }));
  expect(await screen.findByText("The key works. It can use 2 models.")).toBeTruthy();
  expect(checks()[0]?.body).toEqual({ provider: "anthropic", key: "sk-ant-good" });
  // The suggested model is marked, and chosen when none was.
  const model = screen.getByLabelText("Model") as HTMLSelectElement;
  expect(model.value).toBe("claude-opus-5-5");
  expect(within(model).getByRole("option", { name: "Claude Opus 5.5 (Suggested)" })).toBeTruthy();

  fireEvent.click(screen.getByLabelText("Turned on"));
  save();
  await waitFor(() =>
    expect(puts()[0]?.body).toEqual({
      provider: "anthropic",
      key: "sk-ant-good",
      model: "claude-opus-5-5",
      enabled: true,
    }),
  );
  // Nothing anyone used is taken away, so nothing is asked first.
  expect(screen.queryByRole("dialog")).toBeNull();
  // Read again: on, with the key stored by the one who saved it, never shown.
  expect(await screen.findByText(/On, with Anthropic and claude-opus-5-5/)).toBeTruthy();
  expect(document.body.textContent).toMatch(/set .* by Ada/);
  expect(document.body.innerHTML).not.toContain("sk-ant-good");
  expect(screen.getByRole("button", { name: "Replace the key" })).toBeTruthy();
});

test("a refused key: Test says the provider's words under the key, and Save says them in its bar", async () => {
  show(<AssistantSettings base={base} tenantId="t1" />);
  fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "anthropic" } });
  fireEvent.change(screen.getByLabelText("Key"), { target: { value: "bad" } });
  fireEvent.click(screen.getByRole("button", { name: "Test key" }));
  expect(await screen.findByText(/Anthropic refused the key\. invalid x-api-key/)).toBeTruthy();
  save();
  expect(
    await screen.findByText("Anthropic refused the key, so nothing was saved. invalid x-api-key"),
  ).toBeTruthy();
  expect(puts()).toEqual([]);
});

test("a key the server refuses on save is said in the bar with Save, and nothing is saved", async () => {
  routes[`PUT ${settingsPath}`] = () =>
    new Response(
      JSON.stringify({ status: 400, code: "assistant_key_refused", detail: "invalid x-api-key" }),
      { status: 400, headers: { "content-type": "application/problem+json" } },
    );
  show(<AssistantSettings base={base} tenantId="t1" />);
  fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "anthropic" } });
  fireEvent.change(screen.getByLabelText("Key"), { target: { value: "untested" } });
  save();
  const said = await screen.findByText(
    "Anthropic refused the key, so nothing was saved. invalid x-api-key",
  );
  expect(said.closest('[aria-label="Unsaved changes"]')).toBeTruthy();
});

test("the provider not answering is the provider down, not a bad key, and the saved model is kept", async () => {
  settings = setUp();
  routes[`POST ${settingsPath}/check`] = () => ({
    result: "unreachable",
    words: "The instance could not reach the provider.",
    models: [],
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  // The saved key's models are read when the screen opens.
  expect(
    await screen.findByText(
      /Anthropic didn't answer\. The settings are saved; try Test key again\./,
    ),
  ).toBeTruthy();
  expect(checks()[0]?.body).toEqual({ provider: "anthropic" });
  expect(screen.queryByText(/refused the key/)).toBeNull();
  const model = screen.getByLabelText("Model") as HTMLSelectElement;
  expect(model.value).toBe("claude-opus-5-5");
  expect(
    screen.getByText(/The list of models could not be read, so the saved model is kept/),
  ).toBeTruthy();
});

test("a saved key the provider now refuses shows on the key row, with Replace", async () => {
  settings = setUp();
  routes[`POST ${settingsPath}/check`] = () => ({
    result: "refused",
    words:
      "The provider refused the key. A tenant admin can change it in Governance › AI assistant.",
    models: [],
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  const line = await screen.findByText(/Anthropic refused the key/);
  expect(line.closest("[role=alert]")).toBeTruthy();
  // Not said twice, and not sent to the screen it is said on.
  expect(line.textContent?.replace(/\s+/g, " ")).toBe(
    "Anthropic refused the key. Replace it with one that works.",
  );
  expect(screen.getByRole("button", { name: "Replace the key" })).toBeTruthy();
});

test("a model the key no longer offers is said, with a prompt to choose another", async () => {
  settings = setUp({ model: "claude-opus-4" });
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(
    await screen.findByText("This key can no longer use claude-opus-4. Choose another."),
  ).toBeTruthy();
  expect(screen.getByRole("option", { name: "claude-opus-4 (not offered)" })).toBeTruthy();
});

test("turning it off says who loses it first; canceling saves nothing", async () => {
  settings = setUp();
  show(<AssistantSettings base={base} tenantId="t1" />);
  await screen.findByText(/On, with Anthropic/);
  fireEvent.click(screen.getByLabelText("Turned on"));
  save();
  const said = await answer("Cancel");
  expect(said).toContain("Turn the assistant off?");
  expect(said).toContain(
    "3 members lose the assistant until it is turned on again. Their conversations are kept.",
  );
  expect(puts()).toEqual([]);
  save();
  await answer("Save");
  await waitFor(() => expect(puts()[0]?.body).toEqual({ enabled: false }));
});

test("removing the key says so first, and turns it off", async () => {
  settings = setUp();
  show(<AssistantSettings base={base} tenantId="t1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove the key" }));
  expect((screen.getByLabelText("Turned on") as HTMLInputElement).checked).toBe(false);
  save();
  const said = await answer("Save");
  expect(said).toContain(
    "The stored key for Anthropic is removed, and the assistant is turned off.",
  );
  expect(said).toContain("3 members lose the assistant");
  await waitFor(() => expect(puts()[0]?.body).toEqual({ key: null }));
});

test("changing the provider asks for its key, clears the model, and says the old key goes", async () => {
  settings = setUp({ enabled: false });
  show(<AssistantSettings base={base} tenantId="t1" />);
  await screen.findByText(/Set up, and turned off/);
  fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } });
  expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("");
  // The new provider's key is asked for at once: the stored one is never sent to it.
  expect(screen.queryByRole("button", { name: "Replace the key" })).toBeNull();
  save();
  expect(
    await screen.findByText("A key for OpenAI is needed: a key is never sent to another provider."),
  ).toBeTruthy();
  expect(puts()).toEqual([]);

  fireEvent.change(screen.getByLabelText("Key"), { target: { value: "sk-openai" } });
  save();
  const said = await answer("Save");
  expect(said).toContain("The stored key for Anthropic is removed");
  await waitFor(() =>
    expect(puts()[0]?.body).toEqual({ provider: "openai", key: "sk-openai", model: null }),
  );
});

test("turning it on without a key and a model is refused on the row, and nothing is sent", async () => {
  show(<AssistantSettings base={base} tenantId="t1" />);
  fireEvent.change(await screen.findByLabelText("Provider"), { target: { value: "gemini" } });
  fireEvent.click(screen.getByLabelText("Turned on"));
  expect(screen.getByText("Turning it on needs a working key and a model.")).toBeTruthy();
  save();
  await new Promise((done) => setTimeout(done, 20));
  expect(puts()).toEqual([]);
});

test("the cap: empty is no cap, and a cap below this month's use stops it at once", async () => {
  settings = setUp({ monthlyCapTokens: 5_000_000 });
  routes[`GET ${base}/assistant/usage`] = () =>
    usage(1200, 300, [
      { memberId: "m2", name: "Bo", email: "bo@acme.test", input: 1200, output: 300, cached: null },
    ]);
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText(/1,500 tokens of a cap of 5,000,000/)).toBeTruthy();
  expect(screen.queryByText(/Stopped for this month/)).toBeNull();
  // Each person leads to their page.
  expect(screen.getByRole("link", { name: "Bo" }).getAttribute("href")).toBe("/t/t1/members/m2");

  const cap = screen.getByLabelText("Monthly cap (tokens)");
  fireEvent.change(cap, { target: { value: "abc" } });
  expect(screen.getByText(/A whole number of tokens from 1/)).toBeTruthy();
  fireEvent.change(cap, { target: { value: "" } });
  save();
  await waitFor(() => expect(puts()[0]?.body).toEqual({ monthlyCapTokens: null }));
  expect(await screen.findByText(/with no cap/)).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Monthly cap (tokens)"), { target: { value: "1,000" } });
  save();
  await waitFor(() => expect(puts()[1]?.body).toEqual({ monthlyCapTokens: 1000 }));
  expect(
    await screen.findByText(/Stopped for this month\. The assistant starts again on/),
  ).toBeTruthy();
});

test("Give it to someone opens Give access with assistant_user chosen, and the count goes up without a reload", async () => {
  settings = setUp();
  routes[`GET ${base}/roles`] = () => ({
    items: [
      { id: "r1", name: "viewer", workspaceId: null },
      { id: "r9", name: "assistant_user", workspaceId: null },
    ],
  });
  routes[`GET ${base}/principals`] = () => ({
    items: [{ type: "member", id: "m7", label: "bob@acme.test", detail: "Bob" }],
  });
  routes[`POST ${base}/bindings`] = () => {
    settings = { ...settings, members: 4 };
    return {};
  };
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText(/3 members can use the assistant\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Give it to someone" }));
  const role = (await screen.findByLabelText("Role")) as HTMLSelectElement;
  await waitFor(() => expect(role.value).toBe("r9"));
  const who = screen.getByLabelText("Who");
  fireEvent.click(who);
  fireEvent.keyDown(who, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /bob@acme\.test/ }));
  fireEvent.click(screen.getByRole("button", { name: "Give access" }));
  await waitFor(() =>
    expect(calls.find((call) => call.url.endsWith("/bindings"))?.body).toEqual({
      principalType: "member",
      principalId: "m7",
      roleId: "r9",
    }),
  );
  expect(await screen.findByText(/4 members can use the assistant\./)).toBeTruthy();
});

test("read only: a viewer sees the settings, told once, with no Save, Test key or Replace, and nothing is tested", async () => {
  settings = setUp();
  routes[`GET ${base}/access/member/m1`] = () => holds("assistant_settings:read");
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(
    await screen.findByText(/You can see the assistant's settings, not change it/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Test key" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Replace the key" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Give it to someone" })).toBeNull();
  expect(
    (screen.getByLabelText("Provider").closest("fieldset") as HTMLFieldSetElement).disabled,
  ).toBe(true);
  await new Promise((done) => setTimeout(done, 20));
  expect(checks()).toEqual([]);
  expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
});

test("turned off by the instance: the notice, and the form read only", async () => {
  settings = setUp({ offByInstance: true });
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(
    await screen.findByText(
      /An operator turned the assistant off for this whole instance, with ASSISTANT_OFF\./,
    ),
  ).toBeTruthy();
  expect(
    (screen.getByLabelText("Provider").closest("fieldset") as HTMLFieldSetElement).disabled,
  ).toBe(true);
  expect(screen.queryByRole("button", { name: "Test key" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Replace the key" })).toBeNull();
  await new Promise((done) => setTimeout(done, 20));
  expect(checks()).toEqual([]);
});

test("turned off for this tenant by an operator says only an operator turns it on", async () => {
  settings = setUp({ blockedByOperator: true });
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(
    await screen.findByText(/for this tenant\. Only an operator can turn it on again\./),
  ).toBeTruthy();
});

test("without assistant_settings:read, the address answers with the refusal", async () => {
  routes[`GET ${settingsPath}`] = () =>
    new Response(
      JSON.stringify({
        status: 403,
        detail: "This needs the assistant_settings:read permission.",
      }),
      { status: 403, headers: { "content-type": "application/problem+json" } },
    );
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText(/This needs the assistant_settings:read permission/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

const unasked = (id: string, path: string, title: string | null = null) => ({
  resourceId: id,
  kind: "flow",
  path,
  title,
  workspace: { id: "w1", slug: "prod", name: "Production" },
});

test("Auto allowed is on by default; turning it off and saving sends only that", async () => {
  settings = setUp();
  show(<AssistantSettings base={base} tenantId="t1" />);
  const box = (await screen.findByLabelText("Auto allowed")) as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect(document.body.textContent).toMatch(/still asks before running anything else/);
  fireEvent.click(box);
  save();
  await waitFor(() => expect(puts()[0]?.body).toEqual({ autoAllowed: false }));
  await waitFor(() =>
    expect(document.body.textContent).toMatch(/applies only while Auto is allowed/),
  );
});

test("Thinking is Standard by default, says what each costs, and saves only the change (#375)", async () => {
  settings = setUp();
  show(<AssistantSettings base={base} tenantId="t1" />);
  const group = await screen.findByRole("group", { name: "Thinking" });
  const standard = within(group).getByRole("radio", { name: /Standard/ }) as HTMLInputElement;
  expect(standard.checked).toBe(true);
  expect(group.textContent).toMatch(/The fewest tokens and the quickest replies/);
  expect(group.textContent).toMatch(/each step can write several times the tokens/);
  expect(document.body.textContent).toMatch(/Providers bill thinking as tokens written/);
  fireEvent.click(within(group).getByRole("radio", { name: /Thorough/ }));
  save();
  await waitFor(() => expect(puts()[0]?.body).toEqual({ thinking: "thorough" }));
});

test("the usage says what was used at each thinking setting, only the ones used", async () => {
  settings = setUp();
  routes[`GET ${base}/assistant/usage`] = () => ({
    ...usage(1500, 500),
    thinking: { standard: { input: 1000, output: 200 }, thorough: { input: 500, output: 300 } },
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(
    await screen.findByText(
      "By thinking: Standard 1,200 tokens, 200 written; Thorough 800 tokens, 300 written.",
    ),
  ).toBeTruthy();
});

test("cached tokens are shown beside sent when a provider reported them, and not at all when none did", async () => {
  settings = setUp();
  routes[`GET ${base}/assistant/usage`] = () =>
    usage(
      62_000,
      4_000,
      [
        {
          memberId: "m2",
          name: "Bo",
          email: "bo@acme.test",
          input: 50_000,
          output: 3_000,
          cached: 46_000,
        },
        {
          memberId: "m3",
          name: "Cy",
          email: "cy@acme.test",
          input: 12_000,
          output: 1_000,
          cached: null,
        },
      ],
      46_000,
    );
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(
    await screen.findByText(
      /62,000 sent, 46,000 of them from the provider's cache, and 4,000 written\./,
    ),
  ).toBeTruthy();
  expect(screen.getByText(/bills them at a fraction of the price/)).toBeTruthy();
  const list = screen.getByRole("list", { name: "Who used the most" });
  expect(list.textContent).toContain("50,000 sent · 46,000 cached · 3,000 written");
  // Cy's provider reported no cached figure: none, not 0.
  expect(list.textContent).toContain("12,000 sent · 1,000 written");
});

test("a month whose provider never reported cached tokens says nothing of a cache", async () => {
  settings = setUp();
  routes[`GET ${base}/assistant/usage`] = () =>
    usage(1200, 300, [
      { memberId: "m2", name: "Bo", email: "bo@acme.test", input: 1200, output: 300, cached: null },
    ]);
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText(/1,200 sent and 300 written\./)).toBeTruthy();
  expect(screen.queryAllByText(/cache/)).toHaveLength(0);
});

test("the list of runs without asking says when it is empty", async () => {
  settings = setUp();
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText(/None are listed, so every run waits for a person/)).toBeTruthy();
  expect(puts()).toHaveLength(0);
});

test("a listed run shows its kind, path, title and workspace; removing one saves the rest", async () => {
  settings = setUp({
    runWithoutAsking: [unasked("f1", "flows/nightly", "Nightly sync"), unasked("f2", "flows/tidy")],
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText("flows/nightly")).toBeTruthy();
  expect(screen.getByText("Nightly sync")).toBeTruthy();
  expect(screen.getAllByText("in Production")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Remove flows/nightly" }));
  expect(screen.queryByText("flows/nightly")).toBeNull();
  save();
  await waitFor(() => expect(puts()[0]?.body).toEqual({ runWithoutAsking: ["f2"] }));
});

test("adding a flow or script chooses a workspace, then what is deployed and not listed yet", async () => {
  settings = setUp({ runWithoutAsking: [unasked("f1", "flows/nightly")] });
  routes[`GET ${base}/workspaces`] = () => ({
    items: [{ id: "w1", slug: "prod", name: "Production" }],
  });
  routes[`GET ${base}/workspaces/w1/resources`] = () => ({
    items: [
      { id: "f1", kind: "flow", path: "flows/nightly", title: null },
      { id: "s1", kind: "script", path: "scripts/report", title: "Report" },
    ],
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add a flow, script or model" }));
  const workspace = (await screen.findByLabelText("Workspace")) as HTMLSelectElement;
  await waitFor(() => expect(workspace.disabled).toBe(false));
  fireEvent.change(workspace, { target: { value: "w1" } });
  const pick = (await screen.findByLabelText("Flow, script or model")) as HTMLSelectElement;
  await waitFor(() => expect(pick.disabled).toBe(false));
  // The one already listed is not offered again.
  expect(within(pick).queryByText(/flows\/nightly/)).toBeNull();
  fireEvent.change(pick, { target: { value: "s1" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByRole("button", { name: "Remove scripts/report" })).toBeTruthy();
  save();
  await waitFor(() => expect(puts()[0]?.body).toEqual({ runWithoutAsking: ["f1", "s1"] }));
});

test("a model and a pipeline are offered from what is deployed, and saved by id and by folder (#497)", async () => {
  settings = setUp({ runWithoutAsking: [] });
  routes[`GET ${base}/workspaces`] = () => ({
    items: [{ id: "w1", slug: "prod", name: "Production" }],
  });
  routes[`GET ${base}/workspaces/w1/resources`] = () => ({
    items: [
      { id: "m1", kind: "model", path: "reports/by_clinic", title: null },
      { id: "m2", kind: "model", path: "reports/daily/top", title: null },
    ],
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  const addOne = async (value: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Add a flow, script or model" }));
    const workspace = (await screen.findByLabelText("Workspace")) as HTMLSelectElement;
    await waitFor(() => expect(workspace.disabled).toBe(false));
    fireEvent.change(workspace, { target: { value: "w1" } });
    const pick = (await screen.findByLabelText("Flow, script or model")) as HTMLSelectElement;
    await waitFor(() => expect(pick.disabled).toBe(false));
    fireEvent.change(pick, { target: { value } });
    return pick;
  };
  const pick = await addOne("folder:reports");
  // Each model once, and each folder a model is in, with how many models are under it.
  expect([...pick.options].map((one) => one.text)).toEqual([
    "Select a flow, script or model",
    "Model reports/by_clinic",
    "Model reports/daily/top",
    "Pipeline reports (2 models)",
    "Pipeline reports/daily (1 model)",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByRole("button", { name: "Remove reports" })).toBeTruthy();
  expect(screen.getByText("Pipeline")).toBeTruthy();
  expect(screen.getByText("2 models in it now")).toBeTruthy();

  const again = await addOne("m2");
  // The folder listed is not offered again.
  expect(within(again).queryByText("Pipeline reports (2 models)")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByRole("button", { name: "Remove reports/daily/top" })).toBeTruthy();
  save();
  await waitFor(() =>
    expect(puts()[0]?.body).toEqual({
      runWithoutAsking: [{ workspaceId: "w1", folder: "reports" }, "m2"],
    }),
  );
});

test("a listed pipeline with no model in it now says so", async () => {
  settings = setUp({
    runWithoutAsking: [
      {
        kind: "model_folder",
        path: "reports",
        models: 0,
        workspace: { id: "w1", slug: "prod", name: "Production" },
      },
    ],
  });
  show(<AssistantSettings base={base} tenantId="t1" />);
  expect(await screen.findByText("No model is deployed in it now")).toBeTruthy();
  expect(screen.getByText("reports")).toBeTruthy();
});
