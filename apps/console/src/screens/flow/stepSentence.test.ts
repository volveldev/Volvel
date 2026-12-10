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
  const ways: Record<string, string[]> = {
    "case:large": ["approve"],
    "case:otherwise": ["place"],
  };
  const branch = (node: Record<string, unknown>) =>
    sentenceText(
      stepSentence("route", { type: "branch", ...node }, { next: [], ways: (h) => ways[h] ?? [] }),
    );
  expect(branch({ cases: [{ name: "large", when: "quote.needs_approval" }] })).toBe(
    "Goes to approve when quote.needs_approval is true, otherwise to place.",
  );
  expect(
    branch({
      cases: [
        { name: "large", when: "!quote.needs_approval" },
        { name: "rush", when: "" },
      ],
    }),
  ).toBe(
    "Goes to approve when quote.needs_approval is false, to the end of the flow when rush holds, not written yet, otherwise to place.",
  );
  expect(branch({ cases: [] })).toBe("Has no cases yet, so every run goes to place.");
  // A join goes on by itself, and says in red when fewer than two paths come in.
  const join = (arrivals: number) =>
    stepSentence("join", { type: "join" }, { next: ["after"], arrivals });
  expect(sentenceText(join(2))).toBe(
    "Waits for every path into it, then goes on with what each gave.",
  );
  expect(join(1).at(-1)).toEqual({ gap: "Only one path comes in." });
  expect(sentenceText(join(1))).toBe(
    "Waits for every path into it, then goes on with what each gave. Only one path comes in.",
  );
  expect(join(0).at(-1)).toEqual({ gap: "No path comes in yet." });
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
    "Starts when someone presses Start, or when an agent, the API or another flow starts it. Then goes to quote.",
  );
  expect(
    say(
      {
        type: "trigger",
        trigger: {
          type: "manual",
          input: {
            type: "object",
            properties: { sku: { type: "string" }, line: { type: "string" } },
          },
        },
      },
      ["quote"],
    ),
  ).toBe(
    "Starts when someone presses Start, or when an agent, the API or another flow starts it. Asks for 2 fields. Then goes to quote.",
  );
  expect(say({ type: "trigger", trigger: { type: "event", event: "inventory/low" } })).toBe(
    "Starts the flow when inventory/low is published. Then the flow ends.",
  );
  expect(say({ type: "trigger", trigger: { type: "schedule", cron: "0 9 * * 1" } })).toBe(
    "Starts on Mondays at 09:00, UTC time. Then the flow ends.",
  );
  expect(
    say(
      {
        type: "trigger",
        trigger: { type: "schedule", cron: "0 8 * * 1-5", timezone: "America/Denver" },
      },
      ["quote"],
    ),
  ).toBe("Starts every weekday at 08:00, Denver time. Then goes to quote.");
  expect(say({ type: "trigger", trigger: { type: "schedule", cron: "0 0 1,15 * *" } })).toBe(
    "Starts the flow on the schedule 0 0 1,15 * *. Then the flow ends.",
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
