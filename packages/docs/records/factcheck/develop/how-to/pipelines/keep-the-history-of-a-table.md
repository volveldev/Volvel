# Fact-check record: develop/how-to/pipelines/keep-the-history-of-a-table.md

Lines are current at commit `80398e30`. Written and checked by the writer, from the code and the run, on 2026-12-06. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `writeMode: history` adds `valid_from`, `valid_to`, `is_current` | `packages/manifest/src/kinds.ts:1674-1685,1927-1952`; run | writer, 2026-12-06 | holds |
| `mergeKey` may not be empty; a key given twice fails and is named | `.changeset/pipelines-523.md`; `apps/control-plane/src/kernel/data/model-run.ts` (repeated keys) | writer, 2026-12-06 | holds |
| `track` opens versions; other columns change in place; left out, every column but the key | `packages/manifest/src/kinds.ts:1944`; `apps/control-plane/src/kernel/data/model-run.ts:882-886` | writer, 2026-12-06 | holds |
| `at` dates a change; a change before the current version fails, naming the key | `.changeset/pipelines-523.md`; `packages/manifest/src/kinds.ts:1927-1950` | writer, 2026-12-06 | holds |
| `gone: close` (default) or `keep` on a run that reads every row | `packages/manifest/src/kinds.ts:1684-1685,1949`; `apps/control-plane/src/kernel/data/model-run.ts:891` | writer, 2026-12-06 | holds |
| Tests look at current rows; `unique` at current rows | `.changeset/pipelines-523.md` | writer, 2026-12-06 | holds |
| The review line for a new history | run | writer, 2026-12-06 | holds |
| First run `3 inserted`; after the change `1 inserted`; `--json` has `closed: 1` | run | writer, 2026-12-06 | holds |
| The table shown: the closed and the current versions of Hilltop | run | writer, 2026-12-06 | holds |
| The console opens a history's rows on **Current versions only**, and says how many are current and closed | `.changeset/pipelines-528.md`; `apps/console/src/pipelines/DerivedTable.tsx` | writer, 2026-12-06 | holds |
| An incremental history never closes a key outside its window; a full refresh writes history | `.changeset/pipelines-523.md`; `packages/manifest/src/kinds.ts:1949` | writer, 2026-12-06 | holds |
| A merge can become a history; a history with closed versions cannot become a merge | `.changeset/pipelines-523.md`; `apps/control-plane/src/kernel/data/model-review.ts` | writer, 2026-12-06 | holds |
| A history is never partitioned | `packages/manifest/src/kinds.ts:1979`; `.changeset/pipelines-525.md` | writer, 2026-12-06 | holds |
