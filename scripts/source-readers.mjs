#!/usr/bin/env node
/**
 * The unit tests that read the repository's files instead of importing them (CONTRIBUTING.md,
 * "How CI runs"). The fast lane runs the tests its change reaches with `vitest --changed`, which
 * follows imports: a test that scans the source for a rule, reads an example, a fixture, the docs
 * or a file of `deploy/`, or runs what the build made, is reached by none of what it reads (#333:
 * two such tests failed on `main` after a pull request passed the fast lane).
 *
 * Each such test is listed here, with what it reads:
 *   - `ALWAYS`: on every fast-lane run and every queued group, whatever changed. The tests that
 *     scan the source, and every other reader that takes a few seconds.
 *   - `WHEN`: when a changed path starts with one of the paths it reads. The readers that take
 *     longer: the CLI's builds of the examples, and tests with a database.
 *   - `NOT_READERS`: tests that look like readers and are not, and why.
 * The full lane runs every test, whatever this says.
 *
 * A test looks like a reader when it, or a module it imports by a relative path, names a file by
 * where it is: `import.meta.url`, `import.meta.dirname`, `__dirname`, `process.cwd()`, or a path
 * of the repository beside a call that reads or runs files. `check` fails when one is in none of
 * the three lists, so a new one cannot be missed. A reader further down its imports is not seen.
 *
 *   git diff --name-only origin/main...HEAD | node scripts/source-readers.mjs plan
 *     Prints the readers to run for the change, separated by spaces.
 *
 *   git diff --name-only origin/main...HEAD | node scripts/source-readers.mjs docs-plan
 *     The same for a change to docs, changesets, templates and root Markdown alone (`DOCS_ONLY`);
 *     `docs-built` says whether one of them needs the build and a database.
 *
 *   node scripts/source-readers.mjs check
 *     Fails if a test that looks like a reader is in no list, or a listed test does not exist.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Readers run on every fast-lane run and every queued group. */
