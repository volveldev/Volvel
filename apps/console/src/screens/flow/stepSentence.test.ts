import { expect, test } from "vitest";
import { durationWords, sentenceText, stepSentence } from "./stepSentence.ts";
import { usedBy } from "./usedBy.ts";

const say = (
  node: Record<string, unknown> & { type: string },
  next: string[] = [],
  gives?: string[],
) => sentenceText(stepSentence("step", node, { next, gives }));

test("a script step says what it runs, with what, what it gives and where it goes", () => {
  expect(
    say(
      {
        type: "script",
        script: "inventory/quote",
        inputs: { sku: "trigger.sku", quantity: "trigger.quantity" },
      },
      ["route"],
      ["amount", "needs_approval", "supplier"],
    ),
  ).toBe(
    "Runs inventory/quote with trigger.sku and trigger.quantity. Gives amount, needs_approval and supplier. Then goes to route.",
  );
  expect(say({ type: "script", script: "" })).toBe("Runs no script yet. Then the flow ends.");
  // What is not set yet is a gap, drawn in red, as a For each's is.
  expect(stepSentence("quote", { type: "script", script: "" }, { next: [] })).toContainEqual({
    gap: "no script yet",
  });
  expect(say({ type: "script", script: "a/b", input: "{'x': trigger.x}" }, ["c", "d"])).toBe(
    "Runs a/b with {'x': trigger.x}. Then goes to c and d.",
  );
});

test("the chips of the sentence are the expressions, steps and names, not text", () => {
  const parts = stepSentence(
    "quote",
    { type: "script", script: "inventory/quote", inputs: { sku: "trigger.sku" } },
    { next: ["route"] },
  );
  expect(parts).toEqual([
    { text: "Runs " },
    { code: "inventory/quote" },
    { text: " with " },
    { expr: "trigger.sku" },
    { text: ". Then goes to " },
    { step: "route" },
    { text: "." },
  ]);
});

test("a For each says what it runs for each item, how many at once, and what it gives", () => {
  expect(say({ type: "foreach", items: "trigger.items" }, ["join"])).toBe(
    "Runs no script yet once for each item of trigger.items, one at a time. Gives a list of what each run gave. Then goes to join.",
  );
  expect(say({ type: "foreach", items: "quote.lines", flow: "orders/place", concurrency: 4 })).toBe(
    "Runs the flow orders/place once for each item of quote.lines, 4 at a time. Gives a list of what each run gave. Then the flow ends.",
  );
  expect(say({ type: "foreach", items: "" })).toContain("a list not chosen yet");
  // What is not set yet is a gap, drawn in red.
  expect(
    stepSentence("each", { type: "foreach", items: "trigger.items" }, { next: [] }),
  ).toContainEqual({
    gap: "no script yet",
  });
  expect(stepSentence("each", { type: "foreach", flow: "" }, { next: [] })).toContainEqual({
    gap: "no flow yet",
  });
});

test("each other kind has its sentence", () => {
  expect(say({ type: "subflow", flow: "billing/close", input: "{'month': trigger.month}" })).toBe(
    "Runs the flow billing/close with {'month': trigger.month} and waits for it to end. Then the flow ends.",
  );
  expect(say({ type: "subflow" })).toBe("Runs no flow yet. Then the flow ends.");
  expect(say({ type: "set", values: { total: "quote.amount", note: "'x'" } }, ["next_one"])).toBe(
    "Sets total and note. Then goes to next_one.",
  );
  expect(
    say({
      type: "branch",
      cases: [
        { name: "large", when: "quote.needs_approval" },
        { name: "rush", when: "trigger.rush" },
      ],
    }),
  ).toBe("Goes the way of the first case that holds: large or rush, or otherwise.");
  expect(say({ type: "branch", cases: [] })).toBe(
    "Goes one way or another, by cases not written yet.",
  );
  expect(say({ type: "join" }, ["after"])).toBe(
    "Waits for every path that leads into it. Then goes to after.",
  );
  expect(say({ type: "delay", seconds: 3 * 86400 })).toBe("Waits 3 days. Then the flow ends.");
  expect(say({ type: "delay", until: "trigger.when" })).toBe(
    "Waits until trigger.when. Then the flow ends.",
  );
  expect(
    say({ type: "approval", title: "Approve a stock order", approvers: { groups: ["managers"] } }),
  ).toBe("Asks managers to decide on “Approve a stock order”.");
  expect(say({ type: "approval", title: "" })).toBe(
    "Asks anyone who may decide approvals to decide.",
  );
  expect(say({ type: "respond", status: 201, body: "{'ok': true}" })).toBe(
    "Answers the request with 201 and {'ok': true}. Then the flow ends.",
  );
  expect(say({ type: "fail", message: "'Out of stock'" })).toBe(
    "Ends the run as failed, with 'Out of stock'.",
  );
});

test("a start says what starts the flow", () => {
  expect(say({ type: "trigger", trigger: { type: "manual" } }, ["quote"])).toBe(
    "Starts the flow by hand, from the API, by an agent or from another flow. Then goes to quote.",
  );
  expect(say({ type: "trigger", trigger: { type: "event", event: "inventory/low" } })).toBe(
    "Starts the flow when inventory/low is published. Then the flow ends.",
  );
  expect(say({ type: "trigger", trigger: { type: "schedule", cron: "0 9 * * 1" } })).toBe(
    "Starts the flow on the schedule 0 9 * * 1. Then the flow ends.",
  );
});

test("a number of seconds reads in the largest unit it divides into", () => {
  expect(durationWords(60)).toBe("1 minute");
  expect(durationWords(90)).toBe("90 seconds");
  expect(durationWords(7200)).toBe("2 hours");
});

test("used by: the steps that read each field, by the short path and the long one", () => {
  const used = usedBy("quote", {
    quote: { type: "script", script: "inventory/quote" },
    route: { type: "branch", cases: [{ name: "large", when: "quote.needs_approval" }] },
    place: {
      type: "script",
      script: "inventory/place-order",
      inputs: { total: "steps.quote.output.amount", line: "trigger.line" },
    },
    approve: { type: "approval", title: "x", detail: "{'total': quote.amount}" },
    // A script's path that holds the name is not a reading of the step.
    other: { type: "script", script: "inventory/quote", inputs: { a: "'quote.amount'" } },
  });
  expect(used.get("needs_approval")).toEqual(["route"]);
  expect(used.get("amount")).toEqual(["place", "approve"]);
  expect([...used.keys()].sort()).toEqual(["amount", "needs_approval"]);
});
