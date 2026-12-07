Throwaway measurements for #583 (decision 0024). Never to be merged.

- `db.mjs` makes the source database (1,000,000 rows) and its read-only role, and drops them.
- `setup.mjs` binds Fernhill's `old-records` in the sandbox to it; `rebind.mjs host:port` moves it.
- `measure.mjs <label> [n]` times direct reads and reads through a worker (the preview task).
- `cold.mjs`, `busy.mjs` + `waitrun.mjs`, `load.mjs <people> <seconds> <paceMs>`: the other rows of the table.
- `steps.mjs` times the reader's import, connect and SELECT in one process.
- `netem.Dockerfile`: node 24 with `tc`, for the worker 50 ms from the control plane.

The prototype itself is the subpath `@volvel/manifest/source-words` and the reader importing from it.
