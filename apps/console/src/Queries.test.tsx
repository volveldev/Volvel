// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { navigate } from "./router.tsx";
import { Queries } from "./screens/Queries.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";
let calls: { method: string; url: string; body: unknown; query?: string }[];
let maySql = true;
let maySave: boolean | undefined;
let listed: Record<string, unknown>[] | undefined;
let workspaceType = "production";

beforeEach(() => {
  calls = [];
  maySql = true;
  maySave = true;
  listed = undefined;
  workspaceType = "production";
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    // Who else is in a draft (#276) is not a write of it: answered, and not counted.
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const path = address.split("?")[0] as string;
    calls.push({ method, url: path, body, query: address.split("?")[1] ?? "" });
    if (path === api) return Response.json({ type: workspaceType });
    if (path === `${api}/queries/schema`) {
      return new Response(
        JSON.stringify({ tables: [], functions: [], maySql, maySave, mostRows: 10_000 }),
      );
    }
    if (path.startsWith(`${api}/queries/saved/`)) {
      return new Response(
        JSON.stringify({ columns: [], rows: [], truncated: false, tables: [], sql: "" }),
      );
    }
    if (path.startsWith(`${api}/drafts/`) && method === "PUT") {
      return new Response(JSON.stringify({ revision: 1, body: (body as { body: unknown }).body }));
    }
    if (path === `${api}/queries/run`) {
      return new Response(
        JSON.stringify({ columns: [], rows: [], truncated: false, tables: [], sql: "" }),
      );
    }
    if (path === `${api}/queries`) {
      if (listed) return new Response(JSON.stringify({ items: listed }));
      return new Response(
        JSON.stringify({
          items: [
            {
              path: "reports/fees",
              description: "",
              sql: "select $1::int as n",
              parameters: [{ name: "limit", type: "integer", label: "Limit" }],
              ownership: "ui",
              draft: null,
            },
          ],
        }),
      );
    }
    return new Response(JSON.stringify({ items: [] }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const ran = () => calls.filter((call) => call.url === `${api}/queries/run`);

async function write(text: string) {
  show(<Queries root={root} link={link} />);
  const box = (await screen.findByLabelText("The query")) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: text } });
}

describe("the parameters of a query written in SQL (DAT-15)", () => {
  test("an apostrophe in a comment does not hide the parameter after it", async () => {
    await write("-- what's this\nselect * from t where a = $1");
    await screen.findByLabelText("$1");
  });

  test("a dollar amount in a comment or a string is not a parameter", async () => {
    await write("/* costs $2024 */ select '$7' as price, \"$5000000\" from t where a = $1");
    await screen.findByLabelText("$1");
    expect(screen.queryByLabelText("$2")).toBeNull();
    expect(screen.queryByLabelText("$7")).toBeNull();
    expect(screen.queryByLabelText("$2024")).toBeNull();
    expect(screen.queryByLabelText("$5000000")).toBeNull();
  });
});

describe("what is typed for a parameter (DAT-14)", () => {
  test("a word for a whole number is said on its field, and nothing is run", async () => {
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    fireEvent.change(await screen.findByLabelText("Limit"), { target: { value: "abc" } });
    await screen.findByText("Must be a whole number.");
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));
    await waitFor(() => expect(screen.getByText("Must be a whole number.")).toBeDefined());
    expect(ran()).toHaveLength(0);
  });
});

const savedRuns = () => calls.filter((call) => call.url.startsWith(`${api}/queries/saved/`));

