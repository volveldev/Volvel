// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { changedScript, FlowEditor } from "./screens/FlowEditor.tsx";
import type { PickableNode } from "./screens/FlowSteps.tsx";
import { show } from "./testing.tsx";

// The settings of a flow's steps that the inspector once left to code: what each is drawn as,
// and what the draft then holds. Each test opens a flow, changes a field as a person does, and
// reads the autosaved draft.

configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
const api = `/api/v1${root}`;
let puts: { body: { body: FlowBody } }[];
let deployed: FlowBody;
let asked: string[];
let scripts: unknown[] = [];
let contractScripts: unknown[] = [];
let contractFlows: unknown[] = [];

interface FlowBody {
  nodes: Record<string, Record<string, unknown>>;
  edges: { from: string; to: string; output?: string; error?: boolean }[];
}

const sendEmail = {
  path: "core/send-email",
  label: "Send email",
  category: "Core",
  description: "Sends a message.",
  takes: ["connection"],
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
  asked = [];
  scripts = [];
  contractScripts = [];
  contractFlows = [];
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = address.split("?")[0] as string;
    asked.push(`${method} ${address}`);
    const send = (status: number, reply: unknown) =>
      new Response(reply === null ? null : JSON.stringify(reply), { status });
    if (method === "PUT" && path === `${api}/drafts/orders/sync`) {
      puts.push({ body: JSON.parse(init.body as string) });
      return send(200, { revision: puts.length });
    }
    if (method !== "GET") return send(204, null);
    if (path === `${api}/drafts/orders/sync`) return send(404, { code: "not_found", detail: "" });
    if (path === `${api}/resources/orders/sync`)
      return send(200, { ownership: "ui", body: deployed });
    if (path === api) return send(200, { timeZone: "UTC" });
    if (path === `${api}/scripts`) return send(200, { items: scripts });
    if (path === `${api}/flow-contracts`)
      return send(200, { scripts: contractScripts, flows: contractFlows });
    if (path === "/api/v1/core-nodes") return send(200, { items: [sendEmail, gate] });
    if (path === "/api/v1/tenants/t1/groups")
      return send(200, {
        items: [
          { key: "finance", name: "Finance" },
          { key: "ops", name: "Operations" },
        ],
      });
    if (path === "/api/v1/tenants/t1/roles")
      return send(200, {
        // A role the repository defines is a row for each workspace it is deployed to.
        items: [
          { name: "Approver", workspaceId: "w1" },
          { name: "Approver", workspaceId: "w2" },
          { name: "Reviewer", workspaceId: "w2" },
          { name: "Auditor", workspaceId: null },
        ],
      });
    return send(200, { items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const manual = { type: "trigger", trigger: { type: "manual" } };

async function openAt(body: FlowBody, step: string, settings: string | RegExp) {
  deployed = body;
  history.replaceState(null, "", `/?step=${step}`);
  show(<FlowEditor root={root} link={link} path="orders/sync" />);
  await screen.findByText(settings);
}
const lastSaved = async (): Promise<FlowBody> => {
  await waitFor(() => expect(puts.length).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return (puts.at(-1) as (typeof puts)[number]).body.body;
};
/** An expression field shows chips until it is opened: opening it is what a person does first. */
const open = (label: string) => {
  const field = screen.getByLabelText(label);
  if (field.hasAttribute("data-cel-chips")) fireEvent.click(field);
  return screen.getByLabelText(label);
};
const change = (label: string, value: string) =>
  fireEvent.change(open(label), { target: { value } });

describe("the inspector of a flow's steps", () => {
  test("a For each says how many items run at once, in its Options (FLW-MP1, #222)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          each: { type: "foreach", items: "trigger.list", script: "jobs/one" },
        },
        edges: [{ from: "start", to: "each" }],
      },
      "each",
      /One at a time · stops at the first failure/,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Options/ }));
    fireEvent.click(await screen.findByRole("radio", { name: "4" }));
    fireEvent.click(screen.getByRole("radio", { name: /Skip it and keep going/ }));
    expect((await lastSaved()).nodes.each).toMatchObject({ concurrency: 4, continueOnError: true });
    expect(screen.getByRole("button", { name: /^Options/ }).textContent).toContain(
      "4 at once · keeps going past a failed item",
    );
  });

  test("a step shows what it hands its script, and one can be taken away (FLW-MP3)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          send: {
            type: "script",
            script: "core/send-email",
            inputs: {},
            with: { connections: ["crm/main"], tables: ["orders"] },
          },
        },
        edges: [{ from: "start", to: "send" }],
      },
      "send",
      "Sends a message.",
    );
    // What it reaches is one row; opened, a grant written in code is shown even though the
    // workspace does not list it.
    fireEvent.click(await screen.findByRole("button", { name: /^Reaches/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove crm/main" }));
    const saved = await lastSaved();
    expect(saved.nodes.send?.with).toEqual({ tables: ["orders"] });
  });

  test("an approval's time limit is a number with a unit, and Wait is the same field (FLW-MP4)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          gate: { type: "approval", title: "Approve", timeoutSeconds: 7200 },
        },
        edges: [{ from: "start", to: "gate" }],
      },
      "gate",
      "Listed in",
    );
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("2");
    expect((screen.getByLabelText("Unit") as HTMLSelectElement).value).toBe("3600");
    change("Amount", "3");
    expect((await lastSaved()).nodes.gate).toMatchObject({ timeoutSeconds: 10800 });
    cleanup();

    await openAt(
      {
        nodes: { start: manual, wait: { type: "delay", seconds: 86400 } },
        edges: [{ from: "start", to: "wait" }],
      },
      "wait",
      /How long to wait/,
    );
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("Unit") as HTMLSelectElement).value).toBe("86400");
  });

  test("an approval says who may decide, by group and role (FLW-MP5)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          gate: {
            type: "approval",
            title: "Approve",
            approvers: { groups: ["finance"], roles: ["Approver"] },
          },
        },
        edges: [{ from: "start", to: "gate" }],
      },
      "gate",
      "Listed in",
    );
    expect(screen.getByText(/Only a member of one of these groups/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Remove finance" }));
    expect((await lastSaved()).nodes.gate?.approvers).toEqual({ roles: ["Approver"] });
  });

  test("the role picker lists each role once, and only those this workspace has (FLW-roles)", async () => {
    await openAt(
      {
        nodes: { start: manual, gate: { type: "approval", title: "Approve" } },
        edges: [{ from: "start", to: "gate" }],
      },
      "gate",
      "Listed in",
    );
    fireEvent.focus(await screen.findByLabelText("Roles"));
    const names = (await screen.findAllByRole("option")).map((one) => one.textContent);
    expect(names.filter((name) => name === "Approver")).toHaveLength(1);
    expect(names).toContain("Auditor");
    expect(names).not.toContain("Reviewer");
  });

  test("with nobody named, an approval says anyone with the permission may decide (FLW-MP5)", async () => {
    await openAt(
      {
        nodes: { start: manual, gate: { type: "approval", title: "Approve" } },
        edges: [{ from: "start", to: "gate" }],
      },
      "gate",
      "Listed in",
    );
    expect(screen.getByText(/Anyone who holds the approval permission may decide/)).toBeTruthy();
  });

  const FERNHILL_DETAIL =
    "{'clinic': trigger.clinic, 'item': trigger.item, 'quantity': trigger.quantity, 'total': steps.quote.output.amount, 'on_hand': trigger.on_hand}";
  const approvalFlow = (gate: Record<string, unknown>): FlowBody => ({
    nodes: {
      start: manual,
      gate: { type: "approval", title: "Approve a stock order", ...gate },
      after: { type: "set", values: { x: "1" } },
    },
    edges: [{ from: "start", to: "gate" }],
  });

  test("an approval's detail is a list of fields, and Field adds one (FLW-approval-rows)", async () => {
    await openAt(approvalFlow({ detail: FERNHILL_DETAIL }), "gate", "Listed in");
    const list = screen.getByRole("list", { name: "Fields the approver sees" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect((within(list).getAllByLabelText("Label")[0] as HTMLInputElement).value).toBe("clinic");
    // A value is chips at rest, not {...} text.
    expect(within(list).getAllByLabelText("Value")[0]?.hasAttribute("data-cel-chips")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Field" }));
    // The new row is unfinished until it has a value, and is said to be.
    expect(await screen.findByText(/This field has no value yet/)).toBeTruthy();
    expect((await lastSaved()).nodes.gate?.detail).toBe(
      `${FERNHILL_DETAIL.slice(0, -1)}, 'Field 6': ''}`,
    );
  });

  test("a value half typed keeps the fields as fields, until it is finished (FLW-approval-rows)", async () => {
    // Typing `trigger.amount` passes through `trigger.`, which no map can hold. The panel used to
    // turn the whole detail into an expression there, and the box being typed in went away.
    await openAt(approvalFlow({ detail: "{'Amount': ''}" }), "gate", "Listed in");
    const list = screen.getByRole("list", { name: "Fields the approver sees" });
    fireEvent.click(within(list).getByRole("button", { name: /^Value/ }));
    const box = within(list).getByRole("textbox", { name: "Value" }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "trigger." } });
    expect(screen.getByRole("list", { name: "Fields the approver sees" })).toBeTruthy();
    expect(screen.queryByText(/its fields are not listed here/)).toBeNull();
    const still = within(screen.getByRole("list", { name: "Fields the approver sees" }));
    fireEvent.change(still.getByRole("textbox", { name: "Value" }), {
      target: { value: "trigger.amount" },
    });
    await waitFor(async () =>
      expect((await lastSaved()).nodes.gate?.detail).toBe("{'Amount': trigger.amount}"),
    );
    expect(screen.getByRole("list", { name: "Fields the approver sees" })).toBeTruthy();
  });

  test("a row can be moved and removed, and each says which (FLW-approval-rows)", async () => {
    await openAt(approvalFlow({ detail: "{'a': trigger.a, 'b': trigger.b}" }), "gate", "Listed in");
    fireEvent.click(screen.getByRole("button", { name: "Move b up" }));
    expect((await lastSaved()).nodes.gate?.detail).toBe("{'b': trigger.b, 'a': trigger.a}");
    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
    await waitFor(async () =>
      expect((await lastSaved()).nodes.gate?.detail).toBe("{'b': trigger.b}"),
    );
  });

  test("a detail written as an expression is left alone and shown as one (FLW-approval-rows)", async () => {
    await openAt(approvalFlow({ detail: "trigger.summary" }), "gate", "Listed in");
    expect(screen.queryByRole("list", { name: "Fields the approver sees" })).toBeNull();
    expect(screen.getByText(/its fields are not listed here/)).toBeTruthy();
    expect(screen.getByLabelText("Detail to show").textContent).toContain("summary");
  });

  test("the preview shows each label and its kind, and never values it does not have (FLW-approval-preview)", async () => {
    await openAt(approvalFlow({ detail: "{'Clinic': trigger.clinic}" }), "gate", "Listed in");
    const preview = screen.getByRole("region", { name: "What the approver sees" });
    expect(within(preview).getByText("Approve a stock order")).toBeTruthy();
    expect(within(preview).getByText("Clinic")).toBeTruthy();
    expect(within(preview).getByText(/Run a test to see real values/)).toBeTruthy();
    // The buttons are the approver's, drawn and not active.
    expect(
      (within(preview).getByRole("button", { name: /Approve \(preview/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test("the gave up outcome is there when the step gives up, and says why not when it does not (FLW-approval-outcomes)", async () => {
    await openAt(approvalFlow({ timeoutSeconds: 259200 }), "gate", "Listed in");
    expect(screen.getByLabelText("Gave up goes to")).toBeTruthy();
    expect(screen.getByLabelText("Refused goes to")).toBeTruthy();
    expect(screen.getByLabelText("Approved goes to")).toBeTruthy();
    cleanup();
    await openAt(approvalFlow({}), "gate", "Listed in");
    expect(screen.queryByLabelText("Gave up goes to")).toBeNull();
    expect(screen.getByText(/Gave up is not used: it waits as long as it takes/)).toBeTruthy();
    expect(screen.getByText(/Never: it waits as long as it takes/)).toBeTruthy();
  });

  test("each outcome is wired from its list, as a drag from its dot (FLW-approval-outcomes)", async () => {
    await openAt(approvalFlow({ timeoutSeconds: 60 }), "gate", "Listed in");
    for (const [label, output] of [
      ["Approved goes to", "approved"],
      ["Refused goes to", "refused"],
      ["Gave up goes to", "timed_out"],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: "after" } });
      await waitFor(async () =>
        expect((await lastSaved()).edges).toContainEqual({ from: "gate", to: "after", output }),
      );
    }
  });

  test("a failure is not a decision: IF IT FAILS says so, and no error edge is shown as an outcome (FLW-approval-outcomes)", async () => {
    await openAt(approvalFlow({}), "gate", "Listed in");
    expect(screen.getByText(/A refusal or giving up is not a failure/)).toBeTruthy();
    expect(screen.getAllByLabelText(/goes to$/)).toHaveLength(2);
  });

  test("an event start has its filter, which is not worked out against a run (FLW-MP6)", async () => {
    await openAt(
      {
        nodes: { start: { type: "trigger", trigger: { type: "event", event: "orders/new" } } },
        edges: [],
      },
      "start",
      /Only when \(optional\)/,
    );
    change("Only when (optional)", "event.payload.amount > 100");
    expect((await lastSaved()).nodes.start?.trigger).toMatchObject({
      type: "event",
      event: "orders/new",
      filter: "event.payload.amount > 100",
    });
    // It sees event and nothing else: no preview asks for `trigger` and `steps` to be read.
    expect(asked.filter((one) => one.includes("/expressions/value"))).toEqual([]);
    expect(screen.queryByText("Gives")).toBeNull();
  });

  test.each([
    ["a webhook", { type: "webhook" }],
    ["a schedule", { type: "schedule", cron: "0 9 * * *" }],
    ["an event", { type: "event", event: "orders/new" }],
  ])("%s start gives its runs tags (FLW-MP7)", async (_name, trigger) => {
    await openAt(
      { nodes: { start: { type: "trigger", trigger } }, edges: [] },
      "start",
      /Tags for each run/,
    );
    expect(screen.getByText(/^No tags\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a tag" }));
    change("Tag 1", "'order:' + string(trigger.id)");
    fireEvent.click(screen.getByRole("button", { name: "Add a tag" }));
    // A blank row is kept on screen and not saved.
    expect(await screen.findByText("Not saved until it has an expression.")).toBeTruthy();
    expect((await lastSaved()).nodes.start?.trigger).toMatchObject({
      tags: ["'order:' + string(trigger.id)"],
    });
    change("Tag 2", "'vip'");
    expect((await lastSaved()).nodes.start?.trigger).toMatchObject({
      tags: ["'order:' + string(trigger.id)", "'vip'"],
    });
  });

  test("a start's tags are one expression to a row, moved and removed by their buttons (FLW-tags)", async () => {
    await openAt(
      {
        nodes: {
          start: { type: "trigger", trigger: { type: "webhook", tags: ["'a'", "'b'", "'c'"] } },
        },
        edges: [],
      },
      "start",
      /Tags for each run/,
    );
    const list = screen.getByRole("list", { name: "Tags" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    // Each tag is an expression field: chips at rest, named by its place for the problem list.
    const second = screen.getByLabelText("Tag 2");
    expect(second.hasAttribute("data-cel-chips")).toBe(true);
    expect(second.closest("[data-field]")?.getAttribute("data-field")).toBe("trigger/tags/1");
    fireEvent.click(screen.getByRole("button", { name: "Move tag 3 up" }));
    expect((await lastSaved()).nodes.start?.trigger).toMatchObject({ tags: ["'a'", "'c'", "'b'"] });
    // The moved row keeps the focus, on its move button at its new place.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move tag 2 up" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove tag 1" }));
    await waitFor(async () =>
      expect((await lastSaved()).nodes.start?.trigger).toMatchObject({ tags: ["'c'", "'b'"] }),
    );
    // The focus stays in the list: on the tag that took the removed one's place.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Tag 1")));
    fireEvent.click(screen.getByRole("button", { name: "Remove tag 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove tag 1" }));
    await waitFor(async () =>
      expect((await lastSaved()).nodes.start?.trigger).not.toHaveProperty("tags"),
    );
    expect(screen.getByText(/^No tags\./)).toBeTruthy();
  });

  test("a manual start takes a JSON Schema for its input, and says when it is not JSON (FLW-MP8)", async () => {
    await openAt({ nodes: { start: manual }, edges: [] }, "start", /What it takes, as JSON Schema/);
    change("What it takes, as JSON Schema (optional)", '{"type": "object", ');
    expect(
      await screen.findByText(/This is not JSON yet, so the schema is not saved/),
    ).toBeTruthy();
    change(
      "What it takes, as JSON Schema (optional)",
      '{"type":"object","properties":{"sku":{"type":"string"}},"required":["sku"]}',
    );
    const saved = await lastSaved();
    expect(saved.nodes.start?.trigger).toEqual({
      type: "manual",
      input: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
    });
  });

  test("changing how a flow starts and back keeps what that start had (FLW-31)", async () => {
    const input = { type: "object", properties: { sku: { type: "string" } } };
    await openAt(
      { nodes: { start: { type: "trigger", trigger: { type: "manual", input } } }, edges: [] },
      "start",
      "Start form",
    );
    // How it starts is a row that opens the kinds.
    fireEvent.click(screen.getByRole("button", { name: /^How/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Event" }));
    await screen.findByText("Only when (optional)");
    fireEvent.click(screen.getByRole("radio", { name: "By hand" }));
    await screen.findByText("Start form");
    const saved = await lastSaved();
    expect(saved.nodes.start?.trigger).toEqual({ type: "manual", input });
  });

  test("a signed webhook says what was signed, the timestamp header and how old a request may be (FLW-MP9)", async () => {
    await openAt(
      {
        nodes: {
          start: {
            type: "trigger",
            trigger: {
              type: "webhook",
              verify: { scheme: "hmac-sha256", header: "x-signature", secret: "hook" },
            },
          },
        },
        edges: [],
      },
      "start",
      /What the sender signed/,
    );
    change("What the sender signed", "v0:{timestamp}:{body}");
    // What is signed includes the timestamp, so the header it comes in is needed.
    expect(
      await screen.findByText(/Name the header: what was signed includes the timestamp/),
    ).toBeTruthy();
    change("Header the timestamp is sent in", "x-slack-request-timestamp");
    change("Amount", "10");
    change("Unit", "60");
    const saved = await lastSaved();
    const verify = (saved.nodes.start as unknown as { trigger: { verify: unknown } }).trigger
      .verify;
    expect(verify).toEqual({
      scheme: "hmac-sha256",
      header: "x-signature",
      secret: "hook",
      signed: "v0:{timestamp}:{body}",
      timestampHeader: "x-slack-request-timestamp",
      toleranceSeconds: 600,
    });
  });

  test.each([
    ["a Set", { type: "set", values: { a: "1" } }],
    ["a Branch", { type: "branch", cases: [{ name: "big", when: "trigger.n > 1" }] }],
  ])("%s has an error path, chosen by field (FLW-MP10)", async (_name, step) => {
    await openAt(
      {
        nodes: { start: manual, calc: step, oops: { type: "fail", message: "'no'" } },
        edges: [
          { from: "start", to: "calc" },
          ...(step.type === "branch"
            ? [{ from: "calc", to: "oops", output: "big" }]
            : [{ from: "calc", to: "oops" }]),
        ],
      },
      "calc",
      "If it fails",
    );
    change("If it fails", "oops");
    const saved = await lastSaved();
    expect(saved.edges).toContainEqual({ from: "calc", to: "oops", error: true });
  });

  test("a choice, a yes/no and a pick can each be given by an expression (FLW-MP11)", async () => {
    await openAt(
      {
        nodes: { start: manual, gate: { type: "script", script: "core/gate", inputs: {} } },
        edges: [{ from: "start", to: "gate" }],
      },
      "gate",
      "Lets a few through.",
    );
    const switches = screen.getAllByRole("checkbox", { name: "Use an expression" });
    expect(switches).toHaveLength(2);
    fireEvent.click(switches[0] as HTMLElement);
    change("level", "trigger.level");
    expect((await lastSaved()).nodes.gate).toMatchObject({ inputs: { level: "trigger.level" } });
    cleanup();

    await openAt(
      {
        nodes: {
          start: manual,
          send: {
            type: "script",
            script: "core/send-email",
            inputs: { connection: "trigger.connection", subject: "'Hi'" },
          },
        },
        edges: [{ from: "start", to: "send" }],
      },
      "send",
      "Sends a message.",
    );
    // An expression that is not a chosen connection is shown as the expression it is.
    expect(screen.getByLabelText("connection").textContent).toContain("trigger · connection");
    expect(
      (screen.getByRole("checkbox", { name: "Use an expression" }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  test("the script a step runs is changed in place, keeping the fields the new one has (FLW-MP12)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          send: {
            type: "script",
            script: "core/send-email",
            inputs: { connection: "'mail/outbox'", subject: "'Hi'" },
            with: { connections: ["mail/outbox"] },
          },
        },
        edges: [{ from: "start", to: "send" }],
      },
      "send",
      "Sends a message.",
    );
    const script = within(
      screen.getByRole("complementary", { name: "The chosen step" }),
    ).getAllByRole("combobox")[0] as HTMLInputElement;
    expect(script.value).toBe("Send email");
    fireEvent.click(script);
    fireEvent.keyDown(script, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /Gate/ }));
    const saved = await lastSaved();
    expect(saved.nodes.send).toEqual({ type: "script", script: "core/gate", inputs: {} });
  });

  test("a step's panel draws the sections its kind uses, in the design's order", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          calc: { type: "script", script: "core/gate", inputs: {} },
          route: { type: "branch", cases: [{ name: "big", when: "trigger.n > 1" }] },
        },
        edges: [
          { from: "start", to: "calc" },
          { from: "calc", to: "route" },
        ],
      },
      "calc",
      "Lets a few through.",
    );
    const aside = () => screen.getByRole("complementary", { name: "The chosen step" });
    const sections = () =>
      [...aside().querySelectorAll("[data-section]")].map((one) =>
        one.getAttribute("data-section"),
      );
    // Runs → Input → Gives → Then (board 8), with Reaches a row before Then.
    await waitFor(() =>
      expect(sections()).toEqual(["runs", "input", "gives", "reaches", "next", "options"]),
    );
    cleanup();
    history.replaceState(null, "", "/?step=route");
    show(<FlowEditor root={root} link={link} path="orders/sync" />);
    // A branch's cases take Runs, and where each goes is in Then.
    await waitFor(() => expect(sections()).toEqual(["runs", "next"]));
    // Each section is a labelled region, headed in the design's words.
    const then = within(aside()).getByRole("region", { name: "What follows" });
    expect(within(then).getByRole("heading", { name: "Then" })).toBeTruthy();
    expect(within(then).getByLabelText("big goes to")).toBeTruthy();
  });

  test("the header's count goes to the first problem, and on each press to the next", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          one: { type: "script", script: "" },
          two: { type: "script", script: "" },
        },
        edges: [
          { from: "start", to: "one" },
          { from: "one", to: "two" },
        ],
      },
      "start",
      "Start form",
    );
    const count = await screen.findByRole("button", { name: /2 problems to fix/ });
    expect(count.textContent).toContain("2 problems to fix");
    const aside = () => screen.getByRole("complementary", { name: "The chosen step" });
    const named = () => within(aside()).getByRole("heading", { level: 2 }).textContent;
    fireEvent.click(count);
    await waitFor(() => expect(named()).toBe("one"));
    fireEvent.click(count);
    await waitFor(() => expect(named()).toBe("two"));
  });

  test("a workspace script's step says what the script reaches, in one line, and what it takes in one box each (#152)", async () => {
    const input = {
      properties: {
        line: { type: "string", description: "Stock line to reorder" },
        quantity: { type: "integer", description: "How many to order" },
      },
      required: ["line"],
    };
    scripts = [
      {
        path: "inventory/place-order",
        description: "Places an order with VetSupply.",
        deployed: true,
        inputSchema: input,
        node: null,
      },
    ];
    contractScripts = [
      {
        path: "inventory/place-order",
        description: "Places an order with VetSupply.",
        input,
        output: {},
        node: null,
        draft: false,
        deployed: true,
        uses: {
          connections: ["vetsupply/main"],
          connectionGroups: [],
          secrets: [],
          variables: [],
          events: [],
          tables: ["stock_orders"],
          sources: [],
        },
      },
    ];
    await openAt(
      {
        nodes: {
          start: manual,
          place: { type: "script", script: "inventory/place-order", inputs: {} },
        },
        edges: [{ from: "start", to: "place" }],
      },
      "place",
      "Places an order with VetSupply.",
    );
    // The Reaches row says it in a few words, and opens to all of it.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Reaches/ }).textContent).toContain(
        "vetsupply/main connection · 1 table",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Reaches/ }));
    const reaches = await waitFor(() => {
      const found = document.querySelector("[data-reaches]") as HTMLElement;
      expect(found.textContent).toContain("vetsupply/main connection");
      return found;
    });
    expect(reaches.textContent).toContain("stock_orders table");
    expect(reaches.textContent).toContain("It reaches nothing else.");
    // A script that takes no kind from the flow has no picker, only the line.
    expect(within(reaches).queryByRole("combobox")).toBeNull();
    expect(document.querySelectorAll("[data-input]")).toHaveLength(2);
    expect(screen.getByRole("region", { name: "What it takes" })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open the script inventory/place-order" })
        .getAttribute("href"),
    ).toContain("/scripts/edit/inventory/place-order?back=orders%2Fsync&backStep=place");
  });

  test("a step whose script was removed says so", async () => {
    await openAt(
      {
        nodes: { start: manual, gone: { type: "script", script: "old/removed", inputs: {} } },
        edges: [{ from: "start", to: "gone" }],
      },
      "gone",
      /is not a script of this workspace|This workspace has no scripts yet/,
    );
  });

  test("Set values: each row says what it gives, and a name that is not a word is explained (#156)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          calc: { type: "set", values: { total: "1 + 2", "my-total": "'a'" } },
        },
        edges: [{ from: "start", to: "calc" }],
      },
      "calc",
      /Later steps read these as/,
    );
    const list = screen.getByRole("list", { name: "Values" });
    await waitFor(() => expect(within(list).getByText("number")).toBeTruthy());
    expect(within(list).getByText("text")).toBeTruthy();
    expect(within(list).getByText(/is not a plain name/).textContent).toContain("calc['my-total']");
  });

  test("Set values: an undo of a name replaced in one change puts the name back", async () => {
    for (const typed of ["one", ""]) {
      await openAt(
        {
          nodes: { start: manual, calc: { type: "set", values: { one: "1", two: "2" } } },
          edges: [{ from: "start", to: "calc" }],
        },
        "calc",
        /Later steps read these as/,
      );
      const names = () =>
        screen.getAllByLabelText("Name").map((one) => (one as HTMLInputElement).value);
      fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
        target: { value: typed },
      });
      expect(names()).toEqual(["one", typed]);
      fireEvent.click(screen.getAllByRole("button", { name: /^Undo/ })[0] as HTMLElement);
      await waitFor(() => expect(names()).toEqual(["one", "two"]));
      expect(screen.queryByText(/Until then/)).toBeNull();
      cleanup();
    }
  });

  test("Set values: a value whose name is taken or empty is still in the draft, and a reload shows it", async () => {
    const flow = (values: Record<string, string>): FlowBody => ({
      nodes: { start: manual, calc: { type: "set", values } },
      edges: [{ from: "start", to: "calc" }],
    });
    for (const typed of ["one", ""]) {
      puts = [];
      await openAt(flow({ one: "1", two: "2" }), "calc", /Later steps read these as/);
      fireEvent.change(screen.getAllByLabelText("Name")[1] as HTMLElement, {
        target: { value: typed },
      });
      // Why the name is refused, and what the value is called until then.
      expect(await screen.findByText(/Until then, this value is saved as "two"\./)).toBeTruthy();
      // Another change saves the draft.
      fireEvent.click(screen.getByRole("button", { name: "Value" }));
      const saved = await lastSaved();
      expect(saved.nodes.calc?.values).toEqual({ one: "1", two: "2", value_3: "" });
      cleanup();
      await openAt(saved, "calc", /Later steps read these as/);
      expect(
        screen.getAllByLabelText("Name").map((one) => (one as HTMLInputElement).value),
      ).toEqual(["one", "two", "value_3"]);
      cleanup();
    }
  });

  describe("a refused name of a value", () => {
    const flow: FlowBody = {
      nodes: { start: manual, calc: { type: "set", values: { one: "1", two: "2" } } },
      edges: [{ from: "start", to: "calc" }],
    };
    const names = () =>
      screen.getAllByLabelText("Name").map((one) => (one as HTMLInputElement).value);
    const type = (at: number, value: string) =>
      fireEvent.change(screen.getAllByLabelText("Name")[at] as HTMLElement, { target: { value } });
    const said = 'calc, value 2: The name "one" is used twice. Each needs its own.';
    /** What a deploy asked the server for. */
    const deploys = () => asked.filter((one) => /changes\/(preview|deploy)/.test(one));

    test("stops the deploy with its step and its row, and is there when the person comes back", async () => {
      await openAt(flow, "calc", /Later steps read these as/);
      type(1, "one");
      // The draft has what can be stored, and the editor offers to deploy it.
      expect((await lastSaved()).nodes.calc?.values).toEqual({ one: "1", two: "2" });
      expect(JSON.stringify(puts)).not.toContain("refused");
      // The step is left.
      fireEvent.click(screen.getByRole("button", { name: /^Close/ }));
      await waitFor(() => expect(screen.queryAllByLabelText("Name")).toHaveLength(0));
      fireEvent.click(await screen.findByRole("button", { name: "Deploy" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "This change only" }));
      expect(await screen.findByText(`Not deployed: ${said}`)).toBeTruthy();
      expect(deploys()).toEqual([]);
      // The way to it opens the step, with the name as it was typed and the cursor in it.
      fireEvent.click(screen.getByRole("button", { name: "Go to the first" }));
      await waitFor(() => expect(names()).toEqual(["one", "one"]));
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getAllByLabelText("Name")[1] as HTMLElement),
      );
      // With a name that can be used, it is deployed.
      type(1, "three");
      expect((await lastSaved()).nodes.calc?.values).toEqual({ one: "1", three: "2" });
      fireEvent.click(await screen.findByRole("button", { name: "Deploy" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "This change only" }));
      await waitFor(() => expect(deploys().length).toBeGreaterThan(0));
    });

    test("is kept when the step is renamed, and an undo takes it back", async () => {
      await openAt(flow, "calc", /Later steps read these as/);
      type(1, "");
      expect(await screen.findByRole("button", { name: /^1 problem to fix/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(names()).toEqual(["one", "two"]));
      expect(screen.queryByRole("button", { name: /^1 problem to fix/ })).toBeNull();
      type(1, "");
      fireEvent.click(screen.getByRole("button", { name: "Rename calc" }));
      const name = await screen.findByDisplayValue("calc");
      fireEvent.change(name, { target: { value: "sums" } });
      fireEvent.keyDown(name, { key: "Enter" });
      await screen.findByRole("button", { name: "Rename sums" });
      expect(names()).toEqual(["one", ""]);
      expect(screen.getByRole("button", { name: /^1 problem to fix/ })).toBeTruthy();
    });

    test("stays beside a value of the wrong kind, through a rename, an undo and the way back", async () => {
      const values = { total: 5, one: "1", two: "2" } as unknown as Record<string, string>;
      await openAt(
        { ...flow, nodes: { start: manual, calc: { type: "set", values } } },
        "calc",
        /Later steps read these as/,
      );
      type(2, "one");
      // Saved in between: two changes within a second are one step to undo.
      expect((await lastSaved()).nodes.calc?.values).toEqual({ total: 5, one: "1", two: "2" });
      type(0, "sum");
      expect(names()).toEqual(["sum", "one", "one"]);
      expect((await lastSaved()).nodes.calc?.values).toEqual({ sum: 5, one: "1", two: "2" });
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(names()).toEqual(["total", "one", "one"]));
      fireEvent.click(screen.getByRole("button", { name: /^Close/ }));
      await waitFor(() => expect(screen.queryAllByLabelText("Name")).toHaveLength(0));
      fireEvent.click(await screen.findByText("calc"));
      await waitFor(() => expect(names()).toEqual(["total", "one", "one"]));
      expect((await lastSaved()).nodes.calc?.values).toEqual({ total: 5, one: "1", two: "2" });
      // The wrong value goes, and the refused name is still asked for.
      fireEvent.click(screen.getByRole("button", { name: /^Remove the value of/ }));
      await waitFor(() => expect(names()).toEqual(["one", "one"]));
      expect((await lastSaved()).nodes.calc?.values).toEqual({ one: "1", two: "2" });
    });
  });

  test("For each: Items must give a list, and a number is marked; keep going says the list holds errors (#156)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          each: { type: "foreach", items: "3", script: "jobs/one", continueOnError: true },
        },
        edges: [
          { from: "start", to: "each" },
          { from: "each", to: "after" },
        ],
      },
      "each",
      /keeps going past a failed item/i,
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/^Items/).getAttribute("aria-invalid")).toBe("true"),
    );
    // GIVES says the list holds the failed items.
    expect(await screen.findByText(/a failed one is \{ error: \{ message \} \}/)).toBeTruthy();
    expect(screen.getByText(/Failed items are in the list, not failures of the step/)).toBeTruthy();
    expect(screen.getByRole("group", { name: "What it runs for each item" })).toBeTruthy();
    // What item and index are is an ⓘ beside "Each item gets", not a paragraph.
    expect(screen.getByRole("button", { name: "About item and index" })).toBeTruthy();
  });

  test("For each with nothing to run: the gap is red in the sentence, the Script box is marked, and the problems are words with no buttons (board 10)", async () => {
    await openAt(
      {
        nodes: { start: manual, each: { type: "foreach", items: "" } },
        edges: [
          { from: "start", to: "each" },
          { from: "each", to: "after" },
        ],
      },
      "each",
      /One at a time · stops at the first failure/,
    );
    const drawer = document.querySelector("[data-step-drawer=foreach]") as HTMLElement;
    // Two problems: nothing to run, and no list.
    expect(within(drawer).getByRole("button", { name: /^2 problems on this step/ })).toBeTruthy();
    const gap = drawer.querySelector("[data-sentence] [data-gap]") as HTMLElement;
    expect(gap.textContent).toBe("no script yet");
    expect(gap.className).toContain("text-danger");
    const runs = within(drawer).getByRole("group", { name: "What it runs for each item" });
    expect(
      (within(runs).getByRole("radio", { name: "A script" }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(within(runs).queryByRole("radio", { name: /Chosen by the data/ })).toBeNull();
    expect(screen.getByPlaceholderText("Select a script").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      within(drawer).getByText("each needs a script or a flow to run for each item."),
    ).toBeTruthy();
    for (const box of drawer.querySelectorAll("[data-problem]"))
      expect(box.querySelector("button")).toBeNull();
    expect(
      within(drawer).getByText("Choose a script to map each item onto what it takes."),
    ).toBeTruthy();
  });

  test("Script with no script: the gap is red in the sentence, the Script box is marked, and the problem is said once, as a For each's", async () => {
    await openAt(
      {
        nodes: { start: manual, one: { type: "script", script: "" } },
        edges: [{ from: "start", to: "one" }],
      },
      "one",
      "one has no script chosen.",
    );
    const drawer = document.querySelector("[data-step-drawer=script]") as HTMLElement;
    const gap = drawer.querySelector("[data-sentence] [data-gap]") as HTMLElement;
    expect(gap.textContent).toBe("no script yet");
    expect(gap.className).toContain("text-danger");
    expect(drawer.querySelector("[data-sentence]")?.textContent).toMatch(/^Runs no script yet\./);
    expect(
      within(drawer).getByPlaceholderText("Select a script").getAttribute("aria-invalid"),
    ).toBe("true");
    // The box is marked without words: the problem is said once, boxed under RUNS.
    expect(within(drawer).getAllByText("one has no script chosen.")).toHaveLength(1);
    for (const problem of drawer.querySelectorAll("[data-problem]"))
      expect(problem.querySelector("button")).toBeNull();
  });

  for (const [kind, step, node] of [
    ["Script", "one", { type: "script", script: "" }],
    ["For each", "each", { type: "foreach", items: "trigger.lines" }],
  ] as const)
    test(`${kind}: while the scripts are read RUNS says so, and when they could not be it says that with Try again`, async () => {
      let failing = true;
      let answer: (() => void) | undefined;
      const passOn = fetch;
      vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
        if ((init.method ?? "GET") === "GET" && address.split("?")[0] === `${api}/scripts`) {
          asked.push(`GET ${address}`);
          // The answer waits until the test lets it go, so the reading is seen.
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
          return failing
            ? new Response(JSON.stringify({ status: 500, detail: "The store is down." }), {
                status: 500,
              })
            : new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        return passOn(address, init);
      });
      deployed = { nodes: { start: manual, [step]: node }, edges: [{ from: "start", to: step }] };
      history.replaceState(null, "", `/?step=${step}`);
      show(<FlowEditor root={root} link={link} path="orders/sync" />);
      const runs = async () => {
        const drawer = await waitFor(() => {
          const found = document.querySelector(`[data-step-drawer=${node.type}]`);
          if (!found) throw new Error("no drawer yet");
          return found as HTMLElement;
        });
        return drawer;
      };
      expect(await within(await runs()).findByText("Reading the scripts…")).toBeTruthy();
      answer?.();
      const failed = await within(await runs()).findByText(/^The scripts could not be read\./);
      // Said once, in RUNS, with the way to try again.
      expect(within(await runs()).getAllByText(/The scripts could not be read/)).toHaveLength(1);
      const reads = () => asked.filter((one) => one.startsWith(`GET ${api}/scripts`)).length;
      const before = reads();
      failing = false;
      fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(reads()).toBe(before + 1));
      answer?.();
      await waitFor(() =>
        expect(within(document.body).queryByText(/The scripts could not be read/)).toBeNull(),
      );
    });

  test("For each: A flow keeps Items and clears the script, and one Undo brings the script back", async () => {
    contractFlows = [
      {
        path: "orders/child",
        description: "",
        starts: ["manual"],
        input: null,
        output: null,
        draft: false,
        deployed: true,
      },
    ];
    await openAt(
      {
        nodes: {
          start: manual,
          each: { type: "foreach", items: "trigger.lines", script: "core/gate" },
        },
        edges: [{ from: "start", to: "each" }],
      },
      "each",
      /One at a time · stops at the first failure/,
    );
    fireEvent.click(screen.getByRole("radio", { name: "A flow" }));
    const saved = (await lastSaved()).nodes.each as Record<string, unknown>;
    expect(saved.items).toBe("trigger.lines");
    expect(saved.script).toBeUndefined();
    expect(saved.flow).toBe("");
    // A flow is one flow, or the one each item names: the same choice as a Run a flow step's.
    expect(screen.getByRole("group", { name: "Which flow" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Undo" }).at(-1) as HTMLElement);
    await waitFor(() =>
      expect((screen.getByRole("radio", { name: "A script" }) as HTMLInputElement).checked).toBe(
        true,
      ),
    );
    const back = (await lastSaved()).nodes.each as Record<string, unknown>;
    expect(back).toMatchObject({ items: "trigger.lines", script: "core/gate" });
    expect(back.flow).toBeUndefined();
  });

  test("Run a flow: one box per field of the child's manual start, and a child with none is flagged (#156)", async () => {
    contractFlows = [
      {
        path: "orders/child",
        description: "Reorders one line.",
        starts: ["manual"],
        input: {
          type: "object",
          properties: { sku: { type: "string" }, qty: { type: "number" } },
          required: ["sku"],
        },
        output: { type: "object", properties: { placed: { type: "boolean" } } },
        draft: false,
        deployed: true,
      },
      {
        path: "orders/hooked",
        description: "",
        starts: ["webhook"],
        input: null,
        output: null,
        draft: false,
        deployed: true,
      },
    ];
    await openAt(
      {
        nodes: {
          start: manual,
          run: { type: "subflow", flow: "orders/child" },
          other: { type: "subflow", flow: "orders/hooked" },
        },
        edges: [
          { from: "start", to: "run" },
          { from: "start", to: "other" },
        ],
      },
      "run",
      "Reorders one line.",
    );
    expect(screen.getByRole("region", { name: "What it takes" })).toBeTruthy();
    const boxes = [...document.querySelectorAll("[data-input]")].map((one) =>
      one.getAttribute("data-input"),
    );
    expect(boxes).toEqual(["sku", "qty"]);
    const sku = document.querySelector('[data-input="sku"]') as HTMLElement;
    expect(within(sku).getByText("required")).toBeTruthy();
    expect(within(sku).getByText("text")).toBeTruthy();
    // GIVES is what the flow ends with, field by field.
    await waitFor(() => expect(document.querySelector('[data-gives="placed"]')).not.toBeNull());
    expect(document.querySelector('[data-gives="placed"]')?.textContent).toContain("yes/no");
  });

  test("Run a flow of a flow with no manual start says so, and the flow's problems name it (POLISH-009)", async () => {
    contractFlows = [
      {
        path: "orders/hooked",
        description: "",
        starts: ["webhook"],
        input: null,
        output: null,
        draft: false,
        deployed: true,
      },
    ];
    await openAt(
      {
        nodes: { start: manual, other: { type: "subflow", flow: "orders/hooked" } },
        edges: [{ from: "start", to: "other" }],
      },
      "other",
      /has no manual start, so it cannot be started from another flow. Add/,
    );
    expect(await screen.findByRole("button", { name: /1 problem to fix/ })).toBeTruthy();
  });

  test("Wait until a date: a past moment and a value that is not a moment are each said (#156)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          hold: { type: "delay", until: "timestamp('2020-01-01T00:00:00Z')" },
          late: { type: "delay", until: "1" },
          rest: { type: "delay", seconds: 60 },
        },
        edges: [
          { from: "start", to: "hold" },
          { from: "start", to: "late" },
          { from: "start", to: "rest" },
        ],
      },
      "hold",
      /the flow will not wait/,
    );
    expect((screen.getByRole("radio", { name: "Until a date" }) as HTMLInputElement).checked).toBe(
      true,
    );
    // A wait until a moment can fail, so it has a failure path.
    expect(
      within(screen.getByRole("region", { name: "What follows" })).getByLabelText("If it fails"),
    ).toBeTruthy();
  });

  test("Answer the request: status from a list, a refused header flagged, and what will be sent (#156)", async () => {
    await openAt(
      {
        nodes: {
          start: { type: "trigger", trigger: { type: "webhook", respond: "flow" } },
          reply: {
            type: "respond",
            status: 202,
            headers: { "set-cookie": "'a'", "x-id": "'1'" },
            body: "{'ok': true}",
          },
        },
        edges: [{ from: "start", to: "reply" }],
      },
      "reply",
      /What will be sent/,
    );
    expect(screen.getByText('A flow cannot set the header "set-cookie".')).toBeTruthy();
    const preview = screen.getByRole("region", { name: "What will be sent" });
    expect(within(preview).getByText("202 Accepted")).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-gives]")).not.toBeNull());
    expect(document.querySelector('[data-gives="status"]')).not.toBeNull();
  });

  test("a refused header stays with its reason: it is in the draft, it is a problem, and a reload shows it again (#934)", async () => {
    const flow = (headers: Record<string, string>): FlowBody => ({
      nodes: {
        start: { type: "trigger", trigger: { type: "webhook", respond: "flow" } },
        reply: { type: "respond", headers },
      },
      edges: [{ from: "start", to: "reply" }],
    });
    await openAt(flow({ "x-id": "'1'" }), "reply", /What will be sent/);
    // The name is typed in the list of names, and chosen as typed.
    const name = screen.getByLabelText("Header name");
    fireEvent.click(name);
    fireEvent.keyDown(name, { key: "ArrowDown" });
    fireEvent.change(name, { target: { value: "Set-Cookie" } });
    fireEvent.click(await screen.findByRole("option", { name: /Set-Cookie/ }));
    expect(await screen.findByText('A flow cannot set the header "Set-Cookie".')).toBeTruthy();
    // It is not among what will be sent.
    const preview = screen.getByRole("region", { name: "What will be sent" });
    expect(within(preview).queryByText(/Set-Cookie/)).toBeNull();
    const saved = await lastSaved();
    expect(saved.nodes.reply?.headers).toEqual({ "Set-Cookie": "'1'" });
    // A reload reads the draft that was saved.
    cleanup();
    await openAt(saved, "reply", /What will be sent/);
    expect(screen.getByText('A flow cannot set the header "Set-Cookie".')).toBeTruthy();
    expect(screen.getAllByText(/reply.*Set-Cookie/).length).toBeGreaterThan(0);
  });

  test("Answer the request says it does nothing when no webhook start waits for it (#156)", async () => {
    await openAt(
      {
        nodes: {
          start: { type: "trigger", trigger: { type: "webhook" } },
          reply: { type: "respond" },
        },
        edges: [{ from: "start", to: "reply" }],
      },
      "reply",
      /No webhook start of this flow waits for its answer/,
    );
  });

  test("Fail: the message must give text, and nothing can leave it (#156)", async () => {
    await openAt(
      {
        nodes: { start: manual, stop: { type: "fail", message: "42" } },
        edges: [{ from: "start", to: "stop" }],
      },
      "stop",
      /Nothing can follow this step/,
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/^Message/).getAttribute("aria-invalid")).toBe("true"),
    );
    expect(screen.queryByRole("region", { name: "What follows" })).toBeNull();
    expect(screen.queryByLabelText("If it fails")).toBeNull();
  });

  test("Join lists the connections that lead into it (#156)", async () => {
    await openAt(
      {
        nodes: {
          start: manual,
          a: { type: "delay", seconds: 1 },
          b: { type: "delay", seconds: 2 },
          meet: { type: "join" },
        },
        edges: [
          { from: "start", to: "a" },
          { from: "start", to: "b" },
          { from: "a", to: "meet" },
          { from: "b", to: "meet" },
        ],
      },
      "meet",
      /connect the paths straight to the next step/,
    );
    const list = screen.getByRole("list", { name: "Paths it waits for" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    // Its heading is the design's, and it says what each gave under GIVES.
    expect(screen.getByRole("heading", { name: "Waits for" })).toBeTruthy();
    const gives = screen.getByRole("region", { name: "What it gives" });
    expect(within(gives).getByText("what a gave")).toBeTruthy();
    expect(within(gives).getByText("what b gave")).toBeTruthy();
    // What arrives is a join's own setting, so it takes Runs.
    expect(
      within(screen.getByRole("region", { name: "What the step is" })).getByRole("list"),
    ).toBeTruthy();
  });

  test("changing script keeps what the new one has, takes back what the old one's picks handed over", () => {
    const specs = new Map<string, PickableNode>([
      [sendEmail.path, sendEmail as PickableNode],
      [gate.path, gate as PickableNode],
    ]);
    expect(
      changedScript(
        {
          type: "script",
          script: "core/send-email",
          inputs: { connection: "'mail/outbox'", subject: "'Hi'" },
          with: { connections: ["mail/outbox", "crm/main"] },
        },
        "core/gate",
        specs,
      ),
    ).toEqual({ script: "core/gate", inputs: {}, with: { connections: ["crm/main"] } });
  });
});
