// Mutation testing (issue #446, CONTRIBUTING.md "Mutation testing"). This is the base that
// scripts/mutation.mjs runs once for each module it names, with the module's files and tests:
// run it with `pnpm mutation`, not `stryker run`.
import { fileURLToPath } from "node:url";

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  // pnpm keeps each package's dependencies apart, so Stryker cannot find its runner by name.
  plugins: [fileURLToPath(import.meta.resolve("@stryker-mutator/vitest-runner"))],
  vitest: { configFile: "vitest.mutation.config.ts", related: false, pool: "forks" },
  // Each mutant runs only the tests that reached its code in the first run.
  coverageAnalysis: "perTest",
  // The TypeScript checker is not used: TypeScript 7 has no JavaScript API for it. A mutant that
  // would not compile fails its tests instead, which costs time, not correctness.
  checkers: [],
  // Vitest does not check types, so no file needs `// @ts-nocheck`: with it, Stryker would write
  // it into every TypeScript file of the repository for the length of a run.
  disableTypeChecks: false,
  // The workspace's packages resolve through each package's own node_modules, which a sandbox
  // copy leaves out, so the files are changed where they are and put back after the run.
  inPlace: true,
  concurrency: process.env.CI ? 4 : 2,
  // Most of these tests make a database of their own: a run is slow, and the machine may be busy.
  timeoutMS: 60_000,
  timeoutFactor: 2,
  dryRunTimeoutMinutes: 20,
  reporters: ["clear-text", "progress", "html", "json"],
  // The surviving mutants are in the report, not the log: a run on CI has a public log.
  clearTextReporter: {
    allowEmojis: false,
    logTests: false,
    reportTests: false,
    reportMutants: false,
  },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
  ignoreStatic: false,
};
