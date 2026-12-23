// @vitest-environment happy-dom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  DeleteTenantButton,
  Promotion,
  TenantExport,
  TenantImport,
  WorkspaceControls,
  WorkspaceSettings,
  type WorkspaceSummary,
} from "./screens/Environments.tsx";
import { answer, show } from "./testing.tsx";

configure({ asyncUtilTimeout: 5000 });

const base = "/tenants/t1";
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[];
let routes: Record<string, (body: unknown) => [number, unknown]>;

const dev: WorkspaceSummary = {
  id: "w-dev",
  slug: "dev",
  name: "Dev",
  type: "dev",
  linkedWorkspaceId: "w-main",
  triggersPaused: false,
};
const main: WorkspaceSummary = {
  ...dev,
  id: "w-main",
  slug: "main",
  name: "Main",
  type: "production",
  linkedWorkspaceId: null,
};

beforeEach(() => {
  calls = [];
  routes = { [`GET /api/v1${base}/workspaces`]: () => [200, { items: [dev, main] }] };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://console.test");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({
      method,
      url: `${url.pathname}${url.search}`,
      body,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    const handler = routes[`${method} ${url.pathname}`];
    const [status, reply] = handler
      ? handler(body)
      : [404, { status: 404, detail: `No mock for ${method} ${url.pathname}` }];
    return new Response(reply === null ? "" : JSON.stringify(reply), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const sent = (method: string) => calls.filter((call) => call.method === method);

test("Review and promote opens the Release screen's promote step, which is the one place that promotes (REL-11)", async () => {
  history.replaceState(null, "", "/");
  show(<Promotion base={base} workspace={dev} reload={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review and promote" }));
  expect(location.pathname).toBe("/t/t1/workspaces/w-dev/release");
  expect(location.search).toBe("?step=promote");
  // No second dialog, and nothing asked of the server.
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.filter((call) => call.url.includes("promotion"))).toHaveLength(0);
  history.replaceState(null, "", "/");
});

test("a workspace that is not linked offers no promotion, and a production workspace no panel at all", async () => {
  const { unmount } = render(
    <Promotion base={base} workspace={{ ...dev, linkedWorkspaceId: null }} reload={() => {}} />,
  );
  await screen.findByLabelText("Promotes to");
  // The workspaces it can be linked to arrive after the field itself.
  await screen.findByRole("option", { name: "Main (production)" });
  expect(screen.queryByRole("button", { name: "Review and promote" })).toBeNull();
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  fireEvent.change(screen.getByLabelText("Promotes to"), { target: { value: "w-main" } });
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ linkedWorkspaceId: "w-main" }));
  unmount();
  const { container } = show(<Promotion base={base} workspace={main} reload={() => {}} />);
  expect(container.textContent).toBe("");
});

test("triggers are paused and resumed, and a production workspace says what deleting it needs", async () => {
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  const reload = vi.fn();
  const { rerender } = render(
    <WorkspaceControls base={base} tenantId="t1" workspace={dev} reload={reload} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Pause triggers" }));
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ triggersPaused: true }));
  expect(reload).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Delete workspace" })).toBeTruthy();

  rerender(
    <WorkspaceControls
      base={base}
      tenantId="t1"
      workspace={{ ...dev, triggersPaused: true }}
      reload={reload}
    />,
  );
  expect(screen.getByText("Triggers are paused")).toBeTruthy();
  expect(screen.getByText(/No schedule, webhook or event starts anything/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Resume triggers" }));
  await waitFor(() => expect(sent("PATCH")[1]?.body).toEqual({ triggersPaused: false }));

  rerender(<WorkspaceControls base={base} tenantId="t1" workspace={main} reload={reload} />);
  // A production workspace can be deleted too, by whoever was given the permission for it,
  // and the row says that nobody has it until then.
  expect(screen.getByRole("button", { name: "Delete workspace" })).toBeTruthy();
  expect(screen.getByText(/no role has until it\s+is added to one by name/)).toBeTruthy();
});

test("cloning asks about data and safety, and says what the copy can reach", async () => {
  routes[`POST /api/v1${base}/workspaces/w-main/clones`] = () => [
    202,
    { id: "c1", workspaceId: "w-new", status: "running", error: null, report: {} },
  ];
  routes[`GET /api/v1${base}/workspace-clones/c1`] = () => [
    200,
    {
      id: "c1",
      workspaceId: "w-new",
      status: "succeeded",
      error: null,
      report: { resources: 12, rows: 340, tables: 3, files: 1, connections: 0, secrets: 0 },
    },
  ];
  show(<WorkspaceControls base={base} tenantId="t1" workspace={main} reload={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Clone workspace" }));
  const dialog = await screen.findByRole("dialog");
  // Safety is on unless someone turns it off.
  expect((screen.getByLabelText("Safety") as HTMLSelectElement).value).toBe("on");
  expect(dialog.textContent).toContain(
    "The copy gets no connections, data sources, group members or secrets until you set them up.",
  );
  fireEvent.change(screen.getByLabelText("Safety"), { target: { value: "off" } });
  expect(dialog.textContent).toContain(
    "The copy gets this workspace's connections, data sources, group members and secrets. The audit log records this.",
  );
  fireEvent.change(screen.getByLabelText("Safety"), { target: { value: "on" } });
  fireEvent.change(screen.getByLabelText("Rows and files"), { target: { value: "yes" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(sent("POST")[0]?.body).toEqual({
      name: "Main copy",
      slug: "main-copy",
      withData: true,
      safe: true,
    }),
  );
  await waitFor(
    () =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "Copied 12 resources, 340 rows in 3 tables and 1 file.",
      ),
    { timeout: 5000 },
  );
  expect(screen.getByRole("dialog").textContent).toContain(
    "it cannot reach a real system until you set it up",
  );
  expect(screen.getByRole("button", { name: "Open the copy" })).toBeTruthy();
});

const openClone = async (workspace: typeof main) => {
  show(<WorkspaceControls base={base} tenantId="t1" workspace={workspace} reload={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Clone workspace" }));
  await screen.findByRole("dialog");
  return within(screen.getByLabelText("Safety")).getByRole("option", {
    name: /^Off/,
  }) as HTMLOptionElement;
};
test("Safety cannot be turned off without each permission it needs, and the dialog says which (#928)", async () => {
  routes[`GET /api/v1${base}/workspaces/w-main/allowed`] = () => [
    200,
    { allowed: ["secret:write", "connection:write", "promotion:write"] },
  ];
  const off = await openClone(main);
  await waitFor(() => expect(off.disabled).toBe(true));
  const dialog = screen.getByRole("dialog").textContent;
  expect(dialog).toContain("To turn Safety off, you need data_source:write in Main.");
  expect(dialog).not.toContain("secret:write");
});

test("a dev workspace is copied with Safety off without the permission to promote (#928)", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev/allowed`] = () => [
    200,
    { allowed: ["secret:write", "connection:write", "data_source:write"] },
  ];
  const off = await openClone(dev);
  await waitFor(() =>
    expect(calls.some((call) => call.url.includes("/workspaces/w-dev/allowed?"))).toBe(true),
  );
  expect(off.disabled).toBe(false);
  expect(screen.getByRole("dialog").textContent).not.toContain("To turn Safety off");
});

test("a clone that failed does not offer the empty workspace as the copy (#928)", async () => {
  routes[`POST /api/v1${base}/workspaces/w-main/clones`] = () => [
    202,
    { id: "c1", workspaceId: "w-new", status: "failed", error: "It broke.", report: {} },
  ];
  await openClone(main);
  fireEvent.submit(screen.getByRole("dialog").querySelector("form") as HTMLFormElement);
  await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("It broke."));
  expect(screen.queryByRole("button", { name: "Open the copy" })).toBeNull();
  expect(screen.getByRole("dialog").textContent).toContain("Main copy is empty");
});

test("an export needs the passphrase typed twice the same", async () => {
  show(<TenantExport base={base} slug="acme" />);
  fireEvent.input(screen.getByLabelText("Passphrase"), { target: { value: "a long passphrase" } });
  fireEvent.input(screen.getByLabelText("Passphrase again"), {
    target: { value: "a long passphrasf" },
  });
  expect(screen.getByRole("alert").textContent).toBe("The two do not match.");
  expect(
    (screen.getByRole("button", { name: "Export tenant" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(sent("POST")).toHaveLength(0);
});

test("a short export passphrase is refused in words, not by the browser's bubble", async () => {
  show(<TenantExport base={base} slug="acme" />);
  fireEvent.input(screen.getByLabelText("Passphrase"), { target: { value: "too short" } });
  fireEvent.input(screen.getByLabelText("Passphrase again"), { target: { value: "too short" } });
  expect(screen.getByRole("alert").textContent).toBe("Use at least 12 characters.");
  fireEvent.click(screen.getByRole("button", { name: "Export tenant" }));
  expect(sent("POST")).toHaveLength(0);
  expect(screen.getByRole("alert").textContent).toBe("Use at least 12 characters.");
});

test("an export that the instance ends part-way says so, and downloads nothing", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => {
    const body = new ReadableStream({
      start: (stream) => stream.enqueue(new Uint8Array(100)),
      pull: (stream) => stream.error(new TypeError("network error")),
    });
    return new Response(body, { status: 200 });
  });
  show(<TenantExport base={base} slug="acme" />);
  for (const label of ["Passphrase", "Passphrase again"]) {
    fireEvent.input(screen.getByLabelText(label), { target: { value: "a long passphrase" } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Export tenant" }));
  await screen.findByText(/The export stopped before the file was complete/);
  expect(
    screen.getByText(/Read the reason in this tenant's audit log, and then export again/),
  ).toBeTruthy();
  expect(click).not.toHaveBeenCalled();
  expect(screen.queryByText(/The export was downloaded/)).toBeNull();
  click.mockRestore();
});

const inspection = {
  problem: null,
  tenant: { id: "t9", slug: "acme", name: "Acme Corp" },
  exportedAt: "2026-11-10T10:00:00Z",
  coreVersion: "1.8.0",
  migrationLevel: 44,
  levelMatches: true,
  history: true,
  workspaces: [
    { name: "Main", type: "production" },
    { name: "Dev", type: "dev" },
  ],
  rows: 32,
  members: 3,
  pendingRuns: 2,
  notCarried: ["API keys: create new ones on the instance the tenant moves to."],
  passphraseOk: null as boolean | null,
  tenantPresent: false,
  slugTaken: true,
};
const staged = (more: Partial<typeof inspection> = {}) => ({
  id: "s1",
  fileName: "acme.tar",
  sizeBytes: 4096,
  expiresAt: "2026-11-13T11:00:00Z",
  inspection: { ...inspection, ...more },
});

test("an import is uploaded and checked first, then imported with its passphrase in a header", async () => {
  routes["GET /api/v1/instance/database-locations/names"] = () => [
    200,
    { items: [{ name: "acme-db", description: "" }] },
  ];
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [201, staged()];
  routes["GET /api/v1/instance/tenant-imports/staged/s1"] = () => [
    200,
    staged({ passphraseOk: true, slugTaken: false }),
  ];
  routes["POST /api/v1/instance/tenant-imports/staged/s1/import"] = () => [
    201,
    {
      tenant: { id: "t9", slug: "acme-2", name: "Acme Corp", dataLocation: "acme-db" },
      counts: { workspace: 2, resource: 30 },
      members: { created: 2, linked: 1 },
      objects: 5,
      cancelled: { runs: 2, flowRuns: 0, pipelineRuns: 1 },
      pausedWorkspaces: 2,
      heldModels: [
        { workspace: "main", model: "sales/log" },
        { workspace: "dev", model: "sales/log" },
      ],
      notCarried: ["API keys: create new ones on the instance the tenant moves to."],
    },
  ];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);

  // What it holds, and why it cannot come in yet.
  await screen.findByText("Acme Corp");
  expect(sent("POST")[0]?.url).toBe("/api/v1/instance/tenant-imports/staged?name=acme.tar");
  expect(sent("POST")[0]?.body).toBe(file);
  expect(screen.getByText("Its slug is taken here: choose another below")).toBeTruthy();
  expect(screen.getByText("Passphrase not checked yet")).toBeTruthy();
  const importButton = () =>
    screen.getByRole("button", { name: "Import tenant" }) as HTMLButtonElement;
  expect(importButton().disabled).toBe(true);

  fireEvent.input(screen.getByLabelText("Its passphrase"), { target: { value: "лошадь " } });
  fireEvent.input(screen.getByLabelText("Slug on this instance"), { target: { value: "acme-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("The passphrase opens it");
  const check = sent("GET").find((call) =>
    call.url.startsWith("/api/v1/instance/tenant-imports/staged/"),
  );
  expect(check?.url).toBe("/api/v1/instance/tenant-imports/staged/s1?slug=acme-2");
  // Encoded, and never as it is: a browser refuses to send a header with these characters.
  const encoded = { "x-export-passphrase-encoded": encodeURIComponent("лошадь ") };
  expect(check?.headers).toEqual(encoded);
  await screen.findByRole("option", { name: "acme-db" });
  fireEvent.change(screen.getByLabelText("Where its custom tables go"), {
    target: { value: "acme-db" },
  });
  await waitFor(() => expect(importButton().disabled).toBe(false));
  fireEvent.submit(screen.getByLabelText("Its passphrase").closest("form") as HTMLFormElement);

  await screen.findByText(/was imported/);
  const call = sent("POST")[1];
  expect(call?.url).toBe(
    "/api/v1/instance/tenant-imports/staged/s1/import?slug=acme-2&dataLocation=acme-db",
  );
  expect(call?.headers).toEqual(encoded);
  const page = document.body.textContent ?? "";
  expect(page).toMatch(
    /32 rows and 5 stored objects\. Members created:\s*2\. Members linked to accounts already here:\s*1\./,
  );
  expect(page).toContain('Its custom tables are in the database location "acme-db".');
  expect(page).toContain("All 2 workspaces arrived with their triggers paused.");
  expect(page).toContain("These models do not start by themselves for the rows that came");
  expect(page).toContain("main: sales/log, dev: sales/log. Look at the rows of their tables.");
  expect(page).toContain(
    "Not finished in the export, and recorded here as canceled: 2 runs and 1 pipeline run.",
  );
  expect(page).toContain("Not carried: API keys");
});

test("an import of a tenant with no workspaces does not say All 0 workspaces arrived (P31)", async () => {
  routes["GET /api/v1/instance/database-locations/names"] = () => [200, { items: [] }];
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [201, staged()];
  routes["GET /api/v1/instance/tenant-imports/staged/s1"] = () => [
    200,
    staged({ passphraseOk: true, slugTaken: false }),
  ];
  routes["POST /api/v1/instance/tenant-imports/staged/s1/import"] = () => [
    201,
    {
      tenant: { id: "t9", slug: "acme-2", name: "Acme Corp", dataLocation: null },
      counts: {},
      members: { created: 0, linked: 0 },
      objects: 0,
      cancelled: { runs: 0, flowRuns: 0, pipelineRuns: 0 },
      pausedWorkspaces: 0,
      notCarried: [],
    },
  ];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);
  await screen.findByText("Acme Corp");
  fireEvent.input(screen.getByLabelText("Its passphrase"), { target: { value: "лошадь " } });
  fireEvent.input(screen.getByLabelText("Slug on this instance"), { target: { value: "acme-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("The passphrase opens it");
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Import tenant" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.submit(screen.getByLabelText("Its passphrase").closest("form") as HTMLFormElement);
  await screen.findByText(/was imported/);
  const page = document.body.textContent ?? "";
  expect(page).not.toContain("All 0 workspaces");
  expect(page).toContain("no workspaces");
});

test("an upload kept by another replica is said so, and asked for again", async () => {
  routes["GET /api/v1/instance/database-locations/names"] = () => [200, { items: [] }];
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [201, staged()];
  routes["GET /api/v1/instance/tenant-imports/staged/s1"] = () => [
    409,
    { status: 409, code: "staged_elsewhere", detail: "That upload is kept elsewhere." },
  ];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);
  await screen.findByText("Acme Corp");
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText(/another replica of the control plane kept it/);
  expect(screen.getByRole("button", { name: "Upload and check" })).toBeTruthy();
});

test("a workspace is renamed from its settings, saved by the bar with its other settings", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev`] = () => [200, { timeZone: "UTC" }];
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  const reload = vi.fn();
  show(<WorkspaceSettings base={base} tenantId="t1" workspace={dev} reload={reload} />);
  const field = await screen.findByLabelText("Workspace name");
  expect((field as HTMLInputElement).value).toBe("Dev");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  fireEvent.input(field, { target: { value: "Development" } });
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ name: "Development" }));
  expect(reload).toHaveBeenCalled();
});

test("a workspace cannot be given an empty name", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev`] = () => [200, { timeZone: "UTC" }];
  show(<WorkspaceSettings base={base} tenantId="t1" workspace={dev} reload={() => {}} />);
  fireEvent.input(await screen.findByLabelText("Workspace name"), { target: { value: "  " } });
  expect(await screen.findByText("A workspace needs a name.")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  expect(sent("PATCH")).toHaveLength(0);
});

test("a verdict made for another slug or passphrase does not enable the import, the check is made again, and the form starts over (INS-12)", async () => {
  routes["GET /api/v1/instance/database-locations/names"] = () => [200, { items: [] }];
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [
    201,
    staged({ passphraseOk: true, slugTaken: false }),
  ];
  let here = false;
  routes["GET /api/v1/instance/tenant-imports/staged/s1"] = () => [
    200,
    staged({ passphraseOk: true, slugTaken: false, tenantPresent: here }),
  ];
  routes["DELETE /api/v1/instance/tenant-imports/staged/s1"] = () => [204, null];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.input(screen.getByLabelText("Its passphrase"), { target: { value: "лошадь " } });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);
  await screen.findByText("Acme Corp");
  const importButton = () =>
    screen.getByRole("button", { name: "Import tenant" }) as HTMLButtonElement;
  expect(importButton().disabled).toBe(false);
  // Typing a slug makes the verdict old: the button is off at once, and the check runs by itself.
  fireEvent.input(screen.getByLabelText("Slug on this instance"), { target: { value: "other" } });
  expect(importButton().disabled).toBe(true);
  await waitFor(() =>
    expect(
      sent("GET").some((call) => call.url.endsWith("/tenant-imports/staged/s1?slug=other")),
    ).toBe(true),
  );
  await waitFor(() => expect(importButton().disabled).toBe(false));
  // The tenant is here already: the answer says so, and the button stays off.
  here = true;
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("This tenant is on this instance already");
  // INS-fix: it does not also say its slug is free beside that.
  expect(screen.queryByText("Its slug is free here")).toBeNull();
  expect(importButton().disabled).toBe(true);
  // Throwing it away leaves nothing of what was typed.
  fireEvent.click(screen.getByRole("button", { name: "Throw it away" }));
  await screen.findByRole("button", { name: "Upload and check" });
  expect((screen.getByLabelText("Its passphrase") as HTMLInputElement).value).toBe("");
});

test("a workspace whose triggers the operator paused says so, not that they are on (INS-24)", () => {
  render(
    <WorkspaceControls
      base={base}
      tenantId="t1"
      workspace={{ ...main, triggersPaused: false, pausedByInstance: true }}
      reload={() => {}}
    />,
  );
  expect(screen.getByText("Triggers are paused by the instance")).toBeTruthy();
  expect(screen.queryByText("Triggers are on")).toBeNull();
  expect(screen.getByText(/An operator has paused every trigger in this instance/)).toBeTruthy();
});

test("a tenant whose database does not answer is deleted only after a second confirmation (INS-17, D47)", async () => {
  const sentBodies: object[] = [];
  routes["POST /api/v1/tenants/t9/deletion"] = (body) => {
    sentBodies.push(body as object);
    return (body as { tablesLeftBehind?: boolean }).tablesLeftBehind
      ? [204, null]
      : [
          503,
          {
            status: 503,
            code: "data_location_unavailable",
            detail: 'The database location "acme-db" could not be reached. no route to host',
          },
        ];
  };
  const done = vi.fn();
  show(<DeleteTenantButton tenant={{ id: "t9", slug: "acme", name: "Acme Corp" }} onDone={done} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await answer("Delete tenant", "acme");
  const anyway = await screen.findByRole("button", { name: "Delete anyway" });
  const second = anyway.closest('[role="dialog"]')?.textContent ?? "";
  expect(second).toContain("could not be reached");
  // The refusal's words end in a full stop before ours begin (P31).
  expect(second).toContain("no route to host. If you go on");
  expect(second).toContain("its tables stay in that database");
  fireEvent.click(anyway);
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(sentBodies).toEqual([{ confirm: "acme" }, { confirm: "acme", tablesLeftBehind: true }]);
});

test("a workspace's run limit is set from its settings, from 1 to 1000, saved with the others (CFG-MP4)", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev`] = () => [
    200,
    { timeZone: "UTC", concurrencyLimit: 20 },
  ];
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  show(<WorkspaceSettings base={base} tenantId="t1" workspace={dev} reload={() => {}} />);
  const field = (await screen.findByLabelText("Runs at once")) as HTMLInputElement;
  await waitFor(() => expect(field.value).toBe("20"));
  fireEvent.input(field, { target: { value: "2000" } });
  expect(await screen.findByText("A whole number from 1 to 1000.")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  expect(sent("PATCH")).toHaveLength(0);
  // A click that saves nothing says why, where it is seen on a phone too.
  expect(await screen.findByText(/run limit must be a whole number from 1 to 1000/)).toBeTruthy();
  fireEvent.input(field, { target: { value: "5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ concurrencyLimit: 5 }));
});

test("#1052: a workspace's zone is shown by the name it is stored under, and saving the rest leaves it", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev`] = () => [
    200,
    { timeZone: "Asia/Kolkata", concurrencyLimit: 20 },
  ];
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  show(<WorkspaceSettings base={base} tenantId="t1" workspace={dev} reload={() => {}} />);
  const zone = (await screen.findByRole("combobox", { name: "Zone" })) as HTMLInputElement;
  await waitFor(() => expect(zone.value).toContain("Asia/Kolkata"));
  fireEvent.input(screen.getByLabelText("Runs at once"), { target: { value: "5" } });
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ concurrencyLimit: 5 }));
});

test("model runs at once are set from the workspace's settings, from 1 to 10, with what more costs (#491)", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev`] = () => [
    200,
    { timeZone: "UTC", concurrencyLimit: 20, modelRunsAtOnce: 2 },
  ];
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  show(<WorkspaceSettings base={base} tenantId="t1" workspace={dev} reload={() => {}} />);
  const field = (await screen.findByLabelText("Model runs at once")) as HTMLInputElement;
  await waitFor(() => expect(field.value).toBe("2"));
  expect(screen.getByText(/More at once means more load on the database\./)).toBeTruthy();
  fireEvent.input(field, { target: { value: "11" } });
  expect(await screen.findByText("A whole number from 1 to 10.")).toBeTruthy();
  // The name is not blamed for a limit out of range.
  expect(screen.queryByText("A workspace needs a name.")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  expect(sent("PATCH")).toHaveLength(0);
  expect(
    await screen.findByText(/Model runs at once must be a whole number from 1 to 10/),
  ).toBeTruthy();
  fireEvent.input(field, { target: { value: "4" } });
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ modelRunsAtOnce: 4 }));
});

