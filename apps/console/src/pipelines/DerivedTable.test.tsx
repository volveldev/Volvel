// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { PageHeader } from "../kit/PageHeader.tsx";
import { DerivedNote } from "../kit/pipelines.tsx";
import {
  DerivedHistory,
  type DerivedModelFacts,
  type DerivedRun,
  DerivedTests,
  derivedStatus,
  rowsWritten,
  startedBy,
} from "./DerivedTable.tsx";

afterEach(cleanup);

const run = (over: Partial<DerivedRun> = {}): DerivedRun => ({
  id: "r1",
  pipelineRunId: "p1",
  status: "succeeded",
  trigger: "manual",
  from: "cli",
  writeMode: "replace",
  rows: { inserted: 1204, updated: 0, deleted: 0 },
  tests: [],
  error: null,
  createdAt: "2026-12-04T10:00:00Z",
  startedAt: "2026-12-04T10:00:01Z",
  finishedAt: "2026-12-04T10:00:03Z",
  ...over,
});

const facts = (over: Partial<DerivedModelFacts> = {}): DerivedModelFacts => ({
  writeMode: "replace",
  mergeKey: [],
  tests: [],
  runs: [],
  ...over,
});

describe("a derived table's status", () => {
  test("never built until its model has run", () => {
    expect(derivedStatus([])).toEqual({ status: "never_built", built: false });
  });

  test("a table that came with a copy of its workspace was built, and is behind when an input changed", () => {
    expect(derivedStatus([], { copied: true })).toEqual({ status: "fresh", built: true });
    expect(derivedStatus([run()], { inputsChanged: true }).status).toBe("stale");
  });

  test("what runs now comes first, then the last run that ended", () => {
    expect(derivedStatus([run({ id: "r2", status: "running" }), run()]).status).toBe("running");
    expect(derivedStatus([run({ status: "tests_failed" }), run({ id: "r0" })])).toEqual({
      status: "tests_failing",
      built: true,
    });
    // A skipped start did nothing: the run before it says how the table is.
    expect(derivedStatus([run({ id: "r2", status: "skipped" }), run()]).status).toBe("fresh");
  });
});

describe("a run's words", () => {
  test("who started it, and from where", () => {
    expect(startedBy({ trigger: "manual", from: "cli" })).toBe("By hand, from the CLI");
    expect(startedBy({ trigger: "schedule", from: null })).toBe("On its schedule");
    expect(startedBy({ trigger: "inputs", from: null })).toBe("Its inputs changed");
    expect(startedBy({ trigger: "retry", from: "console" })).toBe("A retry, from the console");
  });

  test("what it wrote, by kind", () => {
    expect(rowsWritten({ inserted: 32, updated: 118, deleted: 0 })).toBe("32 new and 118 changed");
    expect(rowsWritten({ inserted: 0, updated: 0, deleted: 0 })).toBe("No row changed");
    expect(rowsWritten(null)).toBe("Nothing written");
    // Its tests failed: counted, then rolled back (#494).
    expect(rowsWritten({ inserted: null, updated: null, deleted: null })).toBe("Nothing was kept");
  });
});

describe("history", () => {
  test("a model that has never run says so, and what will be listed", () => {
    render(<DerivedHistory link="/w" builtBy="sales/daily" model={facts()} />);
    expect(screen.getByText("Never built")).toBeTruthy();
    expect(screen.getByText(/has not run yet/)).toBeTruthy();
    expect(screen.queryByText("Open the run log")).toBeNull();
  });

  test("a model whose rows came with a copy says so, and not that it was never built (#1182)", () => {
    render(<DerivedHistory link="/w" builtBy="sales/daily" model={facts({ copied: true })} />);
    expect(screen.getByText("Not run here yet")).toBeTruthy();
    expect(screen.getByText(/came with the copy of this workspace/)).toBeTruthy();
    expect(screen.queryByText("Never built")).toBeNull();
  });

  test("the write sentence says what the last run that ended wrote, never Not run yet (#494)", () => {
    render(
      <DerivedHistory
        link="/w"
        builtBy="sales/daily"
        model={facts({
          runs: [
            run({ id: "r3", status: "running", finishedAt: null, rows: null }),
            run({ id: "r2", status: "tests_failed", rows: null }),
            run(),
          ],
        })}
      />,
    );
    const said = document.querySelector("[data-write-mode]")?.textContent ?? "";
    expect(said).toBe("Rebuilds the whole table.");
    expect(said).not.toContain("Not run yet");
    cleanup();
    render(<DerivedHistory link="/w" builtBy="sales/daily" model={facts({ runs: [run()] })} />);
    expect(document.querySelector("[data-write-mode]")?.textContent).toBe(
      "Rebuilds the whole table. Last run: 1,204 rows.",
    );
  });

  test("each run, with its rows by kind and its tests", () => {
    render(
      <DerivedHistory
        link="/w"
        builtBy="sales/daily"
        model={facts({
          writeMode: "merge",
          mergeKey: ["day"],
          runs: [
            run({
              rows: { inserted: 3, updated: 2, deleted: 1 },
              tests: [
                {
                  test: { type: "not_null", column: "day" },
                  passed: true,
                  failing: 0,
                  sample: [],
                },
              ],
            }),
          ],
        })}
      />,
    );
    const table = screen.getByRole("table", { name: "Runs that wrote this table" });
    expect(within(table).getByText("3 new, 2 changed, and 1 removed")).toBeTruthy();
    expect(within(table).getByText("1 passed")).toBeTruthy();
    expect(screen.getByText("Open the run log")).toBeTruthy();
  });
});

