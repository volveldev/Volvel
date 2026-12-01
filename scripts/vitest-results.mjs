// A Vitest reporter that writes what scripts/quarantine.mjs judges a run by: the tests that failed,
// the quarantined tests that ran and how, and whatever failed outside a test. CI adds it beside
// the default reporter:
//
//   vitest run --reporter=default --reporter=./scripts/vitest-results.mjs
//
// It writes to $VITEST_RESULTS, or vitest-results.json.
import { writeFileSync } from "node:fs";
import { fromRoot, loadQuarantine, quarantined } from "./quarantine.mjs";

export default class VitestResults {
  onTestRunEnd(testModules, unhandledErrors) {
    const entries = loadQuarantine();
    const failed = [];
    const quarantinedRan = [];
    const errors = [];
    for (const module of testModules) {
      const file = fromRoot(module.moduleId);
      for (const error of module.errors()) {
        errors.push(`${file}: ${error.message ?? String(error)}`);
      }
      for (const suite of module.children.allSuites()) {
        for (const error of suite.errors()) {
          errors.push(`${file} > ${suite.fullName}: ${error.message ?? String(error)}`);
        }
      }
      for (const test of module.children.allTests()) {
        const state = test.result().state;
        if (state === "failed") failed.push({ file, test: test.fullName });
        if (
          (state === "failed" || state === "passed") &&
          quarantined(entries, "vitest", file, test.fullName)
        ) {
          quarantinedRan.push({ file, test: test.fullName, state });
        }
      }
    }
    writeFileSync(
      process.env.VITEST_RESULTS ?? "vitest-results.json",
      `${JSON.stringify({ failed, quarantinedRan, errors, unhandled: unhandledErrors.length }, null, 2)}\n`,
    );
  }
}
