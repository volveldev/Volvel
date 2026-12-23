// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { autoLayout, type GraphNode } from "./flowCanvas.ts";
import { FlowEditor } from "./screens/FlowEditor.tsx";
import { show } from "./testing.tsx";

// What a person does in the flow editor, and what it then saves: the editor is drawn, a
// step is chosen as the address says, a field is changed, and the autosaved draft is read.

// The canvas measures a step's handles when told to; what it is told is read here.
const measured = vi.hoisted(() => [] as string[]);
vi.mock("@xyflow/react", async (original) => {
  const real = await original<typeof import("@xyflow/react")>();
  return {
    ...real,
    // As vitest.setup.ts does for every test: this file's mock takes the place of that one.
    MiniMap: () => null,
    useUpdateNodeInternals: () => {
      const update = real.useUpdateNodeInternals();
      return (id: string | string[]) => {
        measured.push(String(id));
        update(id);
      };
    },
  };
});

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";
let puts: { body: { body: FlowBody } }[];
let zone: string | undefined;
let deployed: FlowBody;
let scripts: unknown[] = [];
/** Where the flow was arranged on its page. */
let arranged: Record<string, { x: number; y: number }> | undefined;
let clash = false;
/** Whether the flow's draft removes it. */
let removed = false;
/** What `GET resources` lists, and who owns the flow being opened. */
let listed: unknown[] = [];
let owner: "ui" | "code" = "ui";
/** The status the read of the flow's page answers with. */
let flowStatus = 200;
/** The path the flow has now, when the one it is opened by is an old one. */
let renamedTo: string | undefined;
/** What the member may do in the workspace. Nothing here: the server does not say. */
let held: string[] | undefined;

interface FlowBody {
  direction?: "vertical" | "horizontal";
  nodes: Record<string, Record<string, unknown>>;
  edges: { from: string; to: string; output?: string; error?: boolean }[];
  layout?: Record<string, { x: number; y: number }>;
}

const sendEmail = {
  path: "core/send-email",
  label: "Send email",
  category: "Core",
  description: "Sends a message.",
  takes: ["connection", "table", "event"],
  input: {
    properties: {
      connection: { type: "string", title: "Mail connection", "x-pick": "connection" },
      subject: { type: "string", title: "Subject" },
    },
    required: ["connection", "subject"],
  },
};

const gate = {
  path: "core/gate",
  label: "Gate",
  category: "Core",
  description: "Lets a few through.",
  takes: [],
  input: {
    properties: {
      level: { type: "integer", title: "Level", enum: [1, 2] },
      flag: { type: "boolean", title: "Flag" },
    },
    required: [],
  },
};