export const ALWAYS = [
  // They scan the source for a rule.
  "apps/console/src/Audit.test.tsx",
  "apps/console/src/ListsPriority.test.ts",
  "apps/console/src/enforce.test.ts",
  "apps/console/src/keys.test.tsx",
  "apps/control-plane/src/claims.test.ts",
  "apps/control-plane/src/config.test.ts",
  "apps/control-plane/src/guide.test.ts",
  "apps/control-plane/src/kernel/flows/platform-event-names.test.ts",
  "apps/control-plane/src/kernel/metric-list.test.ts",
  "apps/control-plane/src/path-lookups.test.ts",
  "apps/control-plane/src/platform-events.test.ts",
  "apps/control-plane/src/product-words.test.ts",
  "apps/control-plane/src/rows-dialect.test.ts",
  "apps/control-plane/src/whole-rows.test.ts",
  "packages/docs/src/locks.test.ts",
  "packages/docs/src/screenshots.test.ts",
  "packages/docs/src/versions.test.ts",
  "packages/manifest/src/name.test.ts",
  "packages/manifest/src/schema-safety.test.ts",
  "packages/sdk/src/pattern-examples.test.ts",
  "scripts/boundaries.test.mjs",
  "scripts/baseline.test.mjs",
  "scripts/duplication.test.mjs",
  "scripts/unused.test.mjs",
  "scripts/mutation.test.mjs",
  "scripts/security-policy.test.mjs",
  "scripts/workflows.test.mjs",
  // They read a file of another package, the examples, deploy/, the docs or their fixtures.
  "packages/app/src/example-acme-portal.test.ts",
  "packages/app/src/example-clinic-load.test.ts",
  "packages/app/src/example-front-desk.test.ts",
  "apps/console/src/SsoWords.test.tsx",
  "apps/console/src/help/around.test.ts",
  "apps/console/src/screens/CaseSentence.test.ts",
  "apps/console/src/screens/flow/StepPicker.test.tsx",
  "apps/console/src/screens/flow/kindFamily.test.ts",
  "apps/control-plane/src/compose-vars.test.ts",
  "apps/control-plane/src/image-node-cp.test.ts",
  "packages/cli/src/clinic-load-booked.test.ts",
  "packages/cli/src/dev-widgets.test.ts",
  "packages/cli/src/schemas.test.ts",
  "packages/cli/src/widget.test.ts",
  "packages/docs-engine/src/seeds.test.ts",
  "packages/docs-site/src/golden.test.ts",
  "packages/docs-site/src/typed.test.ts",
  "packages/docs/src/exports.test.ts",
  "packages/manifest/src/flow-check.test.ts",
  "packages/manifest/src/flow-schemas.test.ts",
  "packages/manifest/src/flow-problems.test.ts",
  "packages/manifest/src/flow-scope.test.ts",
  "packages/manifest/src/manifest.test.ts",
  "packages/markup/src/markup.test.ts",
  "packages/ui/src/chartEngine.test.ts",
  "packages/ui/src/contrast.test.ts",
  "packages/ui/src/docColors.test.ts",
  "packages/ui/src/forced-colors.test.tsx",
  "packages/ui/src/layers.test.tsx",
  "packages/worker/src/confine.test.ts",
  "packages/worker/src/firewall.test.ts",
  "packages/worker/src/host-bin.test.ts",
  "packages/worker/src/sweep.test.ts",
  "packages/worker/src/token.test.ts",
  "packages/worker/src/version.test.ts",
  // A module they import reads the repository's files.
  "packages/docs/src/sdk.test.ts",
  "scripts/browser-groups.test.mjs",
  "scripts/load/observe.test.mjs",
  "scripts/load/run.test.mjs",
  "scripts/quarantine.test.mjs",
  "scripts/release-version.test.mjs",
  "scripts/source-engines.test.mjs",
  "scripts/source-readers.test.mjs",
  "scripts/test-guard.test.mjs",
  "scripts/unit-shards.test.mjs",
  "scripts/version-packages.test.mjs",
];

/**
 * How a resource is saved, composed, read from a file and deployed. The checks that both ways are
 * the same reach it through the packages' builds, which `--changed` does not follow.
 */
const BOTH_WAYS = [
  "apps/control-plane/src/testing-both-ways.ts",
  "apps/control-plane/src/kernel/authoring.ts",
  "apps/control-plane/src/kernel/drafts.ts",
  "apps/control-plane/src/kernel/execution/deploy.ts",
  "packages/compose/src/",
  "packages/manifest/src/",
];

