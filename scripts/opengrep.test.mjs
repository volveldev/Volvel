import { describe, expect, test } from "vitest";
import { ALLOWED, compare, failing } from "./opengrep.mjs";

const hit = (rule, path, line = 1, severity = "ERROR") => ({
  rule,
  path,
  line,
  severity,
  message: `use what ${rule} says`,
});

describe("compare", () => {
  const allowed = { "egress-through-guard": { "a.ts": 1 } };

  test("passes what is allowed", () => {
    expect(compare([hit("egress-through-guard", "a.ts")], allowed)).toEqual({
      problems: [],
      warnings: [],
    });
  });

  test("fails a hit in a file with none allowed, naming the rule, its lines and its message", () => {
    const { problems } = compare(
      [hit("egress-through-guard", "a.ts"), hit("egress-through-guard", "routes/b.ts", 7)],
      allowed,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/routes\/b\.ts \(lines 7\): 1 of egress-through-guard/);
    expect(problems[0]).toMatch(/use what egress-through-guard says/);
  });

  test("fails more hits than allowed in a file", () => {
    const hits = [hit("egress-through-guard", "a.ts", 1), hit("egress-through-guard", "a.ts", 2)];
    expect(compare(hits, allowed).problems).toHaveLength(1);
  });

  test("fails fewer hits than allowed, so the list only shrinks", () => {
    const { problems } = compare([], allowed);
    expect(problems).toEqual([expect.stringMatching(/a\.ts: 0 of egress-through-guard/)]);
  });

  test("reports a warning and never fails on one", () => {
    const { problems, warnings } = compare(
      [hit("egress-through-guard", "a.ts"), hit("secret-to-log", "c.ts", 3, "WARNING")],
      allowed,
    );
    expect(problems).toEqual([]);
    expect(warnings).toEqual(["c.ts:3: secret-to-log"]);
  });
});

test("only places over their allowance go to code scanning", () => {
  const allowed = { "egress-through-guard": { "a.ts": 1 } };
  const hits = [
    hit("egress-through-guard", "a.ts"),
    hit("egress-through-guard", "b.ts"),
    hit("secret-to-log", "c.ts", 3, "WARNING"),
  ];
  expect([...failing(hits, allowed)]).toEqual(["egress-through-guard b.ts"]);
});

test("every allowed count is a positive number", () => {
  for (const paths of Object.values(ALLOWED)) {
    for (const count of Object.values(paths)) expect(count).toBeGreaterThan(0);
  }
});
