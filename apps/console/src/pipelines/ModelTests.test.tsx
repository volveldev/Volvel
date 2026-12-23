// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import {
  keyMakesTrue,
  type LastTests,
  lineOfError,
  testProblem,
  testsCounted,
  testsNote,
  useTestsTab,
} from "./ModelTests.tsx";
import { type ModelIssue, type ModelTest, testText } from "./model.ts";
import {
  oneRowColumns,
  pointedColumn,
  pointedMisfit,
  type TestTarget,
  testMisfit,
} from "./testWords.tsx";

const root = "/tenants/t1/workspaces/w1";

// biome-ignore lint/suspicious/noExplicitAny: a request body, read by key
let posted: { url: string; body: any }[];
let answerTests: unknown[];
let failWith: { status: number; detail: string } | undefined;

beforeEach(() => {
  posted = [];
  answerTests = [];
  failWith = undefined;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    posted.push({ url: address, body });
    if (failWith) {
      return new Response(JSON.stringify({ title: "Bad", ...failWith }), {
        status: failWith.status,
      });
    }
    return Response.json({
      columns: [],
      rows: [],
      truncated: false,
      tables: [],
      tookMs: 3,
      timeoutSeconds: 10,
      keyRepeats: null,
      tests: answerTests,
      scope: "whole_result",
      readAs: "caller",
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A table whose key for a "Points to" is `code`, a derived table keyed by `region`, a draft. */
const TARGETS: TestTarget[] = [
  {
    name: "clinics",
    columns: [
      { name: "id", type: "uuid" },
      { name: "code", type: "text", unique: true },
      { name: "name", type: "text" },
    ],
  },
  {
    name: "regions/daily",
    builtBy: "regions/daily",
    key: ["region"],
    columns: [
      { name: "id", type: "uuid" },
      { name: "region", type: "text" },
      { name: "total", type: "number" },
    ],
  },
  { name: "regions/draft" },
];

const notNull: ModelTest = { type: "not_null", column: "day" };
const uniqueKey: ModelTest = { type: "unique", columns: ["day", "clinic"] };
const oneOf: ModelTest = {
  type: "accepted_values",
  column: "clinic",
  values: ["northside", "riverside", "hilltop"],
};
const sqlTest: ModelTest = {
  type: "sql",
  name: "completed_not_over_visits",
  description: "A day's completed visits are never more than its visits",
  sql: "select * from this where completed > visits",
};

describe("a test in words (#683)", () => {
  test("each kind reads as the board's sentence", () => {
    expect(testText(notNull)).toBe("day is never empty");
    expect(testText(uniqueKey)).toBe("Each day + clinic appears once");
    expect(testText(oneOf)).toBe("clinic is northside, riverside or hilltop");
    expect(testText({ type: "references", column: "clinic", table: "clinics" })).toBe(
      "clinic is a row of clinics",
    );
    expect(testText(sqlTest)).toBe("A day's completed visits are never more than its visits");
    expect(testText({ type: "sql", name: "paid_ok", sql: "select 1" })).toBe("paid_ok");
  });

  test("more than five values are counted", () => {
    const values = Array.from({ length: 12 }, (_, at) => `v${at}`);
    expect(testText({ type: "accepted_values", column: "clinic", values })).toBe(
      "clinic is one of 12 values",
    );
  });

  test("only the columns that fit a kind are offered", () => {
    expect(testMisfit("unique", { name: "tags", type: "json" })).toBeTruthy();
    expect(testMisfit("accepted_values", { name: "day", type: "date" })).toBeTruthy();
    expect(testMisfit("accepted_values", { name: "clinic", type: "text" })).toBeUndefined();
    expect(testMisfit("not_null", { name: "tags", type: "json" })).toBeUndefined();
    // A column whose type is not known yet is offered: the check says if it does not fit.
    expect(testMisfit("references", { name: "clinic" })).toBeUndefined();
  });
});

describe("the column a Points to names (#715)", () => {
  const [clinics, daily, draft] = TARGETS as [TestTarget, TestTarget, TestTarget];

  test("a table's columns that hold one row each: its key, then its unique ones", () => {
    expect(oneRowColumns(clinics).map((one) => [one.name, one.why])).toEqual([
      ["id", "key"],
      ["code", "unique"],
    ]);
    // A derived table's key comes first; its id is written again at each run, so it is last.
    expect(oneRowColumns(daily).map((one) => [one.name, one.why])).toEqual([
      ["region", "key"],
      ["id", "key"],
    ]);
  });

  test("defaults to the key or the unique column of the pointing column's type, not id", () => {
    expect(pointedColumn(clinics, { name: "clinic", type: "text" })).toBe("code");
    expect(pointedColumn(clinics, { name: "clinic_id", type: "uuid" })).toBe("id");
    expect(pointedColumn(clinics, { name: "clinic" })).toBe("id");
    expect(pointedColumn(daily, { name: "region", type: "text" })).toBe("region");
    expect(pointedColumn(daily, { name: "region" })).toBe("region");
    // A number points to a number, whole or not.
    expect(
      pointedColumn(
        { name: "codes", columns: [{ name: "n", type: "integer", unique: true }] },
        { name: "n", type: "number" },
      ),
    ).toBe("n");
    // A table not built yet: nothing is known, nothing is guessed.
    expect(pointedColumn(draft, { name: "clinic", type: "text" })).toBeUndefined();
  });

  test("a column that is not a key or unique says it may match more than one row", () => {
    expect(pointedMisfit(clinics, "code")).toBeUndefined();
    expect(pointedMisfit(clinics, "id")).toBeUndefined();
    expect(pointedMisfit(daily, "region")).toBeUndefined();
    expect(pointedMisfit(clinics, "name")).toBe("many");
    expect(pointedMisfit(daily, "total")).toBe("many");
    expect(pointedMisfit(clinics, "nope")).toBe("missing");
    expect(pointedMisfit(draft, "anything")).toBeUndefined();
  });
});

describe("what the key already makes true", () => {
  test("a unique on exactly a merge's key, in any order", () => {
    expect(keyMakesTrue(uniqueKey, "merge", ["clinic", "day"])).toBe(true);
    expect(keyMakesTrue({ type: "unique", columns: ["day"] }, "merge", ["day", "clinic"])).toBe(
      false,
    );
    expect(keyMakesTrue(uniqueKey, "replace", ["day", "clinic"])).toBe(false);
  });

  test("a not_null on a history's key column, which a run refuses empty; a merge's may be empty", () => {
    expect(keyMakesTrue(notNull, "history", ["day"])).toBe(true);
    expect(keyMakesTrue(notNull, "merge", ["day"])).toBe(false);
  });
});

describe("a test's checks as it is typed", () => {
  test("a name in SQL is small letters and unique among the model's tests", () => {
    expect(testProblem({ ...sqlTest, name: "Paid OK" }, [])?.field).toBe("name");
    expect(testProblem(sqlTest, [sqlTest])?.words).toContain("Another test is named");
    expect(testProblem(sqlTest, [])).toBeUndefined();
  });

  test("a column test needs its column; the same test twice is refused", () => {
    expect(testProblem({ type: "not_null", column: "" }, [])?.field).toBe("column");
    expect(testProblem(notNull, [notNull])?.words).toBe("The model has this test already.");
  });

  test("a column holds one test of each kind, as the Columns tab's + Test offers (#719)", () => {
    const pointsTo: ModelTest = { type: "references", column: "clinic", table: "clinics" };
    const elsewhere: ModelTest = { ...pointsTo, table: "rooms" };
    expect(testProblem(elsewhere, [pointsTo])?.words).toBe(
      "clinic has a Points to test already. Change that one.",
    );
    const oneOf: ModelTest = { type: "accepted_values", column: "clinic", values: ["a"] };
    expect(testProblem({ ...oneOf, values: ["b"] }, [oneOf])?.field).toBe("column");
    expect(
      testProblem({ type: "unique", columns: ["clinic"] }, [
        { type: "unique", columns: ["clinic"] },
      ]),
    ).toBeDefined();
    // A Unique on several columns is its own test; a test is not refused for clashing with itself.
    expect(
      testProblem({ type: "unique", columns: ["clinic"] }, [
        { type: "unique", columns: ["clinic", "day"] },
      ]),
    ).toBeUndefined();
    expect(testProblem(elsewhere, [])).toBeUndefined();
    expect(testProblem(elsewhere, [{ ...pointsTo, column: "room" }])).toBeUndefined();
  });

  test("Postgres's error is put on the line it names", () => {
    expect(lineOfError("select *\n  frm this", 'syntax error at or near "frm"')).toBe(2);
    expect(lineOfError("select nope\nfrom this", 'column "nope" does not exist')).toBe(1);
    expect(lineOfError("select 1", "division by zero")).toBeUndefined();
  });
});

describe("the last results", () => {
  const last: LastTests = {
    results: [
      { test: notNull, passed: true, failing: 0, sample: [] },
      { test: uniqueKey, passed: false, failing: 2, sample: [] },
    ],
    at: "2026-12-09T21:00:00Z",
  };
  test("are counted for the tests on screen; a new one is in neither count", () => {
    expect(testsCounted([notNull, uniqueKey, oneOf], last)).toEqual({
      passed: 1,
      failed: 1,
      at: last.at,
    });
    expect(testsNote([notNull, uniqueKey], last)).toBe("1 failing");
    expect(testsNote([notNull], last)).toBe("1 pass");
    expect(testsNote([notNull, oneOf], last)).toBe("2 tests");
    expect(testsNote([], last)).toBeUndefined();
  });
});

/** The tab as the editor holds it: its tests in state, and what it was given. */
function Tab({
  initial,
  deployed,
  last,
  readOnly = false,
  problems = [],
  onSet,
}: {
  initial: ModelTest[];
  deployed?: ModelTest[];
  last?: LastTests;
  readOnly?: boolean;
  problems?: ModelIssue[];
  onSet?: (next: ModelTest[]) => void;
}) {
  const [tests, setTests] = useState(initial);
  const tab = useTestsTab({
    tests,
    deployed: deployed ?? initial,
    setTests: (next) => {
      setTests(next);
      onSet?.(next);
    },
    readOnly,
    columns: [
      { name: "day", type: "date" },
      { name: "clinic", type: "text" },
      { name: "tags", type: "json" },
    ],
    tables: TARGETS,
    writeMode: "merge",
    mergeKey: ["day", "clinic"],
    windowed: false,
    tryOn: { root, path: "revenue/daily_by_clinic", sql: "select day, clinic from invoices" },
    mayTry: true,
    problems,
    last,
    reading: false,
    sample: {
      columns: [{ name: "day" }, { name: "clinic" }],
      rows: [
        ["2026-12-01", "northside"],
        ["2026-12-01", "riverside"],
        ["2026-12-02", "northside"],
      ],
    },
  });
  return (
    <div>
      <span data-testid="note">{tab.note}</span>
      {tab.actions}
      {tab.content}
    </div>
  );
}

describe("the Tests tab", () => {
  const passedAt = "2026-12-09T21:00:00Z";
  const last: LastTests = {
    results: [notNull, uniqueKey, oneOf].map((one) => ({
      test: one,
      passed: true,
      failing: 0,
      sample: [],
    })),
    at: passedAt,
  };

  test("each test is a sentence with its last result, its kind, and what the key makes true", () => {
    show(<Tab initial={[notNull, uniqueKey, oneOf]} last={last} />);
    const rows = within(screen.getByRole("list", { name: "The model's tests" })).getAllByRole(
      "listitem",
    );
    expect(rows.map((one) => one.textContent)).toEqual([
      expect.stringContaining("day is never empty"),
      expect.stringContaining("Each day + clinic appears once"),
      expect.stringContaining("clinic is northside, riverside or hilltop"),
    ]);
    expect(rows[0]?.textContent).toContain("Passed at");
    expect(rows[1]?.textContent).toContain("the key already makes this true");
    expect(rows[0]?.textContent).not.toContain("the key already makes this true");
    // A column's test is on the Columns tab too (#682); a test of two columns is not.
    expect(rows[0]?.textContent).toContain("also on the Columns tab");
    expect(rows[1]?.textContent).not.toContain("also on the Columns tab");
    expect(screen.getByTestId("note").textContent).toBe("3 pass");
  });

  test("a test whose type is wrong says so in its row", () => {
    const sentence = 'must be one of "not_null", "unique"';
    const message = `/body/tests/1/type ${sentence}`;
    const problem = { path: "a (model)", message, field: "/body/tests/1/type", sentence };
    show(<Tab initial={[notNull, uniqueKey]} problems={[problem]} />);
    const rows = within(screen.getByRole("list", { name: "The model's tests" })).getAllByRole(
      "listitem",
    );
    expect(rows[0]?.textContent).not.toContain(sentence);
    expect(rows[1]?.textContent).toContain(sentence);
  });

  test("a failed test says how many rows broke it, and shows them", () => {
    show(
      <Tab
        initial={[notNull]}
        last={{
          results: [
            { test: notNull, passed: false, failing: 2, sample: [{ day: null, clinic: "x" }] },
          ],
          at: passedAt,
        }}
      />,
    );
    expect(screen.getByText(/Failed at .* · 2 rows broke it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show the rows" }));
    expect(screen.getByRole("table", { name: "Rows that failed" })).toBeTruthy();
  });

  test("a test the draft adds is marked Draft and not run yet", () => {
    show(<Tab initial={[notNull, oneOf]} deployed={[notNull]} last={last} />);
    const rows = within(screen.getByRole("list", { name: "The model's tests" })).getAllByRole(
      "listitem",
    );
    expect(rows[1]?.textContent).toContain("Draft");
    expect(rows[1]?.textContent).toContain("Not run yet");
    expect(rows[0]?.textContent).not.toContain("Draft");
  });

  test("with no tests, it says what a test is for, and offers one", () => {
    show(<Tab initial={[]} />);
    expect(screen.getByText("No tests yet.")).toBeTruthy();
    expect(screen.getByText("A test keeps bad rows out:")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Add a test" })).toHaveLength(2);
  });

  test("read only, it offers no + Test and no ⋯", () => {
    show(<Tab initial={[notNull]} readOnly />);
    expect(screen.queryByRole("button", { name: "Add a test" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
  });

  test("an SQL test is written and tried in place, then added to the draft", async () => {
    const onSet = vi.fn();
    show(<Tab initial={[notNull]} onSet={onSet} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a test" })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^SQL/ }));
    const form = await screen.findByRole("region", {
      name: "New test: rows the query returns break it",
    });
    fireEvent.change(within(form).getByLabelText("Name", { exact: false }), {
      target: { value: "Paid OK" },
    });
    expect(within(form).getByText(/Small letters, digits and _/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Name", { exact: false }), {
      target: { value: "paid_not_over_billed" },
    });
    fireEvent.change(within(form).getByLabelText("Says"), {
      target: { value: "A day's paid cents are never more than its billed cents." },
    });
    fireEvent.change(await within(form).findByRole("textbox", { name: /^SQL of the test/ }), {
      target: { value: "select day from this\nwhere paid_cents > billed_cents" },
    });

    answerTests = [
      {
        index: 0,
        type: "sql",
        name: "paid_not_over_billed",
        passed: false,
        broke: 3,
        examples: [{ day: "2026-12-01" }],
        error: null,
        ran: true,
      },
    ];
    fireEvent.click(within(form).getByRole("button", { name: /Try it/ }));
    expect(await within(form).findByText(/On the preview: 3 rows break it/)).toBeTruthy();
    const asked = posted.at(-1);
    expect(asked?.url).toContain(`${root}/models/preview`);
    expect(asked?.body.tests).toEqual([
      {
        type: "sql",
        name: "paid_not_over_billed",
        description: "A day's paid cents are never more than its billed cents.",
        sql: "select day from this\nwhere paid_cents > billed_cents",
      },
    ]);
    fireEvent.click(within(form).getByRole("button", { name: "Show them" }));
    expect(within(form).getByRole("table", { name: "Rows that failed" })).toBeTruthy();

    fireEvent.click(within(form).getByRole("button", { name: "Add test" }));
    expect(onSet).toHaveBeenLastCalledWith([notNull, expect.objectContaining({ type: "sql" })]);
    expect(screen.queryByRole("region", { name: /New test/ })).toBeNull();
  });

  test("an SQL test's error from Postgres is said, on its line", async () => {
    show(<Tab initial={[]} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a test" })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^SQL/ }));
    const form = await screen.findByRole("region", { name: /New test/ });
    fireEvent.change(await within(form).findByRole("textbox", { name: /^SQL of the test/ }), {
      target: { value: "select *\n  frm this" },
    });
    answerTests = [
      {
        index: 0,
        type: "sql",
        passed: false,
        broke: 0,
        examples: [],
        error: 'syntax error at or near "frm"',
        ran: false,
      },
    ];
    fireEvent.click(within(form).getByRole("button", { name: /Try it/ }));
    expect(await within(form).findByText(/syntax error at or near "frm"/)).toBeTruthy();
    expect(within(form).getByText(/Line 2\./)).toBeTruthy();
    // Adding does not wait for a try that passed.
    expect(
      (within(form).getByRole("button", { name: "Add test" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  test("One of offers the preview's values with their counts", async () => {
    const onSet = vi.fn();
    show(<Tab initial={[]} onSet={onSet} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a test" })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^One of/ }));
    const form = await screen.findByRole("region", { name: /New test/ });
    const column = within(form).getByLabelText("Column", { exact: false }) as HTMLSelectElement;
    // Only the columns a list fits: a date and a JSON value are not offered.
    expect([...column.options].map((one) => one.value)).toEqual(["", "clinic"]);
    fireEvent.change(column, { target: { value: "clinic" } });
    const values = within(form).getByRole("list", { name: "Values in the preview" });
    expect(values.textContent).toContain("northside");
    expect(values.textContent).toContain("2 rows");
    fireEvent.click(within(values).getAllByRole("checkbox")[0] as HTMLElement);
    fireEvent.click(within(form).getByRole("button", { name: "Add test" }));
    expect(onSet).toHaveBeenLastCalledWith([
      { type: "accepted_values", column: "clinic", values: ["northside"] },
    ]);
  });

  test("Run tests on the preview says each result, and once, what the preview saw", async () => {
    show(<Tab initial={[notNull, uniqueKey]} last={last} />);
    answerTests = [
      { index: 0, type: "not_null", passed: true, broke: 0, examples: [], error: null, ran: true },
      {
        index: 1,
        type: "unique",
        passed: false,
        broke: 2,
        examples: [{ day: "2026-12-01", clinic: "northside", rows: 2 }],
        error: null,
        ran: true,
      },
    ];
    fireEvent.click(screen.getByRole("button", { name: /Run tests on the preview/ }));
    expect(await screen.findByText(/over the rows you can see/)).toBeTruthy();
    expect(screen.getByText(/On the preview: 0 rows break it/)).toBeTruthy();
    expect(screen.getByText(/On the preview: 2 values appear more than once/)).toBeTruthy();
    expect(posted.at(-1)?.body.tests).toEqual([notNull, uniqueKey]);
  });

  test("a preview whose SQL fails says so, in its words", async () => {
    show(<Tab initial={[notNull]} />);
    failWith = { status: 400, detail: 'relation "invoices" does not exist' };
    fireEvent.click(screen.getByRole("button", { name: /Run tests on the preview/ }));
    expect(
      await screen.findByText(/The tests could not run on the preview: relation "invoices"/),
    ).toBeTruthy();
  });

  test("⋯ Remove takes the test out, and Undo puts it back", async () => {
    const onSet = vi.fn();
    show(<Tab initial={[notNull, oneOf]} onSet={onSet} />);
    fireEvent.click(screen.getByRole("button", { name: "More for the test day is never empty" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(onSet).toHaveBeenLastCalledWith([oneOf]);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onSet).toHaveBeenLastCalledWith([notNull, oneOf]));
  });

  test("Points to fills in the table's key, and says when a column may match many rows (#715)", async () => {
    const onSet = vi.fn();
    show(<Tab initial={[notNull]} onSet={onSet} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a test" })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Points to/ }));
    const form = await screen.findByRole("region", {
      name: "New test: values that are rows of another table",
    });
    const by = () =>
      within(form).getByLabelText("By its column", { exact: false }) as HTMLSelectElement;
    fireEvent.change(within(form).getByLabelText(/^Column/), {
      target: { value: "clinic" },
    });
    fireEvent.change(within(form).getByLabelText("Points to a row of", { exact: false }), {
      target: { value: "clinics" },
    });
    expect(by().value).toBe("code");
    expect(within(form).queryByText(/may match more than one/)).toBeNull();
    // Another table: its own key.
    fireEvent.change(within(form).getByLabelText("Points to a row of", { exact: false }), {
      target: { value: "regions/daily" },
    });
    expect(by().value).toBe("region");
    // A column that is not a key is said before the test is kept, and still may be kept.
    fireEvent.change(by(), { target: { value: "total" } });
    expect(within(form).getByText(/is not a key or a unique column of/)).toBeTruthy();
    fireEvent.change(by(), { target: { value: "region" } });
    expect(within(form).queryByText(/may match more than one/)).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Add test" }));
    expect(onSet).toHaveBeenLastCalledWith([
      notNull,
      { type: "references", column: "clinic", table: "regions/daily", to: "region" },
    ]);
  });

  test("Points to a model not built yet asks for its column", async () => {
    show(<Tab initial={[notNull]} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a test" })[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Points to/ }));
    const form = await screen.findByRole("region", {
      name: "New test: values that are rows of another table",
    });
    fireEvent.change(within(form).getByLabelText("Points to a row of", { exact: false }), {
      target: { value: "regions/draft" },
    });
    expect(within(form).getByRole("textbox", { name: /By its column/ })).toBeTruthy();
    expect(within(form).getByText(/regions\/draft is not built yet/)).toBeTruthy();
  });

  test("⋯ Edit changes a test in place", async () => {
    const onSet = vi.fn();
    show(<Tab initial={[notNull]} onSet={onSet} />);
    fireEvent.click(screen.getByRole("button", { name: "More for the test day is never empty" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const form = await screen.findByRole("region", { name: "Change the test" });
    fireEvent.change(within(form).getByLabelText("Column", { exact: false }), {
      target: { value: "clinic" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Keep the change" }));
    expect(onSet).toHaveBeenLastCalledWith([{ type: "not_null", column: "clinic" }]);
  });
});
