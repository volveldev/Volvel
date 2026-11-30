import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Walks the phase's exit criterion in a browser, against an instance that is
 * already running: the image, with Postgres, an object store and Keycloak
 * beside it. See the README here for how to start those.
 */
/**
 * CI runs the suite on three runners at once, one group each (E2E_GROUP). The groups are cut
 * by how long their tests take, not by their names: Playwright's own `--shard` splits files in
 * order by count, which put every slow spec on one runner. Group c is whatever a and b do not
 * name, so a new spec is never left out. Without E2E_GROUP, everything runs.
 *
 * Only c seeds Fernhill, so its specs, and the copies they run on, stay in c and set its floor.
 * Specs that make a tenant of their own go to a and b, split by how long they took: left in c,
 * they held every worker while Fernhill's copies were ready and waiting (measured on main: c took
 * 13 to 20 minutes while b took 4). c is Fernhill, the specs that run alone, and whatever new spec
 * a and b do not name.
 * A spec that walks Fernhill for any of its tests stays in c, and the check below refuses one
 * listed in a or b.
 */
const GROUPS: Record<string, string[]> = {
  a: [
    "polish-measures.spec.ts",
    "redesign.spec.ts",
    "tenant-apps.spec.ts",
    "panes.spec.ts",
    "run-logs.spec.ts",
    "views.spec.ts",
    "batch.spec.ts",
    "rename.spec.ts",
    "compare.spec.ts",
    "approval-mail.spec.ts",
    "create-guard.spec.ts",
    "widget-dev.spec.ts",
  ],
  b: [
    "polish-layout.spec.ts",
    "polish-behaviour.spec.ts",
    "documentation.spec.ts",
    "script-editor.spec.ts",
    "keyboard.spec.ts",
    "loop.spec.ts",
    "data-grid.spec.ts",
    "data-insight.spec.ts",
    "widget-frame.spec.ts",
    "dashboards.spec.ts",
    "drawer.spec.ts",
    "release.spec.ts",
    "paging.spec.ts",
    "lifecycle.spec.ts",
    "first-run.spec.ts",
    "import-passwords.spec.ts",
    "editor-save.spec.ts",
    "feedback.spec.ts",
    "wide.spec.ts",
    "columns.spec.ts",
  ],
};
// A renamed or removed spec would silently drop out of its group: say so instead.
for (const file of Object.values(GROUPS).flat()) {
  if (!existsSync(`${here}/${file}`)) {
    throw new Error(
      `e2e/playwright.config.ts names ${file} in a CI group, and there is no such spec.`,
    );
  }
  // Only c seeds Fernhill: elsewhere a Fernhill test would skip itself, and nothing would say so.
  if (readFileSync(`${here}/${file}`, "utf8").includes("fernhillTenant")) {
    throw new Error(
      `${file} walks Fernhill, which only CI's group c seeds: leave it out of a and b.`,
    );
  }
}
const group = process.env.E2E_GROUP;
const inGroup = (file: string) =>
  group === "a" || group === "b"
    ? (GROUPS[group] as string[]).includes(file)
    : group === "c"
      ? !(GROUPS.a as string[]).concat(GROUPS.b as string[]).includes(file)
      : true;

/**
 * Where each spec runs (the README says why):
 *
 * - `fernhill`: the specs that walk Fernhill, the seeded example. Files run side by side, the
 *   tests of one file in order. Each writes only what is its own (names with the run's stamp)
 *   in Fernhill's shared Sandbox.
 * - `alone`: the specs that change the whole instance (every identity provider, the branding
 *   and its minute of cache, the logo) or what every signed-in operator shares. One worker,
 *   after everything else, so that nothing else is running.
 * - `parallel`: everything else. Each makes a tenant of its own (stamped), and so can run
 *   beside any other.
 */
const ALONE = ["exit-criterion", "redesign", "favicon", "polish-behaviour"];
const FERNHILL =
  /^(phase-2[2-8].*|approvals-mine|apps-isolation|flow-builder|flow-expression-field|flow-foreach-drawer|flow-starts|flow-test-run|screenshots)$/;
/** Both ask a workspace for its one `docs-feedback` table, so the second waits for the first. */
const DOCS_FEEDBACK = ["phase-23", "phase-24"];
const files = readdirSync(here)
  .filter((file) => file.endsWith(".spec.ts"))
  .filter(inGroup);
const nameOf = (file: string) => file.replace(/\.spec\.ts$/, "");
const fernhill = files.filter(
  (file) => FERNHILL.test(nameOf(file)) && !DOCS_FEEDBACK.includes(nameOf(file)),
);
const feedback = DOCS_FEEDBACK.flatMap((name) => files.filter((file) => nameOf(file) === name));
const alone = files.filter((file) => ALONE.includes(nameOf(file)));
/** Fernhill's longest file, started before the rest (projects() says why). */
const lead = fernhill.filter((file) => file === "phase-28.spec.ts");
const copies = Math.max(1, Number(process.env.E2E_FERNHILL_COPIES ?? 3));
const parallel = files.filter(
  (file) => !fernhill.includes(file) && !alone.includes(file) && !feedback.includes(file),
);

