// @vitest-environment happy-dom
import { cleanup, render, waitFor } from "@testing-library/react";
import { Chart } from "@volvel/ui";
import type { SummaryData } from "@volvel/widgets";
import { chartFor, fillGapsIn } from "@volvel/widgets-core/views";
import { afterEach, describe, expect, test } from "vitest";

/** "Compare with the period before", and periods with nothing: which date each figure is drawn on. */

const zone = process.env.TZ;
afterEach(() => {
  cleanup();
  process.env.TZ = zone;
  if (zone === undefined) delete process.env.TZ;
});

type Row = Record<string, unknown>;
const columns = [
  { name: "day", label: "Day", type: "date" },
  { name: "clinic", label: "Clinic", type: "text" },
  { name: "n", label: "N", type: "integer" },
];
const data = (
  rows: Row[],
  previous: Row[],
  [from, to]: [string, string],
  more: Partial<SummaryData> = {},
): SummaryData => ({
  shape: "summary",
  columns,
  breakdowns: ["day"],
  values: ["n"],
  buckets: { day: "day" },
  span: { from, to },
  compared: { from, to },
  rows,
  previous,
  ...more,
});
const on = (day: string, n: number, clinic?: string): Row => ({
  day,
  n,
  ...(clinic ? { clinic } : {}),
});
const compare = { mark: "line", compare: true, compareTo: "when" } as const;
const drawn = (summary: SummaryData, config: object = {}) =>
  chartFor({ ...compare, ...config }, summary).rows.map((row) => [
    row.day,
    row.n ?? null,
    row.period_before ?? null,
  ]);
const MAY: [string, string] = ["2026-05-04", "2026-05-06"];
const now = [on("2026-05-04", 1), on("2026-05-05", 2), on("2026-05-06", 3)];

