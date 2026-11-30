import type { FlowBody } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import {
  approvalOutcomeOf,
  isApproved,
  isUnroutedOutcome,
} from "./kernel/flows/approval-outcome.js";
import { keptNodes } from "./kernel/flows/engine.js";

describe("what an approval ended as", () => {
  test("approved only by its outcome, whether the step succeeded or failed", () => {
    expect(isApproved({ status: "succeeded", output_name: "approved" })).toBe(true);
    expect(isApproved({ status: "succeeded", output_name: "refused" })).toBe(false);
    expect(isApproved({ status: "failed", output_name: "refused" })).toBe(false);
    expect(isApproved({ status: "succeeded", output_name: "timed_out" })).toBe(false);
    expect(isApproved({ status: "waiting", output_name: null })).toBe(false);
    expect(isApproved({ status: "failed", output_name: null })).toBe(false);
  });

  test("an outcome with no edge is a failure of the step that takes no error edge", () => {
    expect(isUnroutedOutcome({ status: "failed", output_name: "refused" })).toBe(true);
    expect(isUnroutedOutcome({ status: "failed", output_name: "timed_out" })).toBe(true);
    expect(isUnroutedOutcome({ status: "failed", output_name: null })).toBe(false);
    expect(isUnroutedOutcome({ status: "succeeded", output_name: "refused" })).toBe(false);
    expect(approvalOutcomeOf({ status: "succeeded", output_name: "approved" })).toBe("approved");
    expect(approvalOutcomeOf({ status: "succeeded", output_name: "otherwise" })).toBeUndefined();
  });
});

describe("a retry keeps an approval only when it was approved", () => {
  const body = {
    nodes: {
      start: { type: "trigger", trigger: { type: "manual" } },
      gate: { type: "approval", title: "Ok?" },
      after: { type: "set", values: {} },
    },
    edges: [
      { from: "start", to: "gate" },
      { from: "gate", to: "after", output: "approved" },
      { from: "gate", to: "after", output: "refused" },
    ],
  } as unknown as FlowBody;
  const steps = (output_name: string | null, status = "succeeded") => [
    { node_id: "start", item_key: "", status: "succeeded", handled: false },
    { node_id: "gate", item_key: "", status, handled: false, output_name },
    { node_id: "after", item_key: "", status: "failed", handled: false },
  ];

  test("an approved one is kept, with what came before it", () => {
    expect([...keptNodes(body, steps("approved"), "start")].sort()).toEqual(["gate", "start"]);
  });

  test("a refused one, routed or not, and one that timed out, are asked again", () => {
    expect([...keptNodes(body, steps("refused"), "start")]).toEqual(["start"]);
    expect([...keptNodes(body, steps("refused", "failed"), "start")]).toEqual(["start"]);
    expect([...keptNodes(body, steps("timed_out"), "start")]).toEqual(["start"]);
  });
});
