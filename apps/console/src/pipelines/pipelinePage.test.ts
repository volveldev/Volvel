import { describe, expect, test } from "vitest";
import { buildPipeline, type ModelGraphAnswer } from "./graph.ts";
import {
  builtWords,
  deletePipelineWords,
  modelKindWords,
  pageRows,
  storedWords,
  testsLine,
} from "./pipelinePage.ts";
import {
  downstreamWords,
  pipelineRunWords,
  rewritesWords,
  runningWords,
  upstreamWords,
} from "./runWords.ts";

const link = "/t/t1/workspaces/w1";
const read = (name: string, kind: "table" | "model" = "table") => ({
  name,
  line: 1,
  column: 1,
  kind,
});

const GRAPH: ModelGraphAnswer = {
  models: [
    {
      path: "vetbase/visits",
      folder: "vetbase",
      writeMode: "merge",
      inputs: [],
      source: { path: "old-records", table: "visit" },
    },
    {
      path: "vetbase/daily_visits",
      folder: "vetbase",
      writeMode: "replace",
      inputs: [read("vetbase/visits", "model"), read("clinics")],
    },
    {
      path: "revenue/by_clinic",
      folder: "revenue",
      writeMode: "replace",
      inputs: [read("vetbase/daily_visits", "model")],
    },
  ],
  edges: [
    { from: "vetbase/visits", to: "vetbase/daily_visits" },
    { from: "vetbase/daily_visits", to: "revenue/by_clinic" },
  ],
  order: ["vetbase/visits", "vetbase/daily_visits", "revenue/by_clinic"],
};

const pipeline = buildPipeline({
  deployed: GRAPH,
  tables: [{ name: "clinics", managedIn: "ui", rowCount: 12, status: "active" }],
});

describe("pageRows", () => {
  test("each model in run order, with what feeds it and what reads it beside it", () => {
    const rows = pageRows(pipeline, "vetbase", link, (table) =>
      table === "vetbase/visits"
        ? [
            {
              target: { kind: "table", name: table },
              by: { kind: "query", path: "visits-today" },
              how: "",
            },
          ]
        : [],
    );
    expect(rows.map((row) => row.model.id)).toEqual(["vetbase/visits", "vetbase/daily_visits"]);
    const [visits, daily] = rows;
    // The data source's table beside the extract that copies it.
    expect(visits?.from).toEqual([
      expect.objectContaining({ kind: "source", name: "visit", about: "old-records" }),
    ]);
    // The query reads the extract's table; the other pipeline's model reads the daily one.
    expect(visits?.usedBy.map((one) => one.name)).toEqual(["visits-today"]);
    expect(visits?.unread).toBe(false);
    expect(daily?.from).toEqual([
      expect.objectContaining({ kind: "table", name: "clinics", about: "Table · 12 rows" }),
    ]);
    expect(daily?.usedBy).toEqual([
      expect.objectContaining({
        kind: "model",
        name: "revenue/by_clinic",
        about: "Model in revenue",
        href: `${link}/pipelines/p/revenue?model=revenue%2Fby_clinic`,
        joins: ["vetbase/daily_visits"],
      }),
    ]);
  });

  test("a model nothing reads says so", () => {
    const rows = pageRows(pipeline, "revenue", link, () => []);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.unread).toBe(true);
    // What it reads from another pipeline is outside: a model card, opening its pipeline.
    expect(rows[0]?.from).toEqual([
      expect.objectContaining({ kind: "model", name: "vetbase/daily_visits" }),
    ]);
  });

  test("a pipeline with no models has no rows", () => {
    expect(pageRows(pipeline, "nothing", link, () => [])).toEqual([]);
  });
});

describe("the panel's words", () => {
  test("what a model is, how it is stored, and its tests", () => {
    const visits = pipeline.nodes.get("vetbase/visits");
    const daily = pipeline.nodes.get("vetbase/daily_visits");
    if (!visits || !daily) throw new Error("no models");
    expect(modelKindWords(visits)).toBe(
      "Extract · copies old-records.visit into the table of the same name",
    );
    expect(modelKindWords(daily)).toBe("Model, in SQL · builds the table of the same name");
    expect(storedWords("month")).toBe("By month, in UTC");
    expect(storedWords(undefined)).toBe("As one table");
    expect(testsLine({ ...daily, tests: 0 })).toBe("None");
    expect(
      testsLine({ ...daily, tests: 4, status: "fresh", facts: { last: { status: "succeeded" } } }),
    ).toBe("4 of 4 pass");
    expect(testsLine({ ...daily, tests: 4, status: "tests_failing" })).toBe("Tests failing");
  });

  test("when it was built and what it wrote", () => {
    const daily = pipeline.nodes.get("vetbase/daily_visits");
    if (!daily) throw new Error("no model");
    expect(builtWords(daily)).toBeUndefined();
    const built = builtWords({
      ...daily,
      facts: {
        last: { status: "succeeded" },
        lastFinishedAt: "2026-12-09T03:00:00Z",
        lastRows: { inserted: 4, updated: 40, deleted: 0 },
      },
    });
    expect(built).toMatch(/^Built at \d\d:\d\d\. 4 new and 40 changed\.$/);
    expect(
      builtWords({
        ...daily,
        facts: { last: { status: "failed" }, lastFinishedAt: "2026-12-09T03:00:00Z" },
      }),
    ).toMatch(/^Its last run ended at/);
    // A table of two rows whose one row was replaced: never "3 rows".
    expect(
      builtWords({
        ...daily,
        facts: {
          last: { status: "succeeded" },
          lastFinishedAt: "2026-12-09T03:00:00Z",
          lastRows: { inserted: 1, updated: 1, deleted: 1 },
        },
      }),
    ).toMatch(/^Built at \d\d:\d\d\. 1 new, 1 changed, and 1 removed\.$/);
  });
});

