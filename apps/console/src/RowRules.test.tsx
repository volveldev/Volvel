// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type Policy, policyText, RowRulesEditor, ruleText, SeeItAs } from "./screens/RowRules.tsx";
import { show } from "./testing.tsx";

afterEach(cleanup);

const columns = [
  { name: "number", type: "text" },
  { name: "team", type: "text" },
  { name: "assignee", type: "uuid" },
  { name: "paid", type: "boolean" },
  { name: "total", type: "integer" },
  { name: "clinic", type: "enum" },
];

test("a policy and a rule are each said in words", () => {
  expect(policyText({ type: "open" })).toBe("Everyone with access");
  expect(policyText({ type: "owner", column: "owner_id" })).toBe(
    "Each person sees their own rows (owner_id)",
  );
  expect(policyText({ type: "rules", rules: [{ allow: "read", when: { everyone: true } }] })).toBe(
    "By 1 rule",
  );
  expect(ruleText({ allow: "read", when: { column: "team", in: "groups" } })).toBe(
    "People in the group named in team may read the row.",
  );
  expect(
    ruleText({ allow: "all", when: { column: "customer", equals: { attribute: "customer_id" } } }),
  ).toBe("People whose customer_id is in customer may read and change the row.");
  expect(ruleText({ allow: "write", when: { column: "assignee", is: "principal" } })).toBe(
    "The person named in assignee may read and change the row.",
  );
});

test("rules are built from choices, and nothing is saved until every rule is whole", async () => {
  const saved: Policy[] = [];
  render(
    <RowRulesEditor
      policy={{ type: "open" }}
      columns={columns}
      onSave={async (policy) => void saved.push(policy)}
    />,
  );
  fireEvent.change(screen.getByLabelText("Who sees rows"), { target: { value: "rules" } });
  // It starts with one rule that changes nothing: everyone reads.
  fireEvent.change(screen.getByLabelText("Who"), { target: { value: "groups" } });
  // A column that cannot hold a name or an ID is not offered. An enum can hold a group's key.
  const offered = () =>
    [...(screen.getByLabelText("Column") as HTMLSelectElement).options].map(
      (option) => option.value,
    );
  expect(offered()).toEqual(["", "number", "team", "assignee", "clinic"]);
  // A person's ID is never one of an enum's values.
  fireEvent.change(screen.getByLabelText("Who"), { target: { value: "principal" } });
  expect(offered()).toEqual(["", "number", "team", "assignee"]);
  fireEvent.change(screen.getByLabelText("Who"), { target: { value: "groups" } });
  fireEvent.change(screen.getByLabelText("Column"), { target: { value: "team" } });

  fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
  fireEvent.change(screen.getAllByLabelText("Who")[1] as HTMLElement, {
    target: { value: "attribute" },
  });
  // An attribute rule with no attribute named cannot be saved.
  const save = screen.getByRole("button", { name: "Save who sees rows" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Attribute"), { target: { value: "customer_id" } });
  fireEvent.change(screen.getAllByLabelText("May")[1] as HTMLElement, { target: { value: "all" } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    type: "rules",
    rules: [
      { allow: "read", when: { column: "team", in: "groups" } },
      { allow: "all", when: { column: "number", equals: { attribute: "customer_id" } } },
    ],
  });
  expect(screen.getByText("Saved. It applies from the next request.")).toBeTruthy();
});

test("an owner column may be text or uuid, and an existing policy is shown as it is", async () => {
  const onSave = vi.fn(async () => {});
  render(
    <RowRulesEditor
      policy={{ type: "owner", column: "assignee" }}
      columns={columns}
      onSave={onSave}
    />,
  );
  const owner = screen.getByLabelText(
    "The column that holds each row's owner",
  ) as HTMLSelectElement;
  expect(owner.value).toBe("assignee");
  expect([...owner.options].map((option) => option.value)).toEqual([
    "",
    "number",
    "team",
    "assignee",
  ]);
  fireEvent.change(owner, { target: { value: "team" } });
  fireEvent.click(screen.getByRole("button", { name: "Save who sees rows" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ type: "owner", column: "team" }));
});

test("See it as finds an end user past the first page by searching, and shows each value as the grid does (TAB-40)", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    const url = new URL(address, "http://x");
    if (url.pathname === "/api/v1/tenants/t1/end-users") {
      const search = url.searchParams.get("search");
      const items = search
        ? [{ id: "u201", email: "ada201@x.test", name: "Ada", groups: [] }]
        : [{ id: "u1", email: "one@x.test", name: "One", groups: [] }];
      return new Response(JSON.stringify({ items, nextCursor: search ? null : "c1" }));
    }
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/rows/orders") {
      return new Response(
        JSON.stringify({
          items: [{ id: "r1", note: "Paid", extra: { a: 1 }, paid: true }],
          nextCursor: null,
        }),
      );
    }
    return new Response(JSON.stringify({ items: [] }));
  });
  show(
    <SeeItAs
      root="/tenants/t1/workspaces/w1"
      table="orders"
      usersPath="/tenants/t1/end-users"
      columns={[
        { name: "note", type: "text" },
        { name: "extra", type: "json" },
        { name: "paid", type: "boolean" },
      ]}
    />,
  );
  const box = await screen.findByRole("combobox", { name: "See it as" });
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  await screen.findByRole("option", { name: /one@x.test/ });
  fireEvent.input(box, { target: { value: "ada201" } });
  fireEvent.click(await screen.findByRole("option", { name: /ada201@x.test/ }));
  await screen.findByText('{"a":1}');
  expect(screen.queryByText("[object Object]")).toBeNull();
  expect(screen.getByText("Yes")).toBeTruthy();
  expect(asked.some((one) => one.includes("end-users") && one.includes("search=ada201"))).toBe(
    true,
  );
  expect(asked.some((one) => one.includes("as=u201"))).toBe(true);
  vi.unstubAllGlobals();
}, 30_000);

