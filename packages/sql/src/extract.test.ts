import { type DescribedSourceTable, modelPlace } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import { extractShape } from "./extract.js";
import { checkModels, type ModelInput, type ModelScope, modelProblemText } from "./models.js";

/** Fernhill's old records, as a worker reads `visit` (decision 0018 §5). */
const visit: DescribedSourceTable = {
  name: "visit",
  key: "visit_no",
  columns: [
    { name: "visit_no", type: "int4", typtype: "b", category: "N", nullable: false },
    { name: "animal_no", type: "int4", typtype: "b", category: "N", nullable: false },
    { name: "seen_at", type: "timestamp", typtype: "b", category: "D", nullable: true },
    { name: "fee_amt", type: "numeric", typtype: "b", category: "N", nullable: true },
    { name: "notes", type: "citext", typtype: "b", category: "S", nullable: true },
    { name: "photo", type: "bytea", typtype: "b", category: "U", nullable: true },
    { name: "updated_at", type: "timestamptz", typtype: "b", category: "D", nullable: false },
  ],
};

const scope = (more: Partial<ModelScope> = {}): ModelScope => ({
  tables: new Set(["orders"]),
  sources: new Set(["old-records"]),
  bound: new Set(["old-records"]),
  described: (source, table) =>
    source === "old-records" ? (table === "visit" ? visit : null) : undefined,
  ...more,
});
const extract = (body: Partial<ModelInput["body"]> = {}, more: object = {}): ModelInput => ({
  path: "old/visits",
  body: {
    extract: {
      source: "old-records",
      table: "visit",
      rename: { updated_at: "changed_at" },
      ...more,
    },
    ...body,
  },
});
const said = async (models: ModelInput[], given = scope()) =>
  (await checkModels(models, given)).problems.map(modelProblemText);

describe("an extract's columns, through the one type map (decision 0018 §6)", () => {
  test("every column a table can hold, renamed where asked, with the review's lines", () => {
    const shape = extractShape(
      { source: "old-records", table: "visit", rename: { updated_at: "changed_at" } },
      visit,
    );
    expect(shape.problems).toEqual([]);
    expect(shape.columns).toEqual([
      { source: "visit_no", name: "visit_no", type: "integer", sourceType: "int4" },
      { source: "animal_no", name: "animal_no", type: "integer", sourceType: "int4" },
      {
        source: "seen_at",
        name: "seen_at",
        type: "timestamp",
        sourceType: "timestamp",
        conversion: "zone",
        zone: "UTC",
      },
      { source: "fee_amt", name: "fee_amt", type: "number", sourceType: "numeric" },
      {
        source: "notes",
        name: "notes",
        type: "text",
        sourceType: "citext",
        conversion: "text",
      },
      { source: "updated_at", name: "changed_at", type: "timestamp", sourceType: "timestamptz" },
    ]);
    expect(shape.lines).toEqual([
      "`seen_at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another.",
      "`fee_amt` is numeric, kept as a number: about 15 significant digits are kept.",
      "`notes` is citext, kept as text: comparisons of its values are now case-sensitive.",
      "`photo` is bytea, which a table's column cannot hold: it is left out.",
    ]);
  });

  test("a column whose name has a backtick is named whole in the review's lines, as code", () => {
    const shape = extractShape(
      { source: "old-records", table: "visit" },
      {
        name: "visit",
        key: "visit_no",
        columns: [
          { name: "photo`raw", type: "bytea", typtype: "b", category: "U", nullable: true },
          { name: "*bold* [x](y)", type: "bytea", typtype: "b", category: "U", nullable: true },
        ],
      },
    );
    // A code span as long as the longest run of backticks inside it, and one more, holds it.
    expect(shape.lines).toEqual([
      "``photo`raw`` is bytea, which a table's column cannot hold: it is left out.",
      "`*bold* [x](y)` is bytea, which a table's column cannot hold: it is left out.",
    ]);
  });

  test("a zone named for a time without one is the zone it is read in", () => {
    const shape = extractShape(
      {
        source: "old-records",
        table: "visit",
        columns: ["visit_no", "seen_at"],
        zones: { seen_at: "America/Los_Angeles" },
      },
      visit,
    );
    expect(shape.columns[1]).toMatchObject({ zone: "America/Los_Angeles", conversion: "zone" });
    expect(shape.lines).toEqual([
      "`seen_at` is a time without a time zone: it is read as America/Los_Angeles.",
    ]);
  });

  test("what cannot be copied is refused, each where it is said", () => {
    const shape = extractShape(
      {
        source: "old-records",
        table: "visit",
        columns: ["visit_no", "photo", "seen", "updated_at"],
        zones: { visit_no: "UTC", fee_amt: "Mars/Olympus" },
        rename: { notes: "x" },
      },
      visit,
    );
    expect(shape.problems).toEqual([
      {
        field: "/body/extract/columns/2",
        message: expect.stringMatching(/^`seen` is not a column of old-records.visit/),
      },
      {
        field: "/body/extract/rename/notes",
        message:
          "`notes` is not among the columns the extract copies. Add it to `columns`, or take it out of `rename`.",
      },
      {
        field: "/body/extract/zones/fee_amt",
        message:
          "`fee_amt` is not among the columns the extract copies. Add it to `columns`, or take it out of `zones`.",
      },
      {
        field: "/body/extract/zones/visit_no",
        message:
          "`visit_no` is int4, not a time without a time zone: only such a column is read in a zone. Take it out of `zones`.",
      },
      {
        field: "/body/extract/columns/1",
        message: "`photo` is bytea, which a table's column cannot hold. Take it out of `columns`.",
      },
      {
        field: "/body/extract/columns/3",
        message:
          "`updated_at` is a column every derived table has of its own. Give the source's `updated_at` another name under `extract.rename`, as `updated_at: changed_at`.",
      },
    ]);
  });

  test("a zone that is no zone is refused", () => {
    expect(
      extractShape(
        { source: "old-records", table: "visit", zones: { seen_at: "Mars/Olympus" } },
        visit,
      ).problems,
    ).toContainEqual({
      field: "/body/extract/zones/seen_at",
      message:
        '"Mars/Olympus" is not a time zone. Name one as the IANA list does, as `America/Los_Angeles` or `Europe/Madrid`.',
    });
  });
});