beforeEach(() => {
  puts = [];
  zone = undefined;
  scripts = [];
  arranged = undefined;
  clash = false;
  removed = false;
  listed = [];
  owner = "ui";
  flowStatus = 200;
  renamedTo = undefined;
  held = undefined;
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    const send = (status: number, reply: unknown) =>
      new Response(reply === null ? null : JSON.stringify(reply), { status });
    if (method === "PUT" && clash && path === `${api}/drafts/orders/sync`)
      return send(409, { status: 409, code: "draft_changed", detail: "Someone else saved this." });
    if (method === "PUT" && path === `${api}/drafts/orders/sync`) {
      puts.push({ body: JSON.parse(init.body as string) });
      return send(200, { revision: puts.length });
    }
    if (method !== "GET") return send(204, null);
    if (path === `${api}/drafts`)
      return send(200, { items: removed ? [{ path: "orders/sync", deleted: true }] : [] });
    if (path === `${api}/drafts/orders/sync` && removed)
      return send(200, { deleted: true, revision: 1, body: { nodes: {}, edges: [] } });
    if (path === `${api}/drafts/orders/sync`) return send(404, { code: "not_found", detail: "" });
    if (renamedTo && path === `${api}/flows/orders/sync`)
      return send(404, { status: 404, code: "not_found", detail: "The flow was not found." });
    if (path === `${api}/flows/${renamedTo ?? "orders/sync"}`)
      return flowStatus === 200
        ? send(200, { layout: arranged })
        : send(flowStatus, { status: flowStatus, detail: "The layout read failed." });
    if (path === `${api}/resources/orders/sync`)
      return send(200, { path: renamedTo ?? "orders/sync", ownership: owner, body: deployed });
    if (path === `${api}/resources`) return send(200, { items: listed });
    if (path === api) return send(200, { timeZone: zone });
    if (path === `${api}/allowed` && held) return send(200, { allowed: held });
    if (path === `${api}/scripts`) return send(200, { items: scripts });
    if (path === "/api/v1/core-nodes") return send(200, { items: [sendEmail, gate] });
    return send(200, { items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const manual = { type: "trigger", trigger: { type: "manual" } };

/** Opens the flow with a step chosen, and waits for its settings. */
/** Waits for the chosen step's drawer: its name, with the pencil to rename it. */
const DRAWER = Symbol("the step's drawer");
async function openAt(body: FlowBody, step: string, settings: string | RegExp | typeof DRAWER) {
  deployed = body;
  history.replaceState(null, "", `/?step=${step}`);
  show(<FlowEditor root={root} link={link} path="orders/sync" />);
  if (settings === DRAWER) await screen.findByRole("button", { name: `Rename ${step}` });
  else await screen.findByText(settings);
}
const lastSaved = async (): Promise<FlowBody> => {
  await waitFor(() => expect(puts.length).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return (puts.at(-1) as (typeof puts)[number]).body.body;
};
const rename = (label: string, index: number, to: string) => {
  if (label === "Name" && index === 0) {
    // A step's name: the pencil in the drawer's header (unless a refusal kept it open), then Enter.
    const open = screen.queryByRole("textbox", { name: "Step name" });
    if (!open) fireEvent.click(screen.getByRole("button", { name: /^Rename / }));
    const box = screen.getByRole("textbox", { name: "Step name" });
    fireEvent.change(box, { target: { value: to } });
    fireEvent.keyDown(box, { key: "Enter" });
    return;
  }
  // The other fields called Name (a case's) came after the step's own Name box, which is gone.
  const field = screen.getAllByLabelText(label)[
    label === "Name" ? index - 1 : index
  ] as HTMLInputElement;
  fireEvent.change(field, { target: { value: to } });
  fireEvent.submit(field.closest("form") as HTMLFormElement);
};

/** A canvas with room: happy-dom measures nothing, and a connection is drawn only between measured steps. */
const measuredCanvas = () => {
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
};

describe("the flow editor, as a person uses it", () => {
  /** Opens a flow of one step, placed at 10 in its body and at 700 on its page. */
  const openArranged = () => {
    deployed = { nodes: { start: manual }, edges: [], layout: { start: { x: 10, y: 0 } } };
    arranged = { start: { x: 700, y: 0 } };
    return show(<FlowEditor root={root} link={link} path="orders/sync" />);
  };
  const placed = async () => {
    await waitFor(() => expect(document.querySelector(".react-flow__node")).toBeTruthy());
    return (document.querySelector(".react-flow__node") as HTMLElement).style.transform;
  };

  test("a layout that cannot be read is said, and the old positions are not shown", async () => {
    flowStatus = 500;
    openArranged();
    await screen.findByText("The layout read failed.");
    expect(document.querySelector(".react-flow__node")).toBeNull();
  });

  test("someone who may not read the flow's page opens the flow as deployed, and is told", async () => {
    flowStatus = 403;
    openArranged();
    expect(await placed()).toContain("translate(10px");
    await screen.findByText(/ask a tenant admin for permission to read flows/);
  });

  test("a renamed flow opened by its old path has the positions it was arranged in", async () => {
    renamedTo = "orders/moved";
    openArranged();
    expect(await placed()).toContain("translate(700px");
    expect(screen.queryByText(/You do not have permission/)).toBeNull();
  });

  for (const width of [768, 390]) {
    test(`at ${width} pixels wide, This flow opens the flow's own settings, and nothing stays over them`, async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Number.POSITIVE_INFINITY),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      deployed = { nodes: { start: manual }, edges: [] };
      show(<FlowEditor root={root} link={link} path="orders/sync" />);
      await screen.findByRole("button", { name: "Test" });
      expect(screen.queryByRole("textbox", { name: /What it does/ })).toBeNull();
      const more = screen.queryByRole("button", { name: /^More: this flow/ });
      expect(more === null).toBe(width === 768);
      if (more) fireEvent.click(more);
      fireEvent.click(await screen.findByRole("button", { name: "This flow" }));
      expect(await screen.findByRole("textbox", { name: /What it does/ })).toBeTruthy();
      await waitFor(() => expect(document.activeElement?.textContent).toBe("This flow"));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "More" })).toBeNull());
    });
  }

  test("renaming a schedule that came with the flow leaves its time zone alone (FLW-03)", async () => {
    zone = "America/New_York";
    await openAt(
      {
        nodes: { every: { type: "trigger", trigger: { type: "schedule", cron: "0 9 * * *" } } },
        edges: [],
      },
      "every",
      DRAWER,
    );
    // The workspace's zone is known before the rename.
    await waitFor(() => expect(screen.getAllByText(/America\/New_York/).length).toBeGreaterThan(0));
    rename("Name", 0, "daily");
    const saved = await lastSaved();
    expect(Object.keys(saved.nodes)).toEqual(["daily"]);
    expect(
      (saved.nodes.daily as { trigger: { timezone?: string } }).trigger.timezone,
    ).toBeUndefined();
  });

  test("a name an expression keeps is refused on the field, saying why, and renaming rewrites both forms of a reference", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          quote: { type: "set", values: { amount: "1.0" } },
          use: {
            type: "set",
            values: {
              a: "quote.amount",
              b: "steps.quote.output.amount",
              c: "steps['quote'].output.amount",
              d: "has(quote.amount)",
              e: "'quote.amount'",
            },
          },
        },
        edges: [
          { from: "start", to: "quote" },
          { from: "quote", to: "use" },
        ],
      },
      "quote",
      DRAWER,
    );
    rename("Name", 0, "list");
    expect(
      await screen.findByText(/"list" is a word CEL keeps, so a step cannot be called that/),
    ).toBeTruthy();
    expect(screen.getByText(/Choose another name, such as "list_step"/)).toBeTruthy();
    rename("Name", 0, "price");
    const saved = await lastSaved();
    expect(Object.keys(saved.nodes)).toContain("price");
    expect((saved.nodes.use as { values: Record<string, string> }).values).toEqual({
      a: "price.amount",
      b: "steps.price.output.amount",
      c: "steps['price'].output.amount",
      d: "has(price.amount)",
      e: "'quote.amount'",
    });
  });

  test("WLK-15: a renamed case has its handle measured again, so its edge stays drawn", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          route: { type: "branch", cases: [{ name: "a", when: "true" }] },
          x: { type: "join" },
        },
        edges: [
          { from: "start", to: "route" },
          { from: "route", to: "x", output: "a" },
        ],
      },
      "route",
      "Cases, tried in order",
    );
    measured.length = 0;
    // A case is edited by its row.
    fireEvent.click(screen.getByRole("button", { name: /^a\b/ }));
    rename("Name", 1, "b");
    await waitFor(() => expect(measured).toContain("route"));
  });

  test("WLK-15: the state is said once in the header, not as a pill and again as a word", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", DRAWER);
    await screen.findByText("Deployed");
    expect(screen.getAllByText("Deployed")).toHaveLength(1);
  });

  test("WLK-15: a deployed flow opens where it was last arranged on its page", async () => {
    arranged = { start: { x: 777, y: 40 } };
    await openAt({ nodes: { start: manual }, edges: [] }, "start", DRAWER);
    await waitFor(() => {
      const card = document.querySelector('.react-flow__node[data-id="start"]') as HTMLElement;
      expect(card.style.transform).toContain("777px");
    });
  });

  test("renaming a webhook start keeps its address by the old name as its key (FLW-04)", async () => {
    await openAt(
      { nodes: { hook: { type: "trigger", trigger: { type: "webhook" } } }, edges: [] },
      "hook",
      DRAWER,
    );
    rename("Name", 0, "intake");
    const saved = await lastSaved();
    expect(saved.nodes.intake).toMatchObject({ type: "trigger", key: "hook" });
  });

  test("changing one field of a step keeps the grants written in code (FLW-05)", async () => {
    const grants = { connections: ["crm/main"], tables: ["orders"] };
    await openAt(
      {
        nodes: {
          start: manual,
          send: { type: "script", script: "core/send-email", inputs: {}, with: grants },
        },
        edges: [{ from: "start", to: "send" }],
      },
      "send",
      "Sends a message.",
    );
    fireEvent.click(await screen.findByLabelText(/^subject/));
    fireEvent.change(screen.getByLabelText(/^subject/), { target: { value: "'Hello'" } });
    const saved = await lastSaved();
    expect(saved.nodes.send).toMatchObject({ inputs: { subject: "'Hello'" }, with: grants });
  });

  test("a flow of the repository offers only the tables, events and connections the repository defines (p31 fc)", async () => {
    listed = [
      { kind: "table", path: "orders", ownership: "code" },
      { kind: "table", path: "console-notes", ownership: "ui" },
    ];
    owner = "code";
    await openAt(
      {
        nodes: {
          start: manual,
          send: { type: "script", script: "core/send-email", inputs: {} },
        },
        edges: [{ from: "start", to: "send" }],
      },
      "send",
      "Sends a message.",
    );
    // What it reaches is one row, which opens to the pickers.
    fireEvent.click(await screen.findByRole("button", { name: /^Reaches/ }));
    fireEvent.focus(await screen.findByLabelText("Tables it may read"));
    expect(await screen.findByRole("option", { name: "orders" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "console-notes" })).toBeNull();
  });

  test("a flow made in the console offers every table (p31 fc)", async () => {
    listed = [
      { kind: "table", path: "orders", ownership: "code" },
      { kind: "table", path: "console-notes", ownership: "ui" },
    ];
    await openAt(
      {
        nodes: {
          start: manual,
          send: { type: "script", script: "core/send-email", inputs: {} },
        },
        edges: [{ from: "start", to: "send" }],
      },
      "send",
      "Sends a message.",
    );
    // What it reaches is one row, which opens to the pickers.
    fireEvent.click(await screen.findByRole("button", { name: /^Reaches/ }));
    fireEvent.focus(await screen.findByLabelText("Tables it may read"));
    expect(await screen.findByRole("option", { name: "console-notes" })).toBeTruthy();
  });

  test("a name already used in Set values does not delete the other value (FLW-06)", async () => {
    await openAt(
      {
        nodes: { start: manual, fill: { type: "set", values: { one: "1", two: "2" } } },
        edges: [{ from: "start", to: "fill" }],
      },
      "fill",
      /Later steps read these as/,
    );
    const names = () => screen.getAllByLabelText("Name") as HTMLInputElement[];
    fireEvent.change(names()[1] as HTMLInputElement, { target: { value: "one" } });
    // Whatever is saved on the way, the first value is not given the second's.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    for (const put of puts) expect(put.body.body.nodes.fill?.values).not.toEqual({ one: "2" });
    fireEvent.change(names()[1] as HTMLInputElement, { target: { value: "three" } });
    const saved = await lastSaved();
    expect(saved.nodes.fill?.values).toEqual({ one: "1", three: "2" });
  });

  /** Which side of its card each connection point of the canvas is on. */
  const sides = () =>
    [...document.querySelectorAll(".react-flow__handle")].map((handle) => ({
      step: handle.closest(".react-flow__node")?.getAttribute("data-id"),
      id: handle.getAttribute("data-handleid") ?? "target",
      side: /react-flow__handle-(top|bottom|left|right)/.exec(handle.className)?.[1],
    }));
  const branchy: FlowBody = {
    nodes: {
      start: manual,
      route: {
        type: "branch",
        cases: [
          { name: "large", when: "true" },
          { name: "x".repeat(30), when: "true" },
        ],
      },
      first: { type: "set", values: { a: "1" } },
      second: { type: "script", script: `orders/${"a".repeat(53)}` },
    },
    edges: [
      { from: "start", to: "route" },
      { from: "route", to: "first", output: "large" },
      { from: "route", to: "second", output: "otherwise" },
    ],
  };

  test("a vertical flow has its in points at the top, its out points at the bottom, and a branch's ports named along the bottom", async () => {
    await openAt({ ...branchy, direction: "vertical" }, "route", /Cases, tried in order/);
    const route = sides().filter((one) => one.step === "route");
    expect(route.find((one) => one.id === "target")?.side).toBe("top");
    expect(route.filter((one) => one.id.startsWith("case:")).map((one) => one.side)).toEqual([
      "bottom",
      "bottom",
      "bottom",
    ]);
    // The error path takes the side that is neither in nor out.
    expect(route.find((one) => one.id === "error")?.side).toBe("right");
    expect(screen.getAllByTitle("large").length).toBeGreaterThan(0);
  });

  test("a flow with no direction is horizontal, and its saved positions are as they were", async () => {
    arranged = { start: { x: 5, y: 7 }, route: { x: 400, y: 7 } };
    await openAt(branchy, "route", /Cases, tried in order/);
    const route = sides().filter((one) => one.step === "route");
    expect(route.find((one) => one.id === "target")?.side).toBe("left");
    expect(route.find((one) => one.id === "case:large")?.side).toBe("right");
    expect(route.find((one) => one.id === "error")?.side).toBe("bottom");
    const place = document.querySelector('.react-flow__node[data-id="route"]') as HTMLElement;
    expect(place.style.transform).toContain("400px,7px");
    expect(screen.getByRole("button", { name: "Left to right" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test("the toggle draws the flow the other way, tidies it for that way, and one Undo takes both back", async () => {
    // Laid out by hand: every step on one line, wherever the person put it.
    arranged = {
      start: { x: 5, y: 7 },
      route: { x: 400, y: 7 },
      first: { x: 800, y: 7 },
      second: { x: 1200, y: 7 },
    };
    await openAt(branchy, "route", /Cases, tried in order/);
    const at = (id: string) =>
      (document.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement).style.transform;
    const byHand = Object.fromEntries(Object.keys(arranged).map((id) => [id, at(id)]));
    expect(byHand.route).toContain("400px,7px");
    fireEvent.click(screen.getByRole("button", { name: "Top to bottom" }));
    await waitFor(() =>
      expect(sides().find((one) => one.step === "route" && one.id === "target")?.side).toBe("top"),
    );
    // The connections are still on their ports.
    expect(sides().find((one) => one.step === "route" && one.id === "case:large")?.side).toBe(
      "bottom",
    );
    // Every step is laid out top to bottom, as "Tidy up" would.
    const tidied = autoLayout(
      branchy.nodes as Record<string, GraphNode>,
      branchy.edges,
      "vertical",
    );
    for (const [id, place] of Object.entries(tidied)) {
      expect(at(id)).toContain(`${place.x}px,${place.y}px`);
    }
    const route = tidied.route as { y: number };
    expect((tidied.start as { y: number }).y).toBeLessThan(route.y);
    expect((tidied.first as { y: number }).y).toBeGreaterThan(route.y);
    const saved = await lastSaved();
    expect(saved.direction).toBe("vertical");
    expect((saved as { layout?: Record<string, unknown> }).layout?.route).toEqual(tidied.route);
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("title")).toBe(
      "Undo: Change direction",
    );
    // One Undo: the old direction, and every step where the person had it.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(sides().find((one) => one.step === "route" && one.id === "target")?.side).toBe("left"),
    );
    expect(screen.getByRole("button", { name: "Left to right" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    for (const id of Object.keys(byHand)) expect(at(id)).toBe(byHand[id]);
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("title")).toBe(
      "Nothing to undo",
    );
  });

  test("a card is a step's icon, name and what it does, and says when it has a problem", async () => {
    await openAt(
      {
        direction: "vertical",
        nodes: { start: manual, orphan: { type: "script", script: "orders/check" } },
        edges: [],
      },
      "start",
      DRAWER,
    );
    const card = document.querySelector('.react-flow__node[data-id="orphan"]') as HTMLElement;
    expect(card.getAttribute("aria-label")).toMatch(/^orphan, script, orders\/check, 1 problem$/);
    expect(card.querySelector('[aria-label="1 problem"]')).not.toBeNull();
    // A long path and a long case are cut with their whole in a title.
    expect(card.querySelector('[title="orders/check"]')).not.toBeNull();
  });

  test("a 60 character path and a 30 character case are in a card, cut, with the whole in a title", async () => {
    await openAt({ ...branchy, direction: "vertical" }, "start", DRAWER);
    expect(document.querySelector(`[title="orders/${"a".repeat(53)}"]`)).not.toBeNull();
    expect(document.querySelector(`[title="${"x".repeat(30)}"]`)).not.toBeNull();
  });

  test("a + on every connection adds a step between its two ends, and the connection is two after", async () => {
    measuredCanvas();
    await openAt(
      {
        direction: "vertical",
        nodes: {
          start: manual,
          first: { type: "set", values: { a: "1" } },
          second: { type: "join" },
        },
        edges: [
          { from: "start", to: "first" },
          { from: "first", to: "second" },
        ],
      },
      "start",
      DRAWER,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Add a step between/ })).toHaveLength(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a step between first and second" }));
    expect((await screen.findByText(/Goes between first and second/)).textContent).toContain(
      "first and second",
    );
    fireEvent.click(await screen.findByRole("option", { name: /^Set values/ }));
    const saved = await lastSaved();
    expect(saved.edges).toContainEqual({ from: "first", to: "set" });
    expect(saved.edges).toContainEqual({ from: "set", to: "second" });
    expect(saved.edges).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /^Add a step between/ })).toHaveLength(3);
  });

  test("a case's connection keeps its case name on the first half when a step is put on it", async () => {
    measuredCanvas();
    await openAt({ ...branchy, direction: "vertical" }, "start", DRAWER);
    fireEvent.click(
      await screen.findByRole("button", { name: "Add a step between route and first" }),
    );
    fireEvent.click(await screen.findByRole("option", { name: /^Set values/ }));
    const saved = await lastSaved();
    expect(saved.edges).toContainEqual({ from: "route", to: "set", output: "large" });
    expect(saved.edges).toContainEqual({ from: "set", to: "first" });
  });

  test("a flow drafted for removal has no +", async () => {
    measuredCanvas();
    deployed = { ...branchy, direction: "vertical" };
    removed = true;
    history.replaceState(null, "", "/?step=start");
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    // A drawer that is read only: the name, with no pencil.
    await screen.findByRole("heading", { name: "start" });
    expect(screen.queryByRole("button", { name: /^Rename / })).toBeNull();
    await waitFor(() => expect(document.querySelectorAll(".react-flow__edge").length).toBe(3));
    expect(screen.queryAllByRole("button", { name: /^Add a step between/ })).toHaveLength(0);
  });

  test("a Branch added in the middle of a flow takes the connection on its first case (FLW-07)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          first: { type: "set", values: { a: "1" } },
          second: { type: "join" },
        },
        edges: [
          { from: "start", to: "first" },
          { from: "first", to: "second" },
        ],
      },
      "first",
      /Later steps read these as/,
    );
    fireEvent.click(screen.getByRole("button", { name: /Add step/ }));
    fireEvent.click(await screen.findByRole("option", { name: /^Branch/ }));
    const saved = await lastSaved();
    expect(saved.edges).toContainEqual({ from: "branch", to: "second", output: "yes" });
    expect(saved.edges).toContainEqual({ from: "first", to: "branch" });
    expect(saved.edges.some((edge) => edge.from === "branch" && edge.output === undefined)).toBe(
      false,
    );
  });

  test("WLK-17c: a draft saved from another window is said, not 'Saving...', and what was written can be copied", async () => {
    clash = true;
    await openAt(
      {
        nodes: { start: manual, first: { type: "set", values: { a: "1" } } },
        edges: [{ from: "start", to: "first" }],
      },
      "first",
      /Later steps read these as/,
    );
    fireEvent.click(screen.getByRole("button", { name: /Add step/ }));
    fireEvent.click(await screen.findByRole("option", { name: /^Branch/ }));
    expect(await screen.findByRole("button", { name: "Copy what I wrote" })).toBeTruthy();
    const status = screen
      .getAllByRole("status")
      .find((one) => /Saving|Not saved|Could not save/.test(one.textContent ?? ""));
    expect(status?.textContent).toBe("Not saved: someone else changed this flow");
  });

  test("WLK-15: in Add step, Enter in the search adds the first match", async () => {
    await openAt(
      {
        nodes: { start: manual, first: { type: "set", values: { a: "1" } } },
        edges: [{ from: "start", to: "first" }],
      },
      "first",
      /Later steps read these as/,
    );
    fireEvent.click(screen.getByRole("button", { name: /Add step/ }));
    const find = await screen.findByLabelText("Find a step");
    fireEvent.change(find, { target: { value: "branch" } });
    fireEvent.keyDown(find, { key: "Enter" });
    const saved = await lastSaved();
    expect(Object.values(saved.nodes).some((node) => node.type === "branch")).toBe(true);
    expect(screen.queryByLabelText("Find a step")).toBeNull();
  });

  test("A opens the picker for the chosen step, naming where the step goes; typing, Down and Enter add it; Escape gives the focus back", async () => {
    scripts = [
      {
        path: "inventory/check-stock",
        description: "Reads stock levels",
        timeoutSeconds: 60,
        inputSchema: { type: "object" },
        node: null,
      },
    ];
    await openAt(
      {
        nodes: {
          start: manual,
          first: { type: "set", values: { a: "1" } },
          second: { type: "join" },
        },
        edges: [
          { from: "start", to: "first" },
          { from: "first", to: "second" },
        ],
      },
      "first",
      /Later steps read these as/,
    );
    fireEvent.keyDown(document.body, { key: "a" });
    const find = await screen.findByRole("combobox", { name: "Find a step" });
    await waitFor(() => expect(document.activeElement).toBe(find));
    expect(screen.getByText("Goes between first and second; it gets first's output.")).toBeTruthy();
    expect(
      within(screen.getByRole("complementary", { name: "Steps to add" }))
        .getAllByRole("group")
        .map((one) => one.getAttribute("aria-label")),
    ).toEqual(["Your scripts", "Built in", "Flow", "Logic"]);
    // Escape closes it and the focus is on Add step again.
    fireEvent.keyDown(find, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Find a step" })).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Add step/ })),
    );
    // By keyboard alone: A, type, Down to the script, Enter.
    fireEvent.keyDown(document.body, { key: "a" });
    const again = await screen.findByRole("combobox", { name: "Find a step" });
    fireEvent.change(again, { target: { value: "check" } });
    fireEvent.keyDown(again, { key: "ArrowDown" });
    fireEvent.keyDown(again, { key: "Enter" });
    const saved = await lastSaved();
    expect(saved.nodes["check-stock".replace("-", "_")]).toMatchObject({
      type: "script",
      script: "inventory/check-stock",
    });
    expect(saved.edges).toContainEqual({ from: "first", to: "check_stock" });
    expect(saved.edges).toContainEqual({ from: "check_stock", to: "second" });
  });

  test("a step put on a connection from the picker is one change: one Undo takes both connections back", async () => {
    measuredCanvas();
    await openAt(
      {
        direction: "vertical",
        nodes: {
          start: manual,
          first: { type: "set", values: { a: "1" } },
          second: { type: "join" },
        },
        edges: [
          { from: "start", to: "first" },
          { from: "first", to: "second" },
        ],
      },
      "start",
      DRAWER,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Add a step between/ })).toHaveLength(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a step between first and second" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Approval/ }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Add a step between/ })).toHaveLength(3),
    );
    fireEvent.click(screen.getAllByRole("button", { name: /^Undo/ })[0] as HTMLElement);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Add a step between/ })).toHaveLength(2),
    );
  });

  test("the picker offers no starts when it goes after a step", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", DRAWER);
    fireEvent.click(screen.getByRole("button", { name: /^Add step/ }));
    expect(screen.queryByRole("group", { name: "Starts" })).toBeNull();
  });

  test("renaming a Branch case past another's name keeps each connection with its case (FLW-08)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          route: {
            type: "branch",
            cases: [
              { name: "a", when: "true" },
              { name: "ab", when: "false" },
            ],
          },
          x: { type: "join" },
          y: { type: "join" },
        },
        edges: [
          { from: "start", to: "route" },
          { from: "route", to: "x", output: "a" },
          { from: "route", to: "y", output: "ab" },
        ],
      },
      "route",
      "Cases, tried in order",
    );
    // The name is typed one key at a time: "ab" on the way to "abc" is another case's name.
    fireEvent.click(screen.getByRole("button", { name: /^a\b/ }));
    const first = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(first, { target: { value: "ab" } });
    fireEvent.change(first, { target: { value: "abc" } });
    const form = first.closest("form");
    if (form) fireEvent.submit(form);
    const saved = await lastSaved();
    expect(saved.edges).toContainEqual({ from: "route", to: "x", output: "abc" });
    expect(saved.edges).toContainEqual({ from: "route", to: "y", output: "ab" });
  });

  test("a removed Branch case takes its connection with it (FLW-08)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          route: {
            type: "branch",
            cases: [
              { name: "a", when: "true" },
              { name: "maybe", when: "false" },
            ],
          },
          x: { type: "join" },
          y: { type: "join" },
        },
        edges: [
          { from: "start", to: "route" },
          { from: "route", to: "x", output: "a" },
          { from: "route", to: "y", output: "maybe" },
        ],
      },
      "route",
      "Cases, tried in order",
    );
    fireEvent.click(screen.getByRole("button", { name: /^maybe\b/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove case" }));
    const saved = await lastSaved();
    expect(saved.edges.some((edge) => edge.output === "maybe")).toBe(false);
  });

  test("a For each added from the palette holds no empty script, so a flow chosen for it saves (FLW-10)", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", DRAWER);
    fireEvent.click(screen.getByRole("button", { name: /Add step/ }));
    fireEvent.click(await screen.findByRole("option", { name: /^For each/ }));
    const saved = await lastSaved();
    expect(saved.nodes.each).toBeDefined();
    expect("script" in (saved.nodes.each as object)).toBe(false);
  });

  test("a For each that takes its flow from the data is finished, and says so (FLW-14)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          each: {
            type: "foreach",
            items: "trigger.items",
            flowFrom: "trigger.flow",
            allow: ["a/child"],
          },
        },
        edges: [{ from: "start", to: "each" }],
      },
      "each",
      "The flow's path",
    );
    expect(screen.queryByText(/needs a script or a flow to run for each item/)).toBeNull();
    expect(
      (screen.getByRole("radio", { name: "Chosen by the data, from a list" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  test("clearing the expression of a flow chosen by the data keeps it chosen by the data (FLW-21)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          sub: { type: "subflow", flowFrom: "trigger.flow", allow: ["a/child"] },
        },
        edges: [{ from: "start", to: "sub" }],
      },
      "sub",
      "The flow's path",
    );
    fireEvent.click(screen.getByLabelText("The flow's path"));
    fireEvent.change(screen.getByLabelText("The flow's path"), {
      target: { value: "" },
    });
    // The field stays, and the draft says it is unfinished, as it was before the last key.
    expect(screen.getByLabelText("The flow's path")).toBeTruthy();
    expect(
      (screen.getByRole("radio", { name: "Chosen by the data, from a list" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    const saved = await lastSaved();
    expect(saved.nodes.sub).toMatchObject({ flowFrom: "", allow: ["a/child"] });
  });

  test("a number chosen from a list is written as a number, and an expression shows as one (FLW-20)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          pass: { type: "script", script: "core/gate", inputs: { flag: "trigger.flag" } },
        },
        edges: [{ from: "start", to: "pass" }],
      },
      "pass",
      "Lets a few through.",
    );
    // An expression in a yes/no field is shown as the expression it is, not as "Not set".
    expect(screen.getByLabelText(/^flag/).textContent).toContain("trigger · flag");
    fireEvent.click(screen.getByLabelText(/^level/));
    fireEvent.change(screen.getByLabelText(/^level/), { target: { value: "2" } });
    const saved = await lastSaved();
    expect((saved.nodes.pass as { inputs: Record<string, string> }).inputs.level).toBe("2");
  });

  test("a needed field is not marked optional (FLW-29)", async () => {
    await openAt(
      {
        nodes: { start: manual, stop: { type: "fail", message: "'Stopped'" } },
        edges: [{ from: "start", to: "stop" }],
      },
      "stop",
      "Text in quotes, or an expression that gives text.",
    );
    // A needed field is not marked optional.
    expect(screen.getByLabelText(/^Message/)).toBeTruthy();
    expect(screen.queryByText(/^Message \(optional\)/)).toBeNull();
  });

  test("a question named for the form itself is flagged as it is typed (FLW-18)", async () => {
    await openAt(
      {
        nodes: {
          start: {
            type: "trigger",
            trigger: {
              type: "form",
              title: "Tell us",
              fields: [{ name: "website", label: "Site", type: "text" }],
            },
          },
        },
        edges: [],
      },
      "start",
      "What it asks",
    );
    expect((await screen.findAllByText(/kept for the form itself/)).length).toBeGreaterThan(0);
  });

  test("a choice list takes Enter and spaces as they are typed (FLW-19)", async () => {
    await openAt(
      {
        nodes: {
          start: {
            type: "trigger",
            trigger: {
              type: "form",
              title: "Tell us",
              fields: [
                { name: "rating", label: "Rating", type: "select", options: ["One", "Two"] },
              ],
            },
          },
        },
        edges: [],
      },
      "start",
      "What it asks",
    );
    // A value is typed and entered: a value with spaces is one value, and it is kept.
    fireEvent.click(screen.getByRole("button", { name: /^Rating/ }));
    const list = (await screen.findByLabelText("Choices")) as HTMLInputElement;
    fireEvent.change(list, { target: { value: "Very good" } });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(list.value).toBe("");
    const saved = await lastSaved();
    const field = (saved.nodes.start as { trigger: { fields: { options: string[] }[] } }).trigger
      .fields[0];
    expect(field?.options).toEqual(["One", "Two", "Very good"]);
  });

  test("removing a step does not ask, says so, and Undo brings it back (D34)", async () => {
    await openAt(
      {
        nodes: { start: manual, fill: { type: "set", values: { a: "1" } } },
        edges: [{ from: "start", to: "fill" }],
      },
      "fill",
      /Later steps read these as/,
    );
    // Remove is in the drawer's ⋯ menu, never a red button at the bottom.
    expect(screen.queryByRole("button", { name: "Remove this step" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More for fill" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    // No question is put: the step is gone, and the message names it and offers Undo.
    expect(screen.queryByRole("dialog")).toBeNull();
    const undo = await screen.findByText(/Removed fill\./);
    expect(undo).toBeTruthy();
    expect(screen.queryByText("Values")).toBeNull();
    // The message's own Undo is the last of the buttons called that.
    fireEvent.click(screen.getAllByRole("button", { name: "Undo" }).at(-1) as HTMLElement);
    const saved = await lastSaved();
    expect(Object.keys(saved.nodes).sort()).toEqual(["fill", "start"]);
    expect(saved.edges).toContainEqual({ from: "start", to: "fill" });
  });

  test("a step's icon is drawn beside its label in the palette, and an unknown name is a puzzle piece (EXT-09, EXT-17)", async () => {
    const own = (path: string, icon: string, label: string) => ({
      path,
      description: "",
      timeoutSeconds: 60,
      inputSchema: { type: "object" },
      node: { label, icon },
    });
    scripts = [
      own("orders/ship", "truck", "Ship it"),
      own("orders/call", "globe", "Call out"),
      own("orders/odd", "no-such-icon", "Odd one"),
    ];
    await openAt({ nodes: { start: manual }, edges: [] }, "start", DRAWER);
    fireEvent.click(screen.getByRole("button", { name: /Add step/ }));
    const iconOf = async (label: string) => {
      const row = (await screen.findByText(label)).closest("[role=option]") as HTMLElement;
      return row.querySelector("svg")?.getAttribute("class") ?? "";
    };
    expect(await iconOf("Ship it")).toContain("lucide-truck");
    expect(await iconOf("Call out")).toContain("lucide-globe");
    expect(await iconOf("Odd one")).toContain("lucide-puzzle");
  });
  test("a schema typed for a manual start is still there after another step was chosen and this one again", async () => {
    await openAt(
      {
        nodes: { start: manual, route: { type: "branch", cases: [{ name: "a", when: "true" }] } },
        edges: [{ from: "start", to: "route" }],
      },
      "start",
      /What it takes, as JSON Schema/,
    );
    const box = () => screen.getByLabelText(/What it takes, as JSON Schema/) as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: '{ "type": "obj' } });
    await screen.findByText(/This is not JSON yet/);
    const goTo = (step: string) =>
      fireEvent.click(
        document.querySelector(`.react-flow__node[data-id="${step}"]`) as HTMLElement,
      );
    goTo("route");
    await screen.findByText("Cases, tried in order");
    goTo("start");
    await screen.findByLabelText(/What it takes, as JSON Schema/);
    expect(box().value).toBe('{ "type": "obj');
    await screen.findByText(/This is not JSON yet/);
  });
  test("w-builder 7: a field just added is not told to be named until its editor is closed", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", "Start form");
    fireEvent.click(screen.getByRole("button", { name: "Field" }));
    await screen.findByLabelText("Name in the flow");
    expect(screen.queryByText("Give the field a name.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close the field's editor" }));
    await screen.findByText("Give the field a name.");
    fireEvent.click(screen.getByRole("button", { name: /^New field/ }));
    fireEvent.change(await screen.findByLabelText("Name in the flow"), {
      target: { value: "client" },
    });
    await waitFor(() => expect(screen.queryByText("Give the field a name.")).toBeNull());
  });
  test("+ Field opens the new field's editor on its label, and the label names it (r-build)", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", "Start form");
    fireEvent.click(screen.getByRole("button", { name: "Field" }));
    const label = (await screen.findByLabelText("Label on the form")) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(label));
    fireEvent.change(label, { target: { value: "Stock line" } });
    expect((screen.getByLabelText("Name in the flow") as HTMLInputElement).value).toBe(
      "stock_line",
    );
  });
  test("a manual start's input is a list of fields, kept in step with the JSON box", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", "Start form");
    fireEvent.click(screen.getByRole("button", { name: "JSON Schema" }));
    const box = () => screen.getByLabelText(/What it takes, as JSON Schema/) as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Field" }));
    fireEvent.change(await screen.findByLabelText("Label on the form"), {
      target: { value: "Client" },
    });
    // The switch's own box (happy-dom also passes the press on through its label).
    const required = screen.getByRole("switch", { name: "Required" });
    fireEvent.click(required.parentElement?.querySelector("input") as HTMLInputElement);
    await waitFor(() => expect(required.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(screen.getByRole("radio", { name: "Whole no." }));
    fireEvent.change(screen.getByLabelText("Smallest"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /^Help text/ }));
    fireEvent.change(screen.getByLabelText("Help text"), {
      target: { value: "The client's number" },
    });
    await waitFor(() =>
      expect(JSON.parse(box().value)).toEqual({
        type: "object",
        properties: {
          client: {
            type: "integer",
            title: "Client",
            description: "The client's number",
            minimum: 1,
          },
        },
        required: ["client"],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close the field's editor" }));
    // What is typed in the JSON box is what the list shows.
    fireEvent.change(box(), {
      target: {
        value: JSON.stringify({
          type: "object",
          properties: { note: { type: "string", maxLength: 20 } },
        }),
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^note, text/ }));
    expect(await screen.findByText("At most 20 characters")).toBeTruthy();
    const remove = screen.getByRole("button", { name: "Remove field 1" });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(box().value).toBe(""));
    expect(screen.getByText(/No fields yet/)).toBeTruthy();
    // NARROW-3: the focus does not drop to the page when the field it was on is gone.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Field" })),
    );
  });
  test("two fields with one name say so, and say the JSON is not changed until they differ (FLW-dup)", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", "Start form");
    fireEvent.click(screen.getByRole("button", { name: "JSON Schema" }));
    const box = () => screen.getByLabelText(/What it takes, as JSON Schema/) as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Field" }));
    fireEvent.change(await screen.findByLabelText("Name in the flow"), {
      target: { value: "client" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Field" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Name in the flow") as HTMLInputElement).value).toBe(""),
    );
    fireEvent.change(screen.getByLabelText("Name in the flow"), { target: { value: "client" } });
    expect((await screen.findAllByText("Another field has this name.")).length).toBeGreaterThan(0);
    expect(screen.getByText(/The JSON below keeps the last schema/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name in the flow"), { target: { value: "note" } });
    await waitFor(() =>
      expect(Object.keys(JSON.parse(box().value).properties)).toEqual(["client", "note"]),
    );
    expect(screen.queryByText(/The JSON below keeps the last schema/)).toBeNull();
  });
  test("a schema with a title, and fields with titles, is shown by the list and written back with them (FLW-title)", async () => {
    await openAt(
      {
        nodes: {
          start: {
            type: "trigger",
            trigger: {
              type: "manual",
              input: {
                type: "object",
                title: "Refund",
                properties: { amount: { type: "number", title: "Amount in euros" } },
              },
            },
          },
          pay: { type: "script", script: "orders/pay", inputs: { total: "trigger.amount" } },
        },
        edges: [{ from: "start", to: "pay" }],
      },
      "start",
      "Start form",
    );
    expect(screen.queryByText(/The form cannot show this schema/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Amount in euros, number/ }));
    expect(((await screen.findByLabelText("Label on the form")) as HTMLInputElement).value).toBe(
      "Amount in euros",
    );
    // Renamed like a step: on Enter, and every step that reads it follows.
    const name = screen.getByLabelText("Name in the flow");
    expect(screen.getByText(/Renaming updates every step that reads it/)).toBeTruthy();
    fireEvent.change(name, { target: { value: "total" } });
    fireEvent.keyDown(name, { key: "Enter" });
    const saved = await lastSaved();
    expect((saved.nodes.start as { trigger: { input: unknown } }).trigger.input).toEqual({
      type: "object",
      title: "Refund",
      properties: { total: { type: "number", title: "Amount in euros" } },
    });
    expect((saved.nodes.pay as { inputs: unknown }).inputs).toEqual({ total: "trigger.total" });
  });
  test("a schema the form cannot show keeps the JSON box and says why", async () => {
    await openAt(
      {
        nodes: {
          start: {
            type: "trigger",
            trigger: {
              type: "manual",
              input: {
                type: "object",
                properties: { a: { oneOf: [{ type: "string" }, { type: "integer" }] } },
              },
            },
          },
        },
        edges: [],
      },
      "start",
      /What it takes, as JSON Schema/,
    );
    expect(screen.queryByRole("button", { name: "Field" })).toBeNull();
    expect(screen.getByText(/The form cannot show this schema/)).toBeTruthy();
    expect(screen.getByText(/"a" uses oneOf/)).toBeTruthy();
  });
});

