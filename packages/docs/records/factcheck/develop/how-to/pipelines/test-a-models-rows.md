# Fact-check record: develop/how-to/pipelines/test-a-models-rows.md

Lines are current at the branch of #629, on commit `28ec096a` with its changes. Written and checked by the writer, from the code and the run, on 2026-12-07. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A test of `type: sql` has `name` (required, small letters, digits and `_`), `description` and `sql` | `packages/manifest/src/kinds.ts:2187-2219` | writer, 2026-12-07 | holds |
| `this` is the rows the run is writing; the test passes when its SELECT gives none | `packages/manifest/src/kinds.ts:1704`; `apps/control-plane/src/kernel/data/model-run.ts:1717-1760`; `apps/control-plane/src/model-runs.test.ts` ("a rule in SQL") | writer, 2026-12-07 | holds |
| No other test of the model may have its name: "Two tests are called …" | `packages/sql/src/models.ts:476` | writer, 2026-12-07 | holds |
| `volvel build` checks it as a model's SQL, on the file's line and column; the "visitz" refusal text | `packages/sql/src/models.ts:464-530`; `packages/manifest/src/files.ts:240-250`; run | writer, 2026-12-07 | holds |
| The deploy review's lines for a changed test | run | writer, 2026-12-07 | holds |
| The deploy asks Postgres to describe the test: "Postgres cannot run the test …" | `apps/control-plane/src/kernel/data/derived.ts:309-350` | writer, 2026-12-07 | holds |
| A failing test fails the run as `tests failed`, nothing is kept, the sentence `The test "…" found N rows that break its rule: …` | `apps/control-plane/src/kernel/data/model-run.ts:1681` and the `tests_failed` throw; run | writer, 2026-12-07 | holds |
| `volvel run` prints the name, the description, the count and the first rows, 20 at most, as `name=value`; exits 1 | `packages/cli/src/model-run.ts:54-80`; `packages/manifest/src/kinds.ts:1707`; run | writer, 2026-12-07 | holds |
| The run's page: the name, what it means, **Failed** with the count, **The rule's SQL**, the first 20 rows in the SELECT's columns' order | `apps/console/src/pipelines/DerivedTable.tsx:540-660`; walk | writer, 2026-12-07 | holds |
| The console: **Add a test**, **A rule in SQL**, **Name**, **What it means**, **SQL** in the models' SQL editor, marked while typing | `apps/console/src/pipelines/ModelSettings.tsx:108,1529-1600`; walk | writer, 2026-12-07 | holds |
| In the editor Tab indents; Ctrl+M and then Tab moves on | `apps/console/src/editor/CodeEditor.tsx:603`; walk | writer, 2026-12-07 | holds |
| On an incremental or partitioned model `this` is the window's rows (6 rows of June 2023 in the run); on an append or a merge the rows added or changed | `apps/control-plane/src/kernel/data/model-run.ts:1520-1525,1717-1725`; `apps/control-plane/src/model-runs.test.ts` ("sees only the rows the run wrote"); run | writer, 2026-12-07 | holds |
| `--full-refresh` reads and writes every row, so the test sees the whole table | `apps/control-plane/src/kernel/data/model-run.ts` (`prepare`: a full refresh replaces, `whole` when not windowed) | writer, 2026-12-07 | holds |
| The refusals: "Only SELECT is allowed. A test's SQL reads, and changes nothing.", the function refusal, "There is no table …", "A SQL test reads `this` …", "… not by the model's path …" | `packages/sql/src/models.ts:483-525`; `packages/sql/src/models.test.ts` ("a rule in SQL") | writer, 2026-12-07 | holds |
