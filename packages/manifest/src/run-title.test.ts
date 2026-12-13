import { describe, expect, test } from "vitest";
import { runShortTitle, runTitle, runTitleText } from "./run-title.js";

describe("runTitle (#812)", () => {
  test("a run of a pipeline is titled by its title, with its path", () => {
    const run = {
      model: "sales/clinics/daily_by_clinic",
      pipeline: "sales",
      pipelineTitle: "Sales",
    };
    expect(runTitle(run)).toEqual({ title: "Sales", path: "sales", pipeline: true });
    expect(runTitleText(run)).toBe("Sales (sales)");
    expect(runShortTitle(run)).toBe("Sales");
  });

  test("a pipeline with no title, or a blank one, is titled by its path", () => {
    for (const pipelineTitle of [null, undefined, "", "  ", "sales"]) {
      const run = { model: "sales/clinics/daily_by_clinic", pipeline: "sales", pipelineTitle };
      expect(runTitle(run)).toEqual({ title: null, path: "sales", pipeline: true });
      expect(runTitleText(run)).toBe("sales");
    }
  });

  test("a run of one model, or of models chosen, keeps the model's name", () => {
    const run = { model: "sales/daily", pipeline: null, pipelineTitle: "Sales" };
    expect(runTitle(run)).toEqual({ title: null, path: "sales/daily", pipeline: false });
    expect(runTitleText({ model: "sales/daily" })).toBe("sales/daily");
    expect(runShortTitle(run)).toBe("sales/daily");
  });
});
