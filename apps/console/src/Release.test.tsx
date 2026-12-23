// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { differenceLabel } from "./screens/GitSync.tsx";
import { PreviewPanels, Release } from "./screens/Release.tsx";
import { answer, show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
interface Place {
  id: string;
  name: string;
  type: "dev" | "production";
  linkedWorkspaceId: string | null;
}
const dev: Place = { id: "w1", name: "Clinics dev", type: "dev", linkedWorkspaceId: null };
const production: Place = { ...dev, name: "Clinics", type: "production" };
const review = (workspace = dev) => (
  <Release
    base="/tenants/t1"
    root={root}
    link={link}
    workspace={workspace}
    step="review"
    reload={() => {}}
  />
);
let calls: { method: string; url: string; body: unknown }[];
let drafts: object[];
let preview: object;

beforeEach(() => {
  calls = [];
  drafts = [
    {
      path: "orders/sync",
      kind: "script",
      change: "update",
      deleted: false,
      revision: 3,
      updatedAt: "2026-11-13T01:00:00Z",
    },
    {
      path: "orders/size",
      kind: "variable",
      change: "create",
      deleted: false,
      revision: 1,
      updatedAt: "2026-11-13T01:00:00Z",
    },
  ];
  preview = {
    possible: true,
    refusal: null,
    summary: { created: 1, updated: 1, deleted: 0, data: [], changes: [] },
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url: address,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "POST") {
      drafts = [];
      return json({ bundleVersion: 7, applied: ["orders/size", "orders/sync"] }, 201);
    }
    if (method === "DELETE") {
      drafts = drafts.slice(1);
      return new Response(null, { status: 204 });
    }
    return json(address.endsWith("/changes/preview") ? preview : { items: drafts });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a check of the drafts that gave way to another change says so, and checks again", async () => {
  const free = preview;
  preview = {
    possible: false,
    refusal: {
      code: "busy",
      detail: "Another change to this workspace is in progress. Check again in a moment.",
      errors: [],
    },
    summary: null,
  };
  show(review());
  expect(await screen.findByText(/Another change to this workspace is in progress/)).toBeTruthy();
  expect(screen.queryByText("These changes cannot be deployed yet.")).toBeNull();
  preview = free;
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText(/Deploying creates 1, changes 1 and removes 0\./);
});

test("drafts are listed with what deploying each would do, and deployed with a message", async () => {
  show(review());
  expect((await screen.findByRole("link", { name: "orders/sync" })).getAttribute("href")).toBe(
    `${link}/scripts/edit/orders/sync`,
  );
  // A variable has no editor of its own to open.
  expect(screen.getByText("orders/size")).toBeTruthy();
  expect(screen.getByText("Changed")).toBeTruthy();
  expect(screen.getByText("New")).toBeTruthy();
  await screen.findByText(/Deploying creates 1, changes 1 and removes 0\./);

  fireEvent.change(screen.getByLabelText("What changed"), { target: { value: "Bigger batches" } });
  fireEvent.click(screen.getByRole("button", { name: "Deploy 2 changes" }));
  await screen.findByText("Deployed as version 7: orders/size, orders/sync.");
  expect(calls.find((call) => call.method === "POST")).toEqual({
    method: "POST",
    url: `/api/v1${root}/changes/deploy`,
    body: { message: "Bigger batches" },
  });
});

test("a takeover from code says what it does, and old drafts are pointed out until some are chosen", async () => {
  drafts = [
    { ...(drafts[0] as object), path: "screens/desk", kind: "interface", change: "take_over" },
    { ...(drafts[1] as object), updatedAt: new Date().toISOString() },
  ];
  show(review());
  expect(await screen.findByText("Takes over from code")).toBeTruthy();
  expect(screen.getByText(/becomes a file the console owns, which git sync/)).toBeTruthy();
  expect(screen.getByText(/takes it back/)).toBeTruthy();
  // Deploying with none chosen deploys both: the one saved days ago is named.
  const stale = screen.getByText(/One of these was saved more than a day ago/);
  expect(stale.textContent).toContain("screens/desk");
  expect(stale.textContent).not.toContain("orders/size");
  // Once the ones meant are chosen, nothing rides along, and nothing needs saying.
  fireEvent.click(screen.getByLabelText("Select orders/size"));
  expect(screen.queryByText(/saved more than a day ago/)).toBeNull();
});

test("changes that cannot be deployed say why, and offer no deploy", async () => {
  preview = {
    possible: false,
    refusal: {
      code: "validation_failed",
      detail: "The code written in the console does not build.",
      errors: [{ path: "orders/sync.script.ts:2", message: 'Unexpected ";"' }],
    },
    summary: null,
  };
  show(review());
  await screen.findByText("orders/sync.script.ts:2");
  expect(screen.getByText(/These changes cannot be deployed yet\./)).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Deploy 2 changes" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("WLK-17h: a refusal is a title, a sentence and a list, and what is missing links to where it is set up", async () => {
  preview = {
    possible: false,
    refusal: {
      code: "bindings_missing",
      detail: "The workspace is missing something this bundle needs.",
      errors: [{ path: "/secrets/KEY", message: 'the secret "KEY" is not set in this workspace' }],
    },
    summary: null,
  };
  show(review());
  const title = await screen.findByText(/These changes cannot be deployed yet\./);
  // The title does not run into the sentence, and the sentence not into the list.
  expect(title.closest("p")?.textContent).toBe("These changes cannot be deployed yet.");
  expect(screen.getByRole("link", { name: "Set up" }).getAttribute("href")).toContain(
    "/secrets?setup=KEY",
  );
});

test("a draft is deleted after asking, and a production workspace has no review step", async () => {
  const { unmount } = show(review());
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Delete draft" }))[0] as HTMLElement,
  );
  const said = await answer("Delete draft");
  expect(said).toContain("Delete the draft of orders/sync?");
  expect(said).toContain(
    "orders/sync goes back to its deployed version. A copy of the draft stays in its history.",
  );
  await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
  expect(calls.find((call) => call.method === "DELETE")?.url).toBe(
    `/api/v1${root}/drafts/orders/sync`,
  );
  unmount();
  const asked = () => calls.filter((call) => call.url.endsWith("/drafts")).length;
  const before = asked();

  show(review(production));
  await screen.findByRole("heading", { name: "Versions" });
  expect(screen.queryByText("Review draft")).toBeNull();
  // Production has no drafts, so they are not even asked for.
  expect(asked()).toBe(before);
});

