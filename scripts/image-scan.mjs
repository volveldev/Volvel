#!/usr/bin/env node
/**
 * #443: what Trivy found in the images a release publishes, before they are pushed. Each report is
 * Trivy's JSON for one image (`trivy image --format json --severity HIGH,CRITICAL`), of its OS
 * packages and its Node modules. Every finding is listed, as Markdown for the run's summary. A
 * finding that has a fixed version fails the release: the fix exists, so the image is rebuilt with
 * it. One that has none yet is listed and does not fail.
 *
 *   node scripts/image-scan.mjs <report.json> [<report.json>...]
 *     Prints the summary. Exits 1 when a finding has a fix.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SEVERITIES = ["CRITICAL", "HIGH"];

/** The high and critical findings of one Trivy report, each with whether a fix exists. */
export function findings(report) {
  const found = [];
  for (const result of report.Results ?? []) {
    for (const v of result.Vulnerabilities ?? []) {
      if (!SEVERITIES.includes(v.Severity)) continue;
      found.push({
        image: report.ArtifactName,
        target: result.Target,
        id: v.VulnerabilityID,
        pkg: v.PkgName,
        installed: v.InstalledVersion,
        fixed: v.FixedVersion ?? "",
        severity: v.Severity,
      });
    }
  }
  return found;
}

const cell = (text) => String(text).replaceAll("|", "\\|");

/** The summary of every report, and whether the release may go on. */
export function summarize(reports) {
  const all = reports.flatMap(findings);
  const fixable = all.filter((f) => f.fixed !== "");
  const lines = ["## The images' scan (Trivy)", ""];
  for (const report of reports) {
    const count = findings(report).length;
    lines.push(`- \`${report.ArtifactName}\`: ${count} high or critical`);
  }
  lines.push("");
  if (all.length > 0) {
    lines.push("| Image | Severity | Advisory | Package | Installed | Fixed in | Where |");
    lines.push("|---|---|---|---|---|---|---|");
    const order = (f) => [f.fixed === "" ? 1 : 0, SEVERITIES.indexOf(f.severity)];
    const sorted = [...all].sort((a, b) => {
      const [x, y] = [order(a), order(b)];
      return x[0] - y[0] || x[1] - y[1] || a.id.localeCompare(b.id);
    });
    for (const f of sorted) {
      lines.push(
        `| ${cell(f.image)} | ${f.severity} | ${cell(f.id)} | ${cell(f.pkg)} | ${cell(f.installed)} | ${cell(f.fixed || "no fix yet")} | ${cell(f.target)} |`,
      );
    }
    lines.push("");
  }
  if (fixable.length > 0) {
    lines.push(
      `**${fixable.length} finding(s) have a fix, so the images are not pushed.** Update each package to its fixed version: a Node module through its dependency, an OS package by building the images again, as the \`Dockerfile\` applies Debian's security updates, or through the base image's digest there. Then tag the release again.`,
    );
  } else {
    lines.push("No high or critical finding has a fix. The images may be pushed.");
  }
  return { ok: fixable.length === 0, text: `${lines.join("\n")}\n` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("Usage: node scripts/image-scan.mjs <report.json> [<report.json>...]");
    process.exit(2);
  }
  const { ok, text } = summarize(files.map((file) => JSON.parse(readFileSync(file, "utf8"))));
  process.stdout.write(text);
  process.exit(ok ? 0 : 1);
}
