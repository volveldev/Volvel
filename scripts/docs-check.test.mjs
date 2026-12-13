import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = join(ROOT, "packages/docs");
const run = (...args) =>
  spawnSync(process.execPath, [join(DOCS, "check.mjs"), ...args], { encoding: "utf8" });

test("docs:check asks whether the generated pages are old before anything rewrites them", () => {
  const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts["docs:check"];
  const steps = script.split("&&").map((step) => step.trim());
  const asks = steps.findIndex((step) => step.includes("check.mjs --staleness"));
  const writes = steps.findIndex((step) => step.includes("docs/generate.mjs"));
  expect(asks).toBeGreaterThan(-1);
  expect(asks).toBeLessThan(writes);
});

test("a page its folder's order (in folder.yaml) does not list fails the check, and so does a folder its parent does not list", () => {
  const stray = join(DOCS, "content/start/explanation/stray.md");
  try {
    writeFileSync(stray, "---\ntitle: Stray\n---\n\nNothing lists this page.\n");
    const left = run();
    expect(left.status).toBe(1);
    expect(left.stderr).toContain(
      'start/explanation/folder.yaml  does not list the page "stray" in its order.',
    );
  } finally {
    rmSync(stray, { force: true });
  }
  const folder = join(DOCS, "content/start/stray-folder");
  try {
    mkdirSync(folder);
    writeFileSync(
      join(folder, "index.md"),
      "---\ntitle: Stray\n---\n\nNothing lists this folder.\n",
    );
    const left = run();
    expect(left.status).toBe(1);
    expect(left.stderr).toContain(
      'start/folder.yaml  does not list the folder "stray-folder" in its order.',
    );
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});
