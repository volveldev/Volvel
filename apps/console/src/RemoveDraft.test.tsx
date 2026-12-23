// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RemoveDraftButton, removeWords } from "./kit/RemoveDraftButton.tsx";
import { FlowEditor } from "./screens/FlowEditor.tsx";
import { Flows } from "./screens/Flows.tsx";
import { Interfaces } from "./screens/Interfaces.tsx";
import { Queries } from "./screens/Queries.tsx";
import { answer, show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";
let calls: { method: string; url: string; body: unknown }[];
let routes: Record<string, (body: unknown) => [number, unknown]>;

beforeEach(() => {
  calls = [];
  routes = {};
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    // Who else is in a draft (#276) is not a write of it: answered, and not counted.
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const path = address.split("?")[0] as string;
    calls.push({ method, url: path, body });
    const [status, reply] = routes[`${method} ${path}`]?.(body) ?? [
      method === "GET" ? 200 : 204,
      method === "GET" ? { items: [] } : null,
    ];
    return new Response(reply === null ? null : JSON.stringify(reply), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
// A member's preference is sent a moment after it changes, so one from the test before may land
// during this one: it is not what the screen under test wrote.
const sent = (method: string) =>
  calls.filter((call) => call.method === method && !call.url.includes("/me/preferences"));

describe("RemoveDraftButton", () => {
  test("a deployed resource is removed as a draft that removes it, after saying what that does", async () => {
    const done = vi.fn();
    show(
      <RemoveDraftButton
        root={root}
        kind="script"
        path="a/b"
        noun="script"
        state="deployed"
        onDone={done}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const said = await answer("Delete");
    expect(said).toContain("Delete this script?");
    expect(said).toContain("Nothing changes until that draft is deployed");
    await waitFor(() => expect(done).toHaveBeenCalledWith("removed"));
    expect(sent("PUT")).toEqual([
      {
        method: "PUT",
        url: `${api}/drafts/a/b`,
        body: { kind: "script", schemaVersion: 1, body: {}, deleted: true },
      },
    ]);
  });

  test("is greyed, with the permission it needs, for a member who may not save drafts", async () => {
    let held: string[] = [];
    routes[`GET ${api}/allowed`] = () => [200, { allowed: held }];
    const button = (kind: string) => {
      show(
        <RemoveDraftButton
          root={root}
          kind={kind}
          path="a/b"
          noun={kind}
          state="deployed"
          onDone={() => {}}
        />,
      );
      return () => screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    };
    const flow = button("flow");
    await waitFor(() =>
      expect(flow().disabled || flow().getAttribute("aria-disabled") === "true").toBe(true),
    );
    fireEvent.click(flow());
    expect(screen.queryByRole("alertdialog") ?? screen.queryByRole("dialog")).toBeNull();
    cleanup();
    // Documentation is changed with its own permission alone.
    held = ["doc:write"];
    const doc = button("doc");
    await waitFor(() =>
      expect(calls.filter((one) => one.url.endsWith("/allowed"))).toHaveLength(2),
    );
    fireEvent.click(doc());
    await answer("Delete");
    await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  });

  test("one from the repository is not offered for removal here: the server would refuse it", () => {
    show(
      <RemoveDraftButton
        root={root}
        kind="flow"
        path="a/b"
        noun="flow"
        state="repository"
        onDone={() => {}}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Managed in the repository: the flow is removed there.")).toBeTruthy();
  });

  test("a draft is discarded, with what goes along with it", async () => {
    const done = vi.fn();
    show(
      <RemoveDraftButton
        root={root}
        kind="interface"
        path="screens/shop"
        noun="app"
        state="draft"
        also={[{ kind: "app", path: "shop" }]}
        onDone={done}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));
    expect(await answer("Delete draft")).toContain("goes back to its deployed version");
    await waitFor(() => expect(done).toHaveBeenCalledWith("discarded"));
    expect(sent("DELETE").map((call) => call.url)).toEqual([
      `${api}/drafts/screens/shop`,
      `${api}/drafts/shop`,
    ]);
  });

  test("what goes along that has nothing to act on is not a failure", async () => {
    routes[`DELETE ${api}/drafts/shop`] = () => [404, { code: "not_found", detail: "No draft." }];
    const done = vi.fn();
    show(
      <RemoveDraftButton
        root={root}
        kind="interface"
        path="screens/shop"
        noun="app"
        state="draft"
        also={[{ kind: "app", path: "shop" }]}
        onDone={done}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));
    await answer("Delete draft");
    await waitFor(() => expect(done).toHaveBeenCalledWith("discarded"));
  });

  test("a removal is taken back by throwing away its draft", async () => {
    const done = vi.fn();
    show(
      <RemoveDraftButton
        root={root}
        kind="flow"
        path="orders/sync"
        noun="flow"
        state="removed"
        onDone={done}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep this flow" }));
    expect(await answer("Keep this flow")).toContain("stays as it was last deployed");
    await waitFor(() => expect(done).toHaveBeenCalledWith("kept"));
    expect(sent("DELETE").map((call) => call.url)).toEqual([`${api}/drafts/orders/sync`]);
    expect(sent("PUT")).toEqual([]);
  });

  test("nothing is done when the person says no", async () => {
    const done = vi.fn();
    show(
      <RemoveDraftButton
        root={root}
        kind="flow"
        path="orders/sync"
        noun="flow"
        state="deployed"
        onDone={done}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await answer("Cancel");
    expect(done).not.toHaveBeenCalled();
    expect(sent("PUT")).toEqual([]);
  });

  test("its words tell a draft, a removal and a deployed one apart", () => {
    expect(removeWords("draft", "flow").action).toBe("Delete draft");
    expect(removeWords("removed", "flow").action).toBe("Keep this flow");
    expect(removeWords("deployed", "table", undefined, "Retire").action).toBe("Retire table");
    expect(removeWords("deployed", "flow", "More.").text).toContain("More.");
  });
});

describe("where it is used", () => {
  test("the flows list's inspector removes a flow, and keeps one that is drafted for removal", async () => {
    const row = (path: string, draft: "changed" | "removed" | null) => ({
      path,
      description: "",
      nodeCount: 2,
      triggers: [],
      lastRun: null,
      version: 1,
      draft,
      starts: [],
      runs: { lastDay: 0, failedLastDay: 0, waiting: 0 },
    });
    routes[`GET ${api}/flows`] = () => [
      200,
      { items: [row("orders/sync", null), row("orders/old", "removed")] },
    ];
    history.replaceState(null, "", "/?item=orders/sync");
    show(<Flows root={root} link={link} editable />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await answer("Delete");
    await waitFor(() => expect(sent("PUT")).toHaveLength(1));
    expect(sent("PUT")[0]).toMatchObject({
      url: `${api}/drafts/orders/sync`,
      body: { kind: "flow", deleted: true },
    });
    cleanup();
    history.replaceState(null, "", "/?item=orders/old");
    show(<Flows root={root} link={link} editable />);
    fireEvent.click(await screen.findByRole("button", { name: "Keep this flow" }));
    await answer("Keep this flow");
    await waitFor(() =>
      expect(sent("DELETE").map((call) => call.url)).toContain(`${api}/drafts/orders/old`),
    );
  });

  test("a flow the repository manages offers no Remove, and says where it is removed", async () => {
    routes[`GET ${api}/flows`] = () => [
      200,
      {
        items: [
          {
            path: "appointments/after-visit",
            description: "",
            nodeCount: 2,
            triggers: [],
            lastRun: null,
            version: 1,
            draft: null,
            ownership: "code",
            starts: [],
            runs: { lastDay: 0, failedLastDay: 0, waiting: 0 },
          },
        ],
      },
    ];
    history.replaceState(null, "", "/?item=appointments/after-visit");
    show(<Flows root={root} link={link} editable />);
    expect(
      await screen.findByText(/Managed in the repository: the flow is removed there/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  test("the App Builder removes an app with the interface and the app that serves it", async () => {
    routes[`GET ${api}/interfaces`] = () => [
      200,
      {
        items: [
          {
            path: "screens/shop",
            title: "Shop",
            deployed: true,
            draft: false,
            removing: false,
            app: "shop",
            pages: 1,
          },
        ],
      },
    ];
    routes[`GET ${api}/apps`] = () => [200, { items: [] }];
    show(<Interfaces root={root} link={link} editable />);
    // Delete is in the row's ⋯ (#860).
    fireEvent.click(await screen.findByRole("button", { name: "Actions for screens/shop" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await answer("Delete")).toContain("stops serving it");
    await waitFor(() => expect(sent("PUT")).toHaveLength(2));
    expect(sent("PUT").map((call) => [call.url, (call.body as { kind: string }).kind])).toEqual([
      [`${api}/drafts/screens/shop`, "interface"],
      [`${api}/drafts/shop`, "app"],
    ]);
  });

  test("Queries removes a saved query from its ⋯ menu, and keeps one drafted for removal", async () => {
    routes[`GET ${api}/queries/schema`] = () => [200, { tables: [], functions: [], maySql: true }];
    routes[`GET ${api}/queries`] = () => [
      200,
      {
        items: [
          {
            path: "reports/fees",
            description: "",
            sql: "select 1",
            parameters: [],
            ownership: "ui",
            draft: null,
          },
          {
            path: "reports/old",
            description: "",
            sql: "select 2",
            parameters: [],
            ownership: "ui",
            draft: "removed",
          },
        ],
      },
    ];
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    // A rare and costly action is under ⋯, not beside Save (POLISH-003, F9; #674).
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "More for reports/fees" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await answer("Delete");
    await waitFor(() => expect(sent("PUT")).toHaveLength(1));
    expect(sent("PUT")[0]).toMatchObject({
      url: `${api}/drafts/reports/fees`,
      body: { kind: "query", deleted: true },
    });
    cleanup();
    history.replaceState(null, "", "/?query=reports/old");
    show(<Queries root={root} link={link} />);
    fireEvent.click(await screen.findByRole("button", { name: "Keep this query" }));
    await answer("Keep this query");
    await waitFor(() =>
      expect(sent("DELETE").map((call) => call.url)).toContain(`${api}/drafts/reports/old`),
    );
  });

  test("WLK-09c: a removal draft cannot be given a name, and a discarded new query leaves no address behind", async () => {
    routes[`GET ${api}/queries/schema`] = () => [200, { tables: [], functions: [], maySql: true }];
    const item = (path: string, draft: string) => ({
      path,
      description: "",
      sql: "select 1",
      parameters: [],
      ownership: "ui",
      draft,
    });
    routes[`GET ${api}/queries`] = () => [
      200,
      { items: [item("reports/old", "removed"), item("reports/fresh", "new")] },
    ];
    routes[`GET ${api}/drafts/reports/fresh`] = () => [
      200,
      { path: "reports/fresh", kind: "query", body: { sql: "select 1" }, revision: 1 },
    ];
    history.replaceState(null, "", "/?query=reports/old");
    show(<Queries root={root} link={link} />);
    const rename = await screen.findByRole("button", { name: "Name and path" });
    expect((rename as HTMLButtonElement).disabled).toBe(true);
    // The reason is on the stop around the disabled button: focusing it says it.
    fireEvent.focus(rename.parentElement as HTMLElement);
    await screen.findByText(
      "The query is removed in your drafts. Keep it to give it another name.",
    );
    cleanup();
    history.replaceState(null, "", "/?query=reports/fresh");
    const before = history.length;
    show(<Queries root={root} link={link} />);
    const more = await screen.findByRole("button", { name: "More for reports/fresh" });
    more.focus();
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete draft" }));
    await answer("Delete draft");
    await waitFor(() => expect(location.search).toBe(""));
    // The button went with the query: the keyboard is not left on the page body.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    // The entry of the discarded query was replaced, not left behind for Back.
    expect(history.length).toBe(before);
  });

  test("WLK-09c: an address that names a query that is not there says so", async () => {
    routes[`GET ${api}/queries/schema`] = () => [200, { tables: [], functions: [], maySql: true }];
    history.replaceState(null, "", "/?query=reports/gone");
    show(<Queries root={root} link={link} />);
    expect(await screen.findByText(/There is no saved query at reports\/gone/)).toBeTruthy();
  });

  test("Queries names and moves a saved query beside Remove, keeping its key", async () => {
    routes[`GET ${api}/queries/schema`] = () => [200, { tables: [], functions: [], maySql: true }];
    routes[`GET ${api}/queries`] = () => [
      200,
      {
        items: [
          {
            path: "reports/fees",
            description: "",
            sql: "select 1",
            parameters: [],
            ownership: "ui",
            draft: null,
          },
        ],
      },
    ];
    const stored = { kind: "query", schemaVersion: 1, key: "k1", body: { sql: "select 1" } };
    routes[`GET ${api}/drafts/reports/fees`] = () => [404, { code: "not_found", detail: "none" }];
    routes[`GET ${api}/resources/reports/fees`] = () => [200, stored];
    routes[`PUT ${api}/drafts/reports/fees`] = () => [200, { revision: 1 }];
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    fireEvent.click(await screen.findByRole("button", { name: "Name and path" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(await within(dialog).findByLabelText("Path"), {
      target: { value: "reports/charges" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save as a draft" }));
    await waitFor(() => expect(sent("PUT")).toHaveLength(1));
    expect(sent("PUT")[0]).toMatchObject({
      url: `${api}/drafts/reports/fees`,
      body: { kind: "query", path: "reports/charges", body: { sql: "select 1" } },
    });
    await waitFor(() => expect(decodeURIComponent(location.search)).toContain("reports/charges"));
    // The keyboard is where the person was (WLK-09a), not on the page body.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  test("the flow editor removes a deployed flow, as the script editor does", async () => {
    routes[`GET ${api}/drafts/orders/sync`] = () => [404, { code: "not_found", detail: "none" }];
    routes[`GET ${api}/resources/orders/sync`] = () => [
      200,
      {
        ownership: "ui",
        body: { nodes: { start: { type: "trigger", trigger: { type: "manual" } } }, edges: [] },
      },
    ];
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await answer("Delete");
    await waitFor(() => expect(sent("PUT")).toHaveLength(1));
    expect(sent("PUT")[0]).toMatchObject({
      url: `${api}/drafts/orders/sync`,
      body: { kind: "flow", deleted: true },
    });
  });

  test("a step added with nothing chosen is saved with the rest, and the editor says what it needs (FLW-09)", async () => {
    routes[`GET ${api}/drafts/orders/sync`] = () => [404, { code: "not_found", detail: "none" }];
    routes[`GET ${api}/resources/orders/sync`] = () => [
      200,
      {
        ownership: "ui",
        body: { nodes: { start: { type: "trigger", trigger: { type: "manual" } } }, edges: [] },
      },
    ];
    routes[`PUT ${api}/drafts/orders/sync`] = () => [200, { revision: 1 }];
    // happy-dom measures nothing, and the canvas's map of a step with no size loops.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(232);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly call: ResizeObserverCallback) {}
        observe(target: Element) {
          setTimeout(() => {
            this.call(
              [
                {
                  target,
                  contentRect: { width: 232, height: 60 },
                } as unknown as ResizeObserverEntry,
              ],
              this as unknown as ResizeObserver,
            );
          }, 20);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add step" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Run a flow/ }));
    // The unfinished step is counted in the header, which is the way to what needs fixing.
    const counted = () =>
      Number(
        screen
          .queryByRole("button", { name: /problems? to fix/ })
          ?.textContent?.match(/\d+/)?.[0] ?? 0,
      );
    await waitFor(() => expect(counted()).toBeGreaterThan(0));
    // The draft is saved with the unfinished step in it: nothing is held back.
    await waitFor(() => expect(sent("PUT")).toHaveLength(1), { timeout: 8000 });
    const saved = (
      (sent("PUT")[0] as NonNullable<ReturnType<typeof sent>[number]>).body as {
        body: { nodes: Record<string, { type: string }> };
      }
    ).body.nodes;
    expect(Object.values(saved).map((node) => node.type)).toContain("subflow");
  });

  test("a flow drafted for removal is shown as deployed and cannot be changed", async () => {
    routes[`GET ${api}/drafts`] = () => [
      200,
      { items: [{ path: "orders/sync", kind: "flow", deleted: true, change: "delete" }] },
    ];
    routes[`GET ${api}/drafts/orders/sync`] = () => [
      200,
      { path: "orders/sync", kind: "flow", revision: 2, deleted: true, body: {} },
    ];
    routes[`GET ${api}/resources/orders/sync`] = () => [
      200,
      {
        ownership: "ui",
        body: { nodes: { start: { type: "trigger", trigger: { type: "manual" } } }, edges: [] },
      },
    ];
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    expect(await screen.findByText(/This flow is removed in your drafts/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Add step" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "Keep this flow" })).toBeTruthy();
    const panel = screen.getByLabelText("The chosen step");
    expect(panel.querySelector("fieldset")?.disabled).toBe(true);
    // Nothing in it takes the focus then, so the panel does, for a keyboard to scroll it.
    expect(panel.tabIndex).toBe(0);
  });
});

describe("WLK-09a: the keyboard keeps its place", () => {
  test("a button that disables itself while it works is focused again once the draft is discarded", async () => {
    show(
      <RemoveDraftButton
        root={root}
        kind="query"
        path="reports/fees"
        noun="query"
        state="draft"
        onDone={() => {}}
      />,
    );
    const button = screen.getByRole("button", { name: "Delete draft" });
    button.focus();
    fireEvent.click(button);
    await answer("Delete draft");
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  test("a row that the action removes leaves the focus on what is left of its list, not on the page", async () => {
    const { RemoveButton } = await import("./ListScreen.tsx");
    const { useState } = await import("react");
    function Rows() {
      const [rows, setRows] = useState(["a", "b"]);
      return (
        <ul>
          {rows.map((name) => (
            <li key={name}>
              <RemoveButton
                label={`Remove ${name}`}
                confirm={`Remove ${name}?`}
                run={async () => {}}
                onDone={() => setRows((now) => now.filter((one) => one !== name))}
              />
            </li>
          ))}
        </ul>
      );
    }
    show(<Rows />);
    const first = screen.getByRole("button", { name: "Remove a" });
    first.focus();
    fireEvent.click(first);
    await answer("Remove a");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a" })).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove b" })),
    );
  });
});
