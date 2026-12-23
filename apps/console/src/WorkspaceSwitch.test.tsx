// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Me } from "./api.ts";
import { navigate, usePath } from "./router.tsx";
import { Tenant } from "./screens/Tenant.tsx";
import { answer, rowMenuItem, show } from "./testing.tsx";

const tenant = "/api/v1/tenants/t1";
const me: Me = {
  principal: { type: "member", id: "m1", name: "Ada", email: "ada@acme.example" },
  instancePermissions: ["*"],
  tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
};
const secret = (name: string) => ({ name, updatedAt: "2026-12-01T00:00:00Z", updatedBy: null });
const workspace = (id: string, name: string, type: string) => ({
  ...{ id, slug: id, name, type, linkedWorkspaceId: null, triggersPaused: false },
});

let written: string[];
let lists: Record<string, string[]>;
/** Reads of the second workspace wait for this, as on a slow network. */
let arrives: () => void;

beforeEach(() => {
  written = [];
  lists = { dev: ["STRIPE_KEY", "ONLY_IN_DEV"], main: ["STRIPE_KEY"] };
  const slow = new Promise<void>((resolve) => {
    arrives = resolve;
  });
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(address, "http://volvel.example");
    if (init.method && init.method !== "GET") {
      written.push(`${init.method} ${pathname.replace(tenant, "")}`);
      return new Response("{}", { status: 200 });
    }
    if (pathname.includes("/workspaces/main")) await slow;
    const at = pathname.replace(tenant, "");
    const [, id = ""] = /^\/workspaces\/(\w+)/.exec(at) ?? [];
    const asked = searchParams.get("permissions")?.split(",") ?? [];
    const reply = at.endsWith("/allowed")
      ? { allowed: Object.fromEntries(asked.map((one) => [one, true])) }
      : at.endsWith("/secrets")
        ? { items: (lists[id] ?? []).map(secret) }
        : at === "/workspaces/dev"
          ? workspace("dev", "Dev", "dev")
          : at === "/workspaces/main"
            ? workspace("main", "Main", "production")
            : pathname === "/api/v1/me"
              ? me
              : { items: [] };
    return new Response(JSON.stringify(reply), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

function Console() {
  return <Tenant tenantId="t1" me={me} path={usePath()} />;
}
const at = (id: string, rest: string) => `/t/t1/workspaces/${id}/${rest}`;
/** Opens an address of the dev workspace. */
const open = (rest: string) => {
  history.replaceState(null, "", at("dev", rest));
  show(<Console />);
};
const go = (id: string, rest: string) => act(async () => navigate(at(id, rest)));
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 50))));

test("a list of another workspace is never shown as this one's, so nothing of it is deleted here", async () => {
  open("secrets");
  await screen.findByText("ONLY_IN_DEV");
  await go("main", "secrets");
  await settle();
  // Main is not read yet: Dev's secrets on show here would be deleted from Main.
  expect(screen.queryByText("ONLY_IN_DEV")).toBeNull();
  expect(screen.queryByText("STRIPE_KEY")).toBeNull();
  arrives();
  await screen.findByText("STRIPE_KEY");
  expect(screen.queryByText("ONLY_IN_DEV")).toBeNull();
  fireEvent.click(await rowMenuItem("Delete", "STRIPE_KEY"));
  await answer("Delete");
  await waitFor(() => expect(written).toEqual(["DELETE /workspaces/main/secrets/STRIPE_KEY"]));
});

const typeValue = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Replace the value" }));
  fireEvent.input(document.querySelector('[name="value"]') as HTMLElement, {
    target: { value: "a value for dev" },
  });
};

test("a value typed for a secret does not go with Back or a link to another workspace", async () => {
  open("secrets/STRIPE_KEY");
  await typeValue();
  await go("main", "secrets/STRIPE_KEY");
  await answer("Leave");
  arrives();
  await screen.findByRole("button", { name: "Replace the value" });
  expect(document.querySelector('[name="value"]')).toBeNull();
  expect(written).toEqual([]);
});

test("a value typed for a secret is kept when the person stays in the workspace", async () => {
  open("secrets/STRIPE_KEY");
  await typeValue();
  await go("main", "secrets/STRIPE_KEY");
  expect(await answer("Stay")).toContain("The new value of STRIPE_KEY is not saved.");
  expect(location.pathname).toBe(at("dev", "secrets/STRIPE_KEY"));
  fireEvent.click(screen.getByRole("button", { name: "Replace the value" }));
  await waitFor(() => expect(written).toEqual(["PUT /workspaces/dev/secrets/STRIPE_KEY"]));
});