test("a run limit left empty is saved with the other settings, and says it stays as it is (P31)", async () => {
  routes[`GET /api/v1${base}/workspaces/w-dev`] = () => [
    200,
    { timeZone: "UTC", concurrencyLimit: 20 },
  ];
  routes[`PATCH /api/v1${base}/workspaces/w-dev`] = () => [200, {}];
  show(<WorkspaceSettings base={base} tenantId="t1" workspace={dev} reload={() => {}} />);
  const field = (await screen.findByLabelText("Runs at once")) as HTMLInputElement;
  await waitFor(() => expect(field.value).toBe("20"));
  fireEvent.input(field, { target: { value: "" } });
  expect(await screen.findByText("Left empty, it stays at 20.")).toBeTruthy();
  expect(screen.queryByText("A whole number from 1 to 1000.")).toBeNull();
  fireEvent.input(screen.getByLabelText("Workspace name"), { target: { value: "Dev 2" } });
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ name: "Dev 2" }));
});

test("an upload that waits is listed after a reload, opened again, and thrown away (INS-MP11)", async () => {
  const waiting = {
    id: "s9",
    fileName: "globex.tar",
    sizeBytes: 4096,
    expiresAt: "2026-11-22T21:00:00.000Z",
    here: true,
    inspection: {
      problem: null,
      tenant: { id: "t9", slug: "globex", name: "Globex" },
      exportedAt: null,
      coreVersion: "1.0.0",
      migrationLevel: 5,
      levelMatches: true,
      history: false,
      workspaces: [],
      rows: 0,
      members: 0,
      pendingRuns: 0,
      notCarried: [],
      passphraseOk: null,
      tenantPresent: false,
      slugTaken: false,
    },
  };
  let gone = false;
  routes["GET /api/v1/instance/tenant-imports/staged"] = () => [
    200,
    {
      items: gone
        ? [waiting]
        : [waiting, { ...waiting, id: "s8", fileName: "far.tar", here: false }],
    },
  ];
  routes["DELETE /api/v1/instance/tenant-imports/staged/s8"] = () => {
    gone = true;
    return [204, null];
  };
  show(<TenantImport />);
  const list = await screen.findByRole("region", { name: "Uploads that wait" });
  expect(list.textContent).toContain("Globex");
  expect(list.textContent).toContain("Another replica keeps the file: upload it again");
  fireEvent.click(within(list).getAllByRole("button", { name: "Delete" })[1] as HTMLElement);
  await answer("Delete");
  await waitFor(() =>
    expect(sent("DELETE")[0]?.url).toBe("/api/v1/instance/tenant-imports/staged/s8"),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  expect(await screen.findByRole("button", { name: "Throw it away" })).toBeTruthy();
  expect(screen.getByLabelText("Its passphrase")).toBeTruthy();
});

test("WLK-17f: a file with no signature is a note, not a failure, and its long line wraps", async () => {
  routes["GET /api/v1/instance/database-locations/names"] = () => [200, { items: [] }];
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [
    201,
    staged({ authenticated: false, formatVersion: 1 } as never),
  ];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);
  const line = (await screen.findByText(/Format 1 has no signature/)).closest("li");
  expect(line?.getAttribute("data-check")).toBe("note");
  expect(line?.querySelector("span")?.className).toContain("break-words");
});

