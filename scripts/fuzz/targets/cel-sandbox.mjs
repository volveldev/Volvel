import {
  ExpressionError,
  Expressions,
} from "../../../apps/control-plane/dist/kernel/flows/expressions.js";
import { hold, only, refused, text, textLike } from "../harness.mjs";
import seeds from "../seeds/cel.json" with { type: "json" };

const TIMEOUT_MS = 250;
const DATA = {
  trigger: { quantity: 3, item: "fern", tags: ["a", "b"], nested: { a: "x" } },
  steps: { quote: { output: { total: 378, amount: "$3.78" } } },
  item: { id: 1, name: "n" },
  input: {},
};
const words = [
  ...`trigger steps item input now . ( ) [ ] { } , : ? ! - + * / % == != < <= > >= && || in
  true false null 1 0 -1 1.5 1e308 0x7fffffffffffffff 18446744073709551615u 'a' "b" '''c''' r'd' b'e'
  size has all exists exists_one map filter matches contains startsWith endsWith string int uint
  double bool bytes list map type duration timestamp optional.of optional.none .? orValue
  dyn getField [[[[ (((( a.b.c.d .output steps.quote.output.total trigger.quantity \\ \\u0000 \\x`.split(
    /\s+/,
  ),
  ..."[1,2,3].map(x, [x,x,x,x,x,x,x,x]) 'a'.matches('(a+)+$') 'x' * 99999999 ['a'].all(x, true)".split(
    " ",
  ),
];

let expressions;
let tried = 0;
const evaluator = () => {
  expressions ??= new Expressions({ timeoutMs: TIMEOUT_MS, memoryMb: 64 });
  return expressions;
};

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "cel-sandbox",
  what:
    "Expressions (a flow's CEL, evaluated in its thread): it fails only with ExpressionError, " +
    "within its time limit; an expression that runs too long or uses too much memory is stopped, " +
    "and the next one is evaluated as usual.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words }),
  ...text,
  runs: 1800,
  // The time limit, the time to make a new thread, and a busy machine.
  limitMs: 5000,
  instrument: ["apps/control-plane/dist/kernel/flows/"],
  async check(expression) {
    const started = performance.now();
    const result = await only(
      (error) => error instanceof ExpressionError,
      () => evaluator().evaluate(expression, DATA, "fuzz"),
    );
    const took = performance.now() - started;
    hold(
      took < TIMEOUT_MS + 3000,
      () => `an evaluation took ${Math.round(took)} ms, past its limit of ${TIMEOUT_MS}`,
    );
    tried += 1;
    // After a refusal, and now and then, the thread still answers.
    if (refused(result) || tried % 25 === 0) {
      const after = await only(
        (error) => error instanceof ExpressionError,
        () => evaluator().evaluate('trigger.item + "!"', DATA, "fuzz"),
      );
      hold(
        after === "fern!",
        () =>
          `the next expression was not evaluated: ${refused(after) ? after.refused.message : after}`,
      );
    }
  },
  async close() {
    await expressions?.close();
    expressions = undefined;
  },
};
