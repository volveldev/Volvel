import { describe, expect, test } from "vitest";
import { findings, summarize } from "./image-scan.mjs";

const vuln = (id, severity, fixed) => ({
  VulnerabilityID: id,
  PkgName: `pkg-${id}`,
  InstalledVersion: "1.0.0",
  ...(fixed === undefined ? {} : { FixedVersion: fixed }),
  Severity: severity,
});
const report = (name, ...vulns) => ({
  ArtifactName: name,
  Results: [
    { Target: "debian 13", Vulnerabilities: vulns },
    { Target: "Node.js" }, // a result with nothing found has no Vulnerabilities
  ],
});

describe("the images' scan", () => {
  test("passes when nothing high or critical is found", () => {
    const { ok, text } = summarize([report("volvel/volvel:1.2.3"), report("volvel/worker:1.2.3")]);
    expect(ok).toBe(true);
    expect(text).toContain("`volvel/volvel:1.2.3`: 0 high or critical");
    expect(text).toContain("may be pushed");
    expect(text).not.toContain("| Image |");
  });

  test("leaves out what is below high", () => {
    expect(findings(report("a", vuln("CVE-1", "MEDIUM", "2.0.0"), vuln("CVE-2", "LOW")))).toEqual(
      [],
    );
  });

  test("lists a finding with no fix and passes", () => {
    const { ok, text } = summarize([report("a", vuln("CVE-3", "CRITICAL"))]);
    expect(ok).toBe(true);
    expect(text).toContain("| a | CRITICAL | CVE-3 | pkg-CVE-3 | 1.0.0 | no fix yet | debian 13 |");
  });

  test("fails on a finding with a fix, and says what to do", () => {
    const { ok, text } = summarize([
      report("a", vuln("CVE-4", "HIGH"), vuln("CVE-5", "HIGH", "1.0.1")),
      report("b", vuln("CVE-6", "CRITICAL", "")),
    ]);
    expect(ok).toBe(false);
    expect(text).toContain("1 finding(s) have a fix, so the images are not pushed");
    expect(text).toContain("base image's digest");
    // What has a fix comes first.
    const rows = text
      .split("\n")
      .filter((line) => line.startsWith("| a ") || line.startsWith("| b "));
    expect(rows[0]).toContain("CVE-5");
    expect(rows).toHaveLength(3);
  });
});
