import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * Every request for a workspace's rows names its workspace (decision 0032). The database lets a
 * request through a table's policy only when its signed claim names the table's own workspace and
 * tenant, so a path that signed a claim without them would read nothing. This holds the places
 * that sign a claim to the few that are known to name both:
 *
 * - `withData` and the check of a model's rules as a person sign it with `signedClaim`, which takes
 *   the workspace and tenant as an argument the type checker makes every caller give;
 * - a model's write signs its own, for its run's workspace.
 *
 * A new place that sets the claim is listed here once it names both.
 */
const SRC = new URL(".", import.meta.url).pathname;

const SETS_THE_CLAIM: Record<string, string> = {
  "kernel/data/rows.ts": "withData, by signedClaim",
  "kernel/data/check-as.ts": "a check of a model's rules as a person, by signedClaim",
  "kernel/data/model-run.ts": "a model's write, for its run's workspace",
};

/** The places that call a store's `sign` themselves, and what each signs. */
const SIGNS_A_CLAIM: Record<string, string> = {
  "kernel/data/rows.ts": "signedClaim, with the workspace and tenant it is given",
  "kernel/data/model-run.ts": "a model's write, for its run's workspace",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.ts$/.test(entry.name) && !/\.(test|suite)\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("every claim the platform signs names its workspace", () => {
  const files = sources(SRC).map((path) => ({
    name: relative(SRC, path),
    text: readFileSync(path, "utf8"),
  }));

  test("only the known places set the claim a row policy reads, however it is spelled", () => {
    // `set_config('app.claim', …)` with any quoting, spacing or case, `set [local] app.claim`, and
    // the setting named apart from its call.
    const sets = [
      /set_config\s*\(\s*(E?'|"|`|\$\{)?\s*app\.claim/i,
      /\bset\s+(local\s+|session\s+)?"?app"?\."?claim"?\b/i,
      /['"`]app\.claim['"`]/,
    ];
    const setting = files
      .filter((file) => sets.some((pattern) => pattern.test(file.text)))
      .map((file) => file.name)
      .sort();
    expect(setting).toEqual(Object.keys(SETS_THE_CLAIM).sort());
  });

  test("only the known places sign a claim themselves", () => {
    const signing = files
      .filter((file) => /\.sign\s*\(/.test(file.text))
      .map((file) => file.name)
      .sort();
    expect(signing).toEqual(Object.keys(SIGNS_A_CLAIM).sort());
  });

  test("each of them signs the workspace and the tenant into it", () => {
    const rows = files.find((file) => file.name === "kernel/data/rows.ts")?.text ?? "";
    expect(rows).toMatch(/tenant: at\.tenantId,\s*workspace: at\.workspaceId,/);
    const checkAs = files.find((file) => file.name === "kernel/data/check-as.ts")?.text ?? "";
    expect(checkAs).toMatch(/signedClaim\(store, at, scope,/);
    const modelRun = files.find((file) => file.name === "kernel/data/model-run.ts")?.text ?? "";
    expect(modelRun).toMatch(/tenant: plan\.tenantId,\s*workspace: plan\.workspaceId,/);
  });
});
