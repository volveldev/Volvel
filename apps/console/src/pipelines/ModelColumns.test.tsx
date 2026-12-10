// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { show } from "../testing.tsx";
import {
  type ColumnsTabProps,
  kindsFor,
  refinedType,
  ruleColumns,
  useColumnsTab,
} from "./ModelColumns.tsx";
import { type ModelBody, type ModelTest, tidyModel } from "./model.ts";

afterEach(cleanup);

const board: ModelBody = {
  sql: "select day, clinic, invoices, billed_cents, paid_cents from x",
  writeMode: "merge",
  mergeKey: ["day", "clinic"],
  columns: {
    day: { description: "The day the invoices were issued." },
    clinic: { description: "The clinic's code: northside, riverside or hilltop." },
    billed_cents: { description: "What the day's invoices ask for, in cents." },
    paid_cents: { description: "What of it has been paid, in cents." },
  },
  display: "clinic",
  rules: { type: "rules", rules: [{ allow: "read", when: { column: "clinic", in: "groups" } }] },
  tests: [
    { type: "not_null", column: "day" },
    { type: "unique", columns: ["day", "clinic"] },
    { type: "accepted_values", column: "clinic", values: ["northside", "riverside", "hilltop"] },
  ],
};

const columns = [
  { name: "day", type: "date" },
  { name: "clinic", type: "text" },
  { name: "invoices", type: "number" },
  { name: "billed_cents", type: "number" },
  { name: "paid_cents", type: "number" },
];

let latest: ModelBody;
let opened: string[];

/** The tab as the editor holds it: the body in state, changed as the editor's `change` does. */
function Tab({
  initial = board,
  deployed = board,
  ...rest
}: Partial<ColumnsTabProps> & { initial?: ModelBody }) {
  const [body, setBody] = useState(initial);
  latest = body;
  const tab = useColumnsTab({
    body,
    deployed,
    change: (next) => {
      const merged = { ...body, ...next } as ModelBody;
      latest = merged;
      setBody(merged);
    },
    readOnly: false,
    kind: "sql",
    columns,
    built: [
      { name: "id", type: "uuid" },
      { name: "invoices", type: "integer" },
    ],
    previewed: true,
    previewFailed: undefined,
    pointable: ["clinics"],
    testTables: [
      {
        name: "clinics",
        columns: [
          { name: "id", type: "uuid" },
          { name: "code", type: "text", unique: true },
          { name: "name", type: "text" },
        ],
      },
      {
        name: "clinics/current",
        builtBy: "clinics/current",
        key: ["clinic_id"],
        columns: [
          { name: "id", type: "uuid" },
          { name: "clinic_id", type: "uuid" },
          { name: "opened", type: "uuid" },
        ],
      },
    ],
    sample: undefined,
    tryOn: undefined,
    mayTry: false,
    last: undefined,
    reading: false,
    problems: [],
    onAccess: () => opened.push("access"),
    ...rest,
  });
  return (
    <div>
      <span data-testid="end">{tab.end}</span>
      {tab.content}
    </div>
  );
}

const row = (name: string) =>
  screen.getByRole("rowheader", { name }).closest("tr") as HTMLTableRowElement;