describe("the period before", () => {
  test("a day with nothing in the period before does not shift the others", () => {
    expect(drawn(data(now, [on("2026-05-02", 20), on("2026-05-03", 30)], MAY))).toEqual([
      ["2026-05-04", 1, null],
      ["2026-05-05", 2, 20],
      ["2026-05-06", 3, 30],
    ]);
  });

  const before = [on("2026-05-01", 10), on("2026-05-02", 20), on("2026-05-03", 30)];
  test("a day with nothing now still shows the period before, filled or not", () => {
    const summary = data([now[0] as Row, now[2] as Row], before, MAY);
    expect(drawn(summary, { fillGaps: true })).toEqual([
      ["2026-05-04", 1, 10],
      ["2026-05-05", 0, 20],
      ["2026-05-06", 3, 30],
    ]);
    expect(drawn(summary)).toEqual([
      ["2026-05-04", 1, 10],
      ["2026-05-05", null, 20],
      ["2026-05-06", 3, 30],
    ]);
  });

  test("with the gaps filled, a day with nothing in the period before is zero there too", () => {
    expect(drawn(data(now, [on("2026-05-02", 20)], MAY), { fillGaps: true })).toEqual([
      ["2026-05-04", 1, 0],
      ["2026-05-05", 2, 20],
      ["2026-05-06", 3, 0],
    ]);
  });

  test("each series stands against itself", () => {
    const summary = data(
      [on("2026-05-04", 1, "a"), on("2026-05-04", 2, "b"), on("2026-05-05", 3, "b")],
      [on("2026-05-01", 10, "b"), on("2026-05-02", 20, "a"), on("2026-05-02", 30, "b")],
      ["2026-05-04", "2026-05-06"],
      { breakdowns: ["day", "clinic"] },
    );
    const { rows, spec } = chartFor(compare, summary);
    expect(rows.map((row) => [row.day, row.clinic, row.n, row.period_before])).toEqual([
      ["2026-05-04", "a", 1, null],
      ["2026-05-04", "b", 2, 10],
      ["2026-05-05", "b", 3, 30],
      ["2026-05-05", "a", null, 20],
    ]);
    // biome-ignore lint/suspicious/noExplicitAny: a spec is read loosely here
    const layers = (one: object) => (one as any).layer.at(-1).encoding;
    // Lines side by side have one each; a stack has the total.
    expect(layers(spec).color.field).toBe("clinic_label");
    const bars = layers(chartFor({ ...compare, mark: "bar" }, summary).spec);
    expect(bars.color).toBeUndefined();
    expect(bars.y.aggregate).toBe("sum");
  });

  test("a category stands against the same category", () => {
    const summary = data(
      [
        { clinic: "a", n: 1 },
        { clinic: "b", n: 2 },
      ],
      [
        { clinic: "b", n: 20 },
        { clinic: "c", n: 30 },
      ],
      MAY,
      { breakdowns: ["clinic"], buckets: {} },
    );
    const { rows } = chartFor({ ...compare, mark: "bar" }, summary);
    expect(rows.map((row) => [row.clinic, row.period_before])).toEqual([
      ["a", null],
      ["b", 20],
    ]);
  });

  test("months of different lengths stand in their order", () => {
    // April to June is 91 days, so the period before begins on 31 December.
    const quarter = data(
      [on("2026-04-01", 4), on("2026-05-01", 5), on("2026-06-01", 6)],
      [on("2025-12-01", 12), on("2026-01-01", 1), on("2026-02-01", 2), on("2026-03-01", 3)],
      ["2026-04-01", "2026-06-30"],
      { buckets: { day: "month" } },
    );
    expect(drawn(quarter)).toEqual([
      ["2026-04-01", 4, 1],
      ["2026-05-01", 5, 2],
      ["2026-06-01", 6, 3],
    ]);
    // March is 31 days, so the period before is the end of January and all of February.
    const march = data(
      [on("2026-03-01", 3)],
      [on("2026-01-01", 1), on("2026-02-01", 2)],
      ["2026-03-01", "2026-03-31"],
      { buckets: { day: "month" } },
    );
    expect(drawn(march)).toEqual([["2026-03-01", 3, 2]]);
  });

  test("weeks stand in their order, though a range begins in the middle of one", () => {
    const weeks = data(
      [on("2026-03-02", 1), on("2026-03-09", 2)],
      [on("2026-03-02", 20)],
      ["2026-03-04", "2026-03-10"],
      { buckets: { day: "week" } },
    );
    expect(drawn(weeks)).toEqual([
      ["2026-03-02", 1, null],
      ["2026-03-09", 2, 20],
    ]);
  });

  test("days a query cuts on the reader's clock pair across a change of the clocks", () => {
    process.env.TZ = "America/New_York";
    // Midnight in New York is 05:00 in UTC until 8 March 2026, and 04:00 from the 9th.
    const {
      buckets: _none,
      span: _span,
      ...query
    } = data(
      [on("2026-03-08T05:00:00.000Z", 1), on("2026-03-10T04:00:00.000Z", 3)],
      [on("2026-03-06T05:00:00.000Z", 20), on("2026-03-07T05:00:00.000Z", 30)],
      ["2026-03-08", "2026-03-10"],
    );
    const at = [
      ["2026-03-08T05:00:00.000Z", 1, null],
      ["2026-03-09T04:00:00.000Z", null, 20],
      ["2026-03-10T04:00:00.000Z", 3, 30],
    ];
    expect(drawn(query)).toEqual(at);
    expect(drawn(query, { fillGaps: true }).map((row) => row[0])).toEqual(at.map((row) => row[0]));
  });

  test("hours stand against the same hour", () => {
    process.env.TZ = "UTC";
    const {
      buckets: _none,
      span: _span,
      ...hours
    } = data(
      [on("2026-05-04T09:00:00.000Z", 1), on("2026-05-04T10:00:00.000Z", 2)],
      [on("2026-05-03T10:00:00.000Z", 20)],
      ["2026-05-04", "2026-05-04"],
    );
    expect(drawn(hours).map((row) => row[2])).toEqual([null, 20]);
  });

  test("dates with no range to measure from are not guessed at", () => {
    const { compared: _compared, ...unknown } = data(now, before, MAY);
    expect(drawn(unknown).map((row) => row[2])).toEqual([null, null, null]);
  });

  test("the chart draws both lines whole, with the days in their order", async () => {
    const summary = data([now[0] as Row, now[2] as Row], before, MAY);
    const { spec, rows, description } = chartFor(compare, summary);
    const { container } = render(
      <Chart spec={spec} data={rows} title="N" description={description} />,
    );
    await waitFor(() => expect(container.querySelector("svg")).toBeTruthy(), { timeout: 20_000 });
    const texts = [...container.querySelectorAll("svg text")].map((one) => one.textContent);
    expect(texts.filter((text) => text?.startsWith("May"))).toEqual(["May 4", "May 5", "May 6"]);
    const dashed = [...container.querySelectorAll("path[stroke-dasharray]")]
      .map((one) => one.getAttribute("d") ?? "")
      .find((path) => path.split("L").length === 3);
    expect(dashed).toBeTruthy();
    // Today's line steps over the 5th.
    const solid = [...container.querySelectorAll('path[aria-roledescription="line mark"]')]
      .map((one) => one.getAttribute("d") ?? "")
      .filter((path) => path.split("L").length === 2);
    expect(solid).toHaveLength(1);
  });
});

describe("periods with nothing", () => {
  test("rows with no date are kept, last, and do not stop the gaps being filled", () => {
    const rows = [now[0], now[2], { day: null, n: 7 }] as Row[];
    const { compared: _compared, previous: _previous, ...plain } = data(rows, [], MAY);
    const filled = chartFor({ mark: "bar", fillGaps: true }, plain).rows;
    expect(filled.map((row) => [row.day, row.n])).toEqual([
      ["2026-05-04", 1],
      ["2026-05-05", 0],
      ["2026-05-06", 3],
      [null, 7],
    ]);
    // Rows that all have no date have no gaps.
    expect(fillGapsIn([{ d: null, v: 1 }], "d", ["v"], undefined, { period: "day" })).toHaveLength(
      1,
    );
  });

  test("weeks that begin on a Sunday are filled with Sundays", () => {
    const rows = ["2026-05-03", "2026-05-10", "2026-05-24"].map((d) => ({ d, v: 1 }));
    expect(fillGapsIn(rows, "d", ["v"]).map((row) => row.d)).toEqual([
      "2026-05-03",
      "2026-05-10",
      "2026-05-17",
      "2026-05-24",
    ]);
  });
});
