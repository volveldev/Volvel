---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant reads your workspace, as you may.** Ask "which orders from yesterday are still open?", "why did last night's import fail?" or "what is waiting for my approval?" and it reads the answer with new tools: `list_resources` and `read_resource` (a definition as `volvel pull` writes it, and its draft's beside it), `list_tables` and `describe_table`, `read_rows` and `count_rows`, `list_runs`, `read_run`, `list_flow_runs` and `read_flow_run`. They only read, so they run without a card. Each reads through the same code as the API: your permissions, the table's row policy and the same filter as `GET …/rows/<table>`. It may name another workspace of the tenant by its slug, and reads it only as you may.
- **What it reads is bounded and masked.** `read_rows` reads at most 50 rows, 20 unless asked for more, and says when more were left out; "how many…" is answered with `count_rows`, without reading rows. A file column gives the file's name, never its contents. A value under a secret-named key, and anything a run was given as a secret, shows as `[redacted]` in rows, run inputs, outputs and logs, your own runs included. No answer is larger than 100 KB.
- **A refusal says what you lack.** "You may not read rows of `orders`: that needs `data:read`." Someone who may not read every run is shown the runs they started. SQL, external data sources' tables, secrets' values and the audit log are not read by the assistant.
