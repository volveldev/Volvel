# Fact-check record: console/how-to/queries/connect-a-mysql-or-sql-server-database

Checked by: writer, 2026-12-08 (#602).

Code as of commit `e9f99200` (branch `feat/602-fernhill-sources`, on `main` after #639 and #640). `SC` = `packages/manifest/src/source-connectors.ts`, `SF` = `apps/console/src/kit/SourceForm.tsx`, `SW` = `packages/manifest/src/source-words.ts`, `SWS` = `packages/manifest/src/source-words-sqlserver.ts`, `Data` = `apps/console/src/screens/Data.tsx`, `CLI` = `packages/cli/src/source-bindings.ts`. "writer, run" means seen on the walk instance (localhost:8602, Fernhill seeded by `examples/fernhill/setup/setup.mjs` at this commit), "writer, code" read from the code only.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Steps as run | runs/console/how-to/queries/connect-a-mysql-or-sql-server-database.md | writer, run | holds |
| MySQL 8.4 and later; SQL Server 2017 and later | SC:214, SC:281 | writer, code | holds |
| Always encrypted: `tls` is `encrypt` or `verify`, no plain choice | SC:212, SC:279 | writer, code | holds |
| Default ports 3306 and 1433; `dbo`; MySQL database is the schema | SC:198, SC:220; data-sources reference (checked by #636) | writer, code | holds |
| Form's first line "Volvel reads MySQL sources and does not write to them. Extracts, browsing, widgets and the assistant read it; nothing writes to it." | SF:114, SC:306 | writer, run (`e2e/sources-engines.spec.ts`) | holds |
| Labels **Check the server's certificate**, **Sign in with**, **Reached by**, **This instance**, **Worker pool** | SF:580, SF:475, SF:448, SF:453, SF:465 | writer, code | holds |
| Sign-in choices and the Azure identity only under Workers only | SF:235, SF:495; reference `data-sources.md` "Sign in with" | writer, code | holds |
| A table's note "Volvel reads MySQL sources and does not write to them. Its rows are shown here, not changed." | Data:4322; `Data.test.tsx:678` | writer, run | holds |
| Fernhill's `vetsupply.data_source.yaml` as quoted | `examples/fernhill/platform/vetsupply.data_source.yaml` | writer, code | holds |
| Read-only grants (`SELECT, SHOW VIEW`; `db_datareader`) | `examples/fernhill/setup/vetsupply.mjs`, `examples/fernhill/setup/lab.mjs` (`makeLab`) | writer, run (seed) | holds |
| Snapshot line `ALTER DATABASE … SET ALLOW_SNAPSHOT_ISOLATION ON` | SWS:128 | writer, code | holds |
| Refusals quoted under "If it does not work" | SW:112, SW:122, SW:128, SW:134; SWS:171, SWS:188, SWS:198, SWS:200, SWS:209 | writer, code | holds |
| `volvel sources bind` flags per kind, `--sign-in`, `--entra-tenant`, `--client-id` | CLI:133-134 and the flags reference | writer, code | holds |
| Entra: the database must know the principal (`CREATE USER … FROM EXTERNAL PROVIDER`) | reference `data-sources.md`, `SWS` | writer, code | holds; not run (no Azure tenant here) |
