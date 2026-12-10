import { expect, test } from "vitest";
import { registerPlatformKinds } from "./kinds.js";
import { KindRegistry } from "./registry.js";
import { rulesExposure, type TablePolicy } from "./table.js";

const groups: TablePolicy = {
  type: "rules",
  rules: [{ allow: "read", when: { column: "clinic", in: "groups" } }],
};

test("a derived table's rules against an input's: looser, unsure, or nothing to say (#505, #684)", () => {
  // An input that shows every row has nothing to protect.
  expect(rulesExposure({ type: "open" }, { type: "open" })).toBeUndefined();
  // Every row shown while the input hides some.
  expect(rulesExposure({ type: "open" }, groups)).toBe("looser");
  expect(
    rulesExposure({ type: "rules", rules: [{ allow: "read", when: { everyone: true } }] }, groups),
  ).toBe("looser");
  // Rules over an input whose rows each person sees only their own of.
  expect(rulesExposure(groups, { type: "owner", column: "owner" })).toBe("looser");
  // Rules of its own, not the input's: whether they are as strict cannot be told.
  expect(
    rulesExposure(
      { type: "rules", rules: [{ allow: "read", when: { column: "vet", is: "principal" } }] },
      groups,
    ),
  ).toBe("unsure");
  // The input's own rules, written in any key order, or none at all (the all-rows permission).
  expect(
    rulesExposure(
      { type: "rules", rules: [{ when: { in: "groups", column: "clinic" }, allow: "read" }] },
      groups,
    ),
  ).toBeUndefined();
  expect(rulesExposure({ type: "rules", rules: [] }, groups)).toBeUndefined();
});

test("a model's rules may be none, so only the all-rows permission reads its table; a table's may not", () => {
  const registry = registerPlatformKinds(new KindRegistry());
  const model = registry.validateManifest({
    kind: "model",
    schemaVersion: 1,
    path: "revenue/daily",
    ownership: "code",
    body: { sql: "select 1 as one", rules: { type: "rules", rules: [] } },
  });
  expect(model.ok).toBe(true);
  const table = registry.validateManifest({
    kind: "table",
    schemaVersion: 1,
    path: "orders",
    ownership: "code",
    body: {
      columns: { note: { type: "text" } },
      policy: { type: "rules", rules: [] },
    },
  });
  expect(table.ok).toBe(false);
});
