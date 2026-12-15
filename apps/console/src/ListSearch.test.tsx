// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ListScreen } from "./ListScreen.tsx";
import { Scripts } from "./screens/Execution.tsx";
import { TriggersWorkbench } from "./screens/Operate.tsx";
import { show } from "./testing.tsx";

// Scripts, Triggers and Resources have a search box of their own (#734): typing filters, the
// address keeps it, a search that finds nothing says so with Clear, and Esc clears it.

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";

const script = (path: string, description: string) => ({
  path,
  description,
  lastRun: null,
  failedInARow: 0,
  ownership: "repository",
  draft: false,
  deployed: true,
  retries: 0,
  uses: { connections: [], secrets: [], variables: [], tables: [] },
});
const trigger = (path: string, type: string, script: string, targetKind: "script" | "flow") => ({
  path,
  node: "",
  type,
  script,
  targetKind,
  event: type === "event" ? "invoice/paid" : null,
  enabled: true,
  cron: type === "schedule" ? "0 * * * *" : null,
  timezone: "UTC",
  nextFireAt: null,
  lastFiredAt: null,
  url: null,
  paused: null,
  lastRun: null,
  lastRefusal: null,
});
const resource = (path: string, kind: string) => ({
  id: `${kind}:${path}`,
  path,
  key: path,
  kind,
  title: null,
  ownership: "repository",
  definedIn: null,
  version: 1,
  updatedAt: "2026-12-01T00:00:00.000Z",
});

const ITEMS: Record<string, unknown[]> = {
  scripts: [
    script("reminders/send", "Texts every owner whose pet has a visit tomorrow"),
    script("invoices/export", "Writes the month's invoices to a file"),
    script("inventory/count", "Counts the stock"),
  ],
  triggers: [
    trigger("reminders/hourly", "schedule", "reminders/send", "script"),
    trigger("invoices/paid", "event", "billing/chase-unpaid", "flow"),
    trigger("intake/form", "webhook", "registrations/new-client", "flow"),
  ],
  resources: [
    resource("reminders/send", "script"),
    resource("billing/chase-unpaid", "flow"),
    resource("reminders/lead-hours", "variable"),
    resource("stripe", "connection"),
  ],
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string) => {
    const path = (address.split("?")[0] as string).split("/").at(-1) as string;
    return Response.json({ items: ITEMS[path] ?? [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

const box = (name: string) => screen.getByRole("searchbox", { name });
const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
const query = () => new URLSearchParams(location.search).get("q");

test("Scripts: a typo finds a script by path or description, and the address keeps it", async () => {
  show(<Scripts root={root} link={link} editable />);
  await screen.findByRole("link", { name: "send" });
  type("Find a script", "invoce");
  expect(screen.getByRole("link", { name: "export" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "send" })).toBeNull();
  expect(screen.getByText("1 of 3")).toBeTruthy();
  expect(query()).toBe("invoce");
  // By its description.
  type("Find a script", "stock");
  expect(screen.getByRole("link", { name: "count" })).toBeTruthy();
  // The box is the one `/` puts the cursor in.
  expect(box("Find a script").hasAttribute("data-search")).toBe(true);
});

test("Scripts: a search kept in the address is there after a reload, and nothing found says so", async () => {
  history.replaceState(null, "", "/?q=zzqq");
  show(<Scripts root={root} link={link} editable />);
  expect(await screen.findByText("No scripts match “zzqq”")).toBeTruthy();
  expect((box("Find a script") as HTMLInputElement).value).toBe("zzqq");
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(await screen.findByRole("link", { name: "send" })).toBeTruthy();
  expect(query()).toBeNull();
});

test("Scripts: Esc in the box clears it", async () => {
  show(<Scripts root={root} link={link} editable />);
  await screen.findByRole("link", { name: "send" });
  type("Find a script", "invoices");
  fireEvent.keyDown(box("Find a script"), { key: "Escape" });
  expect((box("Find a script") as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("link", { name: "send" })).toBeTruthy();
});

test("Triggers: found by name, by what they start and by their kind", async () => {
  show(<TriggersWorkbench root={root} link={link} workspacePaused={false} production={false} />);
  // In its folder, a trigger shows its own name, its path in its tooltip (#858).
  await screen.findByTitle("reminders/hourly");
  type("Find a trigger", "chase unpaid");
  expect(screen.getByTitle("invoices/paid")).toBeTruthy();
  expect(screen.queryByTitle("reminders/hourly")).toBeNull();
  type("Find a trigger", "webhok");
  expect(screen.getByTitle("intake/form")).toBeTruthy();
  expect(screen.queryByTitle("invoices/paid")).toBeNull();
  type("Find a trigger", "zzqq");
  expect(screen.getByText("No triggers match “zzqq”")).toBeTruthy();
  expect(query()).toBe("zzqq");
});

function Resources() {
  return (
    <ListScreen<ReturnType<typeof resource>>
      title="Resources"
      path={`${root}/resources`}
      rowKey={(row) => row.id}
      columns={[
        { header: "Path", cell: (row) => row.path },
        { header: "Kind", cell: (row) => row.kind },
      ]}
      empty={{ title: "No resources yet" }}
      search={{
        label: "Find a resource",
        placeholder: "Find by path, kind or key",
        noun: "resources",
        fields: ["path", "kind", "key"],
      }}
      chips={{ label: "Kind", param: "kind", of: (row) => row.kind }}
    />
  );
}

test("Resources: found by path or kind, and narrowed to one kind by its chip", async () => {
  show(<Resources />);
  await screen.findByText("stripe");
  type("Find a resource", "remindrs");
  expect(screen.getByText("reminders/send")).toBeTruthy();
  expect(screen.getByText("reminders/lead-hours")).toBeTruthy();
  expect(screen.queryByText("stripe")).toBeNull();
  // A chip for each kind there is, which narrows what the search found.
  fireEvent.click(screen.getByRole("radio", { name: /variable/ }));
  expect(new URLSearchParams(location.search).get("kind")).toBe("variable");
  expect(screen.queryByText("reminders/send")).toBeNull();
  expect(screen.getByText("reminders/lead-hours")).toBeTruthy();
  // By kind.
  fireEvent.click(screen.getByRole("radio", { name: /All/ }));
  type("Find a resource", "connection");
  expect(screen.getByText("stripe")).toBeTruthy();
  type("Find a resource", "zzqq");
  expect(screen.getByText("No resources match “zzqq”")).toBeTruthy();
});