describe("the words and choices of a column", () => {
  test("a type is the deployed table's where the preview says less", () => {
    expect(refinedType("number", "integer", undefined)).toBe("integer");
    expect(refinedType("text", "reference", undefined)).toBe("uuid");
    expect(refinedType("unknown", "date", undefined)).toBe("date");
    expect(refinedType("text", undefined, ["0b7c2a52-61b1-4b8e-9d55-7a3c1f2e9a10"])).toBe("uuid");
    // A cast in the SQL wins over what was deployed.
    expect(refinedType("text", "integer", ["12"])).toBe("text");
  });

  test("a rule's column is counted by its first step", () => {
    expect(
      ruleColumns({
        type: "rules",
        rules: [
          { allow: "read", when: { column: "clinic.manager", is: "principal" } as never },
          { allow: "read", when: { column: "clinic", in: "groups" } as never },
        ],
      }).get("clinic"),
    ).toBe(2);
    expect(ruleColumns({ type: "owner", column: "owner" }).get("owner")).toBe(1);
    expect(ruleColumns(undefined).size).toBe(0);
  });

  test("+ Test offers only what fits the column (F12)", () => {
    const tests = board.tests ?? [];
    expect(kindsFor({ name: "day", type: "date" }, tests, undefined)).toEqual(["unique"]);
    // `clinic` holds a One of already (#719).
    expect(kindsFor({ name: "clinic", type: "text" }, tests, ["a", "b"])).toEqual([
      "not_null",
      "unique",
      "references",
    ]);
    expect(kindsFor({ name: "clinic", type: "text" }, [], ["a", "b"])).toContain("accepted_values");
    const many = Array.from({ length: 40 }, (_, at) => `v${at}`);
    expect(kindsFor({ name: "clinic", type: "text" }, [], many)).not.toContain("accepted_values");
    expect(kindsFor({ name: "clinic_id", type: "uuid" }, [], undefined)).toContain("references");
    // A text or a number points to a unique column or a key, as on the Tests tab (#715).
    expect(kindsFor({ name: "invoices", type: "integer" }, [], undefined)).toContain("references");
    expect(kindsFor({ name: "day", type: "date" }, [], undefined)).not.toContain("references");
    expect(kindsFor({ name: "tags", type: "json" }, [], undefined)).toEqual(["not_null"]);
  });

  test("+ Test leaves out a kind the column holds already: one of each (#719)", () => {
    const held: ModelTest[] = [
      { type: "references", column: "clinic_id", table: "clinics" },
      { type: "accepted_values", column: "clinic_id", values: ["a"] },
      { type: "not_null", column: "clinic_id" },
      { type: "unique", columns: ["clinic_id"] },
    ];
    expect(kindsFor({ name: "clinic_id", type: "unknown" }, held, undefined)).toEqual([]);
    expect(kindsFor({ name: "clinic_id", type: "unknown" }, held.slice(0, 1), undefined)).toEqual([
      "not_null",
      "unique",
      "accepted_values",
    ]);
    // Another column's Points to, or a Unique on several columns, is not this column's.
    expect(kindsFor({ name: "other", type: "unknown" }, held, undefined)).toContain("references");
    expect(
      kindsFor(
        { name: "day", type: "unknown" },
        [{ type: "unique", columns: ["day", "clinic"] }],
        undefined,
      ),
    ).toContain("unique");
  });
});

