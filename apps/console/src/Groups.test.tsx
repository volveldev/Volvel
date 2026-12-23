// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AttributesDialog, EndUserGroups, Groups } from "./screens/Groups.tsx";
import { ACCESS_TABS, SectionTabs } from "./screens/Members.tsx";
import { answer, rowMenuItem, show } from "./testing.tsx";

const base = "/tenants/t1";
let calls: { method: string; url: string; body: unknown }[];
let members: { id: string; email: string; name: string }[];

beforeEach(() => {
  calls = [];
  members = [{ id: "u1", email: "ada@acme.test", name: "Ada" }];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url: address,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (method === "PUT") {
      members = [...members, { id: "u2", email: "bo@acme.test", name: "Bo" }];
      return new Response(null, { status: 204 });
    }
    if (method === "DELETE") {
      members = members.filter((person) => !address.endsWith(person.id));
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") return json({});
    if (address.endsWith("/end-users/attribute-names")) {
      return json({
        items: [
          { name: "client_id", count: 3 },
          { name: "email", count: 2, builtIn: true },
          { name: "region", count: 1 },
        ],
      });
    }
    if (/\/(groups|end-user-groups)\/g1$/.test(address)) return json({ members });
    if (/\/(members|end-users)\?/.test(address)) {
      return json({
        items: [
          { id: "u1", email: "ada@acme.test", name: "Ada" },
          { id: "u2", email: "bo@acme.test", name: "Bo" },
        ],
      });
    }
    return json({
      items: [
        {
          id: "g1",
          name: "finance",
          description: "Sees invoices.",
          memberCount: 1,
          createdAt: "2026-11-13T00:00:00Z",
        },
      ],
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a group of members shows who is in it, adds someone found by email, and takes someone out", async () => {
  show(<Groups base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Members" }));
  expect(await screen.findByText("ada@acme.test")).toBeTruthy();

  // Only people not already in the group are offered.
  const search = screen.getByRole("combobox");
  // The list opens as it does for a person: a click on the box, then a key.
  fireEvent.click(search);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /bo@acme\.test/ }));
  expect(screen.queryByRole("option", { name: /ada@acme\.test/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.url).toBe(
      `/api/v1${base}/groups/g1/members/u2`,
    ),
  );
  expect(await screen.findByText("bo@acme.test")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /^Remove ada@acme\.test from / }));
  // Taking someone out asks first (ACC-34).
  await answer("Remove from group");
  await waitFor(() =>
    expect(calls.find((call) => call.method === "DELETE")?.url).toBe(
      `/api/v1${base}/groups/g1/members/u1`,
    ),
  );
  await waitFor(() => expect(screen.queryByText("ada@acme.test")).toBeNull());
});

test("groups of end users have the same membership dialog, against their own routes", async () => {
  show(<EndUserGroups base={base} />);
  expect(await screen.findByText("Sees invoices.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "People" }));
  await screen.findByText("ada@acme.test");
  expect(calls.some((call) => call.url === `/api/v1${base}/end-user-groups/g1`)).toBe(true);
  expect(calls.some((call) => call.url === `/api/v1${base}/end-users?limit=50`)).toBe(true);
});

test("attributes are saved together, and a row left empty is left out", async () => {
  const saved = vi.fn();
  show(
    <AttributesDialog
      open
      base={base}
      user={{ id: "u1", email: "ada@acme.test", attributes: { customer_id: "C-1" } }}
      onClose={() => {}}
      onSaved={saved}
    />,
  );
  expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("C-1");
  fireEvent.click(screen.getByRole("button", { name: "Add an attribute" }));
  fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
    target: { value: "region" },
  });
  fireEvent.change(screen.getAllByLabelText("Value")[1] as HTMLElement, {
    target: { value: "north" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add an attribute" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(calls.find((call) => call.method === "PATCH")).toEqual({
    method: "PATCH",
    url: `/api/v1${base}/end-users/u1`,
    body: { attributes: { customer_id: "C-1", region: "north" } },
  });
});

test("an attribute's name offers the names people carry, without the built-in email (#297)", async () => {
  show(
    <AttributesDialog
      open
      base={base}
      user={{ id: "u1", email: "ada@acme.test", attributes: {} }}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  const name = screen.getByLabelText("Name", { selector: "#name-0" });
  // Nothing is read until the field is used.
  expect(calls.some((call) => call.url.includes("attribute-names"))).toBe(false);
  fireEvent.keyDown(name, { key: "ArrowDown" });
  await waitFor(() =>
    expect(screen.getAllByRole("option").map((one) => one.textContent)).toEqual([
      "client_id3 people",
      "region1 person",
    ]),
  );
  expect(calls.some((call) => call.url === `/api/v1${base}/end-users/attribute-names`)).toBe(true);
  // Typing narrows them, and a name no one has is kept as typed.
  fireEvent.change(name, { target: { value: "reg" } });
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
  fireEvent.change(name, { target: { value: "team" } });
  await screen.findByText("No one has “team” yet. It is kept as typed.");
  expect((name as HTMLInputElement).value).toBe("team");
});

test("a group of end users is renamed and described from its row", async () => {
  show(<EndUserGroups base={base} />);
  await screen.findByText("Sees invoices.");
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  await answer("Rename", "accounts");
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PATCH")).toEqual({
      method: "PATCH",
      url: `/api/v1${base}/end-user-groups/g1`,
      body: { name: "accounts" },
    }),
  );
  // Describe is in the row's ⋯ (#860).
  fireEvent.click(await rowMenuItem("Describe"));
  await answer("Save", "Pays invoices.");
  await waitFor(() =>
    expect(calls.filter((call) => call.method === "PATCH")[1]?.body).toEqual({
      description: "Pays invoices.",
    }),
  );
});

test("WLK-12g: at a phone's width a group's actions wrap in their cell, and the tab strip wraps instead of hiding its last tabs", async () => {
  show(<Groups base={base} />);
  // The buttons that stay on the row wrap; Delete is in its ⋯ (#860).
  const members = await screen.findByRole("button", { name: "Members" });
  expect(members.parentElement?.className).toContain("flex-wrap");
});

test("WLK-12g: the section tabs wrap instead of hiding the last ones behind a scroll", () => {
  show(
    <SectionTabs label="Members and access" tenantId="t1" tabs={ACCESS_TABS} current="groups" />,
  );
  const tabs = screen.getByRole("navigation", { name: "Members and access" });
  expect(tabs.className).toContain("flex-wrap");
  expect(tabs.className).not.toContain("overflow-x-auto");
});

test("#1055: a group whose people could not be read is not said to be empty", async () => {
  const before = globalThis.fetch;
  let refuse = true;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) =>
    refuse && /\/groups\/g1$|\/members\?/.test(address)
      ? new Response(JSON.stringify({ status: 500, detail: "The database did not answer." }), {
          status: 500,
        })
      : before(address, init),
  );
  show(<Groups base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Members" }));
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).toContain("Could not load who is in the group."));
  expect(dialog.textContent).not.toContain("Nobody is in this group yet");
  await waitFor(() => expect(dialog.textContent).toContain("Could not load the members to add."));
  expect(dialog.textContent).not.toContain("is already in the group");
  refuse = false;
  for (const again of screen.getAllByRole("button", { name: "Try again" })) fireEvent.click(again);
  await waitFor(() => expect(dialog.textContent).toContain("ada@acme.test"));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
