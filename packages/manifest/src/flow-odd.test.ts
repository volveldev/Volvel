import { describe, expect, test } from "vitest";
import {
  changeStep,
  dropOddValue,
  oddPlace,
  oddValues,
  putStepBack,
  setStepAside,
  setStepsAside,
} from "./flow-odd.js";
import { flowProblems, type ProblemNode } from "./flow-problems.js";

type Step = Record<string, unknown>;
// biome-ignore lint/suspicious/noExplicitAny: a step's inside is read freely
type Any = any;
/** A step with a wrong value, what stands in the step instead, and where the value was. */
const odd: [string, unknown, unknown, string[]][] = [
  [
    "an expression",
    { type: "script", script: "a/b", input: {} },
    { type: "script", script: "a/b" },
    ["input"],
  ],
  [
    "named values that are none",
    { type: "set", values: 5 },
    { type: "set", values: {} },
    ["values"],
  ],
  [
    "one of the named values",
    { type: "set", values: { a: 5, b: "1" } },
    { type: "set", values: { a: "", b: "1" } },
    ["values", "a"],
  ],
  [
    "a case's expression",
    { type: "branch", cases: [{ name: "a", when: {} }] },
    { type: "branch", cases: [{ name: "a", when: "" }] },
    ["cases", "0", "when"],
  ],
  [
    "a list with an item that is none",
    { type: "branch", cases: [null] },
    { type: "branch", cases: [] },
    ["cases"],
  ],
  [
    "a start's filter",
    { type: "trigger", trigger: { type: "event", event: "a", filter: [1] } },
    { type: "trigger", trigger: { type: "event", event: "a" } },
    ["trigger", "filter"],
  ],
  ["a number", { type: "delay", seconds: "5" }, { type: "delay" }, ["seconds"]],
  [
    "a start's settings",
    { type: "trigger", trigger: 5 },
    { type: "trigger", trigger: { type: "" } },
    ["trigger"],
  ],
  ["a whole step", 5, { type: "" }, []],
  ["a step with no type", { script: "a/b" }, { type: "" }, []],
];