describe("what each Run choice will do", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const model = (path: string, over: Record<string, unknown> = {}) => ({
    path,
    paused: false,
    window: null,
    whole: false,
    running: null,
    last: null,
    ...over,
  });

  test("a model's run says what it rewrites, with about how many rows", () => {
    expect(
      rewritesWords(
        model("vetbase/daily_visits", {
          window: { by: "day", from: "2026-12-06", to: "2026-12-10" },
          last: { written: 40, given: 40 },
        }),
        now,
      ),
    ).toBe("Rewrites Dec 6 to now, about 40 rows");
    expect(
      rewritesWords(model("a", { window: { by: "visit_no", from: "1200", to: null } }), now),
    ).toBe("Rewrites rows from visit_no 1200 on");
    expect(
      rewritesWords(model("a", { whole: true, last: { written: 2304, given: 2304 } }), now),
    ).toBe("Rewrites its whole table, about 2,300 rows");
    expect(
      rewritesWords(model("a", { window: { by: "day", from: "2025-01-02", to: null } }), now),
    ).toBe("Rewrites Jan 2, 2025 to now");
    expect(rewritesWords(model("a", { paused: true }), now)).toBe("Paused, so a run skips it");
    expect(rewritesWords(model("a", { skips: "Its table had rows." }), now)).toBe(
      "Not run. Its table had rows",
    );
  });

  test("a pipeline's run, what a model reads, and what reads it", () => {
    const plan = { modelRuns: 1, models: [model("vetbase/visits"), model("vetbase/daily_visits")] };
    expect(pipelineRunWords(plan)).toBe("2 models, vetbase/visits first");
    expect(
      pipelineRunWords({ modelRuns: 1, models: [model("a", { paused: true }), model("b")] }),
    ).toBe("2 models, b first · 1 paused and skipped");
    expect(upstreamWords(plan, "vetbase/daily_visits")).toBe("vetbase/visits first, then this one");
    expect(upstreamWords({ modelRuns: 1, models: [model("a")] }, "a")).toBe(
      "It reads no other model, so it runs alone",
    );
    expect(downstreamWords(plan, "vetbase/visits")).toBe("This one, then vetbase/daily_visits");
    const leaves = {
      modelRuns: 2,
      models: [model("a"), model("b"), model("c", { skips: "Its table had rows." })],
    };
    expect(downstreamWords(leaves, "a")).toBe("This one, then b · 1 skipped");
    const only = { modelRuns: 1, models: [model("a", { paused: true }), model("b")] };
    expect(upstreamWords(only, "b")).toBe("Only this one · 1 skipped");
  });

  test("a run going now is said, so the choice opens it", () => {
    const since = "2026-12-10T02:00:00Z";
    const plan = {
      modelRuns: 1,
      models: [model("a", { running: { pipelineRunId: "pr1", since } })],
      runningRun: { id: "pr1", since },
    };
    expect(runningWords(plan)).toMatch(/^Running since \d\d:\d\d$/);
    expect(runningWords(plan, "a")).toMatch(/^Running since/);
    expect(runningWords({ modelRuns: 1, models: [model("a")] }, "a")).toBeUndefined();
  });
});

describe("Delete… on a pipeline (#780)", () => {
  const node = (id: string, draft: "new" | "changed" | null = null) => ({
    id,
    folder: id.split("/").slice(0, -1).join("/"),
    draft,
  });

  test("one only renamed in a draft deletes the drafts, and says the deployed one stays", () => {
    const words = deletePipelineWords({
      path: "stockroom",
      models: [node("stockroom/order_lines", "new"), node("stockroom/orders", "new")],
      files: ["stockroom/folder"],
      fileDeployed: false,
      renamedFrom: new Map([
        ["stockroom/order_lines", "supplies/order_lines"],
        ["stockroom/orders", "supplies/orders"],
        ["stockroom/folder", "supplies/folder"],
      ]),
    });
    expect(words).toEqual({
      title: "Delete the drafts of stockroom?",
      description:
        "stockroom is only renamed in a draft, from supplies. This deletes its 3 drafts. What is deployed keeps its path, and no table is dropped. A copy of each draft stays in its history.",
      done: "Deleted the drafts of stockroom. supplies stays as it is deployed.",
    });
  });

  test("a deployed one with a model renamed into it deletes what is deployed, and says the renamed one stays", () => {
    const words = deletePipelineWords({
      path: "supplies",
      models: [node("supplies/orders"), node("supplies/stock", "new")],
      files: ["supplies/folder"],
      fileDeployed: true,
      renamedFrom: new Map([["supplies/stock", "inventory/stock"]]),
    });
    expect(words.title).toBe("Delete supplies?");
    expect(words.description).toBe(
      "A draft deletes its 1 model, and its folder.yaml. Once deployed, their tables are dropped. 1 model is only renamed into it in a draft. Its draft is deleted, and it keeps its deployed path and table.",
    );
    expect(words.done).toBe("Deleted supplies in a draft. Deploy it to drop its tables.");
  });

  test("with no rename, the words are as before", () => {
    const fresh = deletePipelineWords({
      path: "lab",
      models: [node("lab/results", "new")],
      files: [],
      fileDeployed: false,
      renamedFrom: new Map(),
    });
    expect(fresh.title).toBe("Delete lab?");
    expect(fresh.done).toBe("Deleted lab. It was only a draft, so nothing is left to deploy.");
    const empty = deletePipelineWords({
      path: "lab",
      models: [],
      files: ["lab/folder"],
      fileDeployed: true,
      renamedFrom: new Map(),
    });
    expect(empty.description).toBe(
      "A draft deletes its folder.yaml. It has no model, so no table is dropped.",
    );
  });
});