describe("tests", () => {
  test("each declared test, not run yet before any run", () => {
    render(
      <DerivedTests
        link="/w"
        builtBy="sales/daily"
        model={facts({ tests: [{ type: "unique", columns: ["day"] }] })}
      />,
    );
    // The sentence the model's Tests tab says (#683).
    expect(screen.getByRole("listitem").textContent).toContain("Each day appears once");
    expect(screen.getByText("Not run yet")).toBeTruthy();
  });

  test("a failing test shows how many rows failed, and some of them", () => {
    const test = { type: "not_null" as const, column: "region" };
    render(
      <DerivedTests
        link="/w"
        builtBy="sales/daily"
        model={facts({
          tests: [test],
          runs: [
            run({
              status: "tests_failed",
              tests: [
                { test, passed: false, failing: 2, sample: [{ day: "2026-12-01", region: null }] },
              ],
            }),
          ],
        })}
      />,
    );
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("2 rows")).toBeTruthy();
    const rows = screen.getByRole("table", { name: "Rows that failed" });
    expect(within(rows).getByText("empty")).toBeTruthy();
  });

  test("a rule in SQL says its name, what it means, its SQL, and its first rows in its columns' order (#629)", () => {
    const test = {
      type: "sql" as const,
      name: "completed_not_over_visits",
      description: "Completed visits are never more than visits.",
      sql: "select visits, completed, day from this where completed > visits",
    };
    render(
      <DerivedTests
        link="/w"
        builtBy="vetbase/daily_visits"
        model={facts({
          tests: [test],
          runs: [
            run({
              status: "tests_failed",
              tests: [
                {
                  test,
                  passed: false,
                  failing: 31,
                  sample: [{ day: "2026-03-01", completed: 4, visits: 3 }],
                  columns: ["visits", "completed", "day"],
                },
              ],
            }),
          ],
        })}
      />,
    );
    // What it says first, then its name (#683).
    expect(screen.getByText("Completed visits are never more than visits.")).toBeTruthy();
    expect(screen.getByText("completed_not_over_visits")).toBeTruthy();
    expect(screen.getByText("The rule's SQL")).toBeTruthy();
    expect(screen.getByText("31 rows")).toBeTruthy();
    expect(screen.getByText("The first 1 of the 31 rows its SELECT gave.")).toBeTruthy();
    const rows = screen.getByRole("table", { name: "Rows that failed" });
    expect(
      within(rows)
        .getAllByRole("columnheader")
        .map((one) => one.textContent),
    ).toEqual(["visits", "completed", "day"]);
  });

  test("a rule in SQL that passed shows no rows; one not run yet says so", () => {
    const test = { type: "sql" as const, name: "rule_1", sql: "select * from this where false" };
    render(
      <DerivedTests
        link="/w"
        builtBy="sales/daily"
        model={facts({
          tests: [test],
          runs: [run({ tests: [{ test, passed: true, failing: 0, sample: [] }] })],
        })}
      />,
    );
    expect(screen.getByText("Passed")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Rows that failed" })).toBeNull();
  });

  test("a model with no tests says how to add one", () => {
    render(<DerivedTests link="/w" builtBy="sales/daily" model={facts()} />);
    expect(screen.getByText("No tests")).toBeTruthy();
    expect(screen.getByText("Add a test to the model").getAttribute("href")).toBe(
      "/w/pipelines/edit/sales/daily",
    );
  });
});

describe("a long path is never cut (#408)", () => {
  const long = "inventory/reorder_suggestions_by_warehouse_and_supplier_weekly";

  test("the page's heading breaks it where it must", () => {
    render(<PageHeader title={long} oneRow />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe(long);
    expect(heading.className).toContain("[overflow-wrap:anywhere]");
  });

  test("so does the sentence that names the model", () => {
    const { container } = render(<DerivedNote builtBy={long} />);
    expect((container.firstChild as HTMLElement).className).toContain("[overflow-wrap:anywhere]");
  });
});
