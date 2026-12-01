// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { FlowBody } from "@volvel/manifest";
import { afterEach, expect, test, vi } from "vitest";
import { rowOfSchema, schemaRowOf } from "./screens/FieldBuilder.tsx";
import { ThisFlow } from "./screens/FlowInspector.tsx";
import { StartKinds, StartPreview, StartSends } from "./screens/FlowStart.tsx";
import { InputSchemaField } from "./screens/FlowStepFields.tsx";
import { fieldsOf, schemaOf } from "./screens/inputSchema.ts";
import { startsTable } from "./screens/startSends.ts";

afterEach(cleanup);

/** Fernhill's `inventory/reorder` by_hand input, as the repository writes it. */
const byHand = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    line: {
      type: "string",
      format: "uuid",
      pattern: "^[0-9a-f-]{36}$",
      description: "The stock line's row ID.",
    },
    clinic: { type: "string", enum: ["northside", "riverside", "hilltop"] },
    sku: { type: "string", description: "The supplier's product code." },
    item: { type: "string" },
    on_hand: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 },
    quantity: {
      type: "integer",
      exclusiveMinimum: 0,
      maximum: 9007199254740991,
      description: "How many to order.",
    },
  },
  required: ["line", "clinic", "sku", "item", "on_hand", "quantity"],
};

test("Fernhill's by_hand schema is a form of six fields, and a round trip loses nothing", () => {
  const shown = fieldsOf(byHand);
  if (!("rows" in shown)) throw new Error(shown.why);
  expect(shown.rows.map((one) => one.name)).toEqual([
    "line",
    "clinic",
    "sku",
    "item",
    "on_hand",
    "quantity",
  ]);
  expect(shown.rows[1]?.options).toEqual(["northside", "riverside", "hilltop"]);
  expect(shown.rows[0]?.format).toBe("uuid");
  const back = schemaOf(
    shown.rows.map((one) => schemaRowOf(rowOfSchema(one))),
    shown.title,
    shown.extras,
  );
  // The order of the rows is said beside them, so it outlives a deploy.
  expect(back).toEqual({ ...byHand, "x-order": Object.keys(byHand.properties) });
});

/** `byHand` as it comes back deployed: jsonb's keys by length then alphabetically, and its x-order. */
const BY_HAND_ORDER = ["line", "clinic", "sku", "item", "on_hand", "quantity"];
const deployedByHand = {
  ...byHand,
  properties: Object.fromEntries(
    Object.entries(byHand.properties).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)),
  ),
  "x-order": BY_HAND_ORDER,
};

test("a deployed schema, its keys scrambled, shows in its x-order in the field builder and the preview", () => {
  expect(Object.keys(deployedByHand.properties)).not.toEqual(BY_HAND_ORDER);
  const { container } = render(<InputSchemaField value={deployedByHand} onChange={() => {}} />);
  // Each row says how later steps read it: trigger · line.
  const names = [...container.querySelectorAll<HTMLElement>("[data-read-as]")].map((one) =>
    one.textContent?.replace("trigger · ", ""),
  );
  expect(names).toEqual(BY_HAND_ORDER);
  cleanup();
  const preview = render(<StartPreview flow="inventory/reorder" schema={deployedByHand} />);
  const drawn = [...preview.container.querySelectorAll("[name^='/']")].map((one) =>
    one.getAttribute("name"),
  );
  // Clinic, a pick of three, is drawn as buttons between line and sku.
  expect(drawn).toEqual(["/line", "/sku", "/item", "/on_hand", "/quantity"]);
  // A change in the builder writes the order again, and no stale one is kept.
  const shown = fieldsOf(deployedByHand);
  if (!("rows" in shown)) throw new Error(shown.why);
  const moved = [...shown.rows.slice(1), ...shown.rows.slice(0, 1)];
  expect(
    schemaOf(
      moved.map((one) => schemaRowOf(rowOfSchema(one))),
      shown.title,
      shown.extras,
    )?.["x-order"],
  ).toEqual([...BY_HAND_ORDER.slice(1), "line"]);
});

