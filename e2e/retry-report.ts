import { appendFileSync } from "node:fs";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestError,
  TestResult,
} from "@playwright/test/reporter";
import {
  fromRoot,
  loadQuarantine,
  quarantined,
  quarantineSummary,
} from "../scripts/quarantine.mjs";

/** An entry of the quarantine, as far as this reads it. */
type Entry = { runner: string; file: string; test: string; issue: number; category: string };

/**
 * CI retries a failed test once, so one flaky run does not turn a branch red. A test that
 * passed only on its retry is still a finding: this lists them at the end of the run, as a
 * warning in the log and in the job's summary.
 *
 * It also keeps the quarantine (.github/quarantine.json, CONTRIBUTING.md "How CI runs"): a test on
 * the list runs as any other and its result is in the summary, but when the only tests that failed
 * are on the list, the run passes. A failure outside a test is never set aside.
 */
export default class RetryReport implements Reporter {
  private readonly late = new Map<string, number>();
  private readonly entries: Entry[];
  /** The quarantined tests that ran, by title, and how they ended. */
  private readonly held = new Map<
    string,
    { file: string; test: string; state: "passed" | "failed"; entry: Entry }
  >();
  private readonly failed = new Set<TestCase>();
  private errors = 0;

  /** Playwright passes the reporter's options, which name no entries: the list is read. */
  constructor(options: { entries?: Entry[] } = {}) {
    this.entries = options.entries ?? loadQuarantine();
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status === "passed" && result.retry > 0) {
      this.late.set(test.titlePath().slice(1).join(" > "), result.retry);
    }
    // Its names below the project and the file, as the list names it.
    const title = test.titlePath().slice(3).join(" > ");
    const file = fromRoot(test.location.file);
    const entry = quarantined(this.entries, "playwright", file, title);
    const outcome = test.outcome();
    if (entry && outcome !== "skipped") {
      this.held.set(`${file} > ${title}`, {
        file,
        test: title,
        state: outcome === "expected" || outcome === "flaky" ? "passed" : "failed",
        entry,
      });
    }
    if (outcome === "unexpected") this.failed.add(test);
    else this.failed.delete(test);
  }

  onError(_error: TestError) {
    this.errors += 1;
  }

  onEnd(result: FullResult): { status?: FullResult["status"] } | undefined {
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (this.late.size > 0) {
      const lines = [...this.late].map(([title, retry]) => `${title} (passed on retry ${retry})`);
      console.log(`\nPassed only on retry: ${lines.length}\n  ${lines.join("\n  ")}`);
      for (const line of lines) console.log(`::warning title=Passed only on retry::${line}`);
      if (summary) {
        appendFileSync(
          summary,
          `### Passed only on retry\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`,
        );
      }
    }
    if (this.held.size > 0) {
      const held = [...this.held.values()];
      const text = quarantineSummary(held);
      console.log(`\n${text}`);
      for (const { file, test, state, entry } of held) {
        if (state === "failed") {
          console.log(
            `::warning title=Quarantined test failed::${file} > ${test} (#${entry.issue}, ${entry.category})`,
          );
        }
      }
      if (summary) appendFileSync(summary, `${text}\n`);
    }
    // Failed only for tests on the list: the run passes.
    const counted = [...this.failed].filter(
      (test) =>
        !quarantined(
          this.entries,
          "playwright",
          fromRoot(test.location.file),
          test.titlePath().slice(3).join(" > "),
        ),
    );
    if (
      result.status === "failed" &&
      this.failed.size > 0 &&
      counted.length === 0 &&
      this.errors === 0
    ) {
      console.log(`Only quarantined tests failed (${this.failed.size}): the run passes.`);
      return { status: "passed" };
    }
    return undefined;
  }

  printsToStdio() {
    return false;
  }
}
