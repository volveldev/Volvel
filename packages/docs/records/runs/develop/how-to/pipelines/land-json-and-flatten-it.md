# Run log: develop/how-to/pipelines/land-json-and-flatten-it.md

- Instance, CLI, tenant and repository as in [copy-a-data-source-table](copy-a-data-source-table.md): http://localhost:8532 at commit `80398e30`, `--tenant docs-ingest --workspace dev` in place of `--tenant fernhill --workspace sandbox`, the repository `examples/fernhill/.platform/docs-run`. The workspace's connection `supplier` was bound to the shared stand-ins at `http://127.0.0.1:4020/vetsupply` with VetSupply's token, as the seed binds it. A worker started beside the instance (`MANAGED_WORKERS=process`) ran the code.
- The three files are copies of Fernhill's `platform/supplies/` files. The page's YAML of `order_lines` leaves out the column notes and the `accepted_values` test; its code leaves out the count it logs.

## The steps as followed

1. Copied `vetsupply_orders.model.yaml`, `vetsupply_orders.model.ts` and `order_lines.model.yaml`. `volvel build` listed both models, exit 0.
2. `volvel deploy`: `2 created`; the review said the code model "merges rows at each run on `order_id`" and is read by `supplies/order_lines`.
3. `volvel run supplies/vetsupply_orders --downstream`: the four lines the page shows (`185 inserted`, `377 inserted`, `Succeeded.`), exit 0.
4. A failed cast: a third model, `supplies/order_qty`, with `(o.payload ->> 'account')::integer`. Its run: `failed. Postgres refused the write: invalid input syntax for type integer: "FERNHILL-NORTHSIDE". Nothing was written.`, exit 1.
5. The query on the page, sent to `POST …/models/preview` as the operator admin: it answered the orders `VSD-800000`, `VSD-800001` (`FERNHILL-NORTHSIDE`) and `VSD-800002` (`FERNHILL-RIVERSIDE`). The regular expression operator `~` was accepted.
6. A code model yielding `{ id: "A-2", note: "a\u0000b" }` with `raw({ key: "order_id", from: "id" })`: `failed. A value the run gave does not fit its column (chunk 1, line 1): unsupported Unicode escape sequence. Nothing was written.`, exit 1.
7. Both test models removed (`volvel deploy --allow-delete …`).

## The page got wrong (and was corrected)

- Issue #532's note said the `\u0000` failure names "the row and column"; the run names the chunk and the line. The page quotes the run.
- The SQL editor offered only tables after `from` and `join`, so `jsonb_to_recordset` was not offered where it is written. Fixed in this pull request (`apps/console/src/editor/monaco.ts`: after `from`, `join` and `lateral`, the functions that give rows follow the tables). The page says so.

## Not run

- An item that is not an object or has no `id`: read from `packages/sdk/src/index.ts:895-913`.
- A run with no worker: read from `.changeset/pipelines-517.md` and `apps/control-plane/src/kernel/execution/tasks.ts`.
- The console's code model editor (#526) was not walked for this page; it is walked for the pull request.