describe("the canvas by keyboard alone (#159)", () => {
  const card = (id: string) =>
    document.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement;
  const key = (target: Element, key: string) => fireEvent.keyDown(target, { key, bubbles: true });
  /** What the canvas last said to a screen reader. */
  const said = () =>
    document.querySelector(
      '[data-testid="flow-canvas"] ~ [role="status"], .react-flow ~ [role="status"]',
    )?.textContent ??
    [...document.querySelectorAll('p[role="status"].sr-only')]
      .map((one) => one.textContent)
      .join("");

  test("the arrows go along the flow, Enter opens the settings and Escape comes back, C connects and Delete gives the focus to the step before", async () => {
    await openAt(
      {
        direction: "vertical",
        nodes: {
          start: manual,
          first: { type: "set", values: { a: "1" } },
          second: { type: "set", values: { b: "2" } },
        },
        edges: [{ from: "start", to: "first" }],
      },
      "start",
      DRAWER,
    );
    await waitFor(() => expect(card("first")).not.toBeNull());
    card("start").focus();
    key(card("start"), "ArrowDown");
    expect(document.activeElement).toBe(card("first"));
    // Said to a screen reader where nothing follows.
    key(card("first"), "ArrowDown");
    await waitFor(() => expect(said()).toBe("Nothing follows first."));

    key(card("first"), "Enter");
    // Enter opens the drawer at the pencil of the step's name.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Rename first"),
    );
    key(document.activeElement as Element, "Escape");
    await waitFor(() => expect(document.activeElement).toBe(card("first")));

    // A Set step has two ways out, next and its error path: the way is chosen first.
    key(card("first"), "c");
    await waitFor(() => expect(said()).toMatch(/^Connecting from first: by next, 1 of 2\./));
    key(card("first"), "Enter");
    await waitFor(() => expect(said()).toMatch(/^Connecting first by next to second, 1 of 1\./));
    key(card("first"), "Enter");
    await waitFor(() => expect(said()).toBe("Connected first to second."));
    const saved = await lastSaved();
    expect(saved.edges).toContainEqual({ from: "first", to: "second" });

    card("second").focus();
    key(card("second"), "Delete");
    await waitFor(() => expect(card("second")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(card("first")));
  }, 30_000);

  const twoSteps = {
    direction: "vertical" as const,
    nodes: { start: manual, first: { type: "set", values: { a: "1" } } },
    edges: [{ from: "start", to: "first" }],
  };

  test("a step moved with Shift and an arrow goes back with one Undo (#1089)", async () => {
    measuredCanvas();
    await openAt(twoSteps, "first", DRAWER);
    await waitFor(() => expect(card("first")).not.toBeNull());
    const place = () => card("first").style.transform;
    const before = place();
    card("first").focus();
    for (let press = 0; press < 3; press += 1)
      fireEvent.keyDown(card("first"), { key: "ArrowRight", shiftKey: true, bubbles: true });
    await waitFor(() => expect(place()).not.toBe(before));
    const undo = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    expect(undo.title).toBe("Undo: Move a step");
    fireEvent.click(undo);
    await waitFor(() => expect(place()).toBe(before));
    expect(undo.disabled).toBe(true);
  });

  test("Shift and an arrow move the step with the focus, selected or not, and the others with it only when it is one of them", async () => {
    measuredCanvas();
    await openAt(twoSteps, "first", DRAWER);
    await waitFor(() => expect(card("first")).not.toBeNull());
    const places = () => ["start", "first"].map((id) => card(id).style.transform);
    const press = (id: string) => {
      card(id).focus();
      fireEvent.keyDown(card(id), { key: "ArrowRight", shiftKey: true, bubbles: true });
    };
    const before = places();
    // "first" is the one chosen; "start" only has the focus.
    press("start");
    await waitFor(() => expect(places()[0]).not.toBe(before[0]));
    expect(places()[1]).toBe(before[1]);
    fireEvent.contextMenu(document.querySelector(".react-flow__pane") as Element);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Select every step" }));
    await waitFor(() => expect(card("first").classList.contains("selected")).toBe(true));
    const both = places();
    press("first");
    await waitFor(() => expect(places()[1]).not.toBe(both[1]));
    expect(places()[0]).not.toBe(both[0]);
  });

  test("a person who may not change flows cannot move, rename or delete one", async () => {
    held = ["resource:read"];
    measuredCanvas();
    deployed = twoSteps;
    history.replaceState(null, "", "/?step=first");
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    await screen.findByRole("heading", { name: "first" });
    const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
    for (const name of ["Tidy up", "Left to right", "Name and path", "Delete"])
      await waitFor(() =>
        expect(button(name).disabled || button(name).ariaDisabled === "true", name).toBe(true),
      );
    const before = card("start").style.transform;
    card("start").focus();
    fireEvent.keyDown(card("start"), { key: "ArrowRight", shiftKey: true, bubbles: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(card("start").style.transform).toBe(before);
    expect(puts).toHaveLength(0);
  });

  test("the flow is fitted into view again when the canvas is drawn anew at another width", async () => {
    // No place it was left at this session, which would be where it opens.
    sessionStorage.clear();
    measuredCanvas();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    let wide = true;
    const heard = new Set<() => void>();
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return wide;
      },
      addEventListener: (_: string, call: () => void) => heard.add(call),
      removeEventListener: (_: string, call: () => void) => heard.delete(call),
    }));
    await openAt(twoSteps, "first", DRAWER);
    const view = () =>
      (document.querySelector(".react-flow__viewport") as HTMLElement | null)?.style.transform;
    const origin = "translate(0px,0px) scale(1)";
    await waitFor(() => expect(view()?.replaceAll(", ", ",")).not.toBe(origin));
    const drawn = document.querySelector(".react-flow__viewport");
    wide = false;
    act(() => {
      for (const call of [...heard]) call();
    });
    await waitFor(() => expect(document.querySelector(".react-flow__viewport")).not.toBe(drawn));
    await waitFor(() => expect(view()?.replaceAll(", ", ",")).not.toBe(origin));
  });

  test("two steps moved one after the other are two Undos (#1089)", async () => {
    measuredCanvas();
    await openAt(twoSteps, "first", DRAWER);
    await waitFor(() => expect(card("first")).not.toBeNull());
    const places = () => ["start", "first"].map((id) => card(id).style.transform);
    const before = places();
    fireEvent.keyDown(card("first"), { key: "ArrowRight", shiftKey: true, bubbles: true });
    await waitFor(() => expect(places()[1]).not.toBe(before[1]));
    fireEvent.click(card("start"));
    await waitFor(() => expect(card("start").classList.contains("selected")).toBe(true));
    fireEvent.keyDown(card("start"), { key: "ArrowRight", shiftKey: true, bubbles: true });
    await waitFor(() => expect(places()[0]).not.toBe(before[0]));
    const undo = screen.getByRole("button", { name: "Undo" });
    fireEvent.click(undo);
    await waitFor(() => expect(places()[0]).toBe(before[0]));
    expect(places()[1]).not.toBe(before[1]);
    fireEvent.click(undo);
    await waitFor(() => expect(places()).toEqual(before));
  });

  test("a flow drafted for removal is read: Duplicate, Cut and Paste change nothing, and nothing waits to be saved (#1094)", async () => {
    measuredCanvas();
    deployed = twoSteps;
    removed = true;
    history.replaceState(null, "", "/?step=first");
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    await screen.findByRole("heading", { name: "first" });
    card("first").focus();
    const steps = () => document.querySelectorAll(".react-flow__node").length;
    fireEvent.keyDown(card("first"), { key: "d", ctrlKey: true, bubbles: true });
    const clip = (type: string, text: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const kept: Record<string, string> = { "text/plain": text };
      Object.assign(event, {
        clipboardData: {
          getData: (kind: string) => kept[kind] ?? "",
          setData: (kind: string, value: string) => {
            kept[kind] = value;
          },
        },
      });
      fireEvent(document, event);
      return kept["text/plain"] ?? "";
    };
    // It can still be copied from.
    const copied = clip("copy", "");
    expect(copied).toContain("first");
    clip("cut", "");
    clip("paste", copied);
    expect(steps()).toBe(2);
    expect(screen.queryByText(/Saving|Unsaved|Not saved/)).toBeNull();
    for (const name of ["Tidy up", "Left to right"])
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.contextMenu(card("first"));
    expect((await screen.findAllByRole("menuitem")).map((one) => one.textContent)).toEqual([
      expect.stringMatching(/^Copy/),
    ]);
  });

  test("nothing the editor put off is done once it is closed", async () => {
    let closed = false;
    const late: string[] = [];
    const watched =
      <Ask extends (run: never, ms?: number) => unknown>(ask: Ask, kind: string) =>
      (run: (...given: unknown[]) => void, ms?: number) => {
        const from = new Error().stack ?? "";
        // The editor's own, not React's or the canvas library's.
        const own = /FlowEditor\.tsx/.test(from);
        return ask(
          ((...given: unknown[]) => {
            if (closed && own) late.push(`${kind} ${ms ?? ""}`);
            run(...given);
          }) as never,
          ms,
        );
      };
    await openAt(twoSteps, "first", DRAWER);
    vi.stubGlobal("setTimeout", watched(setTimeout, "timer"));
    vi.stubGlobal("requestAnimationFrame", watched(requestAnimationFrame, "frame"));
    fireEvent.click(await screen.findByRole("button", { name: "Tidy up" }));
    fireEvent.click(screen.getByRole("button", { name: "Close the step's settings" }));
    cleanup();
    closed = true;
    vi.unstubAllGlobals();
    await new Promise((done) => setTimeout(done, 700));
    expect(late).toEqual([]);
  });

  test("Ctrl+S saves a flow taken over from the repository", async () => {
    owner = "code";
    await openAt(twoSteps, "first", "Take over…");
    fireEvent.click(screen.getByRole("button", { name: /^Take over/ }));
    const sure = await screen.findByRole("dialog");
    fireEvent.click(within(sure).getByRole("button", { name: /^Take over/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Tidy up" }));
    fireEvent.keyDown(document.body, { key: "s", ctrlKey: true, bubbles: true });
    await waitFor(() => expect(puts).toHaveLength(1));
  });
});

describe("a draft with a value of the wrong kind, as the API saves it", () => {
  /** The flow, with the step `greet` in the middle. */
  const flowOf = (greet: unknown): FlowBody => ({
    nodes: { start: manual, greet: greet as Record<string, unknown> },
    edges: [{ from: "start", to: "greet" }],
  });
  const place = { name: "Values that cannot be used" };

  test.each<[string, unknown, string]>([
    ["input", { type: "script", script: "a/b", input: {} }, "input"],
    [
      "one input",
      { type: "script", script: "core/send-email", inputs: { subject: 5 } },
      "inputs, subject",
    ],
    ["values", { type: "set", values: null }, "values"],
    ["cases", { type: "branch", cases: [null] }, "cases"],
    ["a case", { type: "branch", cases: [{ name: "a", when: {} }] }, "cases, number 1, when"],
    ["items", { type: "foreach", items: [1], script: "a/b" }, "items"],
    ["detail", { type: "approval", title: "x", detail: {} }, "detail"],
    ["headers", { type: "respond", headers: { a: 5 } }, "headers, a"],
    ["message", { type: "fail", message: {} }, "message"],
    ["filter", { type: "trigger", trigger: { type: "event", event: "a", filter: {} } }, "filter"],
    [
      "a form's fields",
      { type: "trigger", trigger: { type: "form", title: "x", fields: [5] } },
      "fields",
    ],
    ["the whole step", 5, "the step"],
  ])(
    "%s: it opens, is named, and a change of another step saves it as it was",
    async (_name, step, where) => {
      await openAt(flowOf(step), "greet", DRAWER);
      const values = await screen.findByRole("region", place);
      expect(within(values).getByText(where)).toBeTruthy();
      // A step that is no step has no field to fill in: the whole step goes.
      expect(within(values).queryByText(/Remove the step, and add a new one/) !== null).toBe(
        where === "the step",
      );
      expect(screen.getAllByText(/^greet (has a value it cannot use|cannot be read)/).length).toBe(
        1,
      );
      expect(puts).toEqual([]);
      cleanup();

      await openAt(flowOf(step), "start", DRAWER);
      rename("Name", 0, "begin");
      const saved = await lastSaved();
      expect(Object.keys(saved.nodes)).toContain("begin");
      expect(saved.nodes.greet).toEqual(step);
    },
  );

  test("Remove takes the value out, and Undo brings it back", async () => {
    const step = { type: "script", script: "a/b", input: {} };
    await openAt(flowOf(step), "greet", DRAWER);
    fireEvent.click(await screen.findByRole("button", { name: "Remove the value of input" }));
    expect(screen.queryByRole("region", place)).toBeNull();
    expect((await lastSaved()).nodes.greet).toEqual({ type: "script", script: "a/b" });
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await screen.findByRole("region", place);
    expect((await lastSaved()).nodes.greet).toEqual(step);
  });

  test("a copy of the step has the value too", async () => {
    const step = { type: "branch", cases: 5 };
    await openAt(flowOf(step), "greet", DRAWER);
    fireEvent.keyDown(document.body, { key: "d", ctrlKey: true });
    const saved = await lastSaved();
    const copy = Object.keys(saved.nodes).find((id) => id !== "start" && id !== "greet") as string;
    expect(saved.nodes[copy]).toEqual(step);
  });
});
