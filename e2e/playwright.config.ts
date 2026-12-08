import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import {
  chosen,
  groupsOf,
  isAlone,
  isFernhill,
  nameOf,
  specFiles,
} from "../scripts/browser-groups.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Walks the phase's exit criterion in a browser, against an instance that is already running:
 * the image, with Postgres, an object store and Keycloak beside it. See the README here for how
 * to start those.
 *
 * CI runs the suite on several runners at once, one group each: E2E_GROUP names the group, of
 * E2E_GROUPS. The groups are cut by how long each spec took on `main`
 * (`scripts/browser-groups.mjs`, with the times in `scripts/browser-times.json`), so that they
 * finish together. A new spec counts as the average until it is measured, and is never left out.
 * E2E_SPECS narrows a run to the specs it names (a pull request's change reaches them,
 * `scripts/browser-reach.mjs`). Without E2E_GROUP, everything runs.
 */
const group = process.env.E2E_GROUP;
const ofGroup = group
  ? groupsOf(Number(process.env.E2E_GROUPS ?? 6), here).find((one) => one.group === group)?.files
  : undefined;
if (group && !ofGroup) {
  throw new Error(`E2E_GROUP=${group}: there is no such group of ${process.env.E2E_GROUPS ?? 6}.`);
}
const named = chosen();
const inRun = (file: string) =>
  (!ofGroup || ofGroup.includes(file)) && (named.length === 0 || named.includes(file));

/**
 * Where each spec runs (the README says why):
 *
 * - `fernhill`: the specs that walk Fernhill, the seeded example (`FERNHILL` in
 *   `scripts/browser-groups.mjs`). The tests of one file in order, one file at a time on each
 *   Fernhill (see `projects()`). Each writes only what is its own (names with the run's stamp)
 *   in Fernhill's shared Sandbox.
 * - `alone`: the specs that change the whole instance (every identity provider, the branding
 *   and its minute of cache, the logo) or what every signed-in operator shares (`ALONE` there).
 *   One worker, after everything else, so that nothing else is running.
 * - `parallel`: everything else. Each makes a tenant of its own (stamped), and so can run
 *   beside any other.
 */
/** Both ask a workspace for its one `docs-feedback` table, so the second waits for the first. */
const DOCS_FEEDBACK = ["phase-23", "phase-24"];
const files = specFiles(here).filter(inRun);
const fernhill = files.filter((file) => isFernhill(file) && !DOCS_FEEDBACK.includes(nameOf(file)));
const feedback = DOCS_FEEDBACK.flatMap((name) => files.filter((file) => nameOf(file) === name));
const alone = files.filter((file) => isAlone(file));
const copies = Math.max(1, Number(process.env.E2E_FERNHILL_COPIES ?? 3));
/** E2E_FERNHILL_TENANT: every Fernhill spec walks that one tenant, on one worker (as CI does). */
const oneFernhill = Boolean(process.env.E2E_FERNHILL_TENANT);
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
  // E2E_TIMES: each spec's time, written for the groups to be cut by (times-reporter.ts).
  reporter: [["list"], ["./retry-report.ts"], ["./times-reporter.ts"]],
  use: {
    baseURL: process.env.E2E_URL ?? "http://localhost:8080",
    viewport: { width: 1500, height: 1000 },
    actionTimeout: 20_000,
    // Every failed attempt keeps its trace, the first one and its retry: a flake that fails
    // only on a loaded runner is read from these, not reproduced (#646).
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // `pnpm e2e` gives each of its goes a folder of its own (e2e/outputs.mjs, which CI uploads):
  // Playwright empties its output folder when it starts. `results` is for a direct
  // `playwright test -c e2e`.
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
    // Fernhill's specs change its Sandbox (its apps, rows and feedback table), so a worker walks
    // one Fernhill at a time, the files one after the other, beside the specs that make tenants of
    // their own. Listed first: Playwright hands out work in the order of the projects, and this
    // chain is the longest, so it starts at once rather than after every parallel spec has been
    // taken. Left out when no Fernhill spec runs.
    //
    // - On one machine, the workers walk copies of Fernhill, one worker to a copy
    //   (E2E_FERNHILL_COPIES, three by default), made by `fernhill-copies`. The copies' project
    //   runs before this one, in a phase of its own, beside `parallel`.
    // - With E2E_FERNHILL_TENANT, as CI's groups run, every Fernhill spec walks that one tenant, on
    //   one worker, beside `parallel`: seeding copies took longer than a group's whole Fernhill.
    // - A run of the documentation's pictures (`pnpm docs:screenshots`, SCREENSHOTS=1) takes them of
    //   the first `fernhill` as it was seeded, and makes no copies: copies would be on the
    //   instance's pictures (four Fernhills under Tenants) and two rows would answer to its name.
    ...(fernhill.length + feedback.length === 0
      ? []
      : process.env.SCREENSHOTS === "1" || oneFernhill
        ? [
            {
              name: "fernhill",
              ...only([...fernhill, ...feedback]),
              dependencies: ["setup"],
              workers: 1,
            },
          ]
        : [
            {
              name: "fernhill-copies",
              testMatch: "fernhill-copies.setup.ts",
              dependencies: ["setup"],
            },
            {
              name: "fernhill",
              ...only([...fernhill, ...feedback]),
              dependencies: ["setup", "fernhill-copies"],
              workers: copies,
            },
          ]),
    { name: "parallel", ...only(parallel), dependencies: ["setup"] },
  ];
  // One worker, the files one after the other.
  const lone = { name: "alone", ...only(alone), workers: 1 };
  return phase === "alone" ? [lone] : phase === "main" ? main : [...main, lone];
}
