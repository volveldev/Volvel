import { expect, test } from "vitest";
import { refusedNameProblems } from "./refusedNames.ts";

const step = (id: string, node: Record<string, unknown>, refused?: Record<string, string>) => ({
  id,
  data: { id, node: node as never, refused },
});

test("each refused name is a problem with its step, its row and its field", () => {
  expect(
    refusedNameProblems([
      step("start", { type: "trigger" }),
      step(
        "calc",
        { type: "set", values: { one: "1", two: "2", three: "3" } },
        { two: "", three: "one" },
      ),
    ]),
  ).toEqual([
    { message: "calc, value 2: A name is needed.", node: "calc", field: "name-1" },
    {
      message: 'calc, value 3: The name "one" is used twice. Each needs its own.',
      node: "calc",
      field: "name-2",
    },
  ]);
});

test("a name of a value that is gone, or is stored under the name asked for, is no problem", () => {
  expect(
    refusedNameProblems([
      step("calc", { type: "set", values: { one: "1" } }, { two: "one" }),
      step("other", { type: "set", values: { one: "1" } }, {}),
    ]),
  ).toEqual([]);
});
