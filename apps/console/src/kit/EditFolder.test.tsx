// @vitest-environment happy-dom

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Menu } from "@volvel/ui";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { EditFolder, orderEntries, orderTabs, removesFile } from "./EditFolder.tsx";
import { useFolderActions } from "./FolderActions.tsx";
import { newIn } from "./FolderTable.tsx";
import { kindOfNoun } from "./folderKinds.ts";
import { type FolderInfo, orderWithin } from "./folderTree.ts";

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const billing: FolderInfo = {
  path: "billing",
  name: "billing",
  parent: "",
  title: "Billing",
  description: "Invoices and the exam fee.",
  icon: "receipt",
  order: ["chase-one", "weekly", "create-invoice", "record-payment", "rates"],
  key: "k1",
  keptIn: "console",
  draft: false,
  kinds: {
    script: { here: 3, total: 3, draftsHere: 0, draftsTotal: 0 },
    flow: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
    variable: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
  },
};

const inside = {
  folders: [],
  items: [
    { kind: "script", path: "billing/chase-one" },
    { kind: "flow", path: "billing/weekly" },
    { kind: "script", path: "billing/create-invoice" },
    { kind: "script", path: "billing/record-payment" },
    { kind: "variable", path: "billing/rates" },
  ],
};

let sent: { method: string; address: string; body: unknown }[] = [];
beforeEach(() => {
  sent = [];
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      sent.push({ method, address, body: JSON.parse(String(init?.body)) });
      return Response.json({ revision: 1 });
    }
    const path = address.split("?")[0];
    if (path?.startsWith(`${api}/drafts/`)) {
      return Response.json({ error: { message: "No draft" } }, { status: 404 });
    }
    if (path === `${api}/folders/billing`) return Response.json(inside);
    return Response.json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a folder's order: the order's names first, then the rest; a tab for each kind with its count", () => {
  const entries = orderEntries({ folders: [{ name: "old" }], items: inside.items }, [
    "weekly",
    "chase-one",
  ]);
  expect(entries.map((one) => one.name)).toEqual([
    "weekly",
    "chase-one",
    "old",
    "create-invoice",
    "record-payment",
    "rates",
  ]);
  expect(orderTabs(entries)).toEqual([
    { value: "all", count: 6 },
    { value: "flow", count: 1 },
    { value: "script", count: 3 },
    { value: "variable", count: 1 },
  ]);
});

test("ordering one kind moves only its names; the others keep their places", () => {
  expect(
    orderWithin(
      ["chase-one", "weekly", "create-invoice", "record-payment", "rates"],
      ["create-invoice", "chase-one", "record-payment"],
    ),
  ).toEqual(["create-invoice", "weekly", "chase-one", "record-payment", "rates"]);
});

test("a save deletes the file only when it clears the title, description and icon there were", () => {
  const cleared = { title: " ", description: "", icon: null };
  expect(removesFile(billing, cleared)).toBe(true);
  expect(removesFile(billing, { ...cleared, icon: "receipt" })).toBe(false);
  expect(removesFile({ title: null, description: null, icon: null }, cleared)).toBe(false);
});

test("New … in a folder says the folder: from a screen's New … here", () => {
  expect(newIn("New script here", "Billing")).toBe("New script in Billing");
  expect(newIn("Declare source", "Billing")).toBe("Declare source in Billing");
  expect(kindOfNoun("script")).toBe("script");
  expect(kindOfNoun("data source")).toBe("data_source");
  expect(kindOfNoun("extension")).toBeUndefined();
});

function Actions({ folder }: { folder: FolderInfo }) {
  const actions = useFolderActions({ root, link, onChanged: () => undefined });
  return (
    <>
      <Menu label="More" items={actions.menu(folder, [], "script")} wide />
      {actions.dialogs}
    </>
  );
}

