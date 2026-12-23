// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useLoad } from "./api.ts";
import { navigate } from "./router.tsx";
import { CancelOlder } from "./screens/CancelOlder.tsx";
import { Domains } from "./screens/Domains.tsx";
import { DatabaseLocations } from "./screens/Environments.tsx";
import { AddToFlow } from "./screens/flow/AddToFlow.tsx";
import { GitSync } from "./screens/GitSync.tsx";
import { OfferButton } from "./screens/OfferToAgent.tsx";
import { ApprovalsQueue } from "./screens/Operate.tsx";
import { RunsWorkbench } from "./screens/Runs.tsx";
import { show } from "./testing.tsx";

// #1195: what is on screen, what is asked and what is said are of the record that is open.

vi.setConfig({ testTimeout: 25_000 });

const W1 = "/tenants/t1/workspaces/w1";
const main = { id: "w1", name: "Main", type: "production" };
let gate: Promise<void> | undefined;
let routes: (method: string, at: string) => unknown;

beforeEach(() => {
  gate = undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://x");
    const at = url.pathname.replace("/api/v1", "");
    const method = init.method ?? "GET";
    if (method !== "GET" && gate) await gate;
    const own = routes(method, at);
    if (own instanceof Response) return own;
    if (own !== undefined) return Response.json(own);
    if (at === "/me")
      return Response.json({
        principal: { type: "member", id: "me", name: "Rae", email: "rae@acme.test" },
        instancePermissions: ["*"],
        tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
      });
    if (at.endsWith("/allowed")) {
      const asked = (url.searchParams.get("permissions") ?? "").split(",");
      return Response.json({ allowed: Object.fromEntries(asked.map((one) => [one, true])) });
    }
    if (at.includes("/access/member/"))
      return Response.json({
        principal: {},
        sources: [{ id: "s", scope: { type: "tenant" }, counts: true }],
        permissions: ["*", "domain:write", "binding:write"].map((permission) => ({
          permission,
          sources: ["s"],
        })),
      });
    return Response.json({ items: [], nextCursor: null });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

const settle = (ms = 80) =>
  act(async () => void (await new Promise((done) => setTimeout(done, ms))));
const pressable = async (name: string | RegExp) => {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
};

/** The question, not the panel of the row that is open behind it. */
const question = async (title: string) =>
  (await screen.findByText(title)).closest("[role=dialog]") as HTMLElement;

const git = (result: unknown) => (method: string, at: string) => {
  if (method === "POST") return result;
  if (at.endsWith("/git"))
    return { repository: { url: "u", paused: false }, branch: "dev", updatedAt: null };
  if (at.endsWith("/git/compare"))
    return { branch: "dev", ahead: 1, behind: 1, conflicts: 0, files: [], syncedCommit: null };
};
const onGitPage = async (message: string) => {
  history.replaceState(null, "", "/t/t1/workspaces/w1/git");
  show(<GitSync root={W1} link="/t/t1/workspaces/w1" />);
  const field = await screen.findByLabelText("Commit message");
  fireEvent.change(field, { target: { value: message } });
};

test.each([
  ["a push that is refused", /^Push 1/, { status: "refused", problem: "The branch changed." }],
  ["a push that fails", /^Push 1/, { status: "failed", problem: "No answer." }],
  ["a pull", /^Pull 1/, { status: "done" }],
])(
  "after %s, the Git page still asks before the commit message is lost",
  async (_, name, result) => {
    routes = git(result);
    await onGitPage("My long careful message");
    fireEvent.click(await pressable(name));
    await settle(150);
    act(() => navigate("/elsewhere"));
    await screen.findByText(/Your commit message and your choices/);
    expect(location.pathname).toBe("/t/t1/workspaces/w1/git");
  },
);

test("the Git page asks nothing after a push that was written, or for an emptied message", async () => {
  routes = git({ status: "done" });
  await onGitPage("My long careful message");
  fireEvent.click(await pressable(/^Push 1/));
  await settle(150);
  act(() => navigate("/elsewhere"));
  await waitFor(() => expect(location.pathname).toBe("/elsewhere"));
  cleanup();
  await onGitPage("");
  act(() => navigate("/elsewhere"));
  await waitFor(() => expect(location.pathname).toBe("/elsewhere"));
});

test("Cancel runs by age names the workspace before it cancels", async () => {
  routes = (_method, at) => (at === W1 ? main : undefined);
  history.replaceState(null, "", "/t/t1/workspaces/w1/runs");
  const Page = () => {
    // The shell reads the workspace.
    useLoad(W1);
    return <CancelOlder open onClose={() => {}} root={W1} scope="" filters={{}} done={() => {}} />;
  };
  show(<Page />);
  const dialog = await screen.findByRole("dialog");
  await settle();
  fireEvent.change(within(dialog).getAllByRole("spinbutton")[0] as HTMLElement, {
    target: { value: "2" },
  });
  fireEvent.click(await pressable("Continue"));
  expect((await screen.findByRole("dialog")).textContent).toContain("Workspace: Main (production)");
});

test("a decision in the tenant's list names its workspace, and several name theirs", async () => {
  const waiting = (flowRunId: string, workspaceId: string) => ({
    ...{ flowRunId, workspaceId, flow: "refunds", node: "ok", title: `Refund ${flowRunId}` },
    ...{ detail: {}, waitingSince: "2026-12-01T00:00:00Z", timesOutAt: null, approvers: null },
  });
  routes = (_method, at) => {
    if (at.endsWith("/approvals")) return { items: [waiting("f1", "w1"), waiting("f2", "w2")] };
    if (at === "/tenants/t1/workspaces")
      return { items: [main, { id: "w2", name: "Sandbox", type: "dev" }] };
  };
  history.replaceState(null, "", "/t/t1/approvals?item=f1-ok");
  show(<ApprovalsQueue base="/tenants/t1" tenantId="t1" />);
  await screen.findAllByText("Refund f1");
  await settle();
  const last = (name: RegExp) => screen.getAllByRole("button", { name }).at(-1) as HTMLElement;
  fireEvent.click(last(/^Reject/));
  const one = await question("Reject “Refund f1”?");
  expect(one.textContent).toContain("Workspace: Main (production)");
  // Several are chosen in the list, which the panel of one covers.
  cleanup();
  history.replaceState(null, "", "/t/t1/approvals");
  show(<ApprovalsQueue base="/tenants/t1" tenantId="t1" />);
  await screen.findAllByRole("checkbox");
  for (const box of screen.getAllByRole("checkbox"))
    if (!(box as HTMLInputElement).checked) fireEvent.click(box);
  fireEvent.click(screen.getAllByRole("button", { name: /^Reject/ })[0] as HTMLElement);
  expect((await question("Reject 2 decisions?")).textContent).toContain(
    "Workspaces: Main (production), Sandbox (dev)",
  );
});

test("a check of one hostname that answers late does not open it again", async () => {
  const domain = (id: string) => ({
    ...{ id, workspaceId: "w1", app: "", hostname: `${id}.example`, url: "", enabled: false },
    ...{ verifiedAt: null, checkedAt: null, checkError: null, recordGoneAt: null },
    ...{ challenge: { type: "TXT", name: "x", value: "y" }, createdAt: "2026-01-01T00:00:00Z" },
  });
  routes = (method, at) => {
    if (method === "POST") return domain("aaa");
    if (at === "/tenants/t1/domains") return { items: [domain("aaa"), domain("bbb")] };
  };
  history.replaceState(null, "", "/t/t1/domains?hostname=aaa");
  show(<Domains base="/tenants/t1" />);
  const check = await pressable("Check now");
  let checks = 0;
  const plain = fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address.endsWith("/domains/aaa/checks")) checks++;
    return plain(address, init);
  });
  let answers = () => {};
  gate = new Promise((done) => {
    answers = done;
  });
  fireEvent.click(check);
  await settle();
  act(() => navigate("/t/t1/domains?hostname=bbb"));
  await settle();
  expect(checks).toBe(1);
  answers();
  await settle(200);
  expect(location.search).toBe("?hostname=bbb");
});

