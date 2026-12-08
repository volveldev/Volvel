# Fact-check record: console/reference/queries/data-source-kinds-and-types

Checked by: writer, 2026-12-08 (#602).

Code as of commit `e9f99200` (branch `feat/602-fernhill-sources`). `SC` = `packages/manifest/src/source-connectors.ts`, `ST` = `packages/manifest/src/source-types.ts`, `STM` = `packages/manifest/src/source-types-mysql.ts`, `STS` = `packages/manifest/src/source-types-sqlserver.ts`, `XR` = `apps/control-plane/src/kernel/data/extract-run.ts`, `SWS` = `packages/manifest/src/source-words-sqlserver.ts`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Kinds, connector names and versions | SC:175-192, SC:198-214, SC:220-281 | writer, code | holds |
| MySQL and SQL Server not written, `409 source_read_only` | `apps/control-plane/src/kernel/data/dialect.ts:240` | writer, code | holds |
| A source reached by workers only is read-only | `apps/control-plane/src/kernel/data/source-reach.ts:103` | writer, code | holds |
| Binding settings per kind (ports, lengths, `schema`, `signIn`, `ssl`, `tls`) | SC config schemas; `data-sources.md` fields (checked by #636) | writer, code | holds |
| `reach` and `pool`, pool's order (binding, `worker:`, default) | `routes/sources.ts` binding schema; `data-sources.md` "Worker pool" | writer, code | holds |
| The type map, every row | ST:118-188 (Postgres), STM `mysqlColumnType`, STS `sqlserverColumnType` | writer, code | holds |
| The deploy review's notes | ST `sourceTypeLine` | writer, code | holds |
| **Time zone of <column>** offered for each time without a zone, of every kind | `apps/console/src/pipelines/ExtractEditor.tsx` (`column.zone`), `apps/control-plane/src/routes/source-reads.ts` (`zone`); `ModelEditor.test.tsx` "a MySQL datetime and a SQL Server datetime2 are offered a time zone" | writer, run (`e2e/pipelines-sources.spec.ts` names Chicago and Los Angeles) | holds after the fix in #602 |
| One moment per kind; `isolation` values | ADR 0023 §5; XR:53, XR:428-436 | writer, code | holds |
| The SQL Server note words | SWS:128 | writer, code | holds |
