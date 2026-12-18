// The Vitest settings of a mutation run (scripts/mutation.mjs): the repository's own, with only
// the tests of the module being mutated. Stryker's `testFiles` option is not used for that: with
// it, Stryker 10 runs a mutant in a constant (a list of allowed names, say) with the mutant off,
// and every such mutant survives.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";

const tests = (process.env.MUTATION_TESTS ?? "").split(",").filter(Boolean);
if (tests.length === 0) throw new Error("MUTATION_TESTS names no test file: run pnpm mutation.");

export default defineConfig({
  ...base,
  resolve: {
    alias: {
      // The control plane imports the address rules as built; a mutant is made in the source.
      "@volvel/manifest/addresses": fileURLToPath(
        new URL("./packages/manifest/src/addresses.ts", import.meta.url),
      ),
    },
  },
  test: { ...base.test, include: tests },
});
