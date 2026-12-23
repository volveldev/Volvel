---
"@volvel/sdk": patch
---

### For tenant developers

- **`volvel run --full-refresh` asks before it replaces the rows of a model that adds rows.** This is a model whose `writeMode` is `append`. A full refresh writes its table again, and rows that the model no longer gives are deleted. In a terminal, the command now names each such model and its number of rows. Then it asks. `--yes` skips the question. Without a terminal, such as in CI, the run starts as before. The command first prints the same list as a warning on standard error.