describe("the Columns tab (#682)", () => {
  test("each column is a row: its type, what it holds, shown as, look up fast, its tests, a rule", () => {
    opened = [];
    show(<Tab />);
    expect(screen.getByTestId("end").textContent).toBe("4 of 5 described");
    expect(within(row("invoices")).getByText("integer")).toBeTruthy();
    expect(within(row("invoices")).getByText("Say what one row of it holds")).toBeTruthy();
    // The key's columns are always looked up fast.
    expect(within(row("day")).getByRole("img", { name: /the key is always indexed/ })).toBeTruthy();
    expect(within(row("invoices")).getByRole("checkbox")).toBeTruthy();
    // Shown as: one radio across rows; a number is not text.
    expect((within(row("clinic")).getByRole("radio") as HTMLInputElement).checked).toBe(true);
    expect((within(row("invoices")).getByRole("radio") as HTMLInputElement).disabled).toBe(true);
    // The column's tests are chips; the test of two columns is the Tests tab's.
    expect(within(row("day")).getByRole("button", { name: /day is never empty/ })).toBeTruthy();
    expect(within(row("clinic")).getByText("One of 3")).toBeTruthy();
    // A rule uses clinic: it opens Access.
    fireEvent.click(within(row("clinic")).getByRole("button", { name: /uses clinic/ }));
    expect(opened).toEqual(["access"]);
    expect(screen.getByText("Writes columns · display · indexes · tests")).toBeTruthy();
  });

  test("a description is kept on Enter, put back on Esc, and taken out when emptied", () => {
    show(<Tab />);
    fireEvent.click(
      within(row("invoices")).getByRole("button", {
        name: "Say what one row of it holds: invoices",
      }),
    );
    const box = screen.getByRole("textbox", { name: "What invoices holds" });
    fireEvent.change(box, { target: { value: "How many invoices were issued." } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(latest.columns?.invoices?.description).toBe("How many invoices were issued.");
    expect(screen.getByTestId("end").textContent).toBe("5 of 5 described");

    fireEvent.click(within(row("day")).getByRole("button", { name: /what day holds; change it/ }));
    const day = screen.getByRole("textbox", { name: "What day holds" });
    fireEvent.change(day, { target: { value: "Something else" } });
    fireEvent.keyDown(day, { key: "Escape" });
    expect(latest.columns?.day?.description).toBe("The day the invoices were issued.");

    fireEvent.click(within(row("day")).getByRole("button", { name: /what day holds; change it/ }));
    const again = screen.getByRole("textbox", { name: "What day holds" });
    fireEvent.change(again, { target: { value: "" } });
    fireEvent.blur(again);
    expect(tidyModel(latest).columns?.day).toBeUndefined();
    // The changed cell is marked against what is deployed.
    expect(row("day").querySelector("[data-changed]")).toBeTruthy();
  });

  test("Shown as writes display, and the default takes it out", () => {
    show(<Tab />);
    fireEvent.click(screen.getByRole("button", { name: "Show a row the default way" }));
    expect(latest.display).toBeUndefined();
    fireEvent.click(within(row("clinic")).getByRole("radio"));
    expect(latest.display).toBe("clinic");
  });

  test("Look up fast writes a single-column index; one of several columns is the file's", () => {
    show(<Tab initial={{ ...board, indexes: [["day", "clinic"]] }} />);
    expect(screen.getByText(/Looked up fast together/).textContent).toContain(
      "day + clinic · set in the file",
    );
    fireEvent.click(within(row("invoices")).getByRole("checkbox"));
    expect(latest.indexes).toEqual([["day", "clinic"], ["invoices"]]);
    fireEvent.click(within(row("invoices")).getByRole("checkbox"));
    expect(latest.indexes).toEqual([["day", "clinic"]]);
  });

  test("a column the SQL no longer gives is struck through, with Remove", () => {
    show(
      <Tab
        initial={{ ...board, columns: { ...board.columns, gone_col: { description: "Old." } } }}
      />,
    );
    expect(within(row("gone_col")).getByText("Not in the SQL")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove gone_col from the file" }));
    expect(latest.columns?.gone_col).toBeUndefined();
  });

  test("+ Test opens the shared editor with its column fixed, and adds to the one list", () => {
    show(<Tab />);
    fireEvent.click(screen.getByRole("button", { name: "Add a test on invoices" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Not empty/ }));
    const form = screen.getByRole("region", { name: /^New test/ });
    expect(within(form).queryByLabelText("Column")).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Add test" }));
    expect(latest.tests?.at(-1)).toEqual({ type: "not_null", column: "invoices" });
    expect(within(row("invoices")).getByText("Not empty")).toBeTruthy();
  });

  test("Points to, from a column's row, names the table's key, not id (#715)", () => {
    show(<Tab columns={[...columns, { name: "clinic_ref", type: "uuid" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a test on clinic_ref" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Points to/ }));
    const form = screen.getByRole("region", { name: /^New test/ });
    const by = () =>
      within(form).getByLabelText("By its column", { exact: false }) as HTMLSelectElement;
    fireEvent.change(within(form).getByLabelText("Points to a row of", { exact: false }), {
      target: { value: "clinics/current" },
    });
    expect(by().value).toBe("clinic_id");
    fireEvent.change(by(), { target: { value: "opened" } });
    expect(within(form).getByText(/is not a key or a unique column of/)).toBeTruthy();
    fireEvent.change(by(), { target: { value: "clinic_id" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add test" }));
    expect(latest.tests?.at(-1)).toEqual({
      type: "references",
      column: "clinic_ref",
      table: "clinics/current",
      to: "clinic_id",
    });
  });

  test("Points to, on a text column, names the table's unique column of its type (#715)", () => {
    show(<Tab />);
    fireEvent.click(screen.getByRole("button", { name: "Add a test on clinic" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Points to/ }));
    const form = screen.getByRole("region", { name: /^New test/ });
    const by = () =>
      within(form).getByLabelText("By its column", { exact: false }) as HTMLSelectElement;
    fireEvent.change(within(form).getByLabelText("Points to a row of", { exact: false }), {
      target: { value: "clinics" },
    });
    expect(by().value).toBe("code");
    fireEvent.change(by(), { target: { value: "name" } });
    // The names are in the code face, as every test's sentence has them.
    const notice = within(form).getByText(/is not a key or a unique column of/);
    expect([...notice.querySelectorAll("code")].map((one) => one.textContent)).toEqual([
      "name",
      "clinics",
    ]);
    fireEvent.change(by(), { target: { value: "code" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add test" }));
    expect(latest.tests?.at(-1)).toEqual({
      type: "references",
      column: "clinic",
      table: "clinics",
      to: "code",
    });
    expect(within(row("clinic")).getByText("Points to clinics")).toBeTruthy();
  });

  test("read only: the same table, with no inputs", () => {
    show(<Tab readOnly />);
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Add a test/ })).toBeNull();
    expect(within(row("day")).getByText("The day the invoices were issued.")).toBeTruthy();
  });

  test("with no columns known yet, its table's columns as deployed, and what to do", () => {
    show(
      <Tab
        columns={undefined}
        previewed={false}
        built={[
          { name: "id", type: "uuid" },
          { name: "day", type: "date" },
        ]}
      />,
    );
    expect(screen.getByText(/Preview to see its columns. These are its table's/)).toBeTruthy();
    expect(row("day")).toBeTruthy();
    expect(screen.queryByRole("rowheader", { name: "id" })).toBeNull();
  });
});
