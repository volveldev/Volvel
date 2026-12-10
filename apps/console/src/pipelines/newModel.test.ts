import { suggestCopy } from "@volvel/manifest";
import { expect, test } from "vitest";
import {
  byName,
  changedRowsOffer,
  copyBody,
  copyKeys,
  freeName,
  guessPipeline,
  modelsRead,
  nameFromQuery,
  nameFromTable,
  nameProblem,
  pipelineProblem,
  pipelinesOf,
  STARTING_SQL,
  startFromAddress,
  startingBody,
  startingSource,
} from "./newModel.ts";

const graph = {
  models: [
    { path: "vetbase/visits", folder: "vetbase", source: { path: "old-records", table: "visit" } },
    { path: "vetbase/daily_visits", folder: "vetbase" },
    { path: "revenue/daily", folder: "revenue" },
    { path: "top", folder: "" },
  ],
  pipelines: [{ path: "lab" }, { path: "vetbase" }],
};

const visit = {
  name: "visit",
  key: "visit_no",
  columns: [{ name: "visit_no" }, { name: "seen_at" }, { name: "updated_at" }, { name: "id" }],
  suggestion: suggestCopy({
    key: "visit_no",
    changes: { column: "updated_at", type: "timestamptz" },
  }),
};
const client = {
  name: "client",
  key: "client_no",
  columns: [{ name: "client_no" }, { name: "name" }],
  suggestion: suggestCopy({ key: "client_no", changes: null }),
};

test("the pipelines to choose from are those with models and those with only a file, never the top", () => {
  expect(pipelinesOf(graph)).toEqual(["lab", "revenue", "vetbase"]);
  expect(pipelinesOf(undefined)).toEqual([]);
});

test("a taken name is refused on the field with the name to try instead (F6)", () => {
  const taken = new Set(graph.models.map((one) => one.path));
  expect(nameProblem("vetbase", "visits", taken, false)).toBe(
    "vetbase/visits is taken. Try visits_2.",
  );
  expect(freeName("vetbase", "visits", new Set([...taken, "vetbase/visits_2"]))).toBe("visits_3");
  expect(nameProblem("vetbase", "weekly_visits", taken, false)).toBeUndefined();
  expect(nameProblem("vetbase", "", taken, false)).toBeUndefined();
  expect(nameProblem("vetbase", "", taken, true)).toBe("Give it a name.");
  expect(nameProblem("vetbase", "Weekly", taken, false)).toMatch(/Lowercase/);
  expect(nameProblem("", "top", taken, false)).toBe("top is taken. Try top_2.");
});

test("a new pipeline's name is a path no pipeline has", () => {
  expect(pipelineProblem("lab", ["lab"], false)).toMatch(/already/);
  expect(pipelineProblem("", [], true)).toBe("Give the pipeline a name.");
  expect(pipelineProblem("clinic/notes", [], false)).toBeUndefined();
});

test("Copy a table starts on the source asked for, else the pipeline's last, else the first set up", () => {
  const sources = [
    { path: "erp", bound: false, defined: true },
    { path: "lab", bound: true, defined: true },
    { path: "old-records", bound: true, defined: true },
  ];
  expect(startingSource(sources, graph, "vetbase")).toBe("old-records");
  expect(startingSource(sources, graph, "revenue")).toBe("lab");
  expect(startingSource(sources, graph, undefined, "lab")).toBe("lab");
  expect(startingSource([{ path: "erp", bound: false, defined: true }], graph, "vetbase")).toBe(
    undefined,
  );
});

test("the tables are sorted by name", () => {
  expect(byName([{ name: "visit" }, { name: "client" }, { name: "invoice" }])).toEqual([
    { name: "client" },
    { name: "invoice" },
    { name: "visit" },
  ]);
});

test("only changed rows merges on the key and reads past the change column, by the derived table's names (#672)", () => {
  expect(copyBody({ source: "old-records", table: visit, copy: "changed" })).toEqual({
    extract: {
      source: "old-records",
      table: "visit",
      rename: { updated_at: "changed_at", id: "visit_id" },
    },
    writeMode: "merge",
    mergeKey: ["visit_no"],
    incremental: { by: "changed_at" },
  });
  expect(copyKeys("changed")).toBe("extract · writeMode · mergeKey · incremental");
});

test("the whole table is a replace, and only changed rows cannot be chosen without a change column (F12)", () => {
  expect(copyBody({ source: "old-records", table: client, copy: "whole" })).toEqual({
    extract: { source: "old-records", table: "client" },
  });
  // Asked for changed rows of a table that has no change column: still the whole table.
  expect(copyBody({ source: "old-records", table: client, copy: "changed" })).toEqual({
    extract: { source: "old-records", table: "client" },
  });
  expect(changedRowsOffer(client)).toEqual({
    ok: false,
    reason: "No column says when a row changed, so each run copies the whole table.",
  });
  expect(changedRowsOffer(visit)).toEqual({ ok: true });
  expect(copyKeys("whole")).toBe("extract · writeMode");
});

test("a SQL model starts on select * from, written as replace with no reads; code is TypeScript", () => {
  expect(startingBody("sql")).toEqual({ sql: STARTING_SQL });
  const code = startingBody("code");
  expect(code).toMatchObject({ language: "typescript" });
  expect(code.reads).toBeUndefined();
  expect(code.writeMode).toBeUndefined();
  expect(code.source?.code).toContain("export const output = z.object(");
  // From a table, its own columns.
  const read = startingBody("sql", {
    name: "orders",
    columns: [{ name: "id" }, { name: "day" }, { name: "total" }],
  });
  expect(read.sql).toBe("select\n  day,\n  total\nfrom orders\n");
});

test("a query's pipeline is the one that builds the first model it reads", () => {
  const inputs = [
    { name: "clinics", kind: "table" },
    { name: "vetbase/daily_visits", kind: "model" },
    { name: "revenue/daily", kind: "model" },
  ];
  expect(guessPipeline(inputs, graph)).toBe("vetbase");
  expect(guessPipeline([{ name: "clinics", kind: "table" }], graph)).toBeUndefined();
  expect(modelsRead([...inputs, { name: "revenue/daily", kind: "model" }])).toEqual([
    "vetbase/daily_visits",
    "revenue/daily",
  ]);
  expect(guessPipeline([{ name: "top", kind: "model" }], graph)).toBe("");
});

test("names come from a table or a query, as a model's name", () => {
  expect(nameFromTable("Visit Lines")).toBe("visit_lines");
  expect(nameFromQuery("reports/visits-by-clinic")).toBe("visits-by-clinic");
  expect(nameFromQuery(undefined)).toBe("");
});

test("an old address of New model says where it starts", () => {
  expect(startFromAddress("?folder=~")).toEqual({ pipeline: "" });
  expect(startFromAddress("?folder=vetbase&language=extract&source=old-records")).toEqual({
    pipeline: "vetbase",
    kind: "copy",
    source: "old-records",
  });
  expect(startFromAddress("?language=typescript&reads=orders")).toEqual({
    kind: "code",
    reads: "orders",
  });
  expect(startFromAddress("")).toEqual({});
});
