// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GiveAccess } from "./screens/GiveAccess.tsx";
import { InstanceAccounts } from "./screens/InstanceAccounts.tsx";
import { Tenant } from "./screens/Tenant.tsx";
import { show } from "./testing.tsx";

type Reply = [number, unknown];
let routes: ((method: string, url: string, body: unknown) => Reply | undefined)[];
let calls: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = [];
  history.replaceState(null, "", "/instance/service-accounts");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    for (const route of routes) {
      const found = route(method, address, body);
      if (found) return new Response(JSON.stringify(found[1]), { status: found[0] });
    }
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const monitor = {
  id: "a1",
  name: "monitor",
  description: "Checks health",
  role: "instance_reader",
  disabled: false,
  createdAt: "2026-11-20T00:00:00Z",
  keys: 2,
  lastUsedAt: null,
  tenants: 1,
};
const detail = {
  ...monitor,
  bindings: [
    {
      tenant: { id: "t1", slug: "acme", name: "Acme" },
      workspace: null,
      role: { id: "r1", name: "viewer" },
    },
  ],
  grants: [],
};
const operator = {
  principal: { id: "op1", type: "member" },
  tenants: [],
  instancePermissions: ["tenant:write", "binding:write"],
};

test("the list says each account's role in words, and when there are none, how to start", async () => {
  routes.push((method, url) =>
    method === "GET" && url.endsWith("/instance/service-accounts")
      ? [200, { items: [monitor] }]
      : undefined,
  );
  show(<InstanceAccounts path="/instance/service-accounts" />);
  expect(await screen.findByRole("link", { name: "monitor" })).toBeTruthy();
  expect(screen.getAllByText("Reads the instance").length).toBeGreaterThan(0);
  expect(document.body.textContent).not.toContain("instance_reader");
  cleanup();
  routes.length = 0;
  show(<InstanceAccounts path="/instance/service-accounts" />);
  expect(await screen.findByText("No service accounts yet")).toBeTruthy();
});

test("a service account is made with a role chosen, and the confirmation leads to its keys", async () => {
  routes.push((method, url) =>
    method === "POST" && url.endsWith("/instance/service-accounts") ? [201, monitor] : undefined,
  );
  show(<InstanceAccounts path="/instance/service-accounts" />);
  fireEvent.click(await screen.findByRole("button", { name: "New service account" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "monitor" } });
  fireEvent.change(within(dialog).getByLabelText("Role"), {
    target: { value: "instance_reader" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "New service account" }));
  await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    name: "monitor",
    role: "instance_reader",
  });
  expect((await screen.findByRole("link", { name: "Create API key" })).getAttribute("href")).toBe(
    "/instance/service-accounts/a1?tab=keys",
  );
});

test("a key is shown once, with the token to copy", async () => {
  history.replaceState(null, "", "/instance/service-accounts/a1?tab=keys");
  routes.push((method, url) => {
    if (method === "GET" && url.endsWith("/service-accounts/a1")) return [200, detail];
    if (method === "POST" && url.endsWith("/a1/api-keys"))
      return [201, { id: "k1", token: "vx_secret_token" }];
    return undefined;
  });
  show(<InstanceAccounts path="/instance/service-accounts/a1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Create API key" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "metrics host" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create API key" }));
  expect(await screen.findByText("vx_secret_token")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Copy/ })).toBeTruthy();
  const made = calls.find((c) => c.method === "POST")?.body as { name: string; expiresAt?: string };
  expect(made.name).toBe("metrics host");
});

test("turning an account off says what it means and asks first", async () => {
  history.replaceState(null, "", "/instance/service-accounts/a1");
  routes.push((method, url) => {
    if (method === "GET" && url.endsWith("/service-accounts/a1")) return [200, detail];
    if (method === "PATCH") return [200, { ...detail, disabled: true }];
    return undefined;
  });
  show(<InstanceAccounts path="/instance/service-accounts/a1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
  expect(await screen.findByText(/None of its keys works while it is off/)).toBeTruthy();
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Turn off" }),
  );
  await waitFor(() =>
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ disabled: true }),
  );
});

test("the tenants that let it in are listed on its page", async () => {
  history.replaceState(null, "", "/instance/service-accounts/a1?tab=tenants");
  routes.push((method, url) =>
    method === "GET" && url.endsWith("/service-accounts/a1") ? [200, detail] : undefined,
  );
  show(<InstanceAccounts path="/instance/service-accounts/a1" />);
  expect(await screen.findByRole("link", { name: "Acme" })).toBeTruthy();
  expect(screen.getByText("No operator access open")).toBeTruthy();
});