test("what was offered to an agent, or was being added to a flow, is not shown for the next script", async () => {
  routes = (method, at) => {
    if (method === "POST") return {};
    if (at.endsWith("/service-accounts")) return { items: [{ id: "s1", name: "Bot" }] };
    if (at.endsWith("/roles")) return { items: [{ id: "r", name: "agent_runner", builtin: true }] };
    if (at.includes("/resources/")) return { id: at };
    if (at.includes("/tools")) return { address: "https://mcp" };
  };
  const offer = (path: string) => <OfferButton root={W1} kind="script" path={path} />;
  const { rerender } = show(offer("jobs/a"));
  fireEvent.click(await pressable(/Offer to an agent/));
  fireEvent.click(await pressable("Offer"));
  await screen.findByText(/may now/);
  rerender(offer("jobs/b"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  cleanup();
  const add = (script: string) => <AddToFlow root={W1} link="/w" script={script} />;
  const added = show(add("jobs/a"));
  fireEvent.click(await pressable(/Add to a flow/));
  await screen.findByRole("dialog");
  added.rerender(add("jobs/b"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("an old pipeline run is not shown in place of the next run", async () => {
  const pipelineRun = {
    ...{ id: "pipe-a", status: "succeeded", model: "sales/x", models: ["sales/x"], to: [] },
    ...{ downstream: true, trigger: "manual", triggerDetail: {}, from: "cli", retryOf: null },
    ...{ startedBy: { type: "member", id: "m1" }, error: null, bundleVersion: 7 },
    ...{ counts: { succeeded: 1 }, createdAt: "2026-12-04T10:00:00.000Z" },
    finishedAt: "2026-12-04T10:00:09.000Z",
  };
  routes = (_method, at) => {
    if (at.endsWith("/activity"))
      return { items: [], stateCounts: {}, kindStateCounts: {}, nextCursor: null };
    if (at.endsWith("/pipeline-runs/pipe-a")) return { pipelineRun, modelRuns: [] };
    if (at.endsWith("/runs/script-b"))
      return {
        ...{ id: "script-b", script: "jobs/b", status: "succeeded", state: "succeeded" },
        ...{ trigger: { type: "manual" }, createdAt: "2026-01-01T00:00:00Z", input: {} },
        ...{ output: {}, attempt: 1, logs: [] },
      };
    if (/(runs|flow-runs|pipeline-runs)\/pipe-a$/.test(at))
      return Response.json({ detail: "Not found", code: "not_found" }, { status: 404 });
  };
  history.replaceState(null, "", "/t/t1/workspaces/w1/runs?run=pipe-a");
  show(<RunsWorkbench root={W1} link="/t/t1/workspaces/w1" />);
  await waitFor(() => expect(document.body.textContent).toContain("sales/x"));
  act(() => navigate("/t/t1/workspaces/w1/runs?run=script-b"));
  await settle(400);
  expect(document.body.textContent).not.toContain("sales/x");
});

test("a location's tenants are not shown under another location", async () => {
  const place = (name: string) => ({
    ...{ name, description: "", host: "db:5432", database: name, tenants: 1 },
    ...{ reachable: true, problem: null },
  });
  routes = (_method, at) =>
    at === "/instance/database-locations" ? { items: [place("one"), place("two")] } : undefined;
  const plain = fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address.includes("dataLocation=one"))
      return Response.json({ items: [{ id: "t1", name: "Tenant of one", slug: "one" }] });
    if (address.includes("dataLocation=two")) return new Promise(() => {});
    return plain(address, init);
  });
  show(<DatabaseLocations />);
  fireEvent.click(await screen.findByText("one"));
  await screen.findByText("Tenant of one");
  fireEvent.click(screen.getAllByText("two")[0] as HTMLElement);
  await settle();
  expect(screen.queryByText("Tenant of one")).toBeNull();
});