test("a key the form does not edit is kept on its property and at the top, and a change leaves it", () => {
  const shown = fieldsOf(byHand);
  if (!("rows" in shown)) throw new Error(shown.why);
  const rows = shown.rows.map(rowOfSchema);
  const clinic = rows[1];
  if (!clinic) throw new Error("no clinic");
  clinic.options = [...clinic.options, "lakeside"];
  const line = rows[0];
  if (!line) throw new Error("no line");
  line.help = "The line.";
  const schema = schemaOf(rows.map(schemaRowOf), shown.title, shown.extras) as typeof byHand;
  expect(schema.$schema).toBe(byHand.$schema);
  expect(schema.properties.clinic.enum).toEqual(["northside", "riverside", "hilltop", "lakeside"]);
  expect(schema.properties.line).toMatchObject({ format: "uuid", pattern: "^[0-9a-f-]{36}$" });
  expect(schema.properties.quantity).toMatchObject({ exclusiveMinimum: 0 });
});

test("a choice of shapes, a nested object or a reference is the JSON box's alone", () => {
  expect(fieldsOf({ type: "object", properties: { a: { oneOf: [{ type: "string" }] } } })).toEqual({
    why: '"a" uses oneOf.',
  });
  expect(
    fieldsOf({ type: "object", properties: { a: { type: "object", properties: {} } } }),
  ).toEqual({ why: '"a" uses properties.' });
  expect(fieldsOf({ type: "object", properties: { a: { $ref: "#/x" } } })).toEqual({
    why: '"a" uses $ref.',
  });
  // A number's enum is kept as it was, not drawn as a list of text.
  const numbers = fieldsOf({ type: "object", properties: { a: { type: "number", enum: [1, 2] } } });
  expect("rows" in numbers && numbers.rows[0]?.extras).toEqual({ enum: [1, 2] });
});

test("the preview is the form people get: a pick, a required field and the integer limits (POLISH-011)", () => {
  render(<StartPreview flow="inventory/reorder" schema={byHand} />);
  expect(screen.getByText(/Preview · start inventory\/reorder/)).toBeTruthy();
  // The pick offers its values, and a required field says so.
  const group = screen
    .getByRole("radio", { name: "hilltop" })
    .closest("[role=radiogroup], fieldset") as HTMLElement;
  for (const value of ["northside", "riverside", "hilltop"]) {
    expect(within(group).getByRole("radio", { name: value })).toBeTruthy();
  }
  expect(screen.getAllByText("*").length).toBeGreaterThanOrEqual(5);
  expect(screen.getByLabelText(/On hand/)).toBeTruthy();
  // Nothing can be sent from a preview.
  expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a preview of nothing says so", () => {
  render(<StartPreview flow="a/b" schema={undefined} />);
  expect(screen.getByText(/Nothing is asked yet/)).toBeTruthy();
});

test("the five kinds are cards of one choice, labelled", () => {
  const seen = vi.fn();
  render(<StartKinds value="manual" onChange={seen} />);
  const group = screen.getByRole("group", { name: "How it starts" });
  const names = within(group)
    .getAllByRole("radio")
    .map((one) => (one as HTMLInputElement).value);
  expect(names).toEqual(["manual", "event", "schedule", "webhook", "form"]);
  expect((screen.getByRole("radio", { name: "By hand" }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "Webhook" }));
  expect(seen).toHaveBeenCalledWith("webhook");
});

// A flow in which one start does not send `line`, which a later step reads.
const fixture = (extra: Record<string, unknown> = {}) =>
  ({
    nodes: {
      low: { type: "trigger", trigger: { type: "event", event: "start-test/low" } },
      by_hand: {
        type: "trigger",
        trigger: {
          type: "manual",
          input: {
            type: "object",
            properties: { clinic: { type: "string" }, quantity: { type: "integer" } },
            required: ["clinic", "quantity"],
          },
        },
      },
      quote: { type: "script", script: "inventory/quote", input: "{'q': trigger.quantity}" },
      place: { type: "script", script: "inventory/place", input: "{'line': trigger.line}" },
      ...extra,
    },
    edges: [
      { from: "low", to: "quote" },
      { from: "by_hand", to: "quote" },
      { from: "quote", to: "place" },
    ],
  }) as unknown as FlowBody;

const context = {
  eventPayload: (name: string) =>
    name === "start-test/low"
      ? {
          type: "object",
          properties: {
            line: { type: "string" },
            clinic: { type: "string" },
            quantity: { type: "integer" },
          },
          required: ["line", "clinic", "quantity"],
        }
      : undefined,
};

