// ruleid: no-code-evaluation
import { Worker } from "node:worker_threads";
// ruleid: no-code-evaluation
import vm from "node:vm";
// ok: no-code-evaluation
import { evaluate } from "./expressions.js";

export function bad(source: string) {
  // ruleid: no-code-evaluation
  eval(source);
  // ruleid: no-code-evaluation
  const made = new Function("input", source);
  return [Worker, vm, made];
}

export function good(expression: string, data: unknown) {
  // ok: no-code-evaluation
  return evaluate(expression, data);
}