describe("running a saved query without sql:read (QSD-MP7)", () => {
  test("an unchanged deployed query is run by name, as the route allows", async () => {
    maySql = false;
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    const field = await screen.findByLabelText("Limit");
    fireEvent.change(field, { target: { value: "7" } });
    const button = screen.getByRole("button", { name: /Run/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(savedRuns()).toHaveLength(1));
    expect(savedRuns()[0]?.url).toBe(`${api}/queries/saved/reports/fees`);
    expect(JSON.parse(new URLSearchParams(savedRuns()[0]?.query).get("params") ?? "{}")).toEqual({
      limit: 7,
    });
    expect(ran()).toHaveLength(0);
  });

  test("a query that is not written yet cannot be run, and the words say why", async () => {
    maySql = false;
    show(<Queries root={root} link={link} />);
    await screen.findByText(/sql:read/);
    // The browser is there; Run is not, and one line says what it takes (#674, POLISH-010).
    expect(screen.queryByRole("button", { name: /^Run/ })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Find a table or column" })).toBeDefined();
  });
});

describe("how many rows a run returns (QSD-MP8, #674)", () => {
  test("the limit is a chip: 1,000 to begin with, then 100, 1,000 or the most the server gives", async () => {
    await write("select 1");
    const chip = await screen.findByRole("button", { name: "Limit 1,000 rows to return" });
    fireEvent.click(screen.getByRole("button", { name: /^Run/ }));
    await waitFor(() => expect(ran()).toHaveLength(1));
    expect((ran()[0]?.body as { limit: number } | undefined)?.limit).toBe(1000);
    fireEvent.click(chip);
    const offered = (await screen.findAllByRole("menuitem")).map((one) => one.textContent);
    expect(offered).toEqual(["100", "1,000", "10,000, the most"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "10,000, the most" }));
    await screen.findByRole("button", { name: "Limit 10,000 rows to return" });
    fireEvent.click(screen.getByRole("button", { name: /^Run/ }));
    await waitFor(() => expect(ran()).toHaveLength(2));
    expect((ran()[1]?.body as { limit: number } | undefined)?.limit).toBe(10_000);
  });
});

describe("what a query says of itself (QSD-MP3)", () => {
  test("its description and what each parameter is are saved with it", async () => {
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Details" }));
    fireEvent.change(await screen.findByLabelText("What it is for"), {
      target: { value: "Fees by device" },
    });
    fireEvent.change(screen.getByLabelText("Name of parameter 1"), { target: { value: "least" } });
    fireEvent.change(screen.getByLabelText("Label of parameter 1"), {
      target: { value: "Least fee" },
    });
    fireEvent.change(screen.getByLabelText("Default of parameter 1"), { target: { value: "5" } });
    fireEvent.click(screen.getByLabelText("Parameter 1 is needed"));
    // Save ▾, then Save query (#678).
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Save query/ }));
    await waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
    const sent = calls.find((call) => call.method === "PUT")?.body as {
      body: { description: string; parameters: unknown[] };
    };
    expect(sent.body.description).toBe("Fees by device");
    expect(sent.body.parameters).toEqual([
      { name: "least", type: "integer", label: "Least fee", default: 5, required: true },
    ]);
  });

  test("a name that is not a name, and a default that does not fit, are said where they are", async () => {
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Details" }));
    fireEvent.change(await screen.findByLabelText("Name of parameter 1"), {
      target: { value: "Least Fee" },
    });
    await screen.findByText("Lowercase letters, digits and underscores, starting with a letter.");
    fireEvent.change(screen.getByLabelText("Default of parameter 1"), { target: { value: "x" } });
    await screen.findByText("Must be a whole number.");
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Save query/ }));
    await Promise.resolve();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });
});

