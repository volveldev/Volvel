import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/**
 * SECURITY.md says a few numbers about how Volvel is built and tested (#448). Each is held here
 * to the file that decides it, so a change to one fails until SECURITY.md says the same. The
 * console session's 7 days are held by `apps/control-plane/src/console-session.test.ts`.
 */
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(`${ROOT}${path}`, "utf8");
const policy = read("SECURITY.md");

test("a new package version waits a day, as pnpm-workspace.yaml says", () => {
  expect(read("pnpm-workspace.yaml")).toMatch(/^minimumReleaseAge: 1440$/m);
  expect(policy).toContain("only after the version is a day old");
});

test("fuzzing and mutation testing run every week, as their workflows say", () => {
  // A weekly cron: minute, hour, any day of the month, any month, one day of the week.
  const weekly = /^\s*- cron: "\d+ \d+ \* \* [0-6]"$/m;
  expect(read(".github/workflows/fuzz.yml")).toMatch(weekly);
  expect(read(".github/workflows/mutation.yml")).toMatch(weekly);
  expect(policy).toContain("A longer run of each parser runs every week.");
  expect(policy).toContain("are mutation tested every week");
});

test("the worker's image runs as uid 10001, as the Dockerfile says", () => {
  expect(read("Dockerfile")).toContain("usermod --uid 10001 --gid 10001 node");
  expect(policy).toContain("then runs as the user `node` (uid 10001)");
});
