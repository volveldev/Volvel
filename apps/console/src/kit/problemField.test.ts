import { describe, expect, test } from "vitest";
import { fieldOfPlace } from "./problemField.ts";

const nodes = { s: { values: { a: "", b: "" }, headers: { x: "" } } };

describe("the inspector field of a place in a step", () => {
  test("each place the checker or the typed scope names", () => {
    expect(fieldOfPlace(nodes, "s", "values/b")).toBe("value-1");
    expect(fieldOfPlace(nodes, "s", "headers/x")).toBe("value-0");
    expect(fieldOfPlace(nodes, "s", "inputs/to")).toBe("input-to");
    expect(fieldOfPlace(nodes, "s", "cases/2/when")).toBe("when-2");
    expect(fieldOfPlace(nodes, "s", "items")).toBe("items");
    expect(fieldOfPlace(nodes, "s", undefined)).toBeUndefined();
  });
  // A typed mistake at inputs/x and cases/0/when going to `input-x` and `when-0` is in celScope.test.ts.
});
