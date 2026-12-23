# Contributing

Read [docs/master-spec.md](docs/master-spec.md) first. Every change must be consistent with it. If a change needs to contradict the spec, raise it with the owner and change the spec first.

Outside contributions are not accepted yet. A contributor agreement must be in place first. Bug reports and feature requests are welcome in [Issues](https://github.com/volveldev/volvel/issues/new/choose), and questions in [Discussions](https://github.com/volveldev/volvel/discussions). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## How work is tracked

- **Issues** hold the work: one per bug, feature or task, with its acceptance criteria. Planned work uses the *Milestone task* form.
- **Milestones** group the issues of one body of work, such as a release, or one proof or assessment the product needs. The [project board](https://github.com/orgs/volveldev/projects) shows what is next and what is in progress.
- **Labels** say the type (`type: bug`, `type: feature`, `type: docs`, `type: chore`, `type: security`), the area (`area: console`, `area: worker`, …), the priority (`priority: p0` to `p2`) and the state (`status: needs-triage`, `status: blocked`).
- **A pull request** closes its issue (`Closes #123`) and is squash-merged through the merge queue ("How CI runs"). Its title is a [conventional commit](https://www.conventionalcommits.org): `feat(console): …`, `fix(worker): …`, `docs: …`, with `!` for a breaking change. CI checks the title.
- **A change a person would notice adds a changeset** (`pnpm changeset`): how big it is, and what to tell people about it, in the words of the changelog. Tests, CI and refactors need none. See [.changeset/README.md](.changeset/README.md).
- **What a version may change** is the owner's policy of 2026-11-28 (issue #27): before 1.0, a minor version may break the API, the manifest format or the worker protocol, with migration notes in its changeset, and a patch only fixes and adds; an instance upgrades from any earlier version; bundles built with an older SDK, and workers, keep working for at least three minor versions, so do not raise `OLDEST_SUPPORTED_BUNDLE_CORE` or refuse an older worker inside that window; security fixes go to the newest minor version. From 1.0, what will change is first announced as deprecated in an earlier release. The full text is in [Versions, support and license](packages/docs/content/self-host/reference/running/versions-and-support.md).
- **Releases** gather the changesets. A "chore: release" pull request stays open with the next version and its `CHANGELOG.md` section, and merging it tags `vX.Y.Z`, which publishes the release: the image is pushed, and the packages are only staged on npm, so the owner approves each staged package on npmjs.com with 2FA before anyone can install it. The GitHub release shows the changesets' words first, then every merged pull request grouped by its `type:` label. Before 1.0, `minor` is something new or anything that breaks what worked, and `patch` a fix.
- **Design** stays in the repository: the [spec](docs/master-spec.md), the [contracts](docs/contracts), and a new [architecture decision record](docs/adr) for a decision that later work must follow.

## Before you push

```sh
pnpm lint
pnpm test
pnpm check:schemas
pnpm docs:check
pnpm check:migrations
pnpm check:licenses
```

**A fix comes with a test that failed before it.** Write the test first, and see it fail for the reason in the issue. Then fix the bug, and see the test pass. A test that also passes without the fix does not show that the bug is gone.

The check **Fix has a failing test** (`.github/workflows/fix-test.yml`, `scripts/fix-test.mjs`) looks at each pull request whose title starts with `fix`. It takes the unit test files that the pull request adds or changes. It runs them on the pull request, where they must pass. Then it runs them on the commit before it, with only those files added, where at least one test must fail. The job's summary names the tests that failed first, and the new or changed tests that did not.

If a unit test cannot show the bug, say why under `## Why no failing test` in the description. Start the line with one of these reasons:

- `CI or build configuration`, when the fix changes nothing else.
- `Documentation or copy only`, with the text that changed.
- `Browser spec`, with the path of the spec that failed before the fix.
- `Service CI does not run`, with the service and what you ran instead.

For any other reason, the owner adds the label `no-failing-test`. The check reports only: a pull request can merge without it.

To run the check yourself, commit the fix and use a worktree of its own, because the script checks out other commits. The tests run in a process namespace of their own, so that they can signal only the processes that they started. This needs Linux, and either unprivileged user namespaces or `sudo` without a password. Without them, the script runs no test and says so. The commands are `node scripts/fix-test.mjs run origin/main HEAD /tmp/fix-test.json`, then `node scripts/fix-test.mjs answer origin/main HEAD /tmp/fix-test.json`.

## How CI runs

CI has two speeds, so that a small change is checked in minutes. One check, **CI passed**, sums up the rest, and it is the one a pull request needs, with **Conventional title**, both on the pull request and again in the merge queue.

| What | When | What runs |
|---|---|---|
| **Nothing** | A pull request that changes only `docs/`, `.changeset/`, issue templates and Markdown at the root | The summary, and the tests that read the files it changed (`DOCS_ONLY` in `scripts/source-readers.mjs`): the company's name in every tracked file, `SECURITY.md`, `CHANGELOG.md` |
| **Fast** | Any other pull request | Lint, types, the build, the checks above, the image, the unit tests the change reaches (`vitest --changed`, which follows imports) and the tests that read the repository's files instead of importing them (below), on the newest Postgres, and the browser specs the change reaches (by their tags, below) |
| **Release** | Each update of the release pull request (`changeset-release/main`), unless it is labeled `full-ci` | Lint, types, the build and the checks above, and the release's rehearsal (every published package packed and checked as npm would); `main`'s run has tested the same code in full. `release.yml` itself runs only for a tag |
| **Full** | Every push to `main`, every night, a pull request that changes dependencies, migrations, `ci.yml` or the build settings, any pull request labeled `full-ci`, and a merge queue group that holds any of these or the release pull request | Every unit test in six shards cut by measured time, on the oldest supported Postgres and the newest, and every browser test in six groups cut by measured time |

- **`main` may break; a release may not.** A bug that only an unrelated test catches is found on `main` after the merge. When `main` or the nightly run fails, CI opens an issue titled "main is failing" (or adds to it). The release pull request is updated by every push to `main`, and `main`'s own run is the full suite of the same code, so each update runs only lint, types, the build and the checks. In the merge queue it runs the full suite, so nothing ships that has not passed it; no label is needed.
- **A pull request merges through the merge queue.** When its checks pass, add it to the queue: **Merge when ready** on the pull request, or `gh pr merge <n>` (the queue sets the method, squash). It need not be brought up to date with `main` first. The queue puts each pull request on top of `main` and of the ones ahead of it, runs CI on that (the `merge_group` event), and squash-merges them in order once it passes. Its lane is the one a pull request of the group's combined changes would get: fast, or full when any pull request in the group is labeled `full-ci`, changes what everything rests on, or is the release pull request. **CI passed** and **Conventional title** gate the queue as they gate the pull request, and a group that fails leaves the queue with its run linked on the pull request. `main`'s own full run follows each merge. Dependabot's pull requests go through the queue the same way.
- **To run the full suite on a pull request**, add the `full-ci` label, then re-run the workflow (or push). Do it for a change whose reach imports do not show: configuration read at run time, SQL, a change to something many screens share.
- **Unit shards are cut by time, not by count.** `scripts/unit-times.json` holds how long each test file took on `main`; the shards (`UNIT_SHARDS` in `ci.yml`) are dealt the files longest first, each to the shard with the least time so far, so they finish together. A new file counts as the average until it is measured. Every full run uploads its times (`unit-times-*`); when the shards drift apart, refresh them from a run of `main` with `node scripts/unit-shards.mjs record <run id>` and commit the file. CI checks that every test file is in exactly one shard (`node scripts/unit-shards.mjs check 6`).
- **One file is never longer than a shard should be.** A shard cannot finish before its longest file, so a test file that takes more than about a minute and a half on CI is split. `upgrade.test.ts` and `GateRoles.test.tsx` became `upgrade.suite.ts` and `GateRoles.suite.tsx`, each dealt out over numbered `*-N.test.*` files that run side by side, with a test that every part has its file.
- **Browser groups are cut by time too.** `scripts/browser-times.json` holds how long each spec took on `main`, and `scripts/browser-groups.mjs` cuts the specs into `BROWSER_GROUPS` (six, in `ci.yml`) so that the groups end together; `node scripts/browser-groups.mjs show 6` prints them with what each is expected to take. Only a group with a spec that walks Fernhill seeds it, and its Fernhill specs walk that one Fernhill on one worker, beside the rest. The image is built once, and the groups start when it is built, so that no group holds a runner while it waits. Every full run uploads its times (`browser-times-*`); refresh them from a run of `main` with `node scripts/browser-groups.mjs record <run id>` and commit the file. A spec that takes more than about three minutes is split, as `phase-28.spec.ts` became `phase-28.suite.ts` and `phase-28-1…3.spec.ts`.
- **A test that reads the repository's files runs whatever its imports show.** `vitest --changed` follows imports, so a test that scans the source for a rule, or reads an example, a fixture, the docs or a file of `deploy/`, is reached by none of what it reads. `scripts/source-readers.mjs` lists each one: the scans and the quick readers (`ALWAYS`) run on every fast-lane run and every queued group, and the slower ones (`WHEN`: the CLI's builds of the examples, tests with a database) when a path they read changed. A test that names a file by where it is (`import.meta.url`, `__dirname`, a path of the repository beside a read) and is on no list fails `scripts/source-readers.test.mjs`, which is itself on the always list: add a new one to `ALWAYS`, to `WHEN` with what it reads, or to `NOT_READERS` with why it is not one. A change to docs alone runs the few that read what it can touch (`DOCS_ONLY`), also in a queued group; a new reader of docs, changesets, templates or root Markdown is added there.
- **Every Action is pinned to a commit**, `owner/repo@<40-hex SHA> # vX.Y.Z`, and the image's base to a digest, because a tag can be moved to other code by whoever controls it and the next run would run it with that job's token (in `release.yml`, the sign-in to npm and Docker Hub). Dependabot keeps both current; `scripts/workflows.test.mjs` fails a tag, a SHA without its version, and a workflow without a top-level `permissions:`.
- **zizmor reads the workflows.** It is the job **Workflows give no token away (zizmor)** of the Audit workflow, on every pull request and every Monday. It reads `.github/workflows/` and `.github/dependabot.yml` for mistakes that let a pull request or a dependency get a token. Examples are an event's text in a script, `permissions:` wider than a job needs, and a cache that a release restores. A finding at `medium` or above fails the job. To fix one, put an expression's value in `env:` and use it as a shell variable, and give a job only the permissions it needs. A rule changed for the repository is in `.github/zizmor.yml`, with its reason. zizmor is a pinned release, checked against its SHA-256 before it runs.
- **CodeQL reads the code**, in `.github/workflows/codeql.yml`, with GitHub's extended security queries (`security-extended`). It reads the workflows, the TypeScript and JavaScript, the Python script of the simple-english skill, and `volvel-confine` in C, which the job builds with `gcc` as the `Dockerfile` does. It runs on every push to `main`, on each pull request and merge queue group, and every Monday. It reads docs-only pull requests too, because the rule below waits for its results on every commit. The results go to code scanning, where only maintainers see them, and `SECURITY.md` says how each alert is answered. CodeQL is not part of **CI passed**. A rule of `main` stops a merge when CodeQL finds a new alert of high or critical security severity. Each language keeps its category (`/language:<name>`), so the answers given to earlier alerts stay with them.
- **The release scans its images before it pushes them.** `release.yml` builds `volvel/volvel` and `volvel/worker`, and Trivy reads the OS packages and the Node modules of each for high and critical vulnerabilities. The run's summary lists every finding. If a finding has a fixed version, the release stops before it stages a package or pushes an image. Update the package to the fixed version, then tag the release again. Update a Node module through its dependency, and an OS package through the base image's digest in `Dockerfile`. A finding with no fix yet is listed and does not stop the release. `scripts/image-scan.mjs` makes the decision. Trivy is a pinned release, checked against its SHA-256.
- **A package version waits a day.** pnpm does not install a version that was published less than 1440 minutes ago (`minimumReleaseAge` in `pnpm-workspace.yaml`). "Dependencies" below tells what it changes.
- **Opengrep holds the repository's own rules**, in **Lint, types, build and checks**: the control plane reaches the network only through the egress guard, runs no code it is given, starts no process, and reads a request's address only through `kernel.hosts.place`; SQL text is a literal or a lookup in a fixed table; a screen writes no markup as a string. Each rule is a file in `scripts/opengrep/rules/`, whose message says what to use instead and where the rule is written down, with a file of the shapes it must and must not match in `scripts/opengrep/tests/` (`// ruleid:` and `// ok:`). `node scripts/opengrep.mjs check` compares what the rules match with `ALLOWED` in the same file, each place with its count and why it may: more fails, and fewer fails too, so the list only shrinks. There are no inline `nosemgrep` comments. To add a rule, add it with its tests (`node scripts/opengrep.mjs test`), then list what it matches today, each with its reason, or fix it. A rule of severity `WARNING` is reported and never fails. Opengrep is a pinned release, checked against its SHA-256 before it runs; only our own rules are used.
- **Duplicated code can only go down.** jscpd finds blocks of code that are copied, in the source of `apps/` and `packages/` without the tests (`.jscpd.json`). A copy is how a fix made in one place misses its twin. `node scripts/duplication.mjs check` runs in **Lint, types, build and checks**, after `pnpm lint`. It compares what jscpd finds with `scripts/duplication.json`, which holds the number of lines that each pair of files shares, one pair on a line. If a pair shares more lines, or is not in the file, the check fails and names both places of each of its clones. Reuse the code that was there first, or move it into one function that both places call. If the two copies must stay apart, say why in the pull request. Then run `node scripts/duplication.mjs record` and commit the file. If a pair shares fewer lines, or none, the check fails too. Run `record` to bring the baseline down, so that the number does not go back up. If you renamed or moved a file that has a clone, run `record` too. The file holds no totals, so two pull requests that remove clones of different pairs do not change the same line. If git still finds a conflict in it, because the two lines are next to each other, take either side and run `record`. jscpd writes its report under `node_modules/.cache/jscpd`.
- **Unused files, exports and dependencies can only go down.** knip finds a file that nothing imports, an export that nothing uses, a dependency that no code imports, and an import of a package that the workspace's `package.json` does not list. `knip.jsonc` gives each workspace its entry points: its `bin`, its `exports` and its scripts, which knip reads from the `package.json`, and the others by name. An export of an entry is never reported. `node scripts/unused.mjs check` runs in **Lint, types, build and checks**, after `pnpm build`, because the docs' generators and the fuzz targets import built files. Run `pnpm -s tsc -b` before you run it yourself. It compares what knip finds with `scripts/unused.json`, file by file. The baseline holds the exports and types that were unused when the check started, and no files or dependencies. If knip finds something new, the check fails, names it and says what to do: remove the `export`, the file or the dependency, or import it where it is used. If something in the baseline is used now or is gone, the check fails too. Run `node scripts/unused.mjs record` and commit the file, so that the list gets shorter. Dependencies are in "Dependencies" below.
- **A pull request that removes or weakens tests says why.** The check **Tests kept** (`.github/workflows/test-guard.yml`, `scripts/test-guard.mjs`) reads only the diff against the base and the pull request's description. It looks at the test files: `*.test.ts`, `*.test.tsx`, `*.test.mjs`, `*.suite.ts`, `*.suite.tsx`, and `*.spec.ts` and `*.suite.ts` in `e2e/`. It finds a deleted test file, a test file renamed to a name that is not a test file, fewer `expect(` or `assert` calls in a file, fewer test cases in a file, and an added skip (`.skip`, `.todo`, `.fails`, `.fail`, `.fixme`, `.skipIf`, `.runIf`). The counts are for the whole file, so a change that removes one assertion and adds another is not a finding. In a new file, a skip with a condition is not a finding. The check also finds a change that can make fewer tests run: `include` or `exclude` in a Vitest config, `testIgnore` or `grep` in the Playwright config, an added `passWithNoTests`, and a test removed from `ALWAYS` or `WHEN` in `scripts/source-readers.mjs`. The job's summary lists each finding with its file and line. To answer, write one line for each file under `## Tests removed or weakened` in the description: the file's path and the reason. For a moved test, say where it went. For a removed test, say what replaced it, or why nothing needs to. When you edit the description, the check runs again, and CI does not. An added `.only` fails with or without a reason: remove it. Biome refuses it too (`noFocusedTests`). An entry added to `.github/quarantine.json` is not a finding, because `scripts/quarantine.mjs` checks it.
- **A pull request runs the browser specs its change reaches.** Every test's title carries the tags of its area (`@builder`, `@data`, `@access`, `@operate`, `@instance`, `@docs`, `@assistant`, `@pipelines`, `@polish`, and `@fernhill` for the specs that walk the seeded example), and `scripts/browser-reach.mjs` maps changed paths to tags: a console screen reaches its area's specs and the polish specs, a route of the control plane the specs of the screens that call it, the assistant's panel, routes and kernel the `@assistant` specs, the pipelines' console folder, screens, routes and kernel the `@pipelines` specs, `examples/fernhill/` the `@fernhill` specs, and a changed spec itself. `packages/ui`, `widgets-core` and the widget contract, `manifest`, the console's shell and kit, the image, and the browser tests' helpers reach every spec, and so does a file of the console that no area claims. A change with no screen of its own, such as most of the control plane, reaches none. The reached specs are cut into as few groups as end no later than the full lane's longest, and the run's summary lists them and why. `scripts/browser-groups.test.mjs` checks that every spec has a tag and every tag is reached from a path: a new area adds its tag to the map. When a change reaches screens the map does not show, label it `full-ci`.
- **Tests against MySQL and SQL Server run in a job of their own.** A unit test that makes a throwaway database with `createTestMysql` or `createTestMssql` (`@volvel/db/testing-sources`) skips itself where neither engine answers, so the unit job and `pnpm test` without them pass. The job **Unit tests against MySQL and SQL Server** starts both as services and runs every such test on the full lane, and on a pull request those its change reaches by imports (`scripts/source-engines.mjs`, which follows relative imports and workspace packages as `vitest --changed` does); a change that reaches none skips the job and starts neither database. Only a browser group with a spec that reads `E2E_MYSQL_URL` or `E2E_MSSQL_URL` starts them (`scripts/browser-groups.mjs`). Locally, start them with `docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d` (`e2e/README.md`, "The development stack").
- **Locally**, `pnpm test` is the full unit suite. `pnpm exec vitest run --changed origin/main` is the fast lane's, and `pnpm exec vitest run --shard=2/6` runs one shard as CI cuts it.

### Flaky tests

A test that fails now and then costs a whole rerun, and teaches everyone to rerun rather than read. CI says when it sees one, and the quarantine keeps one from blocking work while its issue is open.

- **CI reports a flake.** A browser test that fails and then passes on Playwright's retry is listed under "Passed only on retry" in its job's summary. When a job fails and passes on a rerun of the same run, the **CI passed** job's summary lists it under "Passed on a rerun", with the tests its first attempt failed (`scripts/flake-report.mjs`). Either is a flake: open an issue for it, or add to the one that is open.
- **The quarantine** is [`.github/quarantine.json`](.github/quarantine.json). Each entry names a test and the issue that tracks it:

  ```json
  {
    "runner": "playwright",
    "file": "e2e/phase-28.suite.ts",
    "test": "POLISH-010: the publish check blocks what cannot work, …",
    "category": "async-wait",
    "issue": 275,
    "since": "2026-12-01",
    "flaked": "https://github.com/volveldev/volvel/actions/runs/46701203442"
  }
  ```

  `runner` is `vitest` or `playwright`. `file` is from the repository's root, and is the file the test is written in (for a part of a split spec, its `*.suite.ts`). `test` is the test's name with the names of the `describe` blocks around it, joined by ` > ` (`running a flow > a For each's options …`), as the run's summary and the flake report print it.
- **`category` says what kind of flake it is.** Each kind has its own fix:

  | Category | What it means | What a fix looks like |
  | --- | --- | --- |
  | `async-wait` | The test acts or asserts before what it waits for has happened | Wait for the condition (`expect.poll`, a locator's state, the end of the run), not for a time |
  | `time` | The result depends on the clock, the date, a time zone or a timer | Pass the time in, or freeze it |
  | `order` | The test passes alone and fails after another test, or the reverse | Make the test set up what it needs |
  | `shared-state` | Tests share a database, a tenant, a file or a port, and change it under each other | Give the test its own: a throwaway database, a copy of Fernhill |
  | `environment` | The test depends on the machine: CPU, memory, a service that starts, the network | Make the dependency explicit, or wait for it to be ready |
  | `unknown` | The kind is not known yet | Allowed for 3 days, then one of the kinds above |

- **A test on the list still runs.** Its result, passed or failed, and its category are in the job's summary under "Quarantined tests", and a failure is a warning in the log. When the only tests that failed are on the list, the job passes. A failure of any other test, an error outside a test, or a run with no results is never set aside.
- **A test goes on the list only when it has flaked:** it failed and then passed on a rerun of the same commit. `flaked` links that run. A test that fails every time is broken, not flaky, and is fixed.
- **The list cannot grow quietly.** The check `node scripts/quarantine.mjs check` runs in "Lint, types, build and checks": an entry whose issue is closed, or that has been on the list more than 14 days (`since`), fails CI. An entry with no `category`, or with `unknown` for more than 3 days, fails too. Fixing the test closes its issue and takes it off the list in the same pull request.
- **A retry is not a fix.** The same check compares the list with the pull request's base. If a pull request takes a test off and changes only retries, timeouts or skips, the check fails. It also fails if the pull request changes no test and no code. It does not judge whether another change fixes the test: the review does. One case is allowed: when the issue is already closed, a pull request that changes only the list can take its test off.

### Fuzzing

A fuzzer gives a parser many inputs that nobody wrote, and reports an input that breaks a promise of the parser. Volvel fuzzes the parsers that read what tenants write: Markdown, YAML resource files, SAML metadata, theme values, archives on import, row rules, names of files and headers, CEL expressions, JSON Schemas, SQL queries, the cron lines of schedules and `EGRESS_ALLOW`.

- **A new parser of tenant input gets a harness.** A harness is a file in `scripts/fuzz/targets/`, listed in `scripts/fuzz/targets.mjs`. It calls the parser, and it fails when the parser breaks a promise. These are the promises: the parser throws only the errors that it declares, it returns in time, its limits hold, and what it accepts is safe to use. Its seeds are the cases of the parser's own tests. `scripts/fuzz/harness.mjs` says how to write one.
- **A short run of each harness is a unit test.** `scripts/fuzz/fuzz.test.mjs` replays the seeds of each harness. Then it tries a fixed number of inputs that fast-check makes from a fixed seed, so each run tries the same inputs. All of the harnesses take about 15 seconds on CI. The full lane runs the test. A pull request runs it when it changes a parser that a harness reads (`WHEN` in `scripts/source-readers.mjs`).
- **`pnpm fuzz` runs the harnesses for longer.** It uses Jazzer.js, which measures the code that each input reaches and changes the inputs that reach new code. Each harness runs for 60 seconds, one at a time, in a process that stays under 2 GB. `pnpm fuzz markup --seconds 600` runs one harness for longer. The inputs that reached new code stay in `reports/fuzz/corpus/`. An input that broke a promise goes to `reports/fuzz/<harness>/`, and `pnpm fuzz <harness> --replay <file>` runs it again. Git ignores `reports/`.
- **The Fuzz workflow runs each harness for 10 minutes every Sunday** (`.github/workflows/fuzz.yml`). It keeps the corpus of each harness in the Actions cache for the next week. Anyone can read its log. Thus, the log names only the harness that failed. The workflow uploads the input that failed only after it seals it with the public key in the repository variable `FUZZ_FINDINGS_PUBLIC_KEY` (`scripts/fuzz/seal.mjs`).
- **Report a failure that can matter to security privately**, as `SECURITY.md` says, not in an issue. Fix any other failure in a usual pull request, and add the input as a test case of the parser.

### Property tests

A property test checks a rule against many inputs that fast-check makes, such as "a resource that is written to a file and read again is the same". When an input breaks the rule, fast-check looks for the smallest input that still breaks it, and prints that one.

- **A new format that Volvel writes and reads gets a property test.** The test writes a value, reads it, and writes it again. The value and the text must be the same. This applies to a file format, a message, and any text that Volvel parses and then prints.
- **A property test is a file beside the module's tests, and its name ends in `.property.test.ts`.** Import `fc`, `runs` and `PROPERTY_TIMEOUT` from `@volvel/manifest/testing`, not from `fast-check`. That module sets the seed and prints a failure. It also makes resources, paths, schemas and text with difficult characters. Use what it makes before you write your own. `packages/sql/src/testing/queries.ts` makes SQL queries.
- **CI tries the same inputs on each run.** The seed is fixed, and `runs(100)` tries 100 inputs. Keep each file under 5 seconds.
- **Every night, CI tries 50 times as many inputs from a random seed** (the job **Property tests with a random seed** in `.github/workflows/ci.yml`). The property that needs MySQL and SQL Server is tried 10 times as many, in the job **Unit tests against MySQL and SQL Server**.
- **To repeat a failure, run the command that the failure prints.** It has the same seed and the same number of inputs:

  ```sh
  VOLVEL_PROPERTY_SEED=657 VOLVEL_PROPERTY_TIMES=50 pnpm vitest run packages/manifest/src/files.property.test.ts
  ```

  Before you commit a new property, run it with a large `VOLVEL_PROPERTY_TIMES` and a few seeds.
- **Do not weaken a property to make it pass.** If it found a bug that you do not fix now, open an issue with the smallest input. Then add a skipped test for that input, with the issue's number in its name, and leave only that input out of the property. `packages/manifest/src/testing/known.ts` lists these for resource files. The pull request that fixes the bug removes both. If the bug can matter to security, report it privately, as `SECURITY.md` says, and write nothing about it in the test.

### Mutation testing

Coverage says that a line ran. It does not say that a test fails when the line is wrong. Mutation testing checks that. [StrykerJS](https://stryker-mutator.io) makes small changes to the code: it changes `===` to `!==`, sets a condition to `true`, or removes a line. Each change is a *mutant*. Then it runs the tests against each mutant. A mutant that no test fails on *survives*: the tests let that mistake through.

- **The modules** are the ones that decide who may do what, keep tenants apart, seal secrets and guard the network: `MODULES` in `scripts/mutation.mjs`. Each module names its code (whole files, or the functions that make the decision) and its tests.
- **The score** of a module is the share of its mutants that a test caught. Each module has a floor (`floor` in `MODULES`). A run fails when a score is below its floor. A floor only goes up. Raise it when you add tests. Lower it only with the owner's approval.
- **A change to one of these modules keeps its score.** When a change adds code that no test checks, the score goes down and the run fails. Then add a test that fails on each new surviving mutant. A test is accepted when it fails on the mutant and passes on the real code.
- **Where it runs.** It is too slow for a pull request's checks, and it is not part of **CI passed**. The **Mutation** workflow (`.github/workflows/mutation.yml`) runs every module each Monday. Until 1.0.0, it runs at other times only when someone asks for it. A maintainer can start it by hand for the modules named. A pull request labeled `mutation` runs the modules whose code or tests it changes, and every module when it changes `scripts/mutation.mjs` or the Stryker settings. The label `full-ci` does not run it, and neither does the release pull request, so that a pull request does not wait for it. If you change one of these modules, add the label or run the module on your computer before you ask for a review (see **Locally** below). A run on CI tests every mutant of its modules: the longest modules take about 80 minutes, side by side. Nothing a run found is kept in the Actions cache, because a pull request from a fork can read that cache. A run on your computer keeps Stryker's incremental file in `reports/mutation/incremental`, so the next run tests again only the mutants whose code or tests changed.
- **The report** says which mutants survived. A survivor points at code that no test checks, and the run's log and artifacts are public. So the job summary and the log show only the scores. The report is uploaded only when it is sealed with the public key in the repository variable `FUZZ_FINDINGS_PUBLIC_KEY`, as fuzz findings are. A maintainer opens it with `node scripts/fuzz/seal.mjs open`. A survivor that shows a security weakness is reported privately (SECURITY.md), never in an issue or a pull request.
- **When the weekly run fails**, it opens one issue, "The weekly mutation run is failing", or adds a comment to the open one. The issue names each module and its score, never its survivors.
- **Locally**, `pnpm mutation --module <name>` runs one module, and `pnpm mutation` runs all of them. Build first (`pnpm exec tsc -b`). The run uses the development Postgres, two test runners and less than 6 GB of memory, and it drops the test databases that it made. The report is in `reports/mutation/<module>/index.html`.
- **A mutant that no test can catch** is *equivalent*: it changes nothing that a test can see, such as the encoding argument of `Buffer.from` when it is already the default. Mark it in the code with `// Stryker disable next-line <mutator>: <why>`, so that the report shows it as ignored, with the reason.

## Dependencies

Everything that ships in the image must carry an Apache-compatible license. The allowlist is in `scripts/check-licenses.mjs`. Development tools are never distributed, so MPL-2.0 and CC-BY-4.0 are also accepted for them. A few packages are accepted by name under a license that is not on the list, each for one term of its license and with the reason beside it (`BY_NAME`): elkjs, mermaid's graph layout, under EPL-2.0, unmodified. Accepting a package by name does not accept its license for anything else.

Before adding a dependency, check that:

- its license is on the allowlist, including what it pulls in;
- it makes no network call the operator did not configure: no telemetry, update check or license check;
- it is a library or an engine, not an application with its own interface or user system.

Adding a license to the allowlist is a decision for the owner.

Two checks read `pnpm-lock.yaml` on every pull request and every Monday (the Audit workflow), each against its own database of advisories:

- **Production dependencies have no high advisory**: `pnpm audit --prod --audit-level high`, against npm's database, for what ships.
- **Dependencies have no known advisory (OSV)**: OSV-Scanner, against OSV.dev, which also carries GitHub's advisories and the OpenSSF's reports of malicious packages, for every dependency, development ones included, at any severity. Its results also go to code scanning, beside CodeQL's.

pnpm installs a new version of a package one day after it is published. Most hijacked or squatted versions are found and removed in that time. The setting is `minimumReleaseAge: 1440` in `pnpm-workspace.yaml`, and our own `@volvel/*` packages are exempt (`minimumReleaseAgeExclude`). The wait applies when pnpm picks a version: `pnpm add`, `pnpm update`, and `pnpm install` after you change a `package.json`. If the range allows no version that is a day old, pnpm stops with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`. Wait a day, or use an older version. An install from the lockfile (`--frozen-lockfile`, as CI and the image do) installs what the lockfile names. Dependabot waits the same day (`cooldown` in `.github/dependabot.yml`), so its pull requests install, and we merge them once they pass. A security update from Dependabot does not wait. If its fixed version is less than a day old, its update fails in pnpm, and Dependabot tries again on its next run.

A dependency that no code imports fails **No new unused files, exports or dependencies** (`scripts/unused.mjs`, "How CI runs"). So does an import of a package that the workspace's `package.json` does not list. Remove the dependency, or add it to the `package.json` of the workspace that imports it. knip cannot see every use. For example, it does not see a package that a config file names, a package that is loaded by its path, or a program on the host. Add such a dependency to `ignoreDependencies` (or a program to `ignoreBinaries`) in `knip.jsonc`, in its workspace, with a comment that says why. An export that is used only from outside the repository is the public API of a published package. Export it from the package's entry (`exports` in its `package.json`), which `knip.jsonc` reads as an entry point. Do not add it to the baseline.

Only the dependencies in `onlyBuiltDependencies` (`pnpm-workspace.yaml`) run their install scripts. If a new dependency has an install script, the install fails (`strictDepBuilds`). Add the dependency to the list, with the reason it needs the script, or find another package.

To accept an advisory OSV-Scanner reports instead of fixing it, add an entry to `osv-scanner.toml`: its `id`, a `reason` that says why and what will end it, and an `ignoreUntil` no more than 90 days away. Once that date passes the job fails, naming the entry, until the advisory is fixed or given a new reason and date. Accepting one in a production dependency is the owner's say. A malicious-package report (an id starting `MAL-`) is never accepted: the package is removed. `scripts/osv-ignores.mjs` checks the file.

## Database

- Only `packages/db` talks to Postgres. Everything else goes through the tenant router: `router.platform()` for instance-level tables, `router.forTenant(id)` for anything that belongs to a tenant.
- A schema change is a new file in `packages/db/migrations`, named `NNNN_description.sql` with the next number. Run `pnpm lock:migrations` to record it.
- Migrations move forward only. Never edit one that has merged. Fix a mistake with a new migration.
- A migration must work on a database from any earlier release, so it cannot rely on application code having run in between. Put data backfills in the migration.
- Inside a transaction, use that transaction for every query. Work that holds one connection and waits for another from the same pool stops the instance once enough of it runs at once. Look things up before the transaction opens, or pass it down. The queue has connections of its own for this reason. `pool.test.ts` runs an instance on a single connection to catch it.

## API

Every route follows these conventions. A route without a response schema fails the tests.

- **Prefix and version.** All routes live under `/api/v1`. Before 1.0 a minor version may change it, and its changeset says what to do. From 1.0 it only grows, and a breaking change means a new prefix. The policy is `API_POLICY` in `apps/control-plane/src/api-description.ts`.
- **Description.** OpenAPI 3.1 at `/api/v1/openapi.json`, generated from the routes' TypeBox schemas, one for the request and one for every response.
- **No private routes.** The console and apps use this API and nothing else.
- **Bodies.** JSON, with camelCase field names.
- **Identifiers.** UUIDv7 strings.
- **Timestamps.** ISO 8601 in UTC, for example `2026-11-11T17:05:00.000Z`.
- **Errors.** RFC 9457 problem details with content type `application/problem+json`. Fields: `type`, `title`, `status`, `detail`, `instance`, plus `code` (a stable machine-readable string) and `requestId`. Validation errors add an `errors` array of `{path, message}`.
- **Lists.** Cursor pagination. Request: `limit` (default 50, maximum 200) and `cursor`. Response: `{"items": [...], "nextCursor": "..." | null}`. Cursors are opaque.
- **Request IDs.** Every response carries `x-request-id`. An incoming value is kept if it is well formed.
- **Logs.** One structured JSON line per request, with the request ID.

## Access and audit

- Every route declares its access rule in its `config`. A route without one fails the tests and fails at run time.
- Permission checks go through `ctx.authorize` and nowhere else.
- Every change goes through `ctx.mutate`, which writes the audit entry in the same transaction. A change that records no entry is rolled back.
- Never put a secret value, password or key in an audit entry or a log line.
- A new route that changes something must be called in the test suite. A test fails if any such route is not exercised, or succeeds without leaving an audit entry.
- A route that names a tenant answers 404 when the caller asks for another tenant's thing. `apps/control-plane/src/tenant-404.test.ts` reads every route from the API's description and calls it with the other tenant's identifiers, as each kind of caller. A new route is in that test, or it is in the test's `UNCOVERED` list with the reason. If the test cannot fill the route's address, add what the route needs to the seed in `apps/control-plane/src/testing-seed.ts`. A failure prints its seed. Set `TENANT_404_SEED` and `TENANT_404_RUNS` to run it again.

## The two contracts

The control plane knows nothing about TypeScript. It depends on the manifest format in `schemas/` and the worker protocol in `docs/contracts/worker-protocol.md`.

- A third contract, of the same standing, is the tenant export format in `docs/contracts/tenant-export.md`.
- What each bundle format adds, and what a reader and a writer owe each other, is in `docs/contracts/bundle.md`.
- The control plane never imports or runs a tenant's code. Only the CLI (at build time) and the worker do.
- A change to a kind's schema, the bundle format or a worker route is a change to a contract. Update the schema or the protocol document in the same commit, and keep old bundles and old workers working.
- The execution tests build bundles by hand and speak the protocol over plain HTTP on purpose. Keep them free of the SDK.

## Boundaries

Each part of the codebase imports only from the parts below it. `scripts/boundaries.test.mjs` reads the imports of every source file and checks these rules on every pull request. Tests and type-only imports count too.

1. Only `packages/db` imports `pg`, `pg-pool`, `pg-boss` or `kysely`. Biome also shows this rule in the editor.
2. The console (`apps/console`) does not import the control plane, `@volvel/worker`, `@volvel/db`, `@volvel/compose`, `@volvel/nodes`, `@volvel/assistant`, or a package's `dist`. The console calls the public API.
3. The worker (`packages/worker`) does not import the control plane, `@volvel/db`, `@volvel/compose`, `@volvel/cli`, `@volvel/ui` or `@volvel/app`. It talks to the control plane through the worker protocol.
4. `packages/db` imports no other package of the workspace.
5. The packages that tenants install (`@volvel/sdk`, `@volvel/widgets`, `@volvel/widget-frame`, `@volvel/app` and `@volvel/markup`) do not import `@volvel/manifest`, the control plane, the worker, `@volvel/db`, `@volvel/compose`, `@volvel/cli` or the console.
6. The control plane does not import `examples/`, `@volvel/app`, `@volvel/screens`, `@volvel/ui`, `@volvel/widgets-core`, `@volvel/widgets-labs`, `@volvel/widget-frame`, `@volvel/cli` or the console. It can import `@volvel/compose`, because compiling is not executing (decision 0001). It can also import `@volvel/worker` and `@volvel/sdk`.
7. `packages/ui` and `packages/screens` do not import the control plane or `@volvel/db`.
8. The control plane's kernel (`src/kernel`) does not import its routes (`src/routes`). A type or a helper that both use goes in the kernel.
9. No two packages import each other, directly or through other packages. Tests are not counted for this rule.

A package also lists in its `package.json` each package of the workspace that it imports. When the test fails, its message names the rule, where the rule comes from, and what to do. A place that has a reason to cross a line goes in `ALLOWED` in the test, with the reason. When an entry of `ALLOWED` matches no import, the test fails. So the list can only get shorter.

## Runs

- A run started by a person or an API key is audited. A run started by a schedule or a webhook is recorded on the run itself.
- Delivery is at-least-once. Anything that reacts to a run must be safe to see it twice.
- **A new way to start a run or to land something says what a repeat does, and gets a property test.** A sender that hears no answer sends again, and the first request can still be under way or be done. State in the code what the second one gets. Then add a case to the property test that is nearest: `repeated-starts`, `landing`, `model-runs-twice` or `deploy-twice` (`.property.test.ts`, in `apps/control-plane/src/`). The test sends copies at the same moment, and loses the answer to a commit with `loseAnswers` from `@volvel/db/testing`.
- Volvel must not write a secret value or a credential to a log line, a run record or an audit entry. One exception is a value that the tenant's own code returns, passes between steps or writes into a file. Volvel stores that value as it was given, keeps it in the tenant's export, and masks it when it shows it. `secret-canaries.test.ts` checks this. It gives each kind of secret a random value of its own and uses the platform with them. Then it looks for each value in every table, log line, answer, stored object, mail and export file, also when the value is encoded. A value may be found only at a place in its `ALLOWED` list, and each place there has its reason. When the test finds a value, keep the value out of that place, or mask it with `kernel/execution/redact.ts`. `execution.test.ts` checks runs, run logs and the audit log too.
- **A new state of a task, or a new way to change one, is added to its model.** `tasks-model.property.test.ts` in `apps/control-plane/src/` does generated sequences of acts to the tasks, with eight workers at once, and holds the tables to the rules after each group. Add the act and the rule there. A rule that does not hold today stands in its `KNOWN` list with the number of its issue.

## Flows

- A flow is data. The engine reads nodes, edges and expressions from the manifest and nothing else.
- Advancing a flow run must stay safe to repeat. It acts only on what the tables say, inside one transaction, under the lock for that flow run. Never keep flow state in memory.
- Anything that can make a flow run ready to move must be findable by the sweep in `advanceDueFlows`. A direct call to advance is an optimization, never the only way.
- Expressions are CEL and are only ever evaluated through the sandbox in `kernel/flows/expressions.ts`. Never evaluate one in the main thread, and do not add custom functions: the language must stay the published one.
- Large data does not go through flow state. A step's output over the size limit is stored as a file, and expressions see a note in its place.

## Tenant data

- A deploy never drops a table or a column. What leaves a definition is retired. The purge route is the only code that may drop tenant data, and it must stay explicit and audited.
- No route, and no worker call, accepts SQL. Every statement on tenant data is built from names checked against the catalog (or, for an external source, against what the source reports) and from bound values. Row-level security guards against our own mistakes. It does not contain an injection.
- Everything that reads or writes rows of a workspace table goes through `withData` in `kernel/data/rows.ts`, which switches to the restricted database role and states who is asking. Never query a workspace table on the platform's own role outside the code that changes its structure.
- A table change must be worked out by the pure planner in `kernel/data/plan.ts` and tested there without a database. Applying a plan must stay inside the deploy's transaction.
- The platform never changes the structure of an external data source.
- A new source connector, or a new type in a type map, joins `apps/control-plane/src/source-engines.property.test.ts`. It makes the same table in every kind of database and checks that the rows are the same, however they are read. Only a note of the type map allows a difference.
- Reads and writes of rows are not audited one by one. Changes to definitions, bindings and purges are.

## Tenancy and portability

- A new table that holds anything of a tenant's goes in the list in `kernel/tenancy/tables.ts`, in the place its foreign keys allow, with a decision on whether an export carries it. A test fails until it is there. Deleting, exporting and importing a tenant all work from that list.
- An export must stay readable. A change to what it contains or how is a change to `docs/contracts/tenant-export.md`, and a format that old files do not fit is a new format version.
- Anything a workspace can start by itself must respect `triggers_paused`. A clone and an imported tenant rely on it.
- A tenant's custom tables and their catalog may be in another database. Reach them through `kernel.data`, never through `kernel.db`. Inside a write, use `kernel.data.within(trx, tenantId)`, so that the change commits with the rest.
- The catalog exists in two places: the platform's migrations and the bootstrap in `packages/db/src/datastore.ts`. Change both. A test holds them to each other.
- A migration must work on a database from any earlier release, with data in it. `upgrade.suite.ts` (run by `upgrade-1.test.ts` to `upgrade-6.test.ts`) tries every level. If a migration needs rows to look a certain way, it makes them so itself.
- Raising `OLDEST_SUPPORTED_BUNDLE_CORE` strands tenants' deployed bundles. It is the owner's decision and needs a deprecation period.

## Interface

- The console and client apps use components from `packages/ui`. Do not style with raw colors or sizes: use the theme tokens, through the Tailwind utilities generated from them.
- The interface runs on React. The console, the kit and tenant apps share one copy of it. Keep the kit small: tenant apps ship everything it imports.
- The console calls only the public API.
- An app calls only the public API too, through `@volvel/app`. If an app needs something the API lacks, the API grows.

## The polish gate

- A change to anything a person sees is not done until the **Polish gate** of its pull request is answered: the seven steps of [the gate](docs/engineering/milestone-polish-quality-gate.md), checked against [the rules POLISH-001 to 015](docs/engineering/polish-prevention-rules.md), with a browser walk on a throwaway instance seeded with `examples/fernhill`.
- A fix goes in the shared piece, not only where the symptom was seen, and lists the other places that use it (POLISH-013).
- `apps/console/src/enforce.test.ts` fails on a navigation section that `e2e/polish-setup.ts` neither measures nor lists in `NOT_MEASURED`. More guards from the gate come with the fixes that make them pass.

## Apps, end users and addresses

- What a request may reach depends on the address it came to. Ask `kernel.hosts.place(request)`. Never compare the `Host` header yourself, and never accept a member's console session anywhere but the instance's own address.
- Callers are resolved in one place, `resolvePrincipal`. A new way to be signed in goes there.
- An end user, and a member signed in at an app's address, hold only what apps use. The list is `APP_FACING` in `kernel/authorize.ts`. Adding a kind to it gives it to every portal user who is bound widely enough: do it on purpose.
- A route declared `signedIn` is a member's own account. It is refused to app sign-ins. A new route that acts on the member behind a session must do the same.
- Everything outside `/api` that is not the console is served by `kernel/apps/front.ts`, before routing. An app's page gets its content security policy there. Do not serve tenant-supplied bytes from a route of your own.
- The platform's own pages for apps carry no script. Keep it so: their policy allows none.
- A theme value is written into a stylesheet. It is checked by `isThemeValue` when stored and again when written. Do not loosen the pattern without thinking through what it could then load.
- An app's files are developer code, like a script. They are named by checksum and never change, so they may be cached, but only for the person they were served to.
- Tables for end users go in `kernel/tenancy/tables.ts` like any other. Sign-ins and one-time links never travel in an export.
- The control plane never builds an app. The CLI does, with the tenant repository's own tools.

## Resource kinds

A new kind is one `register` call on the kind registry with a JSON Schema for its body. If adding a kind seems to need a change to permissions, audit or sync, stop: the envelope is missing something, and that is a spec question.

## Code style

Biome formats and lints. TypeScript is strict. Tests use a real Postgres, not a mock.
