# Fact-check record: console/how-to/queries/read-a-source-only-workers-reach

Checked by: writer, 2026-12-08 (#602).

Code as of commit `e9f99200` (branch `feat/602-fernhill-sources`). `SF` = `apps/console/src/kit/SourceForm.tsx`, `CR` = `packages/manifest/src/connector-readers.ts`, `SR` = `apps/control-plane/src/kernel/data/source-reach.ts`, `CLI` = `packages/cli/src/source-bindings.ts`, `setup` = `examples/fernhill/setup/setup.mjs`. Decision 0024 is the design.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Steps as run | runs/console/how-to/queries/read-a-source-only-workers-reach.md | writer, run | holds |
| A credential with a pool; the worker's image `volvel/worker`, outbound only | `run-a-standalone-worker.md` (checked); `Dockerfile` target `worker`; setup (lab step) | writer, run | holds |
| Workers page "reads MySQL, PostgreSQL, SQL Server"; older than 0.12 reads PostgreSQL only | `administer/reference/screens/workers.md`; CR:10 | writer, code | holds |
| `worker:` on the declaration; the binding's pool overrides it | `examples/fernhill/platform/lab.data_source.yaml`; `kinds.ts:2395` | writer, run | holds |
| **Reached by**, **Workers only** and its hint; **Worker pool** | SF:448-465 | writer, code | holds |
| The lab known by a name only the worker resolves | setup (`--add-host lab.riverside-clinic.internal`) | writer, run | holds |
| The source page's lines over the tables and rows | `data-sources.md` "A source reached by workers only"; `e2e/source-workers.spec.ts` | writer, run | holds |
| Rows, **Test**, health, widgets and the assistant go through the worker; read-only, `source_read_only` | SR:103; ADR 0001 row 126 | writer, code | holds |
| `data_source.served` each time a worker is given the password | `data-sources.md` "Permissions" (checked by #621) | writer, code | holds |
| `--reach workers --pool` on `volvel sources bind` | CLI:133-134, CLI:451-453 | writer, code | holds |
| The refusals quoted | `data-sources.md` states table; CR:18 (`noSourceReaderWords`) | writer, code | holds |