describe("a flow's step with a value of the wrong kind", () => {
  test.each(odd)("%s is set aside, named and put back", (_name, step, reads, at) => {
    const aside = setStepAside(step);
    // What JSON sees is what the editor's fields read.
    expect(JSON.parse(JSON.stringify(aside))).toEqual(reads);
    expect(oddValues(aside).map((one) => one.at)).toEqual([at]);
    expect(putStepBack(aside)).toEqual(step);
    expect(setStepAside(aside)).toBe(aside);
  });

  test("a good step is the same step", () => {
    const steps = {
      go: { type: "script", script: "a/b", inputs: { a: "1" }, retries: { limit: 2 } },
      route: { type: "branch", cases: [{ name: "a", when: "true" }] },
      other: { type: "unheard", anything: 5 },
    };
    expect(setStepsAside(steps)).toBe(steps);
    expect(putStepBack(steps.route)).toBe(steps.route);
  });

  test("a required value that is missing is stood in for, not saved and not named", () => {
    const step = setStepAside<Step>({ type: "branch", cases: [{ name: "a" }] });
    expect(step.cases).toMatchObject([{ name: "a", when: "" }]);
    expect(oddValues(step)).toEqual([]);
    expect(putStepBack(step)).toEqual({ type: "branch", cases: [{ name: "a" }] });
  });

  test("a change beside the value keeps it, also where the editor makes a new object", () => {
    const step = setStepAside<Step>({ type: "set", values: { a: 5, b: "1" }, note: 1 });
    const next = changeStep(step, { values: { a: "", b: "2" } });
    expect(putStepBack(next)).toEqual({ type: "set", values: { a: 5, b: "2" }, note: 1 });

    const route = setStepAside<Step>({
      type: "branch",
      cases: [
        { name: "a", when: {} },
        { name: "b", when: "1" },
      ],
    });
    const cases = route.cases as Step[];
    const moved = changeStep(route, { cases: [cases[1], cases[0]] });
    expect((putStepBack(moved) as Step).cases).toEqual([
      { name: "b", when: "1" },
      { name: "a", when: {} },
    ]);
  });

  test("the editor's own object stays the one it gave, with a wrong value beside it or without", () => {
    // The rows of a step tell their own change from an undo by it.
    for (const values of [{ a: "1" }, { a: 5 }]) {
      const step = setStepAside<Step>({ type: "set", values: { ...values, b: "1" } });
      const given = { ...(step.values as object), b: "2" };
      const plain = Object.fromEntries(Object.entries(given));
      expect(changeStep(step, { values: plain }).values).toBe(plain);
      expect((putStepBack(changeStep(step, { values: plain })) as Step).values).toEqual({
        ...values,
        b: "2",
      });
    }
  });

  test("an item of a list keeps its wrong value when it is moved, renamed or gets a new one beside it", () => {
    const field = (name: string, more = {}) => ({ name, label: name, type: "text", ...more });
    const step = setStepAside<Step>({
      type: "trigger",
      trigger: { type: "form", title: "T", fields: [field("a", { help: 5 }), field("b")] },
    });
    // As the form's editor gives them: each field is made anew.
    const saved = (fields: unknown[]) => {
      const trigger = { ...(step.trigger as object), fields };
      return (putStepBack(changeStep(step, { trigger })) as Any).trigger.fields;
    };
    const odd = (name: string) => field(name, { help: 5 });
    expect(saved([field("b"), field("a")])).toEqual([field("b"), odd("a")]);
    expect(saved([field("a"), field("b"), field("c")])).toEqual([odd("a"), field("b"), field("c")]);
    expect(saved([field("new"), field("b")])).toEqual([odd("new"), field("b")]);
    expect(saved([field("a"), field("a")])).toEqual([odd("a"), field("a")]);
    expect(saved([field("b")])).toEqual([field("b")]);
    expect(saved([field("a", { help: "Now text" }), field("b")])[0].help).toBe("Now text");
  });

  test("a named value that gets a new name takes its wrong value with it, letter by letter", () => {
    let step = setStepAside<Step>({ type: "set", values: { a: 5, b: "1" } });
    for (const name of ["t", "to", "tot"]) {
      step = changeStep(step, { values: { [name]: "", b: "1" } });
      expect(putStepBack(step)).toEqual({ type: "set", values: { [name]: 5, b: "1" } });
    }
    // Another row's name changes nothing of it, and a removed row is gone.
    const other = changeStep(step, { values: { tot: "", c: "1" } });
    expect(putStepBack(other)).toEqual({ type: "set", values: { tot: 5, c: "1" } });
    const gone = changeStep(step, { values: { b: "1" } });
    expect(putStepBack(gone)).toEqual({ type: "set", values: { b: "1" } });
  });

  test("two cases with one name do not take each other's wrong value when they change places", () => {
    const step = setStepAside<Step>({
      type: "branch",
      cases: [
        { name: "same", when: {} },
        { name: "same", when: "" },
      ],
    });
    const [first, second] = step.cases as object[];
    const moved = changeStep(step, { cases: [second, first] });
    expect((putStepBack(moved) as Any).cases.map((one: Any) => one.when)).toEqual(["", {}]);
    // The step before the change, which an undo goes back to, is as it was.
    expect((putStepBack(step) as Any).cases.map((one: Any) => one.when)).toEqual([{}, ""]);
  });

  test("a value that is replaced is forgotten, also when the new one is cleared", () => {
    const step = setStepAside<Step>({ type: "set", values: { a: 5 } });
    const typed = changeStep(step, { values: { a: "1" } });
    expect(oddValues(typed)).toEqual([]);
    expect(putStepBack(changeStep(typed, { values: { a: "" } }))).toEqual({
      type: "set",
      values: { a: "" },
    });
    const gone = changeStep(step, { values: {} });
    expect(putStepBack(gone)).toEqual({ type: "set", values: {} });
    // A script step takes `input` or `inputs`: the one that is given ends the other.
    const whole = setStepAside<Step>({ type: "script", script: "a/b", input: {} });
    expect(putStepBack(changeStep(whole, { inputs: { a: "1" } }))).toEqual({
      type: "script",
      script: "a/b",
      inputs: { a: "1" },
    });
  });

  test("a value that is removed is not put back", () => {
    const drop = (step: Step, at: string[]) => putStepBack(dropOddValue(setStepAside(step), at));
    expect(drop({ type: "delay", until: {} }, ["until"])).toEqual({ type: "delay" });
    expect(drop({ type: "set", values: { a: 5, b: 6 } }, ["values", "a"])).toEqual({
      type: "set",
      values: { b: 6 },
    });
    expect(
      drop({ type: "branch", cases: [{ name: "a", when: 5 }] }, ["cases", "0", "when"]),
    ).toEqual({ type: "branch", cases: [{ name: "a", when: "" }] });
  });

  test("the flow's problems name the step and the field", () => {
    const nodes = {
      start: { type: "trigger", trigger: { type: "event", event: "a", filter: {} } },
      go: { type: "set", values: { a: 5 } },
      route: { type: "branch", cases: 5 },
    } as unknown as Record<string, ProblemNode>;
    const edges = [
      { from: "start", to: "go" },
      { from: "go", to: "route" },
    ];
    const { own } = flowProblems(nodes, edges);
    expect(own).toEqual(
      expect.arrayContaining([
        {
          node: "start",
          field: "filter",
          message: "start has a value it cannot use in filter: it must be text.",
        },
        {
          node: "go",
          field: "values/a",
          message: "go has a value it cannot use in values, a: it must be text.",
        },
        {
          node: "route",
          field: "cases",
          message: "route has a value it cannot use in cases: it must be a list.",
        },
      ]),
    );
    expect(oddPlace(["cases", "0", "when"])).toBe("cases, number 1, when");
  });
});
