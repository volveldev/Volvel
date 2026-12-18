import {
  checkExpression,
  MAX_EXPRESSION_LENGTH,
  scopeAt,
} from "../../../packages/manifest/dist/index.js";
import { hold, none, only, text, textLike } from "../harness.mjs";
import seeds from "../seeds/cel.json" with { type: "json" };

export const CEL_WORDS =
  `trigger steps item input now . ( ) [ ] { } , : ? ! - + * / % == != < <= > >= && || in
  true false null 1 0 -1 1.5 1e308 0x7fffffffffffffff 18446744073709551615u 'a' "b" '''c''' r'd' b'e'
  size has all exists exists_one map filter matches contains startsWith endsWith string int uint
  double bool bytes list map type duration timestamp optional.of optional.none .? orValue
  dyn getField [[[[ (((( a.b.c.d .output steps.quote.output.total trigger.quantity \\ \\u0000 \\x`.split(
    /\s+/,
  );

const QUOTE = {
  type: "object",
  properties: { total: { type: "integer" }, amount: { type: "string" } },
  required: ["total"],
};
const flow = {
  nodes: {
    go: {
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: {
            quantity: { type: "integer" },
            item: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
            nested: { type: "object", properties: { a: { type: "string" } } },
          },
          required: ["quantity"],
        },
      },
    },
    quote: { type: "script", script: "inventory/quote" },
    here: { type: "set", values: { y: "1" } },
  },
  edges: [
    { from: "go", to: "quote" },
    { from: "quote", to: "here" },
  ],
};
const scope = scopeAt(flow, "here", "values/y", {
  scriptOutput: (path) => (path === "inventory/quote" ? QUOTE : undefined),
});
const EXPECT = [undefined, "bool", "string", "int"];

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "cel",
  what:
    "checkExpression (a flow's CEL, checked when it is saved): it never throws and never " +
    "evaluates; each problem it finds is inside the expression.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words: CEL_WORDS }),
  ...text,
  sync: true,
  runs: 600,
  instrument: ["packages/manifest/dist/", "@marcbachmann/cel-js/"],
  check(expression) {
    for (const expect of EXPECT) {
      const result = only(none, () => checkExpression(expression, scope, expect ? { expect } : {}));
      for (const one of result.diagnostics) {
        hold(one.severity === "error" || one.severity === "warning", "a problem of no severity");
        hold(typeof one.message === "string" && one.message.length > 0, "a problem with no words");
        hold(
          one.range.start >= 0 &&
            one.range.start <= one.range.end &&
            one.range.end <= Math.max(expression.length, 1),
          () =>
            `a problem at ${one.range.start}–${one.range.end}, outside the expression of ${expression.length}`,
        );
      }
      if (expression.length > MAX_EXPRESSION_LENGTH) {
        hold(
          result.diagnostics.some((one) => one.code === "too_long"),
          "a long expression was read",
        );
      }
    }
  },
};
