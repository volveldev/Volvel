import { describe, expect, test } from "vitest";
import { checkFlow, type FlowBody } from "./flow.js";
import { registerPlatformKinds } from "./kinds.js";
import { KindRegistry } from "./registry.js";
import { stepLimits } from "./step-options.js";

const registry = registerPlatformKinds(new KindRegistry());
const manual = { type: "trigger", trigger: { type: "manual" } };

const body = (step: object): FlowBody =>
  ({
    nodes: { start: manual, run: step },
    edges: [{ from: "start", to: "run" }],
  }) as FlowBody;

const schemaIssues = (flow: object) => {
  const result = registry.validateManifest({
    kind: "flow",
    schemaVersion: 1,
    path: "options",
    workspace: "acme",
    ownership: "code",
    body: flow,
  });
  return result.ok ? [] : result.issues;
};

const script = { retries: { limit: 0, delaySeconds: 5, backoff: true }, timeoutSeconds: 300 };

describe("a step's own retries and time limit", () => {
  test("left out, the script's own hold, and the run says so", () => {
    expect(stepLimits({}, script)).toEqual({
      retries: 0,
      delaySeconds: 5,
      backoff: true,
      timeoutSeconds: 300,
      retriesFrom: "script",
      timeoutFrom: "script",
    });
  });

  test("set on the step, they replace the script's, and what the step leaves out of retries is the script's", () => {
    expect(stepLimits({ retries: { limit: 3 }, timeoutSeconds: 120 }, script)).toEqual({
      retries: 3,
      delaySeconds: 5,
      backoff: true,
      timeoutSeconds: 120,
      retriesFrom: "step",
      timeoutFrom: "step",
    });
    expect(
      stepLimits({ retries: { limit: 2, delaySeconds: 0, backoff: false } }, script),
    ).toMatchObject({ retries: 2, delaySeconds: 0, backoff: false, timeoutFrom: "script" });
    // Setting none on the step is a choice too, apart from the script's.
    expect(
      stepLimits(
        { retries: { limit: 0 } },
        { ...script, retries: { ...script.retries, limit: 4 } },
      ),
    ).toMatchObject({ retries: 0, retriesFrom: "step" });
  });

  test("the schema takes them on a script step and a For each, within a script's bounds", () => {
    const ok = { type: "script", script: "s", retries: { limit: 3 }, timeoutSeconds: 120 };
    expect(schemaIssues(body(ok))).toEqual([]);
    expect(
      schemaIssues(
        body({
          type: "foreach",
          items: "trigger.lines",
          script: "s",
          retries: { limit: 10, delaySeconds: 3600, backoff: true },
          timeoutSeconds: 3600,
        }),
      ),
    ).toEqual([]);
    const over = schemaIssues(body({ ...ok, retries: { limit: 11 }, timeoutSeconds: 4000 }));
    expect(over.map((one) => one.path)).toEqual(
      expect.arrayContaining(["/body/nodes/run/retries/limit", "/body/nodes/run/timeoutSeconds"]),
    );
    // A step that runs nothing has none.
    expect(schemaIssues(body({ type: "set", values: { a: "1" }, timeoutSeconds: 5 }))).not.toEqual(
      [],
    );
  });

  test("checkFlow refuses a count or a time past its bound, naming the path and the limit", () => {
    const found = checkFlow(
      body({ type: "script", script: "s", retries: { limit: 11 }, timeoutSeconds: 4000 }),
    );
    expect(found).toEqual([
      {
        path: "/body/nodes/run/retries/limit",
        message: "retries is 11: a step's run is tried again at most 10 times, from 0",
      },
      {
        path: "/body/nodes/run/timeoutSeconds",
        message: "the time limit is 4000 seconds: it is from 1 to 3600 (an hour)",
      },
    ]);
    expect(
      checkFlow(body({ type: "script", script: "s", retries: { limit: 1, delaySeconds: -1 } })),
    ).toEqual([
      {
        path: "/body/nodes/run/retries/delaySeconds",
        message: "the wait before a retry is -1 seconds: it is from 0 to 3600",
      },
    ]);
    expect(
      checkFlow(
        body({ type: "script", script: "s", retries: { limit: 10 }, timeoutSeconds: 3600 }),
      ),
    ).toEqual([]);
  });

  test("a For each that runs a flow has no script run to give them to", () => {
    expect(
      checkFlow(body({ type: "foreach", items: "trigger.lines", flow: "f", timeoutSeconds: 60 })),
    ).toEqual([
      {
        path: "/body/nodes/run/timeoutSeconds",
        message:
          "retries and a time limit are for a script's run, and this For each runs a flow: set them on the steps of that flow",
      },
    ]);
  });
});