test("w-data 5: a group's count has its thousands marked and says 'the first 20' once", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    const url = new URL(address, "http://x");
    if (url.pathname === "/api/v1/tenants/t1/end-users")
      return new Response(JSON.stringify({ items: [], nextCursor: null }));
    if (url.pathname === "/api/v1/tenants/t1/end-groups")
      return new Response(JSON.stringify({ items: [{ id: "g1", name: "Crew" }] }));
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/aggregate/orders")
      return new Response(JSON.stringify({ items: [{ values: { count: 1355 } }] }));
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/rows/orders")
      return new Response(
        JSON.stringify({
          items: Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, note: `n${i}` })),
          nextCursor: null,
        }),
      );
    return new Response(JSON.stringify({ items: [] }));
  });
  show(
    <SeeItAs
      root="/tenants/t1/workspaces/w1"
      table="orders"
      usersPath="/tenants/t1/end-users"
      groupsPaths={{ endUsers: "/tenants/t1/end-groups", members: "/tenants/t1/groups" }}
      columns={[{ name: "note", type: "text" }]}
    />,
  );
  const box = await screen.findByRole("combobox", { name: "See it as a group" });
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /Crew/ }));
  await screen.findByText(/1,355 rows in all/);
  expect(screen.getAllByText(/first 20/)).toHaveLength(1);
  vi.unstubAllGlobals();
}, 30_000);

