import { storedRuleProblem } from "../../../apps/control-plane/dist/kernel/data/apply.js";
import {
  conditionColumn,
  ROW_RULE_ATTRIBUTE_PATTERN,
  rulePath,
  storedTablePolicySchema,
  validateJson,
} from "../../../packages/manifest/dist/index.js";
import { hold, json, jsonLike, none, only } from "../harness.mjs";

const ATTRIBUTE = new RegExp(ROW_RULE_ATTRIBUTE_PATTERN);
const rule = (when, extra = {}) => ({ when, ...extra });
const seeds = [
  { type: "rules", rules: [rule({ column: "owner", is: "principal" })] },
  { type: "rules", rules: [rule({ column: "team", in: "groups" })] },
  { type: "rules", rules: [rule({ column: "region", equals: { attribute: "region" } })] },
  { type: "rules", rules: [rule({ column: "client.code", equals: { attribute: "client_code" } })] },
  { type: "rules", rules: [rule({ everyone: true })] },
  {
    type: "rules",
    rules: [rule({ column: "region", equals: { attribute: "x' || pg_sleep(1) || '" } })],
  },
  { type: "rules", rules: [rule({ column: "region", equals: { attribute: "$rr$" } })] },
  { type: "rules", rules: [rule({ column: "region", equals: null })] },
  { type: "rules", rules: [] },
  { type: "rules", rules: "all" },
  { type: "open" },
  null,
];
const KEYS =
  `type rules when column is in equals attribute everyone actions read write insert update
  delete groups principal __proto__ constructor`.split(/\s+/);
const STRINGS =
  `rules open principal groups region client.code a.b.c.d.e region_1 Region 1region a-b
  $rr$ x'y a\\b ${"a".repeat(63)} ${"a".repeat(64)} é`.split(/\s+/);

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "row-rules",
  what:
    "A table's stored row rules, as an import and a deploy read them: storedRuleProblem and " +
    "rulePath never throw; a policy the stored-policy schema takes is one storedRuleProblem " +
    "takes; and every attribute a taken policy compares with is a plain name.",
  seeds,
  arbitrary: (fc) => jsonLike(fc, { keys: KEYS, strings: STRINGS, depth: 6 }),
  ...json,
  sync: true,
  runs: 15000,
  instrument: ["apps/control-plane/dist/kernel/data/apply.js", "packages/manifest/dist/"],
  check(policy) {
    const problem = only(none, () => storedRuleProblem(policy));
    const valid =
      only(none, () => validateJson(storedTablePolicySchema, policy, "", true)).length === 0;
    if (valid)
      hold(problem === undefined, () => `a policy the schema takes is refused: ${problem}`);
    const rules = policy?.type === "rules" && Array.isArray(policy.rules) ? policy.rules : [];
    for (const one of rules) {
      const when = one?.when;
      if (typeof when !== "object" || when === null) continue;
      if (valid || problem === undefined) {
        if ("equals" in when) {
          hold(
            ATTRIBUTE.test(when.equals?.attribute),
            () => `a policy compares with the attribute ${JSON.stringify(when.equals?.attribute)}`,
          );
        }
      }
      if (valid) {
        const column = only(none, () => conditionColumn(when));
        if (typeof column === "string") only(none, () => rulePath(column));
      }
    }
  },
};