describe("an extract, checked by the one model check (#520)", () => {
  test("passes with its source declared, bound and read, and copies the source's columns", async () => {
    const { problems, graph } = await checkModels(
      [
        extract({ writeMode: "merge", mergeKey: ["visit_no"] }),
        {
          path: "old/fees",
          body: { sql: 'select animal_no, sum(fee_amt) as total from "old/visits" group by 1' },
        },
      ],
      scope(),
    );
    expect(problems).toEqual([]);
    expect(graph.models.find((node) => node.path === "old/visits")).toMatchObject({
      inputs: [],
      source: { path: "old-records", table: "visit" },
      columns: ["visit_no", "animal_no", "seen_at", "fee_amt", "notes", "changed_at"],
    });
    // A SQL model that reads it runs after it.
    expect(graph.edges).toEqual([{ from: "old/visits", to: "old/fees" }]);
    expect(graph.order).toEqual(["old/visits", "old/fees"]);
  });

  test("its source must be declared and bound, and its table there", async () => {
    expect(await said([extract({}, { source: "old-record" })])).toEqual([
      'old/visits (model): /body/extract/source: There is no data source "old-record" in this workspace. Did you mean "old-records"?',
    ]);
    expect(await said([extract()], scope({ bound: new Set() }))).toEqual([
      'old/visits (model): /body/extract/source: The data source "old-records" is not set up in this workspace: a worker has nothing to read. Set up its connection under Data, Data sources.',
    ]);
    expect(await said([extract({}, { table: "visits" })])).toEqual([
      'old/visits (model): /body/extract/table: There is no table "visits" in the data source "old-records", as a worker last read it.',
    ]);
  });

  test("a repository knows only the declared sources: its tables are the deploy's to check", async () => {
    expect(
      await said([extract({ writeMode: "merge", mergeKey: ["nope"] })], {
        tables: new Set(),
        sources: new Set(["old-records"]),
        repository: true,
      }),
    ).toEqual([]);
    expect(
      await said([extract()], { tables: new Set(), sources: new Set(), repository: true }),
    ).toEqual([
      'old/visits (model): /body/extract/source: There is no data source "old-records" in this repository.',
    ]);
  });

  test("names in the body are the derived table's, checked against what it copies", async () => {
    expect(
      await said([
        extract({
          writeMode: "merge",
          mergeKey: ["updated_at"],
          incremental: { by: "notes" },
          tests: [{ type: "not_null", column: "seen" }],
        }),
      ]),
    ).toEqual([
      "old/visits (model): /body/mergeKey/0: names `updated_at`, which the extract does not copy. It copies `visit_no`, `animal_no`, `seen_at`, `fee_amt`, `notes`, `changed_at`.",
      "old/visits (model): /body/tests/0/column: names `seen`, which the extract does not copy. It copies `visit_no`, `animal_no`, `seen_at`, `fee_amt`, `notes`, `changed_at`.",
      "old/visits (model): /body/incremental/by: `notes` is citext. A model reads past the highest value of a timestamp, a date or an integer column: choose one of those, or cast it, as `notes::date`.",
    ]);
  });

  test("it has no SQL, no code, and no `inputs` trigger", async () => {
    expect(
      await said([
        extract({
          sql: "select 1 as x",
          triggers: [{ type: "inputs" }],
        }),
      ]),
    ).toEqual([
      "old/visits (model): /body/sql: An extract's rows are its data source's table, so it has no `sql`. Take `sql` out, or take `extract` out to make it a SQL model.",
    ]);
    expect(await said([extract({ triggers: [{ type: "inputs" }] })])).toEqual([
      "old/visits (model): /body/triggers/0: A data source does not say when its tables change, so an extract cannot run when its inputs change. Run it on a schedule, as `type: schedule`, or by hand.",
    ]);
    expect(await said([extract({ reads: ["orders"] })])).toEqual([
      "old/visits (model): /body/reads: `reads` is only a code model's (`language: typescript`). An extract's columns are its source table's: take `reads` out.",
    ]);
  });

  test("a problem is said on the line of its file", async () => {
    const text =
      "schemaVersion: 1\nbody:\n  extract:\n    source: old-records\n    table: visits\n";
    const placed = modelPlace("platform/old/visits.model.yaml", text);
    if (!placed || !("place" in placed)) throw new Error("not placed");
    const { problems } = await checkModels(
      [{ ...extract({}, { table: "visits" }), place: placed.place }],
      scope(),
    );
    expect(problems.map(modelProblemText)).toEqual([
      'platform/old/visits.model.yaml:3: There is no table "visits" in the data source "old-records", as a worker last read it.',
    ]);
  });
});