test("a rule can read a column of the row a reference points to, offered under the reference (#274)", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    const url = new URL(address, "http://x");
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/tables/clinics") {
      return new Response(
        JSON.stringify({
          name: "clinics",
          columns: [
            { name: "code", type: "text", status: "active" },
            { name: "opened", type: "date", status: "active" },
            { name: "old_code", type: "text", status: "retired" },
          ],
        }),
      );
    }
    return new Response(JSON.stringify({ title: "Not found" }), { status: 404 });
  });
  const saved: Policy[] = [];
  show(
    <RowRulesEditor
      policy={{ type: "rules", rules: [{ allow: "all", when: { column: "name", in: "groups" } }] }}
      columns={[
        { name: "name", type: "text" },
        { name: "clinic", type: "reference", references: "clinics" },
        { name: "client", type: "reference", references: "clients" },
      ]}
      root="/tenants/t1/workspaces/w1"
      onSave={async (policy) => void saved.push(policy)}
    />,
  );
  const select = () => screen.getByLabelText("Column") as HTMLSelectElement;
  const offered = () => [...select().options].map((one) => one.value);
  expect(screen.getByText(/Loading the columns of the tables/)).toBeTruthy();
  // The clinic's columns, under the reference; a date or a retired column is not offered. The
  // clients could not be read, and that is said.
  await waitFor(() => expect(offered()).toContain("clinic.code"));
  expect(offered()).toEqual(["", "name", "clinic.code"]);
  expect(select().querySelector("optgroup")?.label).toBe("Through clinic, a row of clinics");
  expect(screen.getByText(/The columns of clients could not be read/)).toBeTruthy();
  fireEvent.change(select(), { target: { value: "clinic.code" } });
  // The rule says in words that it reads through the reference.
  expect(
    screen.getByText(
      "People in the group named in the code of its clinic may read and change the row.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save who sees rows" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    type: "rules",
    rules: [{ allow: "all", when: { column: "clinic.code", in: "groups" } }],
  });
  vi.unstubAllGlobals();
}, 30_000);

test("a rule through a reference is said in words", () => {
  expect(
    ruleText({
      allow: "read",
      when: { column: "client.code", equals: { attribute: "client_id" } },
    }),
  ).toBe("People whose client_id is in the code of its client may read the row.");
  expect(
    ruleText({
      allow: "read",
      when: { column: "pet.client.code", equals: { attribute: "client_id" } },
    }),
  ).toBe("People whose client_id is in the code of the client of its pet may read the row.");
});

test("a rule can follow two references, offered under the second (#281)", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    const url = new URL(address, "http://x");
    asked.push(url.pathname);
    const table = (name: string, columns: unknown[]) =>
      new Response(JSON.stringify({ name, columns }));
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/tables/pets") {
      return table("pets", [
        { name: "name", type: "text", status: "active" },
        { name: "client", type: "reference", references: "clients", status: "active" },
        { name: "born", type: "date", status: "active" },
      ]);
    }
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/tables/clients") {
      return table("clients", [
        { name: "code", type: "text", status: "active" },
        { name: "owner", type: "uuid", status: "active" },
        { name: "vip", type: "boolean", status: "active" },
        { name: "home", type: "reference", references: "clinics", status: "active" },
      ]);
    }
    return new Response(JSON.stringify({ title: "Not found" }), { status: 404 });
  });
  const saved: Policy[] = [];
  show(
    <RowRulesEditor
      policy={{
        type: "rules",
        rules: [{ allow: "read", when: { column: "pet.name", equals: { attribute: "x" } } }],
      }}
      columns={[
        { name: "reason", type: "text" },
        { name: "pet", type: "reference", references: "pets" },
      ]}
      root="/tenants/t1/workspaces/w1"
      onSave={async (policy) => void saved.push(policy)}
    />,
  );
  const select = () => screen.getByLabelText("Column") as HTMLSelectElement;
  const offered = () => [...select().options].map((one) => one.value);
  // The pets, then the clients their reference points to. Not a third step: the clinics are
  // never asked for.
  await waitFor(() => expect(offered()).toContain("pet.client.code"));
  expect(offered()).toEqual(["", "reason", "pet.name", "pet.client.code", "pet.client.owner"]);
  expect([...select().querySelectorAll("optgroup")].map((one) => one.label)).toEqual([
    "Through pet, a row of pets",
    "Through pet, then its client, a row of clients",
  ]);
  expect(asked.some((one) => one.endsWith("/tables/clinics"))).toBe(false);
  fireEvent.change(select(), { target: { value: "pet.client.code" } });
  expect(
    screen.getByText("People whose x is in the code of the client of its pet may read the row."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save who sees rows" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    type: "rules",
    rules: [{ allow: "read", when: { column: "pet.client.code", equals: { attribute: "x" } } }],
  });
  vi.unstubAllGlobals();
}, 30_000);