test("what each start sends marks a field one start lacks, and names the steps that read it", () => {
  const table = startsTable(fixture(), context);
  const line = table?.rows.find((one) => one.field === "line");
  expect(table?.starts.map((one) => one.id)).toEqual(["low", "by_hand"]);
  expect(line?.cells).toEqual(["sent", "missing"]);
  expect(line?.missing).toEqual(["by_hand"]);
  expect(line?.readers).toEqual(["place"]);
  expect(table?.rows.find((one) => one.field === "clinic")?.cells).toEqual(["sent", "sent"]);
});

test("a schedule start sends scheduled_for, and the table says which starts do not", () => {
  const table = startsTable(
    {
      nodes: {
        weekly: { type: "trigger", trigger: { type: "schedule", cron: "0 9 * * 1" } },
        by_hand: { type: "trigger", trigger: { type: "manual", input: byHand } },
        report: { type: "set", values: { due: "trigger.scheduled_for" } },
      },
      edges: [
        { from: "weekly", to: "report" },
        { from: "by_hand", to: "report" },
      ],
    } as unknown as FlowBody,
    context,
  );
  const due = table?.rows.find((one) => one.field === "scheduled_for");
  expect(due?.cells).toEqual(["sent", "missing"]);
  expect(due?.missing).toEqual(["by_hand"]);
  expect(due?.readers).toEqual(["report"]);
});

test("one start has no table, and a start that declares nothing is not said to miss a field", () => {
  const one = fixture();
  expect(
    startsTable({ nodes: { low: one.nodes.low }, edges: [] } as unknown as FlowBody, context),
  ).toBeUndefined();
  const open = fixture({ hook: { type: "trigger", trigger: { type: "webhook" } } });
  const table = startsTable(open, context);
  expect(table?.rows.find((row) => row.field === "line")?.cells).toEqual([
    "sent",
    "missing",
    "not declared",
  ]);
});

test("the table says what is missing, names the steps as links, and offers no fix", () => {
  const chosen = vi.fn();
  render(<StartSends body={fixture()} context={context} onStep={chosen} />);
  expect(screen.getByText(/Not sent by by_hand\./)).toBeTruthy();
  expect(
    screen.getByText("Later steps can rely on a field only if every start sends it."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "place" }));
  expect(chosen).toHaveBeenCalledWith("place");
  // The table explains; adding the field is done in the builder.
  expect(screen.queryByRole("button", { name: /add|fix/i })).toBeNull();
});

test("with one start the table is not drawn", () => {
  const one = fixture();
  const { container } = render(
    <StartSends
      body={{ nodes: { low: one.nodes.low }, edges: [] } as unknown as FlowBody}
      context={context}
    />,
  );
  expect(container.textContent).toBe("");
});

test("This flow draws what each start sends for two starts, and not for one", () => {
  const drawn = (body: FlowBody) =>
    render(
      <ThisFlow
        root="/t/x/workspaces/y"
        link="/t/x/workspaces/y"
        path={undefined}
        description=""
        maxDescription={500}
        onDescription={() => undefined}
        problems={[]}
        onGoToProblem={() => undefined}
        starts={{ body, context, onStep: () => undefined }}
      />,
    );
  const two = drawn(fixture());
  expect(screen.getByRole("region", { name: "What each start sends" })).toBeTruthy();
  two.unmount();
  const one = fixture();
  drawn({ nodes: { low: one.nodes.low }, edges: [] } as unknown as FlowBody);
  expect(screen.queryByRole("region", { name: "What each start sends" })).toBeNull();
});

/** The by_hand schema with its stock line a row of `inventory`, a list, and labels. */
const rowsOf = {
  type: "object",
  properties: {
    line: { type: "string", title: "Stock line", "x-row-of": "inventory", format: "uuid" },
    clinic: { type: "string", title: "Clinic", enum: ["northside", "riverside", "hilltop"] },
    sku: { type: "string", title: "SKU" },
    skus: { type: "array", items: { type: "string" } },
  },
  required: ["line", "clinic"],
};