/** A project whose list is empty in this group matches nothing. */
const only = (list: string[]) => ({ testMatch: list.length > 0 ? list : "no-such-file.spec.ts" });

export default defineConfig({
  testDir: ".",
  timeout: 240_000,
  expect: {
    timeout: 20_000,
    // Reviewed pictures: a few pixels of anti-aliasing may differ, not a moved layout.
    toHaveScreenshot: { maxDiffPixelRatio: 0.002, threshold: 0.2 },
  },
  snapshotPathTemplate: "{testDir}/snapshots/{testFileName}/{arg}{ext}",
  // Files side by side, the tests in a file in order.
  fullyParallel: false,
  // Deletes the polish tenant the run's workers shared (polish-setup.ts).
  globalTeardown: "./polish-teardown.ts",
  workers: Number(process.env.E2E_WORKERS ?? 4),
  // A test that passes only on its retry is reported by `retry-report.ts`, not hidden.
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["./retry-report.ts"]],
  use: {
    baseURL: process.env.E2E_URL ?? "http://localhost:8080",
    viewport: { width: 1500, height: 1000 },
    actionTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // A second go running at the same time (e2e/run.mjs) writes elsewhere: Playwright empties its
  // output folder when it starts.
  outputDir: process.env.E2E_OUTPUT ?? "results",
  projects: projects(),
});

/**
 * `run.mjs` runs the suite in two goes, so that a filter (`pnpm e2e phase-27`, `--grep`,
 * `--only-changed`) reaches every spec: the setup project and the dependencies of a project
 * always run in full, which `alone` coming after the rest would have made of the whole suite.
 * E2E_PHASE=main is everything but `alone`, E2E_PHASE=alone is `alone` by itself, and without
 * it all of them are one run (what `--list` shows).
 */
function projects() {
  const phase = process.env.E2E_PHASE;
  const main = [
    { name: "setup", testMatch: "auth.setup.ts" },
    // Fernhill's specs change its Sandbox (its apps, rows and feedback table): a worker to a copy,
    // the files one after the other on each, beside the specs that make tenants of their own. Listed first:
    // Playwright hands out work in the order of the projects, and this chain is the longest, so
    // it starts at once rather than after every parallel spec has been taken.
    // One worker for each copy of Fernhill (E2E_FERNHILL_COPIES, three by default): the copies are
    // made by `fernhill-copies`, which runs only when this project has tests to run.
    // Left out when no Fernhill spec runs (CI's groups a and b, which seed no Fernhill): the
    // copies' project is a project of its own, and would run, and fail, with nothing to copy.
    // A run of the documentation's pictures (`pnpm docs:screenshots`, SCREENSHOTS=1) takes them of
    // the first `fernhill` as it was seeded, and makes no copies: copies would be on the instance's
    // pictures (four Fernhills under Tenants) and two rows would answer to its name.
    ...(process.env.SCREENSHOTS === "1"
      ? [
          {
            name: "fernhill",
            ...only([...fernhill, ...feedback]),
            dependencies: ["setup"],
            workers: 1,
          },
        ]
      : fernhill.length + feedback.length > 0
        ? [
            {
              name: "fernhill-copies",
              testMatch: "fernhill-copies.setup.ts",
              dependencies: ["setup"],
            },
            // The longest Fernhill file goes first, on a copy of its own: the files of one
            // project are taken in the order of their names, and it would otherwise start last
            // and end the run alone (measured: 4 minutes, from 8 to 12 of group c's 13).
            ...(lead.length > 0 && copies > 1
              ? [
                  {
                    name: "fernhill-lead",
                    ...only(lead),
                    dependencies: ["setup", "fernhill-copies"],
                    workers: 1,
                  },
                ]
              : []),
            {
              name: "fernhill",
              ...only(
                [...fernhill, ...feedback].filter((file) => copies === 1 || !lead.includes(file)),
              ),
              dependencies: ["setup", "fernhill-copies"],
              // With a lead, one copy is its own and the rest are this project's.
              workers: lead.length > 0 && copies > 1 ? copies - 1 : copies,
            },
          ]
        : []),
    { name: "parallel", ...only(parallel), dependencies: ["setup"] },
  ];
  // One worker, the files one after the other.
  const lone = { name: "alone", ...only(alone), workers: 1 };
  return phase === "alone" ? [lone] : phase === "main" ? main : [...main, lone];
}
