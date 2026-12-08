---
"@volvel/sdk": minor
---

### For tenant developers

- **Set up a data source from a terminal or CI.** `volvel sources bind <path>` sets where a data
  source points in a workspace, as Connect and Change do in the console: PostgreSQL, MySQL or SQL
  Server, each with its own settings, and `--reach workers --pool <name>` for a database only
  your workers reach. Run it again to change only the settings you give. `volvel sources test`
  tests it and exits 1 when it is not reached, or 5 when no worker of its pool is online.
  `volvel sources unbind` removes it, after saying which extracts copy it. Each takes `--json`.
- **A secret never goes on the command line.** A password, a client secret or a certificate is
  read from standard input (`--password-stdin`), a file (`--password-file`, `--certificate-file`),
  an environment variable `--password-env` names, or asked for at the terminal without being
  shown. It is never printed.

### For operators

- **Bind a client's database to a worker pool from a script.** With
  `volvel sources bind <path> --reach workers --pool <name>`, the source is read only by workers
  of that pool, read-only, and `volvel sources test` tells a CI job whether one of them reached it.