test("an address that names a step this workspace does not have opens the first one (REL-14)", async () => {
  history.replaceState(null, "", "/?step=review");
  const first = show(review(production));
  await screen.findByRole("heading", { name: "Versions" });
  expect(screen.queryByText("Loading")).toBeNull();
  first.unmount();
  // A dev workspace with nothing to promote to has no promote step.
  history.replaceState(null, "", "/?step=promote");
  show(review());
  expect(await screen.findByRole("link", { name: "orders/sync" })).toBeTruthy();
  history.replaceState(null, "", "/");
});

test("a promotion that changes an agent's tool says so, asks, and sends that it was confirmed", async () => {
  const linked: Place = { ...dev, linkedWorkspaceId: "w2" };
  const target = { id: "w2", name: "Clinics", type: "production", linkedWorkspaceId: null };
  const breaking = [
    {
      path: "desk/submit",
      message:
        "the tool submit_request is now called file_request. An agent that calls it by the old name will fail.",
    },
  ];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url: address,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "POST") {
      return json(
        {
          bundleVersion: 8,
          bundleId: "b8",
          workspaceId: "w2",
          release: { status: "failed", branch: "release/main", problem: "The remote refused it." },
        },
        201,
      );
    }
    if (address.includes("/promotion-preview")) {
      return json({
        target,
        bundle: { digest: "a".repeat(64), version: 8 },
        possible: true,
        refusal: null,
        summary: { created: 0, updated: 1, deleted: 0, data: [], changes: [], breaking },
        tried: { runs: 2, failed: 0, flowRuns: 0, flowRunsFailed: 0 },
        triggers: 0,
        canPromote: true,
        request: null,
      });
    }
    if (address.endsWith("/drift")) {
      return json({
        target: { ...target, slug: "main" },
        versions: { here: 8, there: 7 },
        counts: { changed: 0, only_here: 0, only_there: 0, in_sync: 0 },
        items: [],
      });
    }
    return json({ items: address.endsWith("/tenants/t1/workspaces") ? [linked, target] : [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root={root}
      link={link}
      workspace={linked}
      step="promote"
      reload={() => {}}
    />,
  );
  expect(
    await screen.findByText(
      "The tool submit_request is now called file_request. An agent that calls it by the old name will fail.",
    ),
  ).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /Promote to production/ }));
  const said = await answer("Promote to production");
  expect(said).toContain("It also changes what an agent calls");
  await waitFor(() =>
    // With the bundle and the workspace checked, so a later deploy or link there is refused, not promoted.
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      digest: "a".repeat(64),
      targetId: "w2",
      confirmBreaking: true,
    }),
  );
  // A release commit that failed points at the place that tries it again (REL-06).
  const retry = await screen.findByRole("link", { name: "Try again from Git sync" });
  expect(retry.getAttribute("href")).toBe("/t/t1/workspaces/w2/git");
});