/** Readers run when a changed path starts with one of the paths they read. */
export const WHEN = {
  // The scans of a whole tree that also hold database tests.
  "apps/control-plane/src/preferences.test.ts": ["apps/console/src/"],
  "packages/db/src/router.test.ts": ["apps/", "packages/"],
  "apps/control-plane/src/assistant-tools-drafts.test.ts": [
    "apps/control-plane/src/kernel/assistant/",
    "apps/control-plane/src/kernel/tools/",
    "apps/control-plane/src/kernel/drafts.ts",
  ],
  // Every route, read from the API's description (#444). Its imports reach the routes too; this
  // keeps it in the fast lane for them whatever its imports become.
  "apps/control-plane/src/tenant-404.test.ts": [
    "apps/control-plane/src/routes/",
    "apps/control-plane/src/kernel/authorize.ts",
  ],
  // Reads its set of queries, a fixture beside the package's source.
  "packages/sql/src/written.test.ts": ["packages/sql/test/"],
  // Imported by a URL Vitest cannot follow.
  "apps/control-plane/src/authoring.test.ts": ["apps/console/src/screens/starters.ts"],
  "apps/control-plane/src/builtin-roles.test.ts": ["apps/console/src/builtinRoles.ts"],
  // They run what the build made of their package.
  // The fuzz harnesses' short runs (#447): the parsers they read, as built.
  "scripts/fuzz/fuzz.test.mjs": [
    "packages/manifest/src/",
    "packages/markup/src/",
    "packages/sql/src/",
    "packages/sql/test/",
    "packages/widget-sdk/src/",
    "apps/control-plane/src/kernel/data/apply.ts",
    "apps/control-plane/src/kernel/egress.ts",
    "apps/control-plane/src/kernel/execution/cron-times.ts",
    "apps/control-plane/src/kernel/execution/triggers.ts",
    "apps/control-plane/src/kernel/flows/expressions.ts",
    "apps/control-plane/src/kernel/sso/metadata.ts",
    "apps/control-plane/src/kernel/tenancy/tar.ts",
  ],
  "apps/control-plane/src/commands.test.ts": ["apps/control-plane/src/"],
  "packages/compose/src/compose.test.ts": ["packages/sdk/"],
  "packages/worker/src/host.test.ts": ["packages/worker/src/"],
  "packages/worker/src/load.test.ts": ["packages/worker/src/", "packages/manifest/"],
  "packages/worker/src/worker.test.ts": ["packages/worker/src/"],
  // They read the docs, as written or as built.
  "apps/console/src/help/Help.test.tsx": ["packages/docs/"],
  "apps/console/src/help/dock.test.tsx": ["packages/docs/"],
  "apps/console/src/help/scroll.test.tsx": ["packages/docs/"],
  "apps/control-plane/src/product-docs.test.ts": ["packages/docs/"],
  "packages/docs-site/src/export.test.ts": ["packages/docs/"],
  "packages/docs/src/generators.test.ts": ["packages/docs/", "schemas/", "CHANGELOG.md"],
  "scripts/docs-check.test.mjs": ["packages/docs/"],
  // The bug report's form and the pull request template; it runs Vitest in repositories it makes.
  "scripts/fix-test.test.mjs": [
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/PULL_REQUEST_TEMPLATE.md",
  ],
  // They build, check or run the examples.
  "packages/cli/src/build.test.ts": ["examples/acme/", "packages/sdk/", "packages/widget-frame/"],
  "packages/cli/src/convert.test.ts": ["examples/", "packages/sdk/"],
  "packages/cli/src/dev-site.test.ts": ["examples/"],
  "packages/cli/src/assistant-request-size.test.ts": ["examples/fernhill/"],
  "packages/cli/src/example.test.ts": ["examples/acme/", "packages/sdk/"],
  "packages/cli/src/assistant-tools-fernhill.test.ts": [
    "examples/fernhill/",
    "packages/assistant/src/fixtures/gemini/",
  ],
  "packages/cli/src/example-setup.test.ts": [
    "examples/captured-mail.mjs",
    "examples/fernhill/setup/",
    "examples/higher-ed-devices/setup/",
  ],
  "packages/cli/src/examples.test.ts": ["examples/"],
  "packages/cli/src/local.test.ts": ["examples/acme/"],
  "packages/cli/src/lost-connection.test.ts": ["examples/acme/"],
  "packages/cli/src/operations-example.test.ts": ["examples/fernhill/"],
  // It links the SDK that examples/acme has, and builds with it.
  "packages/cli/src/convert.property.test.ts": ["packages/sdk/"],
  "packages/cli/src/release.test.ts": ["examples/acme/"],
  "packages/cli/src/remote.test.ts": ["examples/acme/"],
  ...Object.fromEntries(
    ["both-ways", "both-ways.property"].map((name) => [
      `packages/cli/src/${name}.test.ts`,
      BOTH_WAYS,
    ]),
  ),
  "packages/cli/src/types.test.ts": ["examples/acme/", "packages/sdk/"],
  // Secret values are looked for everywhere (#445): the places a value can land, and the worker
  // and the assistant's provider package, which it runs as they were built.
  "apps/control-plane/src/secret-canaries.test.ts": [
    "apps/control-plane/src/kernel/execution/",
    "apps/control-plane/src/kernel/assistant/",
    "apps/control-plane/src/kernel/conversations.ts",
    "apps/control-plane/src/kernel/tenancy/export.ts",
    "apps/control-plane/src/kernel/audit.ts",
    "apps/control-plane/src/problem.ts",
    "packages/worker/src/",
    "packages/assistant/src/",
  ],
  // One file each, outside what they import.
  "apps/console/src/Portal.test.tsx": ["packages/ui/src/tokens.css"],
  "apps/control-plane/src/apps.test.ts": ["packages/ui/src/tokens.css"],
  "apps/control-plane/src/console-session.test.ts": ["SECURITY.md"],
  "apps/control-plane/src/data-tab2.test.ts": ["schemas/"],
  "packages/assistant/src/anthropic.test.ts": ["packages/assistant/"],
  "packages/assistant/src/gemini.test.ts": ["packages/assistant/"],
  "packages/assistant/src/openai.test.ts": ["packages/assistant/"],
  // The migrations: a change to them runs the full lane anyway.
  "apps/control-plane/src/arriving-changes.test.ts": ["packages/db/migrations/"],
  "apps/control-plane/src/inputs-triggers.test.ts": ["packages/db/migrations/"],
  "apps/control-plane/src/pipeline-file.test.ts": ["packages/db/migrations/"],
  // Fernhill's inventory and handbook, as the folder tree reads them (#761).
  "apps/control-plane/src/folders.test.ts": ["examples/fernhill/"],
  "packages/cli/src/folder-move.test.ts": ["examples/fernhill/"],
  "apps/control-plane/src/planted-accounts.test.ts": ["packages/db/migrations/"],
  "packages/db/src/migrate.test.ts": ["packages/db/migrations/"],
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((part) => [
      `apps/control-plane/src/upgrade-${part}.test.ts`,
      ["packages/db/migrations/"],
    ]),
  ),
};