describe("the saved queries in the table browser (DAT-30, #674)", () => {
  test("a title is shown with its path, and a rename says what it was", async () => {
    listed = [
      {
        path: "reports/fees",
        title: "Fees by device",
        description: "",
        sql: "select 1",
        parameters: [],
        ownership: "ui",
        draft: "changed",
        renamedFrom: "reports/old",
      },
    ];
    show(<Queries root={root} link={link} />);
    const list = await screen.findByRole("treegrid", { name: "Saved queries" });
    await within(list).findByText("Fees by device");
    expect(within(list).getByText(/reports\/fees, renamed from reports\/old/)).toBeDefined();
  });

  test("they are the shared folder list, and one opens from it by a click or by Enter (#872)", async () => {
    show(<Queries root={root} link={link} />);
    const list = await screen.findByRole("treegrid", { name: "Saved queries" });
    // Its folder opens and closes in place, as every folder list's does.
    const folder = await within(list).findByRole("button", { name: /^reports, folder, 1 query/ });
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    // In its folder, the query shows its own name.
    const name = await within(list).findByText("fees");
    expect(name.closest("tr")?.getAttribute("aria-level")).toBe("2");
    // Down from the folder's row, then Enter.
    const table = list.closest("table") ?? list;
    fireEvent.keyDown(table, { key: "ArrowDown" });
    fireEvent.keyDown(table, { key: "Enter" });
    await waitFor(() => expect(decodeURIComponent(location.search)).toContain("reports/fees"));
    await screen.findByRole("heading", { name: "reports/fees" });
    fireEvent.click(folder);
    await waitFor(() => expect(within(list).queryByText("fees")).toBeNull());
  });
});

describe("the table browser (#674)", () => {
  const schemaWith = (body: Record<string, unknown>) => {
    const before = globalThis.fetch;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      if (address.split("?")[0] === `${api}/queries/schema`) {
        return new Response(
          JSON.stringify({ functions: [], maySql: true, maySave: true, mostRows: 10_000, ...body }),
        );
      }
      if (address.split("?")[0] === `${api}/data-source-bindings`) {
        return Response.json({ items: [{ path: "old-records", bound: true }] });
      }
      return before(address, init);
    });
  };
  const tables = [
    {
      name: "appointments",
      display: null,
      rows: 14,
      columns: [{ name: "id", type: "uuid", references: null }],
    },
    {
      name: "invoices",
      display: null,
      rows: 2774,
      columns: [{ name: "total", type: "number", references: null }],
    },
    {
      name: "vetbase/visits",
      display: null,
      builtBy: "vetbase/visits",
      columns: [
        { name: "visit_no", type: "text", references: null },
        { name: "seen_at", type: "timestamp", references: null },
      ],
    },
  ];

  test("the workspace's tables with their counts, those pipelines build, and the data sources", async () => {
    schemaWith({ tables });
    show(<Queries root={root} link={link} />);
    const own = await screen.findByRole("tree", { name: "Workspace tables" });
    expect(within(own).getByRole("treeitem", { name: /appointments 14/ })).toBeDefined();
    expect(within(own).getByRole("treeitem", { name: /invoices 2,774/ })).toBeDefined();
    const built = screen.getByRole("tree", { name: "Built by pipelines" });
    expect(within(built).getByRole("treeitem", { name: /vetbase\/visits model/ })).toBeDefined();
    const sources = await screen.findByRole("tree", { name: "Data sources" });
    expect(within(sources).getByRole("treeitem", { name: /old-records read only/ })).toBeDefined();
    expect(screen.getByText("Drag a table or column into the SQL.")).toBeDefined();
  });

  test("a column is found by typing, and Enter puts it at the cursor (POLISH-007)", async () => {
    schemaWith({ tables });
    await write("select  from t");
    const box = screen.getByLabelText("The query") as HTMLTextAreaElement;
    box.setSelectionRange(7, 7);
    fireEvent.select(box);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a table or column" }), {
      target: { value: "seen" },
    });
    const column = await screen.findByRole("treeitem", { name: /seen_at timestamp/ });
    expect(screen.queryByRole("treeitem", { name: /appointments/ })).toBeNull();
    fireEvent.keyDown(column, { key: "Enter" });
    await waitFor(() =>
      expect((screen.getByLabelText("The query") as HTMLTextAreaElement).value).toContain(
        "seen_at",
      ),
    );
  });

  test("nothing found says what was looked for; no tables says where to make one", async () => {
    schemaWith({ tables });
    show(<Queries root={root} link={link} />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "Find a table or column" }), {
      target: { value: "xyz" },
    });
    await screen.findByText("No table or column matches “xyz”.");
    cleanup();
    schemaWith({ tables: [] });
    show(<Queries root={root} link={link} />);
    await screen.findByText(/No tables yet\. Make one in/);
    expect(screen.getByRole("link", { name: "Data › Tables" }).getAttribute("href")).toBe(
      `${link}/tables`,
    );
  });
});