test("a Promote step with nothing deployed says so once: no spinner, no retry, Promote off with the reason (P31)", async () => {
  const linked: Place = { ...dev, linkedWorkspaceId: "w2" };
  const target = { id: "w2", name: "Clinics", type: "production", linkedWorkspaceId: null };
  vi.stubGlobal("fetch", async (address: string) => {
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (address.includes("/promotion-preview")) {
      return json(
        {
          status: 409,
          detail: "This workspace has nothing deployed, so there is nothing to promote.",
        },
        409,
      );
    }
    if (address.endsWith("/drift")) {
      return json({
        target: { ...target, slug: "main" },
        versions: { here: 8, there: 7 },
        counts: { changed: 0, only_here: 0, only_there: 0, in_sync: 0 },
        items: [],
      });
    }
    return json({ items: address.endsWith("/tenants/t1/workspaces") ? [linked, target] : [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root={root}
      link={link}
      workspace={linked}
      step="promote"
      reload={() => {}}
    />,
  );
  await screen.findAllByText(/nothing to promote/);
  expect(screen.queryByText("Working out what promoting would do…")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  const promote = screen.getByRole("button", {
    name: /Promote to production/,
  }) as HTMLButtonElement;
  expect(promote.disabled).toBe(true);
  expect(screen.getAllByText(/nothing to promote/)).toHaveLength(1);
  // The From panel does not keep a loading placeholder where the version would be (round 5).
  expect(screen.queryByText(/Runs\s*v…/)).toBeNull();
  expect(screen.queryByText("Reading what runs…")).toBeNull();
  expect(screen.getByText("Nothing is deployed here.")).toBeTruthy();
});

test("a file that differs from the branch says how: new, removed or changed, and on which side", () => {
  expect(
    ["new_here", "removed_here", "new_there", "removed_there", "changed"].map((change) =>
      differenceLabel({ here: change.endsWith("here"), change }),
    ),
  ).toEqual(["New here", "Removed here", "New there", "Removed there", "Changed there"]);
  // An instance from before it said so.
  expect(differenceLabel({ here: true })).toBe("Changed here");
});

test("Versions is the one list: a repeated version rolls back from its row, and a bundle never run sits below", async () => {
  const row = (id: string, bundleId: string, version: number) => ({
    id,
    bundleId,
    bundleVersion: version,
    message: `Version ${version}`,
    createdBy: "ana@fernhill.test",
    createdAt: "2026-11-13T00:00:00Z",
    promotedFromWorkspaceId: null,
    runningIn: [],
    summary: {},
  });
  const bundle = (id: string, version: number, active: boolean) => ({
    id,
    version,
    digest: String(version).repeat(16),
    active,
    createdAt: "2026-11-13T00:00:00Z",
  });
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url: address,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === "POST") return json({}, 201);
    // After a rollback, version 1 is listed twice, and version 2 is the one running.
    if (address.endsWith("/deployments"))
      return json({ items: [row("d3", "b1", 1), row("d2", "b2", 2), row("d1", "b1", 1)] });
    if (address.endsWith("/bundles"))
      return json({
        items: [bundle("b3", 3, false), bundle("b2", 2, true), bundle("b1", 1, false)],
      });
    return json({ items: [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root={root}
      link={link}
      workspace={production}
      step="deploy"
      reload={() => {}}
    />,
  );
  await screen.findByText("Versions of Clinics");
  // Version 1 was deployed twice and is listed once, with how often: two buttons, none on the
  // running one: version 1 (earlier than the running 2) rolls back, version 3 (never run) deploys.
  const buttons = await screen.findAllByRole("button", {
    name: /^(Roll back to|Deploy) this version$/,
  });
  expect(buttons.map((one) => one.textContent)).toEqual([
    "Roll back to this version",
    "Deploy this version",
  ]);
  expect(screen.getAllByText("v1")).toHaveLength(1);
  expect(screen.getAllByText("v2")).toHaveLength(1);
  expect(screen.getByText(/deployed 2 times/)).toBeTruthy();
  // A version's message is a HistoryRow's: on a narrow screen it has a line of its own and wraps to
  // two before it is cut, with its whole text as the tooltip, so it is not cut to "Promot…"
  // (round 5, #845; layout is not measured in happy-dom).
  const label = screen.getByText("Version 1");
  expect(label.className).toContain("line-clamp-2");
  expect(label.getAttribute("title")).toBe("Version 1");
  expect(screen.getByText("Not yet run here")).toBeTruthy();
  expect(screen.queryByText("Bundles and rollback")).toBeNull();
  fireEvent.click(buttons[0] as HTMLElement);
  expect(await answer("Roll back in production")).toContain("Clinics stops running");
  await waitFor(() =>
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ bundleId: "b1" }),
  );
});

test("VOC-41: the release screen is Deploy in a dev workspace and Versions in production", async () => {
  const { sectionLabel, WORKSPACE_SECTIONS } = await import("./nav.ts");
  const section = WORKSPACE_SECTIONS.operate.find((one) => one.slug === "release");
  if (!section) throw new Error("the release section is gone");
  expect(sectionLabel(section, "dev")).toBe("Deploy");
  expect(sectionLabel(section, undefined)).toBe("Deploy");
  expect(sectionLabel(section, "production")).toBe("Versions");
  const runs = WORKSPACE_SECTIONS.operate.find((one) => one.slug === "runs");
  if (!runs) throw new Error("the runs section is gone");
  expect(sectionLabel(runs, "production")).toBe("Runs");
});

test("deleting a new resource's draft says it is not created, and chosen drafts are deleted together (#750)", async () => {
  show(review());
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Delete draft" }))[1] as HTMLElement,
  );
  expect(await answer("Cancel")).toContain(
    "orders/size has no deployed version, so it is not created. A copy of the draft stays in its history.",
  );
  fireEvent.click(screen.getByLabelText("Select orders/sync"));
  fireEvent.click(screen.getByLabelText("Select orders/size"));
  fireEvent.click(screen.getByRole("button", { name: "Delete 2 drafts" }));
  const said = await answer("Delete 2 drafts");
  expect(said).toContain("Delete 2 drafts?");
  expect(said).toContain("A copy of each draft stays in its history.");
  await waitFor(() =>
    expect(calls.some((call) => call.url.endsWith("/drafts/batch-discard"))).toBe(true),
  );
  expect(calls.find((call) => call.url.endsWith("/drafts/batch-discard"))?.body).toEqual({
    paths: ["orders/sync", "orders/size"],
  });
});

test("one bar over the list chooses all drafts or none, and each kind's heading chooses its own, with a mixed state (#751, #752)", async () => {
  drafts = [
    ...drafts,
    {
      path: "orders/limit",
      kind: "variable",
      change: "update",
      deleted: false,
      revision: 2,
      updatedAt: "2026-11-13T01:00:00Z",
    },
  ];
  show(review());
  const all = (await screen.findByRole("checkbox", { name: "Select all 3" })) as HTMLInputElement;
  const variables = screen.getByRole("checkbox", {
    name: "Select all variables",
  }) as HTMLInputElement;
  const scripts = screen.getByRole("checkbox", { name: "Select all scripts" }) as HTMLInputElement;
  // With none chosen, the bar holds only its box, and the panel says every draft is deployed.
  expect(all.checked).toBe(false);
  expect(screen.queryByRole("button", { name: /^Delete \d+ drafts?$/ })).toBeNull();
  expect(screen.getByText(/With no draft selected, this deploys all of them/)).toBeTruthy();

  // One kind chosen: its heading is checked, the bar is mixed.
  fireEvent.click(variables);
  expect(variables.checked).toBe(true);
  expect(all.indeterminate).toBe(true);
  expect(all.getAttribute("aria-checked")).toBe("mixed");
  expect(screen.getByText("2 selected")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Delete 2 drafts" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Deploy 2 selected drafts" })).toBeTruthy();

  // One row of the kind taken back: the heading is mixed.
  fireEvent.click(screen.getByLabelText("Select orders/limit"));
  expect(variables.indeterminate).toBe(true);
  expect(variables.getAttribute("aria-checked")).toBe("mixed");
  // A mixed box chooses all of its own.
  fireEvent.click(variables);
  expect(variables.checked).toBe(true);
  expect(variables.indeterminate).toBe(false);

  // A mixed bar chooses all; a full one chooses none.
  fireEvent.click(all);
  expect(all.checked).toBe(true);
  expect(scripts.checked).toBe(true);
  expect(screen.getByText("3 selected")).toBeTruthy();
  fireEvent.click(all);
  expect(all.checked).toBe(false);
  expect(screen.queryByText(/\d chosen$/)).toBeNull();

  // Choose none clears the choice too.
  fireEvent.click(scripts);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(scripts.checked).toBe(false);
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
});

test("one who cannot promote is told who sees what a promotion changes", async () => {
  show(
    <PreviewPanels
      data={{
        target: { id: "w2", name: "Clinics", type: "production" },
        bundle: { digest: "a".repeat(64), version: 8 },
        possible: false,
        refusal: null,
        summary: null,
        tried: { runs: 1, failed: 0, flowRuns: 0, flowRunsFailed: 0 },
        triggers: 0,
        canPromote: false,
      }}
      targetName="Clinics"
      link={link}
    />,
  );
  expect(
    await screen.findByText(
      "Only someone who can promote to Clinics sees what changes there. Ask them below.",
    ),
  ).toBeTruthy();
});

test("the Promote step names the workspace its check was made for, and reads the link again when it moved", async () => {
  const linked: Place = { ...dev, linkedWorkspaceId: "w2" };
  const clinics = { id: "w2", name: "Clinics", type: "production", linkedWorkspaceId: null };
  // The link moved to Staging after the page read it: the check is of a promotion to Staging.
  const staging = { id: "w3", name: "Staging", type: "production", linkedWorkspaceId: null };
  const posted: unknown[] = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (init.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return json({ bundleVersion: 8, bundleId: "b8", workspaceId: "w3" }, 201);
    }
    if (address.includes("/promotion-preview")) {
      return json({
        target: staging,
        bundle: { digest: "a".repeat(64), version: 8 },
        possible: true,
        refusal: null,
        summary: { created: 0, updated: 1, deleted: 0, data: [], changes: [] },
        tried: { runs: 2, failed: 0, flowRuns: 0, flowRunsFailed: 0 },
        triggers: 0,
        canPromote: true,
        request: null,
      });
    }
    if (address.endsWith("/drift")) {
      return json({
        target: { ...staging, slug: "staging" },
        versions: { here: 8, there: 7 },
        counts: { changed: 0, only_here: 0, only_there: 0, in_sync: 0 },
        items: [],
      });
    }
    return json({
      items: address.endsWith("/tenants/t1/workspaces") ? [linked, clinics, staging] : [],
    });
  });
  const reload = vi.fn();
  show(
    <Release
      base="/tenants/t1"
      root={root}
      link={link}
      workspace={linked}
      step="promote"
      reload={reload}
    />,
  );
  expect(await screen.findByText("What changes in Staging")).toBeTruthy();
  expect(screen.queryByText("What changes in Clinics")).toBeNull();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  fireEvent.click(await screen.findByRole("button", { name: /Promote to production/ }));
  expect(await answer("Promote to production")).toContain("Staging starts running version 8");
  await waitFor(() => expect(posted[0]).toMatchObject({ targetId: "w3" }));
});

