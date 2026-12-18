/**
 * The module Jazzer.js runs (`scripts/fuzz/run.mjs` starts it): the harness named in
 * `VOLVEL_FUZZ_TARGET`, given Jazzer's bytes as its input. Jazzer calls `fuzz` for a check that
 * may wait, and `fuzzSync`, with `--sync`, for one that never does.
 */
import { loadHarness } from "./targets.mjs";

const harness = await loadHarness(process.env.VOLVEL_FUZZ_TARGET ?? "");

export function fuzz(data) {
  return harness.check(harness.fromBytes(data));
}

export function fuzzSync(data) {
  harness.check(harness.fromBytes(data));
}