test("an operator opens a grant for an instance account, chosen by name", async () => {
  routes.push((method, url) => {
    if (method === "GET" && url.endsWith("/instance/service-accounts"))
      return [200, { items: [monitor, { ...monitor, id: "a2", name: "off one", disabled: true }] }];
    if (method === "POST" && url.endsWith("/access-grants")) return [201, { id: "g1" }];
    return undefined;
  });
  show(<Tenant tenantId="t1" me={operator as never} path="/t/t1/overview" />);
  fireEvent.click(await screen.findByRole("button", { name: "Open operator access" }));
  // With the extra field the form is a sheet, so the dialog is looked up again.
  const who = await screen.findByLabelText("For");
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Service account: monitor")).toBeTruthy();
  expect(within(dialog).queryByText(/off one/)).toBeNull();
  fireEvent.change(who, { target: { value: "a1" } });
  fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Ticket 7" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Open operator access" }));
  await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
  expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ serviceAccountId: "a1" });
});

test("the grants list says who each grant is for", async () => {
  routes.push((method, url) =>
    method === "GET" && url.endsWith("/tenants/t1/access-grants")
      ? [
          200,
          {
            items: [
              {
                id: "g1",
                memberId: null,
                memberEmail: null,
                serviceAccount: { id: "a1", name: "monitor" },
                roleName: "viewer",
                reason: "Ticket 7",
                createdAt: "2026-11-27T00:00:00Z",
                expiresAt: "2026-11-29T00:00:00Z",
                active: true,
              },
            ],
          },
        ]
      : undefined,
  );
  const admin = {
    principal: { id: "m1", type: "member" },
    tenants: [{ id: "t1", name: "Acme", slug: "acme" }],
    instancePermissions: [],
  };
  show(<Tenant tenantId="t1" me={admin as never} path="/t/t1/operator-access" />);
  expect(await screen.findByText("Service account: monitor")).toBeTruthy();
});

test("an operator with no access of their own sees the access opened for service accounts, and ends it", async () => {
  routes.push((method, url) => {
    if (method === "GET" && url.endsWith("/tenants/t1/access-grants"))
      return [
        200,
        {
          items: [
            {
              id: "g1",
              memberId: null,
              memberEmail: null,
              serviceAccount: { id: "a1", name: "monitor" },
              roleName: "viewer",
              reason: "Ticket 7",
              createdAt: "2026-11-27T00:00:00Z",
              expiresAt: "2099-11-29T00:00:00Z",
              active: true,
            },
          ],
        },
      ];
    if (method === "DELETE" && url.endsWith("/access-grants/g1")) return [204, null];
    return undefined;
  });
  show(<Tenant tenantId="t1" me={operator as never} path="/t/t1/overview" />);
  // The operator holds none of it: the tenant stays closed to them, and says what is open.
  expect(await screen.findByText("You have no access to this tenant")).toBeTruthy();
  expect(await screen.findByText("Open for service accounts")).toBeTruthy();
  expect(screen.getByText("Service account: monitor")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "End access" }));
  await waitFor(() =>
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/access-grants/g1"))).toBe(
      true,
    ),
  );
});

test("an access that did not end stays in the list and says so (#1244)", async () => {
  const grant = {
    ...{ id: "g1", memberId: null, memberEmail: null, roleName: "viewer", reason: "Ticket 7" },
    ...{ serviceAccount: { id: "a1", name: "monitor" }, createdAt: "2026-11-27T00:00:00Z" },
    ...{ expiresAt: "2099-11-29T00:00:00Z", active: true },
  };
  let refuses = true;
  routes.push((method, url) => {
    if (method === "GET" && url.endsWith("/tenants/t1/access-grants"))
      return [200, { items: refuses ? [grant] : [] }];
    if (method === "DELETE" && url.endsWith("/access-grants/g1"))
      return refuses ? [503, { detail: "The database did not answer." }] : [204, null];
    return undefined;
  });
  show(<Tenant tenantId="t1" me={operator as never} path="/t/t1/overview" />);
  const end = await screen.findByRole("button", { name: "End access" });
  fireEvent.click(end);
  const said = await screen.findByText(/The access did not end/);
  expect(said.textContent).toContain("The database did not answer.");
  expect(screen.getByText("Service account: monitor")).toBeTruthy();
  refuses = false;
  fireEvent.click(end);
  await waitFor(() => expect(screen.queryByText("Service account: monitor")).toBeNull());
});

test("the picker offers an instance account, labelled as one of the instance", async () => {
  routes.push((method, url) =>
    method === "GET" && url.includes("/principals")
      ? [
          200,
          {
            items: [
              {
                type: "service_account",
                id: "a1",
                label: "monitor",
                detail: "Service account of the instance",
                instance: true,
              },
              { type: "service_account", id: "s1", label: "ci", detail: "Service account" },
            ],
          },
        ]
      : undefined,
  );
  show(<GiveAccess base="/tenants/t1" open onClose={() => {}} onGiven={() => {}} />);
  const who = await screen.findByLabelText("Who");
  fireEvent.click(who);
  fireEvent.keyDown(who, { key: "ArrowDown" });
  expect(await screen.findByRole("option", { name: /monitor \(of the instance\)/ })).toBeTruthy();
  expect(screen.getByRole("option", { name: /^ci/ })).toBeTruthy();
});
