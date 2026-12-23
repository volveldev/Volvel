---
"@volvel/sdk": patch
---

### For operators

- **Volvel notices within a minute that the network lost a database connection.** A firewall or a
  machine that fails can drop a connection and tell nobody. Before, a model run that waited for its
  database then stayed **Running** for hours, and Postgres kept the locks on its table. Now the run
  ends, and Postgres releases the locks. If the connection was lost while Volvel sent a
  statement, the run ends 30 seconds after `MODEL_STATEMENT_TIMEOUT_MS`. A slow run on a good
  connection is not stopped.
