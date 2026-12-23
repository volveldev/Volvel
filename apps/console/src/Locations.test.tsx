// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DatabaseLocations } from "./screens/Environments.tsx";
import { Tenants } from "./screens/Tenants.tsx";
import { answer, show } from "./testing.tsx";

let calls: { method: string; url: string; body: unknown }[];
let routes: Record<string, (body: unknown) => unknown>;

const location = {
  name: "acme-db",
  description: "for Acme",
  host: "db.internal:5432",
  database: "acme",
  tenants: 1,
  reachable: true,
  problem: null,
};
const tenant = {
  id: "t1",
  slug: "acme",
  name: "Acme Corp",
  dataLocation: "acme-db",
  workspaceCount: 1,
  createdAt: "2026-11-11T00:00:00.000Z",
};
const operator = {
  principal: { type: "member", id: "m1", name: "Op", email: "op@example.com" },
  instancePermissions: ["tenant:*"],
  tenants: [],
};

beforeEach(() => {
  calls = [];
  routes = {
    "GET /api/v1/instance/database-locations": () => ({ items: [location] }),
    "GET /api/v1/instance/database-locations/names": () => ({
      items: [{ name: "acme-db", description: "for Acme" }],
    }),
    "GET /api/v1/tenants": () => ({ items: [tenant], nextCursor: null }),
  };
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const path = address.split("?")[0] as string;
    const handler = routes[`${method} ${path}`];
    return new Response(JSON.stringify(handler ? handler(body) : {}), {
      status: handler || method === "GET" ? 200 : 404,
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a location with no words and an address that cannot be read says so in its row (#930)", async () => {
  routes["GET /api/v1/instance/database-locations"] = () => ({
    items: [{ ...location, description: "", host: "", database: "", reachable: false }],
  });
  show(<DatabaseLocations />);
  const row = (await screen.findByText("acme-db")).closest("tr") as HTMLElement;
  expect(within(row).getByText("Not said")).toBeTruthy();
  expect(within(row).getByText("Its address cannot be read")).toBeTruthy();
});

test("a location's description is edited without its address, and its tenants are listed (INS-MP9)", async () => {
  routes["PUT /api/v1/instance/database-locations/acme-db"] = () => ({});
  show(<DatabaseLocations />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const said = await answer("Edit location", "for Acme, the big one");
  expect(said).toContain("Leave it empty to keep the address");
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      description: "for Acme, the big one",
    }),
  );
  // The inspector says where it is and which tenants keep their tables there.
  fireEvent.click(await screen.findByText("db.internal:5432", { exact: false }));
  const here = await screen.findByRole("region", { name: "Tenants here" });
  expect(await within(here).findByRole("link", { name: "Acme Corp" })).toBeTruthy();
  expect(calls.some((call) => call.url.includes("/tenants?dataLocation=acme-db"))).toBe(true);
});

test("the tenant list is narrowed to a location, and says so when none is there (INS-MP12)", async () => {
  history.replaceState(null, "", "/?location=acme-db");
  show(<Tenants me={operator} />);
  expect(await screen.findByText("Acme Corp")).toBeTruthy();
  expect(calls.some((call) => call.url.includes("/tenants?dataLocation=acme-db"))).toBe(true);
  expect(((await screen.findByLabelText("Tables kept in")) as HTMLSelectElement).value).toBe(
    "acme-db",
  );
  cleanup();
  routes["GET /api/v1/tenants"] = () => ({ items: [], nextCursor: null });
  show(<Tenants me={operator} />);
  expect(await screen.findByText("No tenant keeps its tables there")).toBeTruthy();
  const link = await screen.findByLabelText("Tables kept in");
  fireEvent.change(link, { target: { value: "" } });
  await waitFor(() => expect(location_search()).toBe(""));
});

const location_search = () => globalThis.location.search;

test("a location with tenants says what a new address does, and asks for a reason only once one is typed", async () => {
  routes["PUT /api/v1/instance/database-locations/acme-db"] = () => ({});
  show(<DatabaseLocations />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "Now acme on db.internal:5432. 1 tenant keeps its tables here.",
  );
  expect(dialog.textContent).toContain(
    "A new address of the same database, such as a new host name, is saved as given.",
  );
  expect(dialog.textContent).toContain("For another database, give a reason");
  // Nothing to explain while the address stays.
  expect(within(dialog).queryByLabelText(/Reason for the move/)).toBeNull();
  fireEvent.change(within(dialog).getByLabelText(/New connection string/), {
    target: { value: "postgres://u:p@db2.internal/acme" },
  });
  const reason = await within(dialog).findByLabelText(/Reason for the move/);
  expect(dialog.textContent).toContain("The admins of each tenant here see it.");
  fireEvent.change(reason, { target: { value: "  The old server is retired.  " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Edit location" }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      description: "for Acme",
      connectionString: "postgres://u:p@db2.internal/acme",
      reason: "The old server is retired.",
    }),
  );
  // One confirmation, which names the location: an edit is not "Created.".
  expect(await screen.findByText("acme-db is saved.")).toBeTruthy();
  expect(screen.queryByText("Created.")).toBeNull();
});

test("the server's call for a reason is said at the reason field", async () => {
  routes["PUT /api/v1/instance/database-locations/acme-db"] = () => ({});
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "PUT") {
      return new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Bad Request",
          status: 400,
          code: "bad_request",
          requestId: "r1",
          detail: "The new address reaches another database.",
          errors: [
            {
              path: "/body/reason",
              message: "Give a reason. Each tenant's admins see it in their audit log.",
            },
          ],
        }),
        { status: 400, headers: { "content-type": "application/problem+json" } },
      );
    }
    const handler = routes[`${method} ${address.split("?")[0]}`];
    return new Response(JSON.stringify(handler ? handler(undefined) : {}), { status: 200 });
  });
  show(<DatabaseLocations />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/New connection string/), {
    target: { value: "postgres://u:p@db2.internal/acme" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Edit location" }));
  expect(
    await within(dialog).findByText(
      "Give a reason. Each tenant's admins see it in their audit log.",
    ),
  ).toBeTruthy();
});

