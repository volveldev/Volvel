# Fact-check record: develop/how-to/pipelines/land-json-and-flatten-it.md

Lines are current at commit `80398e30`. Written and checked by the writer, from the code and the run, on 2026-12-06. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A code model is `language: typescript` in `<path>.model.yaml` beside `<path>.model.ts`, whose default export yields rows and which exports `output` | `packages/manifest/src/kinds.ts:1792`; `examples/fernhill/platform/supplies/` | writer, 2026-12-06 | holds |
| `raw()` keeps each item whole in `payload` (json) and the time in `received_at`; `key`/`from` keeps the item's field as a text column | `packages/sdk/src/index.ts:886-918` | writer, 2026-12-06 | holds |
| A table has an `id` of its own, so the key takes another name; a SELECT naming `id` is refused | `packages/sql/src/models.ts` (reserved names); `packages/docs/content/develop/reference/pipelines/models-in-detail.md` | writer, 2026-12-06 | holds |
| `mergeKey: [order_id]` merges: a second run updates and adds | run of Fernhill's seed and `e2e/pipelines-json.spec.ts` | writer, 2026-12-06 | holds |
| `jsonb_to_recordset` with a typed column list, `cross join lateral`; `jsonb_array_elements` allowed | `packages/sql/src/allowed.ts`; `.changeset/pipelines-518.md`; run | writer, 2026-12-06 | holds |
| The SQL editor offers the functions that give rows after `from`, `join` and `lateral` | `apps/console/src/editor/monaco.ts` (`TABLE_NEXT`, `ROW_FUNCTIONS`) | writer, 2026-12-06 | holds |
| The run's output lines; 180 orders from the stand-in's start and those placed since | run; `examples/fernhill/README.md` (stand-ins) | writer, 2026-12-06 | holds |
| A failed cast: "Postgres refused the write: …" with the value; the table keeps its rows | run; `apps/control-plane/src/kernel/data/model-run.ts` | writer, 2026-12-06 | holds |
| The query that finds the rows, through Preview or the SQL editor | run (`POST …/models/preview`) | writer, 2026-12-06 | holds |
| `\u0000` in a json value fails the run with the quoted words | run | writer, 2026-12-06 | holds |
| An item that is not an object, or lacks the key, fails with its number and field | `packages/sdk/src/index.ts:895-913`; `.changeset/pipelines-518.md` | writer, 2026-12-06 | holds |
| **Waiting for a worker**, and failure after 10 minutes | `.changeset/pipelines-517.md`; `apps/control-plane/src/kernel/execution/tasks.ts` | writer, 2026-12-06 | holds |
| The run's page shows the code's log, the rows it gave, and where the code failed | `.changeset/pipelines-517.md`; `apps/console/src/pipelines/PipelineRunPage.tsx` | writer, 2026-12-06 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `supplies` is a pipeline of two models | `examples/fernhill/platform/supplies/` | writer (#686), 2026-12-10 | holds (prose only) |