describe("the header of an open query", () => {
  test("w-data 3: its state is an item of its own beside a long name, so it wraps and never runs under the buttons", async () => {
    listed = [
      {
        path: "reports/a-rather-long-path/of-many/parts/fees-by-device-and-week",
        title: "Fees",
        description: "",
        sql: "select 1",
        parameters: [],
        ownership: "ui",
        draft: "new",
      },
    ];
    history.replaceState(
      null,
      "",
      "/?query=reports/a-rather-long-path/of-many/parts/fees-by-device-and-week",
    );
    show(<Queries root={root} link={link} />);
    const title = await screen.findByRole("heading", { name: "Fees" });
    const pill = within(title.parentElement as HTMLElement).getByText("Draft, never deployed");
    expect(title.contains(pill)).toBe(false);
    // The whole path is said when the title is pointed at; a long title is cut, not wrapped mid-word.
    expect(within(title).getByText("Fees").getAttribute("title")).toBe(
      "reports/a-rather-long-path/of-many/parts/fees-by-device-and-week",
    );
    expect(title.className).toContain("truncate");
    expect(title.parentElement?.className).toContain("flex-wrap");
    expect(pill.closest("span.shrink-0")?.parentElement).toBe(title.parentElement);
  });
});

describe("what uses a saved query (REL-MP7)", () => {
  test("the open query says which dashboards show it, linked", async () => {
    const before = globalThis.fetch;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      // Who else is in a draft (#276) is not a write of it: answered, and not counted.
      if (address.includes("/presence/"))
        return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
      if (address.startsWith(`${api}/references`)) {
        return new Response(
          JSON.stringify({
            items: [
              {
                target: { kind: "query", name: "reports/fees" },
                by: { kind: "dashboard", path: "boards/fees" },
                how: "shows its rows",
              },
            ],
          }),
        );
      }
      return before(address, init);
    });
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Details" }));
    const list = await screen.findByRole("list", { name: "What uses reports/fees" });
    expect(list.textContent).toContain("boards/fees");
  });
});

