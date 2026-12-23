// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Me } from "./api.ts";
import { ask } from "./ask.tsx";
import { InstanceAccounts } from "./screens/InstanceAccounts.tsx";
import { Tenant } from "./screens/Tenant.tsx";
import { answer, rowMenuItem, show } from "./testing.tsx";

// The address goes from one record to another, as Back, Forward and a link do, and the page of the
// second one must hold nothing of the first: neither what was typed nor what was read.

const now = "2026-12-01T00:00:00Z";
const me: Me = {
  principal: { type: "member", id: "m1", name: "Ada", email: "ada@acme.example" },
  instancePermissions: ["*"],
  tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
};
const account = (id: string, name: string) => ({
  ...{ id, name, description: `About ${name}`, createdAt: now, role: null, disabled: false },
});
const accounts = [account("a", "Alpha"), account("b", "Beta")];
const secrets = ["ALPHA", "BETA"].map((name) => ({ name, updatedAt: now, updatedBy: null }));
const main = { id: "w1", slug: "main", name: "Main", type: "production", linkedWorkspaceId: null };

let written: string[];
let waits: RegExp | undefined;
beforeEach(() => {
  written = [];
  waits = undefined;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(address, "http://volvel.example");
    const at = pathname.replace("/api/v1", "");
    if (init.method && init.method !== "GET") {
      written.push(`${init.method} ${at}`);
      return new Response(at.endsWith("/api-keys") ? '{"token":"made-once"}' : "{}");
    }
    if (waits?.test(at)) await new Promise(() => {});
    const asked = searchParams.get("permissions")?.split(",") ?? [];
    const reply = at.endsWith("/allowed")
      ? { allowed: Object.fromEntries(asked.map((one) => [one, true])) }
      : at === "/me"
        ? me
        : at === "/tenants/t1/service-accounts"
          ? { items: accounts }
          : at === "/tenants/t1/workspaces/w1"
            ? { ...main, triggersPaused: false }
            : at.endsWith("/secrets")
              ? { items: secrets }
              : (accounts.find((one) => at === `/instance/service-accounts/${one.id}`) ?? {
                  items: [],
                });
    return new Response(JSON.stringify(reply));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 50))));

const inTenant = (path: string) => <Tenant tenantId="t1" me={me} path={path} />;

test("the form of a service account holds the one that is open, not the one before", async () => {
  const { rerender } = show(inTenant("/t/t1/service-accounts/a"));
  await screen.findByRole("heading", { name: "Alpha" });
  expect(await screen.findByDisplayValue("About Alpha")).toBeTruthy();
  rerender(inTenant("/t/t1/service-accounts/b"));
  await screen.findByRole("heading", { name: "Beta" });
  expect(await screen.findByDisplayValue("About Beta")).toBeTruthy();
  expect(screen.queryByDisplayValue("Alpha")).toBeNull();
});

test("an instance's service account that is not read yet is not shown as the one before", async () => {
  const at = (id: string) => <InstanceAccounts path={`/instance/service-accounts/${id}`} />;
  const { rerender } = show(at("a"));
  await screen.findByRole("heading", { name: "Alpha" });
  waits = /service-accounts\/b$/;
  rerender(at("b"));
  await settle();
  // Its Delete would delete Beta.
  expect(screen.queryByRole("heading", { name: "Alpha" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});

test("a value typed for one secret is not in the field of the next one", async () => {
  const { rerender } = show(inTenant("/t/t1/workspaces/w1/secrets/ALPHA"));
  fireEvent.click(await screen.findByRole("button", { name: "Replace the value" }));
  const field = () => document.querySelector<HTMLInputElement>('[name="value"]');
  fireEvent.input(field() as HTMLElement, { target: { value: "for alpha" } });
  rerender(inTenant("/t/t1/workspaces/w1/secrets/BETA"));
  await screen.findByRole("heading", { name: "BETA" });
  expect(field()).toBeNull();
});

test("a question that deletes something in a workspace names the workspace", async () => {
  history.replaceState(null, "", "/t/t1/workspaces/w1/secrets");
  show(inTenant("/t/t1/workspaces/w1/secrets"));
  fireEvent.click(await rowMenuItem("Delete", "ALPHA"));
  expect(await answer("Delete")).toContain("Workspace: Main (production)");
  await waitFor(() => expect(written).toEqual(["DELETE /tenants/t1/workspaces/w1/secrets/ALPHA"]));
  // One that names another workspace, or is about something else, does not.
  void ask.confirm({ title: "Delete it in Dev?", action: "Do it", danger: true, elsewhere: true });
  expect(await answer("Do it")).not.toContain("Workspace:");
});

test("a new key is shown with the name of its account, and not on the page of another one", async () => {
  history.replaceState(null, "", "/t/t1/service-accounts/a?tab=keys");
  const { rerender } = show(inTenant("/t/t1/service-accounts/a"));
  fireEvent.click(await screen.findByRole("button", { name: "Create API key" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Pipeline" } });
  const makes = screen.getAllByRole("button", { name: /^Create/ });
  fireEvent.click(makes[makes.length - 1] as HTMLElement);
  expect(await screen.findByText(/Copy the key of Alpha now/)).toBeTruthy();
  expect(screen.getByText("made-once")).toBeTruthy();
  rerender(inTenant("/t/t1/service-accounts/b"));
  await screen.findByRole("heading", { name: "Beta" });
  expect(screen.queryByText("made-once")).toBeNull();
});
