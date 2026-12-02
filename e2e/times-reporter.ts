import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import type { Reporter, Suite, TestCase, TestResult } from "@playwright/test/reporter";

/**
 * Writes how long each spec took, in seconds of its workers' time (every attempt of every test,
 * with its hooks), to the file named by `E2E_TIMES`. A run's two goes (`run.mjs`) add to the same
 * file. CI's full lane uploads it from each group, and `scripts/browser-groups.mjs record` turns a
 * run's files into `scripts/browser-times.json`, which the groups are cut by.
 */
export default class TimesReporter implements Reporter {
  private readonly seconds = new Map<string, number>();

  onTestEnd(test: TestCase, result: TestResult) {
    // The spec file the test ran in: a test declared in a suite (`phase-28.suite.ts`) runs in each
    // file that calls it.
    let suite: Suite | undefined = test.parent;
    while (suite && suite.type !== "file") suite = suite.parent;
    const file = basename(suite?.location?.file ?? test.location.file);
    this.seconds.set(file, (this.seconds.get(file) ?? 0) + result.duration / 1000);
  }

  onEnd() {
    const path = process.env.E2E_TIMES;
    if (!path) return;
    let times: Record<string, number> = {};
    try {
      times = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // The first go.
    }
    for (const [file, seconds] of this.seconds) {
      times[file] = Math.round((times[file] ?? 0) + seconds);
    }
    writeFileSync(path, `${JSON.stringify(times, null, 2)}\n`);
  }

  printsToStdio() {
    return false;
  }
}