describe("what the Queries screen offers, and what it says of one that is not there", () => {
  test("Save is not offered to someone who may not keep a query, and the words say what it takes (DAT-24)", async () => {
    maySave = false;
    await write("select 1");
    await screen.findByText(/resource:write/);
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  }, 30_000);

  test("Save is not offered in a production workspace, where queries are promoted (DAT-24)", async () => {
    show(<Queries root={root} link={link} editable={false} />);
    const box = (await screen.findByLabelText("The query")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "select 1" } });
    await screen.findByText(/dev workspace/);
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  }, 30_000);

  test("one that the repository keeps is read only until it is taken over (DAT-24)", async () => {
    listed = [
      {
        path: "reports/fees",
        description: "",
        sql: "select 1",
        parameters: [],
        ownership: "code",
        draft: null,
      },
    ];
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    await screen.findByText(/^Read-only\. The repository owns this query/);
    expect(screen.getByRole("button", { name: "Take over…" })).toBeTruthy();
  }, 30_000);

  test("an address that names no query says so, with a way to a new one (DAT-26)", async () => {
    history.replaceState(null, "", "/?query=reports/gone");
    show(<Queries root={root} link={link} />);
    await screen.findByText(/There is no query at reports\/gone/);
    expect(screen.queryByText("A new query")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New query" }));
    await screen.findByText("A new query");
    expect(window.location.search).toBe("");
  }, 30_000);

  test("a query renamed from its Name and path is followed to its new path (P31)", async () => {
    const before = globalThis.fetch;
    let renamed = false;
    vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
      // Who else is in a draft (#276) is not a write of it: answered, and not counted.
      if (address.includes("/presence/"))
        return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
      const method = init.method ?? "GET";
      const path = address.split("?")[0] as string;
      if (method === "GET" && path === `${api}/drafts/reports/fees`) {
        return new Response(JSON.stringify({ detail: "none" }), { status: 404 });
      }
      if (method === "GET" && path === `${api}/resources/reports/fees`) {
        return new Response(
          JSON.stringify({
            kind: "query",
            schemaVersion: 1,
            body: { sql: "select 1" },
            title: null,
            key: "reports/fees",
          }),
        );
      }
      if (method === "PUT" && path === `${api}/drafts/reports/fees`) {
        renamed = true;
        return new Response(JSON.stringify({ revision: 1, body: {} }));
      }
      if (path === `${api}/queries` && renamed) {
        return new Response(
          JSON.stringify({
            items: [
              {
                path: "reports/costs",
                description: "",
                sql: "select 1",
                parameters: [],
                ownership: "ui",
                draft: "changed",
              },
            ],
          }),
        );
      }
      return before(address, init);
    });
    history.replaceState(null, "", "/?query=reports/fees");
    show(<Queries root={root} link={link} />);
    fireEvent.click(await screen.findByRole("button", { name: "Name and path" }));
    const dialog = await screen.findByRole("dialog");
    const field = await within(dialog).findByLabelText("Path");
    fireEvent.change(field, { target: { value: "reports/costs" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save as a draft" }));
    await waitFor(() => expect(renamed).toBe(true));
    await waitFor(() =>
      expect(decodeURIComponent(window.location.search)).toContain("reports/costs"),
    );
    await new Promise((done) => setTimeout(done, 300));
    expect(screen.queryByText(/There is no (saved )?query at/)).toBeNull();
    expect(screen.getAllByText("reports/costs").length).toBeGreaterThan(0);
  }, 30_000);

  test("discarding the draft of a renamed query goes back to the path it has deployed (P31)", async () => {
    const before = globalThis.fetch;
    let discarded = false;
    let listAgain: () => void = () => {};
    const held = new Promise<void>((done) => {
      listAgain = done;
    });
    vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
      // Who else is in a draft (#276) is not a write of it: answered, and not counted.
      if (address.includes("/presence/"))
        return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
      const method = init.method ?? "GET";
      const path = address.split("?")[0] as string;
      if (path === `${api}/queries` && discarded) await held;
      if (method === "DELETE" && path.startsWith(`${api}/drafts/reports/costs`)) {
        discarded = true;
        return new Response(null, { status: 204 });
      }
      if (path === `${api}/queries`) {
        return new Response(
          JSON.stringify({
            items: [
              discarded
                ? {
                    path: "reports/fees",
                    description: "",
                    sql: "select 1",
                    parameters: [],
                    ownership: "ui",
                    draft: null,
                  }
                : {
                    path: "reports/costs",
                    description: "",
                    sql: "select 1",
                    parameters: [],
                    ownership: "ui",
                    draft: "changed",
                    renamedFrom: "reports/fees",
                  },
            ],
          }),
        );
      }
      if (method === "GET" && path.startsWith(`${api}/drafts/`)) {
        return new Response(JSON.stringify({ detail: "none" }), { status: 404 });
      }
      return before(address, init);
    });
    history.replaceState(null, "", "/?query=reports/costs");
    show(<Queries root={root} link={link} />);
    // A rare and costly action is under ⋯ (POLISH-003, F9).
    fireEvent.click(await screen.findByRole("button", { name: "More for reports/costs" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete draft" }));
    fireEvent.click(
      await within(await screen.findByRole("dialog")).findByRole("button", {
        name: "Delete draft",
      }),
    );
    await waitFor(() => expect(discarded).toBe(true));
    await waitFor(() =>
      expect(decodeURIComponent(window.location.search)).toContain("reports/fees"),
    );
    // The list is still being read: the query is on its way, and is not said to be missing.
    expect(screen.queryByText(/There is no (saved )?query at/)).toBeNull();
    expect(screen.getByRole("heading", { name: "reports/fees" })).toBeTruthy();
    listAgain();
    expect(await screen.findByRole("button", { name: "More for reports/fees" })).toBeTruthy();
    expect(screen.queryByText(/There is no (saved )?query at/)).toBeNull();
  }, 30_000);
});

test("a folder of saved queries has the ⋯ every screen's folders have (#766)", async () => {
  workspaceType = "dev";
  show(<Queries root={root} link={link} />);
  const list = await screen.findByRole("treegrid", { name: "Saved queries" });
  const more = await within(list).findByRole("button", { name: "Actions for the folder reports" });
  fireEvent.click(more);
  await waitFor(() =>
    expect(screen.getAllByRole("menuitem").map((one) => one.textContent)).toEqual([
      "Open folder",
      "Edit folder…Title, description, icon, order",
      "Move or rename…reports",
      "Delete folder…Nothing is in it",
    ]),
  );
});

describe("one query after another", () => {
  const two = ["first", "second"].map((name) => ({
    path: `reports/${name}`,
    description: "",
    sql: `select '${name}'`,
    parameters: [],
    ownership: "ui",
    draft: null,
  }));
  const openQuery = async (name: string) =>
    fireEvent.click(await screen.findByRole("row", { name: new RegExp(`^${name}`) }));
  const shows = (text: string) =>
    waitFor(() =>
      expect((screen.getByLabelText("The query") as HTMLTextAreaElement).value).toBe(text),
    );

  test("rows that arrive after another query is opened are not shown under it (#1092)", async () => {
    listed = two;
    const before = globalThis.fetch;
    const answers: (() => void)[] = [];
    vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
      if (!address.endsWith("/queries/run")) return before(address, init);
      const { sql } = JSON.parse(String(init.body)) as { sql: string };
      await new Promise<void>((done) => answers.push(done));
      return Response.json({
        columns: [{ name: "answer", type: "text" }],
        rows: [[`rows of ${sql}`]],
        truncated: false,
        tables: [],
        sql,
      });
    });
    history.replaceState(null, "", "/?query=reports/first");
    show(<Queries root={root} link={link} />);
    await shows("select 'first'");
    fireEvent.click(screen.getByRole("button", { name: /^Run/ }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await openQuery("second");
    await shows("select 'second'");
    answers[0]?.();
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByText("rows of select 'first'")).toBeNull();
    // The one that is open can be run while an earlier run goes on, and shows its own answer.
    fireEvent.click(screen.getByRole("button", { name: /^Run/ }));
    await waitFor(() => expect(answers).toHaveLength(2));
    await openQuery("first");
    await shows("select 'first'");
    fireEvent.click(screen.getByRole("button", { name: /^Run/ }));
    await waitFor(() => expect(answers).toHaveLength(3));
    answers[2]?.();
    await screen.findByText("rows of select 'first'");
    answers[1]?.();
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByText("rows of select 'second'")).toBeNull();
    expect(screen.getByText("rows of select 'first'")).toBeTruthy();
  });

  test("a query opened again after New query has its text, not an empty editor", async () => {
    listed = two;
    workspaceType = "dev";
    history.replaceState(null, "", "/?query=reports/first");
    show(<Queries root={root} link={link} />);
    await shows("select 'first'");
    fireEvent.click(screen.getByRole("button", { name: "More for reports/first" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New query" }));
    await shows("");
    await openQuery("first");
    await shows("select 'first'");
  });

  test("leaving the screen with SQL not saved asks first, and a query opened and not changed does not (#1093)", async () => {
    listed = two;
    workspaceType = "dev";
    history.replaceState(null, "", "/?query=reports/first");
    show(<Queries root={root} link={link} />);
    await shows("select 'first'");
    navigate("/elsewhere");
    expect(location.pathname).toBe("/elsewhere");
    history.replaceState(null, "", "/?query=reports/first");
    fireEvent.change(screen.getByLabelText("The query"), { target: { value: "select 42" } });
    navigate("/tables");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Leave without saving?");
    expect(dialog.textContent).toContain("Your changes to reports/first are not saved.");
    expect(location.pathname).toBe("/");
    fireEvent.click(within(dialog).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(location.pathname).toBe("/tables"));
  });
});