/**
 * The readers a change to docs, changesets, issue templates and the root's Markdown alone can
 * touch (the paths ci.yml's "Decide" step calls docs-only, which otherwise run no test): the paths
 * each reads among those, `""` for every file. Each is also in `ALWAYS` or `WHEN`, so that the
 * fast lane and the full lane run it too. `DOCS_ONLY_BUILT` is those that need the build and a
 * database.
 *   - `name.test.ts` reads every tracked file, for the company's name.
 *   - `console-session.test.ts` and `security-policy.test.mjs` read SECURITY.md.
 *   - `generators.test.ts` reads CHANGELOG.md.
 *   - `versions.test.ts` reads README.md.
 *   - `fix-test.test.mjs` reads the bug report's form and the pull request template.
 * A new reader of those paths is added here, or it is the one that missed it (#337).
 */
export const DOCS_ONLY = {
  "packages/manifest/src/name.test.ts": [""],
  "apps/control-plane/src/console-session.test.ts": ["SECURITY.md"],
  "scripts/security-policy.test.mjs": ["SECURITY.md"],
  "packages/docs/src/generators.test.ts": ["CHANGELOG.md"],
  "packages/docs/src/versions.test.ts": ["README.md"],
  "scripts/fix-test.test.mjs": [
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/PULL_REQUEST_TEMPLATE.md",
  ],
};
export const DOCS_ONLY_BUILT = new Set([
  "apps/control-plane/src/console-session.test.ts",
  "packages/docs/src/generators.test.ts",
]);

