---
"@volvel/sdk": minor
---

### For operators

- **Figures for each tenant, and a reason when runs wait.** The instance counts, every five minutes
  and for each tenant:
  - runs started and how they ended, telling a script's failure apart from a time limit and from a
    worker that stopped answering;
  - how long runs waited, and the memory scripts held;
  - API requests and their time, and the rows a tenant's data calls returned;
  - refused requests and webhook calls;
  - **why runs waited**: no free run slot, the tenant's fair share of a machine, the memory floor, a
    workspace's limit, no worker connected, or workers busy with other scripts.

  Before, all of these waits looked the same. Figures are kept 90 days, set with
  `RETENTION_FIGURES_DAYS` or for one tenant on its retention screen.
- **A figures dashboard on Instance health.** It shows runs, failures, waits and their reasons,
  requests and refusals, over the last day, week or month, with a row for each tenant. It uses the
  same chart, stat and table widgets as any dashboard. Operators see every tenant's figures without
  an access grant: they are counts and times, never rows, inputs or outputs.
- **Health that says what to do.** `GET /api/v1/instance/health` reports whether the instance is
  well: its database, object store, workers, runs waiting, late background work, and the tenants
  that are not well. Each reason is a sentence you can act on. `/api/v1/readyz` is unchanged: it
  says whether this replica can serve.
- **`GET /api/v1/instance/figures`** gives every tenant's figures, by tenant, to an operator's key.

### For tenant developers

- **Your tenant's figures and health.** The tenant overview has the same dashboard for your tenant,
  with a row for each workspace. `GET /api/v1/tenants/{t}/figures` and
  `GET /api/v1/tenants/{t}/health` give the same through the API, and the MCP tools `get_figures`
  and `get_health` give them to an agent. They need the new permission `figures:read`, which a
  tenant admin and every role with `*:read` hold.
- **Figures on your own dashboards.** A dashboard widget can read figures as a data source:
  `{ figures: { names: ["runs.ended", "queue_wait.avg_ms"], every: "hour" } }`. Bind a date range
  filter to choose the period.
- **Charts name each series by its column's label**, wrap their legend onto more lines rather than
  cutting it off, and label periods shorter than a day by the hour.
