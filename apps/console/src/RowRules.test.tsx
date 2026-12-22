// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type Policy,
  policyText,
  RowRulesEditor,
  ruleStarts,
  ruleText,
  SeeItAs,
  untestable,
} from "./screens/RowRules.tsx";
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

/** The values a select offers, and the ones it offers grayed. */
const offered = (select: HTMLSelectElement) =>
  [...select.options].filter((one) => !one.disabled).map((one) => one.value);
const grayed = (select: HTMLSelectElement) =>
  [...select.options].filter((one) => one.disabled).map((one) => one.textContent);

test("a policy and a rule are each said in words", () => {
  expect(policyText({ type: "open" })).toBe("Everyone with access");
  expect(policyText({ type: "owner", column: "owner_id" })).toBe(
    "Each person sees their own rows (owner_id)",
  );
  expect(policyText({ type: "rules", rules: [{ allow: "read", when: { everyone: true } }] })).toBe(
    "By 1 rule",
  );
  expect(policyText({ type: "rules", rules: [] })).toBe("Only the all-rows permission");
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

test("a table's ways are cards, and a rule is one sentence with blanks that follow the column's type", async () => {
  const saved: Policy[] = [];
  render(
    <RowRulesEditor
      policy={{ type: "open" }}
      columns={columns}
      onSave={async (policy) => void saved.push(policy)}
    />,
  );
  // A table has its owner card, and no "all-rows only": its rules hold at least one.
  expect(screen.getAllByRole("radio").map((one) => one.closest("label")?.textContent)).toEqual([
    "Anyone who can read dataEvery row, to everyone with data:read.",
    "Each person their own rowsA column names who owns each row.",
    "Rules decideA person sees and changes the rows a rule lets them.",
  ]);
  fireEvent.click(screen.getByRole("radio", { name: /Rules decide/ }));
  // No rule yet, and nothing to save.
  expect(screen.getByText(/No rule yet/)).toBeTruthy();
  const save = screen.getByRole("button", { name: "Save who sees rows" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Rule" }));
  const column = screen.getByLabelText("Rule 1: column") as HTMLSelectElement;
  // Every column is listed; one no rule can test is grayed, with why (F12).
  expect(offered(column)).toEqual(["number", "team", "assignee", "total", "clinic"]);
  expect(grayed(column)).toEqual([
    "paid — a yes-or-no: a rule tests text, IDs, whole numbers or choices",
  ]);
  // It starts as the likeliest rule: a group-like column "is one of their groups".
  expect(column.value).toBe("team");
  expect((screen.getByLabelText("Rule 1: what it compares with") as HTMLSelectElement).value).toBe(
    "groups",
  );
  fireEvent.change(column, { target: { value: "team" } });
  // "equal to" offers their email and them; a whole number only "equal to" an attribute.
  fireEvent.change(screen.getByLabelText("Rule 1: how it compares"), {
    target: { value: "equal" },
  });
  const value = screen.getByLabelText("Rule 1: what it compares with") as HTMLSelectElement;
  expect(offered(value)).toEqual(["attr:email", "attr:", "principal"]);
  fireEvent.change(column, { target: { value: "total" } });
  expect(screen.queryByLabelText("Rule 1: how it compares")).toBeNull();
  expect(
    offered(screen.getByLabelText("Rule 1: what it compares with") as HTMLSelectElement),
  ).toEqual(["attr:email", "attr:"]);
  fireEvent.change(screen.getByLabelText("Rule 1: what it lets them do"), {
    target: { value: "all" },
  });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    type: "rules",
    rules: [{ allow: "all", when: { column: "total", equals: { attribute: "email" } } }],
  });
  // Said once the save has ended, which is after it was asked for.
  expect(await screen.findByText("Saved. It applies from the next request.")).toBeTruthy();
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

test("a model's rules: three cards, all-rows only as no rule, and leaving Rules decide says the rules go (POLISH-012)", () => {
  const told: Policy[] = [];
  render(
    <RowRulesEditor
      policy={{ type: "rules", rules: [{ allow: "read", when: { column: "team", in: "groups" } }] }}
      columns={columns}
      readsOnly
      onChange={(policy) => told.push(policy)}
    />,
  );
  expect(screen.getAllByRole("radio").map((one) => one.closest("label")?.textContent)).toEqual([
    "Anyone who can read dataEvery row, to everyone with data:read.",
    "Rules decideA reader sees the rows a rule lets them.",
    "Only the all-rows permissionNobody else sees any row.",
  ]);
  // A reader only reads: there is no "and may" blank.
  expect(screen.queryByLabelText("Rule 1: what it lets them do")).toBeNull();
  expect(screen.getByText(/A reader sees a row when its/)).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /Only the all-rows permission/ }));
  expect(told.at(-1)).toEqual({ type: "rules", rules: [] });
  expect(
    screen.getByText("Its 1 rule is left out of the draft. Choose Rules decide to put it back."),
  ).toBeTruthy();
  // Back to Rules decide, the rule is still there.
  fireEvent.click(screen.getByRole("radio", { name: /Rules decide/ }));
  expect(told.at(-1)).toEqual({
    type: "rules",
    rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
  });
});

test("a rule's ⋯ duplicates it and removes it, and a removal can be undone", async () => {
  const told: Policy[] = [];
  show(
    <RowRulesEditor
      policy={{ type: "rules", rules: [{ allow: "read", when: { column: "team", in: "groups" } }] }}
      columns={columns}
      readsOnly
      onChange={(policy) => told.push(policy)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "More for rule 1" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  await waitFor(() => expect(screen.getByLabelText("Rule 2: column")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "More for rule 2" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  fireEvent.click(screen.getByRole("button", { name: "More for rule 1" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  await waitFor(() =>
    expect(screen.getByText(/No rule yet: nobody but the all-rows/)).toBeTruthy(),
  );
  expect(told.at(-1)).toEqual({ type: "rules", rules: [] });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(told.at(-1)).toEqual({
    type: "rules",
    rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
  });
});

test("a rule naming a column the table does not have says so on its row, with the fix", () => {
  const told: Policy[] = [];
  render(
    <RowRulesEditor
      policy={{ type: "rules", rules: [{ allow: "read", when: { column: "tema", in: "groups" } }] }}
      columns={columns}
      readsOnly
      onChange={(policy) => told.push(policy)}
      problemsAt={(index) => (index === 0 ? ["The check says so too."] : [])}
    />,
  );
  expect(screen.getByText("tema is not a column of this table. Did you mean team?")).toBeTruthy();
  expect(screen.getByText("The check says so too.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use team" }));
  expect(told.at(-1)).toEqual({
    type: "rules",
    rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
  });
  expect(screen.queryByText(/is not a column of this table/)).toBeNull();
});

test("rules to start from are built from the table's columns, and only ones that can work here", () => {
  const choices = [
    { value: "vet_email", type: "text" },
    { value: "clinic", type: "text" },
    { value: "status", type: "enum" },
    { value: "owner_id", type: "uuid" },
    { value: "amount", type: "number", reason: untestable("number") as string },
  ];
  expect(ruleStarts(choices, []).map((one) => one.label)).toEqual([
    "vet_email is their email",
    "clinic is one of their groups",
    "owner_id is them",
  ]);
  // One the table already has is not offered again; a status is never compared with a value.
  expect(
    ruleStarts(choices, [{ allow: "read", when: { column: "clinic", in: "groups" } }]).map(
      (one) => one.label,
    ),
  ).toEqual(["vet_email is their email", "owner_id is them"]);
  expect(ruleStarts([{ value: "status", type: "enum" }], [])).toEqual([]);

  const told: Policy[] = [];
  render(
    <RowRulesEditor
      policy={{ type: "rules", rules: [] }}
      columns={[
        { name: "day", type: "date" },
        { name: "clinic", type: "text" },
      ]}
      readsOnly
      onChange={(policy) => told.push(policy)}
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: /Rules decide/ }));
  const starts = screen.getByText("or start from").parentElement as HTMLElement;
  fireEvent.click(within(starts).getByRole("button", { name: "clinic is one of their groups" }));
  expect(told.at(-1)).toEqual({
    type: "rules",
    rules: [{ allow: "read", when: { column: "clinic", in: "groups" } }],
  });
  expect(screen.queryByText("or start from")).toBeNull();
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
  // People and groups are one list: the same picker as a model's Check as (POLISH-002).
  const box = await screen.findByRole("combobox", { name: "See it as" });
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
  const select = () => screen.getByLabelText("Rule 1: column") as HTMLSelectElement;
  expect(screen.getByText(/Loading the columns of the tables/)).toBeTruthy();
  // The clinic's columns, under the reference; a date is grayed, a retired column not listed.
  // The clients could not be read, and that is said.
  await waitFor(() => expect(offered(select())).toContain("clinic.code"));
  expect(offered(select())).toEqual(["name", "clinic.code"]);
  expect(select().querySelector("optgroup")?.label).toBe("Through clinic, a row of clinics");
  expect(grayed(select())).toContain(
    "clinic.opened — a date: a rule tests text, IDs, whole numbers or choices",
  );
  expect(screen.getByText(/The columns of clients could not be read/)).toBeTruthy();
  fireEvent.change(select(), { target: { value: "clinic.code" } });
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
    if (url.pathname.endsWith("/attribute-names")) {
      return new Response(JSON.stringify({ items: [{ name: "x", count: 2 }] }));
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
  const select = () => screen.getByLabelText("Rule 1: column") as HTMLSelectElement;
  // The pets, then the clients their reference points to. Not a third step: the clinics are
  // never asked for.
  await waitFor(() => expect(offered(select())).toContain("pet.client.code"));
  expect(offered(select())).toEqual(["reason", "pet.name", "pet.client.code", "pet.client.owner"]);
  expect([...select().querySelectorAll("optgroup")].map((one) => one.label)).toEqual([
    "Through pet, a row of pets",
    "Through pet, then its client, a row of clients",
  ]);
  expect(asked.some((one) => one.endsWith("/tables/clinics"))).toBe(false);
  fireEvent.change(select(), { target: { value: "pet.client.code" } });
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

test("a rule's value lists the attributes people have, and another is typed with a warning when no one has it (#297)", async () => {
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
  // A rule for everyone reads as one; nothing is read until a rule may compare an attribute.
  expect(screen.getByText("A person sees every row.")).toBeTruthy();
  expect(asked.some((path) => path.endsWith("attribute-names"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Rule" }));
  fireEvent.change(screen.getByLabelText("Rule 2: how it compares"), {
    target: { value: "equal" },
  });
  const value = () => screen.getByLabelText("Rule 2: what it compares with") as HTMLSelectElement;
  await waitFor(() => expect(offered(value())).toContain("attr:client_id"));
  expect(offered(value())).toEqual([
    "attr:email",
    "attr:client_id",
    "attr:clinic",
    "attr:",
    "principal",
  ]);
  fireEvent.change(value(), { target: { value: "attr:" } });
  const box = screen.getByLabelText("Attribute");
  // An attribute with no name yet cannot be saved.
  expect(
    (screen.getByRole("button", { name: "Save who sees rows" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.change(box, { target: { value: "clientid" } });
  await screen.findByText(
    "No one has the attribute clientid yet. The rule lets no one in by it until someone does.",
  );
  const save = screen.getByRole("button", { name: "Save who sees rows" }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    type: "rules",
    rules: [
      { allow: "read", when: { everyone: true } },
      { allow: "read", when: { column: "team", equals: { attribute: "clientid" } } },
    ],
  });
  vi.unstubAllGlobals();
}, 30_000);

test("a rule's attribute says when the names could not be read, and is still kept (#297)", async () => {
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
  expect((screen.getByLabelText("Rule 1: what it compares with") as HTMLSelectElement).value).toBe(
    "attr:client_id",
  );
  vi.unstubAllGlobals();
}, 30_000);