test("a row of a table and a list are fields of their own kinds, and a round trip keeps them", () => {
  const shown = fieldsOf(rowsOf);
  if (!("rows" in shown)) throw new Error(shown.why);
  const rows = shown.rows.map(rowOfSchema);
  expect(rows.map((one) => one.kind)).toEqual(["rowOf", "pick", "text", "list"]);
  expect(rows[0]?.table).toBe("inventory");
  expect(rows[3]?.item).toBe("string");
  expect(schemaOf(rows.map(schemaRowOf), shown.title, shown.extras)).toEqual({
    ...rowsOf,
    "x-order": ["line", "clinic", "sku", "skus"],
  });
  // Row of changed to Text: the table and the row id's format go with it.
  const text = schemaRowOf({ ...(rows[0] as (typeof rows)[number]), kind: "text" });
  expect(text).toMatchObject({ type: "string", format: undefined });
  expect(text.rowOf).toBeUndefined();
  // A list of something the form does not offer is the JSON box's.
  expect(
    fieldsOf({ type: "object", properties: { a: { type: "array", items: { type: "object" } } } }),
  ).toEqual({ why: '"a" is a list the form does not offer.' });
});

test("the start form is a list of rows: chip, kind and what follows; Alt+Down moves a row and writes the order", () => {
  const seen: Record<string, unknown>[] = [];
  render(
    <InputSchemaField
      value={rowsOf}
      tables={[{ value: "inventory", label: "inventory" }]}
      onChange={(schema) => seen.push(schema as Record<string, unknown>)}
    />,
  );
  const line = screen.getByRole("button", { name: /^Stock line, required, row id/ });
  expect(line.textContent).toContain("trigger · line");
  expect(line.textContent).toContain("a row of inventory");
  expect(screen.getByRole("button", { name: /^Clinic, required, pick one/ }).textContent).toContain(
    "northside, riverside, hilltop",
  );
  expect(screen.getByRole("button", { name: /^skus, list/ }).textContent).toContain(
    "a list of text",
  );
  const clinic = screen.getByRole("button", { name: /^Clinic/ });
  fireEvent.keyDown(clinic, { key: "ArrowDown", altKey: true });
  expect(seen.at(-1)?.["x-order"]).toEqual(["line", "sku", "clinic", "skus"]);
  // No fields yet says so, with + Field under it.
  cleanup();
  render(<InputSchemaField value={undefined} onChange={() => {}} />);
  expect(screen.getByText(/No fields yet/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Field" })).toBeTruthy();
});

test("a field's editor: the kind is chosen from tiles and the question after it follows; Row of offers the tables, or says there are none", async () => {
  const seen: Record<string, unknown>[] = [];
  render(
    <InputSchemaField
      value={rowsOf}
      tables={[]}
      renames
      onChange={(schema) => seen.push(schema as Record<string, unknown>)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Stock line/ }));
  expect(
    await screen.findByText(/Read as trigger · line\. Renaming updates every step/),
  ).toBeTruthy();
  expect((screen.getByRole("radio", { name: "Row of" }) as HTMLInputElement).checked).toBe(true);
  // This workspace has no tables: the table it names is kept, and said not to be here.
  expect(screen.getByLabelText("Row of which table")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Text" }));
  expect(screen.queryByLabelText("Row of which table")).toBeNull();
  const last = seen.at(-1) as { properties: Record<string, unknown> };
  expect(last.properties.line).toEqual({ type: "string", title: "Stock line" });
  // Back to Row of, the table it had is kept.
  fireEvent.click(screen.getByRole("radio", { name: "Row of" }));
  expect((screen.getByLabelText("Row of which table") as HTMLSelectElement).value).toBe(
    "inventory",
  );
  fireEvent.click(screen.getByRole("radio", { name: "Pick one" }));
  expect(screen.getByLabelText("Choices")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Number" }));
  expect(screen.getByLabelText("Smallest")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "List" }));
  expect(screen.getByLabelText("A list of")).toBeTruthy();
  // The tiles are one choice, by the arrow keys too: a radio group.
  expect(screen.getAllByRole("radio").length).toBe(9);
  // A field that was never a row of a table, in a workspace with none, is told where to make one.
  fireEvent.click(screen.getByRole("button", { name: "Close the field's editor" }));
  fireEvent.click(screen.getByRole("button", { name: /^SKU/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "Row of" }));
  expect(screen.getByText("This workspace has no tables. Make one in Data.")).toBeTruthy();
});