/** Stages an archive that creates `accounts` accounts, checks it, and imports it with the box as `tick` says. */
async function importWith(
  accounts: number | undefined,
  tick: boolean,
  members: { created: number; linked: number; withPassword: number; withoutPassword: number },
) {
  routes["GET /api/v1/instance/database-locations/names"] = () => [200, { items: [] }];
  const one = (more: Partial<typeof inspection> = {}) =>
    staged({
      passphraseOk: true,
      slugTaken: false,
      ...(accounts === undefined ? {} : { accountsToCreate: accounts }),
      ...more,
    } as Partial<typeof inspection>);
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [201, one()];
  routes["GET /api/v1/instance/tenant-imports/staged/s1"] = () => [200, one()];
  routes["POST /api/v1/instance/tenant-imports/staged/s1/import"] = () => [
    201,
    {
      tenant: { id: "t9", slug: "acme", name: "Acme Corp", dataLocation: null },
      counts: {},
      members,
      objects: 0,
      cancelled: { runs: 0, flowRuns: 0, pipelineRuns: 0 },
      pausedWorkspaces: 0,
      notCarried: [],
    },
  ];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);
  await screen.findByText("Acme Corp");
  fireEvent.input(screen.getByLabelText("Its passphrase"), { target: { value: "лошадь " } });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("The passphrase opens it");
  const box = screen.getByRole("checkbox", {
    name: "Bring the members' passwords in with the file",
  }) as HTMLInputElement;
  const before = { checked: box.checked, disabled: box.disabled };
  const reason = (document.body.textContent ?? "").includes(
    "The file creates no accounts here, so there are no passwords to bring in.",
  );
  if (tick) fireEvent.click(box);
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Import tenant" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.submit(screen.getByLabelText("Its passphrase").closest("form") as HTMLFormElement);
  await screen.findByText(/was imported/);
  return { before, box, reason, url: sent("POST")[1]?.url ?? "" };
}