test("a check that gave way to another change there says so, and checks again on request", async () => {
  let asked = 0;
  vi.stubGlobal("fetch", async () => {
    asked += 1;
    return new Response(JSON.stringify({}), { status: 200 });
  });
  const retry = vi.fn();
  show(
    <PreviewPanels
      data={{
        target: { id: "w2", name: "Clinics", type: "production" },
        bundle: { digest: "a".repeat(64), version: 8 },
        possible: false,
        refusal: {
          code: "busy",
          detail: "Another change to Clinics is in progress. Check again in a moment.",
          errors: [],
        },
        summary: null,
        tried: { runs: 1, failed: 0, flowRuns: 0, flowRunsFailed: 0 },
        triggers: 0,
        canPromote: true,
      }}
      targetName="Clinics"
      link={link}
      onRetry={retry}
    />,
  );
  expect(
    await screen.findByText("Another change to Clinics is in progress. Check again in a moment."),
  ).toBeTruthy();
  expect(screen.queryByText("It cannot be promoted yet.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(asked).toBe(0);
});

test("a promotion refused because what runs here changed checks again and reads the page again", async () => {
  const linked: Place = { ...dev, linkedWorkspaceId: "w2" };
  const clinics = { id: "w2", name: "Clinics", type: "production", linkedWorkspaceId: null };
  let version = 8;
  let checks = 0;
  let drifts = 0;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (init.method === "POST") {
      // Deployed again here after the check.
      version = 9;
      return json(
        {
          code: "conflict",
          detail: "This workspace runs version 9 now, not the one checked.",
        },
        409,
      );
    }
    if (address.includes("/promotion-preview")) {
      checks += 1;
      return json({
        target: clinics,
        bundle: { digest: String(version).repeat(64), version },
        possible: true,
        refusal: null,
        summary: { created: 0, updated: 1, deleted: 0, data: [], changes: [] },
        tried: { runs: 2, failed: 0, flowRuns: 0, flowRunsFailed: 0 },
        triggers: 0,
        canPromote: true,
        request: null,
      });
    }
    if (address.endsWith("/drift")) {
      drifts += 1;
      return json({
        target: { ...clinics, slug: "clinics" },
        versions: { here: version, there: 7 },
        counts: { changed: 0, only_here: 0, only_there: 0, in_sync: 0 },
        items: [],
      });
    }
    return json({ items: address.endsWith("/tenants/t1/workspaces") ? [linked, clinics] : [] });
  });
  const reload = vi.fn();
  show(
    <Release
      base="/tenants/t1"
      root={root}
      link={link}
      workspace={linked}
      step="promote"
      reload={reload}
    />,
  );
  expect((await screen.findAllByText("v8")).length).toBeGreaterThan(0);
  await waitFor(() => expect(drifts).toBe(1));
  fireEvent.click(await screen.findByRole("button", { name: /Promote to production/ }));
  await answer("Promote to production");
  expect(await screen.findByText(/runs version 9 now, not the one checked/)).toBeTruthy();
  expect((await screen.findAllByText("v9")).length).toBeGreaterThan(0);
  expect(checks).toBe(2);
  expect(reload).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(drifts).toBe(2));
});
