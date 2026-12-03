#!/usr/bin/env node
/**
 * #435: the advisories OSV-Scanner may pass over, in `osv-scanner.toml`, are each looked at again.
 * Every `[[IgnoredVulns]]` entry has an `id`, a `reason` and an `ignoreUntil` no more than 90 days
 * away. An entry whose date has passed fails here, by name, rather than as an advisory that turns up
 * again with nothing to say why it was accepted. A malicious-package report (`MAL-`) can never be
 * accepted: a package published to steal is removed, not waited out.
 *
 *   node scripts/osv-ignores.mjs [osv-scanner.toml]
 *     Fails, naming each entry and what to do, if one is not as above.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MAX_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

/** The `[[IgnoredVulns]]` entries of the file's text, each with the line it starts on. */
export function readEntries(text) {
  const entries = [];
  const problems = [];
  let entry = null;
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line === "[[IgnoredVulns]]") {
      entry = { line: index + 1 };
      entries.push(entry);
      continue;
    }
    const pair = /^(\w+)\s*=\s*(.+)$/.exec(line);
    if (!entry || !pair) {
      problems.push(
        `line ${index + 1}: only [[IgnoredVulns]] entries of id, reason and ignoreUntil belong here`,
      );
      continue;
    }
    const [, key, value] = pair;
    const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(value);
    entry[key] = quoted ? quoted[1] : value;
  }
  return { entries, problems };
}

/** What is wrong with the file's text on this day, each as a sentence that says what to do. */
export function ignoreProblems(text, today = new Date()) {
  const { entries, problems } = readEntries(text);
  const day = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (const entry of entries) {
    const name = `${entry.id ?? "the entry"} (line ${entry.line})`;
    for (const key of Object.keys(entry)) {
      if (!["line", "id", "reason", "ignoreUntil"].includes(key)) {
        problems.push(`${name}: ${key} is not read here: keep to id, reason and ignoreUntil`);
      }
    }
    if (!entry.id) {
      problems.push(`${name}: has no id: name the advisory, as OSV.dev does`);
      continue;
    }
    if (/^MAL-/i.test(entry.id)) {
      problems.push(
        `${name}: a malicious-package report cannot be accepted: remove the package, and this entry`,
      );
    }
    if (!entry.reason?.trim()) {
      problems.push(`${name}: has no reason: say why it is accepted, and what ends it`);
    }
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.ignoreUntil ?? "");
    if (!date) {
      problems.push(`${name}: has no ignoreUntil: give a date (YYYY-MM-DD, unquoted)`);
      continue;
    }
    const until = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    if (until < day) {
      problems.push(
        `${name}: ignoreUntil ${entry.ignoreUntil} has passed: look at the advisory again, then fix it, or give a new reason and date`,
      );
    } else if (until > day + MAX_DAYS * DAY) {
      problems.push(
        `${name}: ignoreUntil ${entry.ignoreUntil} is more than ${MAX_DAYS} days away: give a nearer date`,
      );
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const file = process.argv[2] ?? "osv-scanner.toml";
  const problems = ignoreProblems(readFileSync(file, "utf8"));
  for (const problem of problems) console.error(`${file}: ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`${file}: every accepted advisory has a reason and a date to look again`);
}