test("the members' passwords stay out by default: the box is off and the request does not ask for them", async () => {
  const { before, box, url } = await importWith(3, false, {
    created: 3,
    linked: 0,
    withPassword: 0,
    withoutPassword: 3,
  });
  expect(before).toEqual({ checked: false, disabled: false });
  expect(url).toBe("/api/v1/instance/tenant-imports/staged/s1/import");
  expect(document.body.textContent).toContain("The members created have no password yet:");
  const link = screen.getByRole("link", { name: "Members" });
  expect(link.getAttribute("href")).toBe("/t/t9/members");
  expect(box).toBeTruthy();
});

test("ticking the box sends keepSignIns=true, and the notice says they sign in with the passwords they had", async () => {
  const { before, url } = await importWith(3, true, {
    created: 3,
    linked: 0,
    withPassword: 3,
    withoutPassword: 0,
  });
  expect(before).toEqual({ checked: false, disabled: false });
  expect(url).toBe("/api/v1/instance/tenant-imports/staged/s1/import?keepSignIns=true");
  expect(document.body.textContent).toContain(
    "The members created can sign in with the passwords they had.",
  );
  expect(document.body.textContent).not.toContain("no password yet");
});

test("the box names the accounts to create, one in the singular, and who it is for", async () => {
  routes["POST /api/v1/instance/tenant-imports/staged"] = () => [
    201,
    staged({ accountsToCreate: 1 } as never),
  ];
  show(<TenantImport />);
  const file = new File(["tar bytes"], "acme.tar", { type: "application/x-tar" });
  fireEvent.change(screen.getByLabelText("Export file"), { target: { files: [file] } });
  fireEvent.submit(screen.getByLabelText("Export file").closest("form") as HTMLFormElement);
  await screen.findByText("Acme Corp");
  expect(document.body.textContent).toContain("The import will create 1 account.");
  expect(document.body.textContent).toContain("never for a file someone else made");
});

test("some members with a password and some without are told apart after the import", async () => {
  await importWith(3, true, { created: 3, linked: 0, withPassword: 2, withoutPassword: 1 });
  expect(document.body.textContent).toContain(
    "2 of the 3 members created can sign in with the passwords they had. The other 1 has no password yet:",
  );
});

test("a file that creates no accounts has a box that is off and cannot be ticked, with the reason, and says nothing of passwords after", async () => {
  const { before, reason, url } = await importWith(0, true, {
    created: 0,
    linked: 2,
    withPassword: 0,
    withoutPassword: 0,
  });
  expect(before).toEqual({ checked: false, disabled: true });
  expect(reason).toBe(true);
  expect(url).toBe("/api/v1/instance/tenant-imports/staged/s1/import");
  expect(document.body.textContent).not.toContain("password yet");
  expect(document.body.textContent).not.toContain("passwords they had");
});
