// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AssistantSettings } from "./screens/AssistantSettings.tsx";
import { Branding } from "./screens/Branding.tsx";
import { WorkspaceSettings } from "./screens/Environments.tsx";
import { InstanceBranding } from "./screens/InstanceBranding.tsx";
import { pressWhenOn, show } from "./testing.tsx";

/**
 * What is typed on a settings screen while its save is under way stays, with Save offered for it,
 * and a field nobody touched again shows what was saved. Retention's own is in Retention.test.tsx.
 */

const base = "/tenants/t1";
type Any = Record<string, unknown>;
let stored: Any;
let sent: Any[];
/** Lets the save's answer come. */
let answer: () => void;
/** What the server keeps of a save. */
let keep: (body: Any) => Any;
let path: string;

beforeEach(() => {
  sent = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = address.replace("/api/v1", "").split("?")[0];
    if (url === "/me")
      return Response.json({
        principal: { type: "member", id: "m1", name: "Ada", email: "ada@acme.example" },
        instancePermissions: ["*"],
        tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
      });
    if (url === `${base}/assistant/usage`)
      return Response.json({
        month: "2026-12",
        total: { input: 0, output: 0, cached: null },
        conversations: 0,
        people: [],
      });
    if (url !== path) return Response.json({ items: [] });
    if (init.method === "PUT" || init.method === "PATCH") {
      const body = JSON.parse(init.body as string) as Any;
      sent.push(body);
      await new Promise<void>((done) => {
        answer = done;
      });
      stored = { ...stored, ...keep(body) };
    }
    return Response.json(stored);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.input(field(name), { target: { value } });
/** The bar's own Save: a preview of the kit on the page has another. */
const save = () =>
  pressWhenOn(() =>
    within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", {
      name: "Save",
    }),
  );

/** Types `first`, saves, types `second` while the save waits, and lets the answer come. */
async function typeWhileItSaves(
  ui: ReactElement,
  [name, first, second]: [string, string, string],
  other: [string, string],
  said: RegExp,
) {
  show(ui);
  await screen.findByLabelText(name);
  type(name, first);
  type(...other);
  await save();
  await waitFor(() => expect(sent).toHaveLength(1));
  type(name, second);
  answer();
  await screen.findByText(said);
  // The one typed in again stays, and can be saved.
  expect(field(name).value).toBe(second);
  await save();
  await waitFor(() => expect(sent).toHaveLength(2));
  answer();
}

test("a workspace's settings", async () => {
  path = `${base}/workspaces/w1`;
  stored = { timeZone: "UTC", concurrencyLimit: 20, modelRunsAtOnce: 2 };
  keep = (body) => body;
  const workspace = {
    id: "w1",
    slug: "dev",
    name: "Dev",
    type: "dev" as const,
    linkedWorkspaceId: null,
    triggersPaused: false,
  };
  await typeWhileItSaves(
    <WorkspaceSettings base={base} tenantId="t1" workspace={workspace} reload={() => {}} />,
    ["Workspace name", "Develop", "Development"],
    ["Runs at once", "40"],
    /The settings of Dev are saved/,
  );
  // The limit was saved with the first: only the name is sent again.
  expect(sent).toEqual([{ name: "Develop", concurrencyLimit: 40 }, { name: "Development" }]);
});

test("a tenant's branding", async () => {
  path = `${base}/portal`;
  stored = {
    signUp: false,
    theme: { tokens: {}, dark: {} },
    logo: false,
    logoVersion: null,
    mail: true,
    portalUrl: "https://apps.example.test/portal/acme/",
  };
  keep = (body) => body;
  await typeWhileItSaves(
    <Branding base={base} />,
    ["action, light", "#111111", "#222222"],
    ["action, dark", " #333333 "],
    /Branding saved/,
  );
  // As the server keeps it, where nothing newer was typed.
  expect(field("action, dark").value).toBe("#333333");
  expect(sent[1]).toMatchObject({
    theme: { tokens: { action: "#222222" }, dark: { action: "#333333" } },
  });
});

test("the instance's branding", async () => {
  path = "/instance/branding";
  stored = { named: false, productName: "Volvel", theme: { tokens: {}, dark: {} }, logo: null };
  keep = (body) => ({ ...body, named: true });
  await typeWhileItSaves(
    <InstanceBranding />,
    ["Product name", "Acme", "Acme Console"],
    ["action, light", "#111111"],
    /The console's branding is saved/,
  );
  expect(sent[1]).toMatchObject({
    productName: "Acme Console",
    theme: { tokens: { action: "#111111" } },
  });
});

const assistant = () => ({
  provider: "anthropic",
  model: "claude-opus-5-5",
  enabled: true,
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

test("the assistant's settings, where a key that was saved is emptied and a newer one stays", async () => {
  path = `${base}/assistant/settings`;
  stored = { ...assistant(), enabled: false };
  // The key is kept, and never given back.
  keep = ({ key: _key, ...body }) => body;
  await typeWhileItSaves(
    <AssistantSettings base={base} tenantId="t1" />,
    ["Key", "sk-first", "sk-second"],
    ["Monthly cap (tokens)", "5000"],
    /The assistant's settings are saved/,
  );
  expect(sent).toEqual([{ key: "sk-first", monthlyCapTokens: 5000 }, { key: "sk-second" }]);
  // Nobody typed another since: the field is empty again.
  await waitFor(() => expect(field("Key").value).toBe(""));
});
