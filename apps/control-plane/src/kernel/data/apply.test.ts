import { expect, test } from "vitest";
import { functionBody } from "./apply.js";

test("a rule's function body that holds its own tag is refused", () => {
  for (const text of ["a $rr$ b", "$rr$", "where a = 'x$rr$'"]) {
    expect(() => functionBody(text), text).toThrow("A row rule's function could not be written.");
  }
});

test("a rule's function body without its own tag is written between the tags", () => {
  for (const text of ["select t0.id from t0 where t0.code = 'a$b'", "select $r$ 1", ""]) {
    expect(() => functionBody(text), text).not.toThrow();
  }
});
