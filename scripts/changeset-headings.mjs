#!/usr/bin/env node
/**
 * Each changeset's text starts under `### For operators` or `### For tenant developers`
 * (.changeset/README.md). What stands before any heading goes under "Changes", the last part of a
 * version's release notes (scripts/version-packages.mjs), where the reader it is for can miss it.
 *
 *   node scripts/changeset-headings.mjs check
 *     Fails, naming each changeset without a heading and what to do. CI's lint job runs it, and
 *     changeset-headings.test.mjs does the same for a pull request that changes changesets alone,
 *     which runs no lint job.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const FOLDER = fileURLToPath(new URL("../.changeset/", import.meta.url));
export const HEADINGS = ["### For operators", "### For tenant developers"];

/**
 * Changesets written before this check, on `main` or in a pull request that was open then. Each
 * leaves the list when it has its heading. Add none: write the heading.
 */
export const WITHOUT_HEADING = [
  "clone-and-come-back.md",
  "column-filter-kept.md",
  "filters-as-shown.md",
  "form-and-grid-values.md",
  "run-ends-once.md",
  "source-answer-waits.md",
];

/** The first line of a changeset's text, after its front matter. "" when it has no text. */
export function firstLine(changeset) {
  const text = changeset.replace(/^\uFEFF?---\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m, "");
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

/** What is wrong with these changesets (`{ name, text }`), each as a sentence that says what to do. */
export function headingProblems(changesets, except = WITHOUT_HEADING) {
  return changesets
    .filter(({ name, text }) => {
      const first = firstLine(text);
      // A changeset without text (`changeset --empty`) says nothing in the release notes.
      return first !== "" && !HEADINGS.includes(first) && !except.includes(name);
    })
    .map(
      ({ name, text }) =>
        `.changeset/${name}: the text starts with "${firstLine(text).slice(0, 60)}". Put a heading on the line before it: "${HEADINGS[0]}" for the people who run Volvel and use its console, or "${HEADINGS[1]}" for the people who write apps, flows and models. See .changeset/README.md.`,
    );
}

/** The repository's changesets that wait for a release. */
export function readChangesets(folder = FOLDER) {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .sort()
    .map((name) => ({ name, text: readFileSync(`${folder}/${name}`, "utf8") }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "check") {
    console.error("Usage: changeset-headings.mjs check");
    process.exit(2);
  }
  const changesets = readChangesets();
  const problems = headingProblems(changesets);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`${changesets.length} changesets read: none new without a heading.`);
}
