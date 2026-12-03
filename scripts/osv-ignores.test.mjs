import { describe, expect, test } from "vitest";
import { ignoreProblems } from "./osv-ignores.mjs";

const TODAY = new Date("2026-12-03T12:00:00Z");
const entry = ({ id = "GHSA-aaaa-bbbb-cccc", until = "2027-01-02", reason = "Why." } = {}) =>
  [
    "[[IgnoredVulns]]",
    id === null ? "" : `id = "${id}"`,
    until === null ? "" : `ignoreUntil = ${until}`,
    reason === null ? "" : `reason = "${reason}"`,
    "",
  ].join("\n");

describe("the accepted advisories", () => {
  test("pass with an id, a reason and a date within 90 days", () => {
    expect(ignoreProblems(`# A comment.\n\n${entry()}${entry({ id: "GHSA-x" })}`, TODAY)).toEqual(
      [],
    );
    expect(ignoreProblems(entry({ until: "2026-12-03" }), TODAY)).toEqual([]);
    expect(ignoreProblems(entry({ until: "2027-03-03" }), TODAY)).toEqual([]);
    expect(ignoreProblems("", TODAY)).toEqual([]);
  });

  test("fail on a date that has passed, naming the entry", () => {
    const problems = ignoreProblems(entry({ until: "2026-12-02" }), TODAY);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^GHSA-aaaa-bbbb-cccc \(line 1\): ignoreUntil 2026-12-02 has passed/,
    );
  });

  test("fail on a date more than 90 days away", () => {
    expect(ignoreProblems(entry({ until: "2027-03-04" }), TODAY)[0]).toMatch(/more than 90 days/);
  });

  test("fail on a malicious-package report, whatever its reason and date", () => {
    const problems = ignoreProblems(entry({ id: "MAL-2026-1234" }), TODAY);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^MAL-2026-1234 .*malicious-package report cannot be accepted/);
  });

  test.each([
    ["no reason", { reason: null }, /has no reason/],
    ["an empty reason", { reason: " " }, /has no reason/],
    ["no date", { until: null }, /has no ignoreUntil/],
    ["a date that is not a date", { until: '"soon"' }, /has no ignoreUntil/],
    ["no id", { id: null }, /has no id/],
  ])("fail on %s", (_, options, message) => {
    const problems = ignoreProblems(entry(options), TODAY);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(message);
  });

  test("fail on anything but the entries", () => {
    expect(
      ignoreProblems('[[PackageOverrides]]\nname = "ws"\nignore = true\n', TODAY),
    ).toHaveLength(3);
    expect(ignoreProblems(`${entry()}effectiveUntil = 2027-01-01\n`, TODAY)[0]).toMatch(
      /effectiveUntil is not read here/,
    );
  });
});