test("a location no tenant uses takes a new address as given, with no reason asked", async () => {
  routes["GET /api/v1/instance/database-locations"] = () => ({
    items: [{ ...location, tenants: 0 }],
  });
  routes["PUT /api/v1/instance/database-locations/acme-db"] = () => ({});
  show(<DatabaseLocations />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain(
    "No tenant keeps its tables here, so a new address is saved as given.",
  );
  fireEvent.change(within(dialog).getByLabelText(/New connection string/), {
    target: { value: "postgres://u:p@db2.internal/acme" },
  });
  expect(within(dialog).queryByLabelText(/Reason for the move/)).toBeNull();
});

test("p31 fc: the Register database dialog says Volvel, never the platform", async () => {
  show(<DatabaseLocations />);
  fireEvent.click(await screen.findByRole("button", { name: "Register database" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Volvel connects first");
  expect(dialog.textContent).not.toMatch(/platform/i);
});

test("round 5: a tablet keeps the Database column, which is where a location is; what it is for and its tenants wait for a wide screen", async () => {
  show(<DatabaseLocations />);
  const header = (name: string) =>
    screen.findByRole("columnheader", { name, hidden: true }).then((one) => one.className);
  // The second tier shows from a tablet up, the third on a wide screen.
  expect(await header("Database")).toContain("sm:table-cell");
  expect(await header("For")).toContain("lg:table-cell");
  expect(await header("Tenants")).toContain("lg:table-cell");
  // Its actions are never the column that is dropped. The column has no heading (#860).
  await header("Tenants");
  const actions = [...document.querySelectorAll("th")].at(-1) as HTMLElement;
  expect(actions.textContent).toBe("");
  expect(actions.className).not.toMatch(/hidden|table-cell/);
});
