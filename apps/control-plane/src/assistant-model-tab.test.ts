import { describe, expect, test } from "vitest";
import { editorLink, modelTabOf } from "./kernel/assistant/draft-tools.js";

const workspace = { tenantId: "t1", id: "w1" } as Parameters<typeof editorLink>[0];

describe("the assistant's link to a model's draft opens the editor's tab the change is on (#686)", () => {
  test("columns, what shows a row and indexes are the Columns tab; tests Tests; rules Access", () => {
    expect(modelTabOf(["columns"])).toBe("columns");
    expect(modelTabOf(["display", "indexes", "columns"])).toBe("columns");
    expect(modelTabOf(["tests"])).toBe("tests");
    expect(modelTabOf(["rules"])).toBe("access");
  });

  test("a change across tabs, or to the SQL or the rail's settings, names no tab", () => {
    expect(modelTabOf(["columns", "tests"])).toBeUndefined();
    expect(modelTabOf(["sql"])).toBeUndefined();
    expect(modelTabOf(["writeMode", "mergeKey"])).toBeUndefined();
    expect(modelTabOf(["tests", "triggers"])).toBeUndefined();
    expect(modelTabOf([])).toBeUndefined();
  });

  test("the link carries the tab as ?tab=, and none without one", () => {
    expect(editorLink(workspace, "model", "revenue/daily_by_clinic", "tests")).toBe(
      "/t/t1/workspaces/w1/pipelines/edit/revenue/daily_by_clinic?tab=tests",
    );
    expect(editorLink(workspace, "model", "revenue/daily_by_clinic")).toBe(
      "/t/t1/workspaces/w1/pipelines/edit/revenue/daily_by_clinic",
    );
  });
});
