import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { WORKER_VERSION } from "./worker.js";

test("the version a worker claims is its package's, which a release sets (HOST-14)", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  // Read from the package, which a release sets: not a constant. (It once also refused the
  // literal "0.7.0", a stale constant the worker had; 0.7.0 is now a real release.)
  expect(WORKER_VERSION).toBe(manifest.version);
});
