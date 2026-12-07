# Fact-check record: console/explanation/pipelines/where-pipeline-rows-are-kept.md

Lines are current at commit `80398e30`. Written and checked by the writer on 2026-12-06, from decision 0022 (accepted by the owner on 2026-12-06) and the code. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Every model writes into a table of the workspace's Postgres database, the same kind of table as those people fill | `docs/adr/0013-a-derived-table-is-a-custom-table.md`; `apps/control-plane/src/kernel/data/derived.ts` | writer, 2026-12-06 | holds |
| An instance needs containers, Postgres and an object store; Postgres is the only service that keeps rows | `docs/master-spec.md:69,128`; `docs/adr/0022-the-lake-postgres-only-for-now.md` (Consequences) | writer, 2026-12-06 | holds |
| The measurement: Fernhill at 200 clinics over three years, 10,000,000 invoices and 50,000,000 visits; builds 9 to 20 times faster, a year of raw visits 10 to 20 times faster; derived-table reads 20 to 200 ms | `docs/adr/0022-the-lake-postgres-only-for-now.md` (Summary, What was measured) | writer, 2026-12-06 | holds |
| The three objections; a rule in a session variable undone by the tenant's SQL | `docs/adr/0022-the-lake-postgres-only-for-now.md` §1, "Also measured" | writer, 2026-12-06 | holds |
| 0.4 to 2.6 GB of memory; extensions shipped for offline; a runner of its own; workers do not reach the object store | ADR 0022 §2, §3 | writer, 2026-12-06 | holds |
| Under 200 ms, under two minutes against five, 2 to 7.5 seconds against 15 | ADR 0022 §4 | writer, 2026-12-06 | holds |
| Partitions halved a year's read | ADR 0022 (Summary 2: 4.1–5.0 s to 2.0 s) | writer, 2026-12-06 | holds |
| The five signs that reopen the question; `MODEL_ROWS_MOST` 1,000,000 | ADR 0022 §4; `apps/control-plane/src/config.ts` | writer, 2026-12-06 | holds |