/** Tests that look like readers and are not. */
export const NOT_READERS = {
  "apps/control-plane/src/git.test.ts":
    "names files of the repositories it makes in a temporary folder, as docs/guide.md; it reads none of this one",
  "apps/control-plane/src/testing-both-ways.test.ts":
    "tries the comparison on values it makes; the check itself reads only the folders it makes",
  "apps/control-plane/src/console-files.test.ts":
    "writes a console of its own into a temporary folder and serves it; console-policy.ts reads the page only from the folder it is given",
  "packages/cli/src/model-run.test.ts":
    "runs `volvel run <model>` through cli.ts, which names its own files by import.meta.url; the test answers every request itself and reads no file",
  "packages/cli/src/sources.test.ts":
    "runs `volvel sources` through cli.ts, which names its own files by import.meta.url; the test answers every request itself and reads no file",
  "packages/cli/src/source-bindings.test.ts":
    "runs `volvel sources bind|test|unbind` through cli.ts, which names its own files by import.meta.url; the test answers every request itself and reads only files it writes to a temporary folder",
  "packages/cli/src/source-bindings-instance.test.ts":
    "imports cli.ts, which reads its own package.json for its version; the instance it calls is started by the test",
  "scripts/opengrep.test.mjs":
    "checks the comparison with hits it makes; the rules run over the repository in the static job",
  "scripts/third-party-notices.test.mjs":
    "passes its own reader to collectEntries and checks fixed entries; it reads no file",
  "scripts/osv-ignores.test.mjs":
    "checks fixed text; osv-scanner.toml is read by the Audit workflow, not by the test",
  "scripts/image-scan.test.mjs":
    "checks reports it makes; Trivy's reports are read by the release workflow, not by the test",
  "apps/console/src/editor/nodeTypes.test.ts":
    "runs the compiler from node_modules, which changes only with the lockfile (the full lane)",
  "apps/control-plane/src/assistant-tools-operate.test.ts":
    "reads kernel/tools/workspace-tools.ts, which it also imports",
  "apps/control-plane/src/kernel/apps/draft-preview.test.ts":
    "imports kernel/apps/front.ts, which serves built files from disk; the test calls draftPreview alone and reads no file",
  "packages/cli/src/cli.test.ts": "reads only the folders it makes",
  "packages/cli/src/pull.test.ts": "reads only the folders it makes",
  "packages/cli/src/access.test.ts":
    "imports cli.ts, which reads its own package.json for its version",
  "packages/cli/src/tenant-move.test.ts":
    "imports cli.ts, which reads its own package.json for its version",
  "packages/cli/src/model-review.test.ts":
    "imports cli.ts, which reads its own package.json for its version",
  "apps/control-plane/src/challenge.test.ts":
    "imports kernel.ts, which names the screens' built runtime; it serves no screen",
  "apps/control-plane/src/rekey.test.ts":
    "imports kernel.ts, which names the screens' built runtime; it serves no screen",
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7, 8].map((part) => [
      `apps/console/src/GateRoles-${part}.test.tsx`,
      "its suite reads only the names of its parts, beside it",
    ]),
  ),
};