test("Edit folder opens a side panel on its list's kind; ordering scripts keeps the flow and variable in place (#859)", async () => {
  show(<Actions folder={billing} />);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Edit folder/ }));
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getByRole("heading").textContent).toBe("Billingbilling/");
  expect(within(panel).getByTestId("edit-folder-file").textContent).toBe(
    "Saved to the draft of billing/folder.yaml",
  );
  // The tabs say how many of each kind; the list's own kind is chosen first.
  await within(panel).findByRole("radio", { name: /Scripts/ });
  const tabs = within(panel)
    .getAllByRole("radio")
    .map((one) => [one.closest("label")?.textContent, (one as HTMLInputElement).checked]);
  expect(tabs).toEqual([
    ["All5", false],
    ["Flows1", false],
    ["Scripts3", true],
    ["Variables1", false],
  ]);
  const list = within(panel).getByRole("list", { name: /scripts in billing/ });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((one) => one.textContent),
  ).toEqual(["chase-onescript", "create-invoicescript", "record-paymentscript"]);
  const handle = within(list).getByRole("button", { name: /^Reorder chase-one/ });
  fireEvent.keyDown(handle, { key: "ArrowDown", altKey: true });
  await waitFor(() =>
    expect(within(list).getAllByRole("listitem")[0]?.textContent).toBe("create-invoicescript"),
  );
  fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "PUT",
      address: `${api}/drafts/billing/folder`,
      body: expect.objectContaining({
        title: "Billing",
        body: {
          description: "Invoices and the exam fee.",
          icon: "receipt",
          order: ["create-invoice", "weekly", "chase-one", "record-payment", "rates"],
        },
      }),
    }),
  );
});

test("Sort A–Z sorts the tab; All orders the whole list", async () => {
  show(
    <EditFolder
      open
      root={root}
      folder={billing}
      onClose={() => undefined}
      onSaved={() => undefined}
    />,
  );
  const panel = await screen.findByRole("dialog");
  const list = await within(panel).findByRole("list", { name: /everything in billing/ });
  fireEvent.click(within(panel).getByRole("button", { name: "Sort A–Z" }));
  await waitFor(() =>
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((one) => one.textContent),
    ).toEqual([
      "chase-onescript",
      "create-invoicescript",
      "ratesvariable",
      "record-paymentscript",
      "weeklyflow",
    ]),
  );
});

test("clearing the title and description of a folder with no icon deletes folder.yaml on Save, and says so first (#859)", async () => {
  const saved = vi.fn();
  show(
    <EditFolder
      open
      root={root}
      folder={{ ...billing, icon: null }}
      onClose={() => undefined}
      onSaved={saved}
    />,
  );
  const panel = await screen.findByRole("dialog");
  fireEvent.change(within(panel).getByLabelText(/Title/), { target: { value: "" } });
  expect(within(panel).getByTestId("edit-folder-file").textContent).toBe(
    "Saved to the draft of billing/folder.yaml",
  );
  fireEvent.change(within(panel).getByLabelText(/Description/), { target: { value: "" } });
  expect(within(panel).getByTestId("edit-folder-file").textContent).toBe(
    "Saving deletes billing/folder.yaml, and its order with it.",
  );
  fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "POST",
      address: `${api}/drafts/batch`,
      body: { changes: [{ path: "billing/folder", kind: "folder", deleted: true }] },
    }),
  );
  expect(saved).toHaveBeenCalled();
});

test("closing with unsaved changes asks first", async () => {
  const closed = vi.fn();
  show(<EditFolder open root={root} folder={billing} onClose={closed} onSaved={() => undefined} />);
  const panel = await screen.findByRole("dialog");
  fireEvent.change(within(panel).getByLabelText(/Title/), { target: { value: "Money" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
  const question = await screen.findByRole("dialog", { name: "Close without saving?" });
  fireEvent.click(within(question).getByRole("button", { name: "Stay" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Close without saving?" })).toBeNull(),
  );
  expect(closed).not.toHaveBeenCalled();
  fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
  fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(closed).toHaveBeenCalled());
});