test("See it as names a referenced row by its display and an enum value by its label", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    const url = new URL(address, "http://x");
    if (url.pathname === "/api/v1/tenants/t1/end-users")
      return new Response(
        JSON.stringify({
          items: [{ id: "u1", email: "george@x.test", name: "George", groups: [] }],
          nextCursor: null,
        }),
      );
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/rows/visit_requests")
      return new Response(
        JSON.stringify({
          items: [{ id: "r1", pet: "p1", clinic: "northside" }],
          nextCursor: null,
          expanded: { pet: { p1: "Willow (George Lewis)" } },
        }),
      );
    return new Response(JSON.stringify({ items: [] }));
  });
  show(
    <SeeItAs
      root="/tenants/t1/workspaces/w1"
      table="visit_requests"
      usersPath="/tenants/t1/end-users"
      columns={[
        { name: "pet", type: "reference", references: "pets" },
        { name: "clinic", type: "enum", values: [{ value: "northside", label: "Northside" }] },
      ]}
    />,
  );
  const box = await screen.findByRole("combobox", { name: "See it as" });
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /george@x.test/ }));
  await screen.findByText("Willow (George Lewis)");
  expect(screen.getByText("Northside")).toBeTruthy();
  expect(asked.some((one) => one.includes("expand=pet"))).toBe(true);
  vi.unstubAllGlobals();
}, 30_000);

test("a rule's Attribute lists the names people have, narrows as typed, and keeps a new one with a warning (#297)", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    const url = new URL(address, "http://x");
    asked.push(url.pathname);
    if (url.pathname === "/api/v1/tenants/t1/workspaces/w1/attribute-names") {
      return new Response(
        JSON.stringify({
          items: [
            { name: "client_id", count: 4 },
            { name: "email", count: 4, builtIn: true },
            { name: "clinic", count: 1 },
          ],
        }),
      );
    }
    return new Response("{}", { status: 404 });
  });
  const saved: Policy[] = [];
  show(
    <RowRulesEditor
      root="/tenants/t1/workspaces/w1"
      policy={{ type: "rules", rules: [{ allow: "read", when: { everyone: true } }] }}
      columns={columns}
      onSave={async (policy) => void saved.push(policy)}
    />,
  );
  // Nothing is read until a rule matches an attribute.
  expect(asked.some((path) => path.endsWith("attribute-names"))).toBe(false);
  fireEvent.change(screen.getByLabelText("Who"), { target: { value: "attribute" } });
  const box = screen.getByLabelText("Attribute");
  fireEvent.keyDown(box, { key: "ArrowDown" });
  // Listed before anything is typed, the most carried first, with how many people carry each.
  await waitFor(() =>
    expect(screen.getAllByRole("option").map((one) => one.textContent)).toEqual([
      "client_id4 people",
      "email (built in)email4 people",
      "clinic1 person",
    ]),
  );
  fireEvent.change(box, { target: { value: "cli" } });
  await waitFor(() =>
    expect(screen.getAllByRole("option").map((one) => one.textContent)).toEqual([
      "client_id4 people",
      "clinic1 person",
    ]),
  );
  fireEvent.change(box, { target: { value: "client_id" } });
  await screen.findByText("4 people have client_id.");
  // A misspelt or new name is kept, and said in words before it is saved.
  fireEvent.change(box, { target: { value: "clientid" } });
  await screen.findByText(
    "No one has the attribute clientid yet. The rule lets no one in by it until someone does.",
  );
  fireEvent.keyDown(box, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Save who sees rows" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    type: "rules",
    rules: [{ allow: "read", when: { column: "number", equals: { attribute: "clientid" } } }],
  });
  vi.unstubAllGlobals();
}, 30_000);

test("a rule's Attribute says when the names could not be read, and still takes one (#297)", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ message: "No." }), { status: 403 }),
  );
  show(
    <RowRulesEditor
      root="/tenants/t1/workspaces/w1"
      policy={{
        type: "rules",
        rules: [{ allow: "read", when: { column: "number", equals: { attribute: "client_id" } } }],
      }}
      columns={columns}
      onSave={async () => {}}
    />,
  );
  await screen.findByText(
    "The attribute names people have could not be read, so this one is not checked.",
  );
  fireEvent.keyDown(screen.getByLabelText("Attribute"), { key: "ArrowDown" });
  await screen.findByText("The attribute names could not be read. Type a name.");
  vi.unstubAllGlobals();
}, 30_000);