const ANCHOR = /import\.meta\.(?:url|dirname|filename)|__dirname|__filename|process\.cwd\(\)/;
const REPO_PATH =
  /["'`](?:\.\.?\/)*(?:apps|packages|examples|e2e|deploy|schemas|docs|scripts|\.github|\.changeset)\/[\w.-]/;
const READS =
  /\b(?:readFileSync|readFile|readdirSync|readdir|opendir|globSync|glob|existsSync|statSync|createReadStream|spawnSync|spawn|execFileSync|execFile|execSync)\s*\(/;

/** Whether a test's text names a file by where it is, as a reader of the repository does. */
export function looksLikeReader(text) {
  return ANCHOR.test(text) || (REPO_PATH.test(text) && READS.test(text));
}

/**
 * A test's text and the text of each module it imports by a relative path: what `looksLikeReader`
 * is asked about.
 */
export function textsOf(file, root = ROOT) {
  const text = readFileSync(join(root, file), "utf8");
  const helpers = [...text.matchAll(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']/g)].flatMap(([, spec]) => {
    const path = join(root, dirname(file), spec);
    const found = [path, path.replace(/\.js$/, ".ts"), path.replace(/\.js$/, ".tsx")].find(
      (one) => existsSync(one) && statSync(one).isFile(),
    );
    return found ? [readFileSync(found, "utf8")] : [];
  });
  return [text, ...helpers];
}

/** The readers to run for these changed paths: every one of `ALWAYS`, and those `WHEN` reaches. */
export function plan(changed, always = ALWAYS, when = WHEN) {
  const reached = Object.entries(when)
    .filter(([, paths]) => changed.some((file) => paths.some((path) => file.startsWith(path))))
    .map(([test]) => test);
  return [...new Set([...always, ...reached])].sort();
}

/** The readers to run when only docs-only paths changed: those whose paths the change touches. */
export function docsOnlyPlan(changed, only = DOCS_ONLY) {
  return Object.entries(only)
    .filter(([, paths]) => changed.some((file) => paths.some((path) => file.startsWith(path))))
    .map(([test]) => test)
    .sort();
}

/** The unit test files, as vitest.config.ts includes them, relative to the repository's root. */
export function testFiles(root = ROOT) {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name === "node_modules" || entry.name === "dist") return [];
      const path = join(dir, entry.name);
      return entry.isDirectory() ? walk(path) : [path];
    });
  const under = (top) =>
    existsSync(join(root, top))
      ? readdirSync(join(root, top), { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && existsSync(join(root, top, entry.name, "src")))
          .flatMap((entry) => walk(join(root, top, entry.name, "src")))
      : [];
  return [
    ...[...under("apps"), ...under("packages")].filter((path) => /\.test\.tsx?$/.test(path)),
    ...(existsSync(join(root, "scripts")) ? walk(join(root, "scripts")) : []).filter((path) =>
      path.endsWith(".test.mjs"),
    ),
  ]
    .map((path) => relative(root, path).split("\\").join("/"))
    .sort();
}

/** What is wrong with the lists: a reader in none of them, or a listed test that is not there. */
export function problems(
  files,
  read,
  lists = { always: ALWAYS, when: WHEN, notReaders: NOT_READERS },
) {
  const listed = [...lists.always, ...Object.keys(lists.when), ...Object.keys(lists.notReaders)];
  const found = [];
  const seen = new Map();
  for (const test of listed) seen.set(test, (seen.get(test) ?? 0) + 1);
  for (const [test, count] of seen) {
    if (count > 1) found.push(`${test} is in more than one list`);
    if (!files.includes(test)) found.push(`${test} is listed, and there is no such test`);
  }
  for (const file of files) {
    if (!seen.has(file) && [read(file)].flat().some(looksLikeReader)) {
      found.push(
        `${file} reads the repository's files: list it in scripts/source-readers.mjs (ALWAYS, WHEN or NOT_READERS)`,
      );
    }
  }
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command] = process.argv.slice(2);
  if (command === "plan") {
    const changed = readFileSync(0, "utf8").split("\n").filter(Boolean);
    console.log(plan(changed).join(" "));
  } else if (command === "docs-plan" || command === "docs-built") {
    const tests = docsOnlyPlan(readFileSync(0, "utf8").split("\n").filter(Boolean));
    console.log(
      command === "docs-plan" ? tests.join(" ") : String(tests.some((t) => DOCS_ONLY_BUILT.has(t))),
    );
  } else if (command === "check") {
    const files = testFiles();
    const found = problems(files, (file) => textsOf(file));
    if (found.length) {
      for (const problem of found) console.error(problem);
      process.exit(1);
    }
    const count = ALWAYS.length + Object.keys(WHEN).length;
    console.log(`Each of the ${count} tests that read the repository's files is listed.`);
  } else {
    console.error(
      "Usage: source-readers.mjs plan | docs-plan | docs-built < changed paths | check",
    );
    process.exit(2);
  }
}
