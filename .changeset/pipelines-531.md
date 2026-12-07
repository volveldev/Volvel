---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant drafts every kind of model.** Ask it to copy a table of a data source, nightly,
  by a column that changes, and it drafts an extract: the source's table, its key, the column it
  reads new rows by, and a schedule. Ask it to land an API's JSON and flatten it, and it drafts a
  code model that keeps each answer whole and a SQL model that flattens it. Ask it to keep the
  history of something, and it drafts a history model. Making a model incremental, or cutting its
  table into partitions by day, week or month with how much to keep, changes only those settings,
  not the rest. As before, it saves drafts and never deploys: its card says
  where the rows come from, how they are written, the column it reads new rows by, and the
  schedule it starts once deployed.
- **A code model's draft asks what a script's does.** The person needs `code:write`, and the
  tenant must allow code written in the console. Its card shows the YAML and the code, as the
  repository keeps them.
- **The assistant backfills a range.** "Rerun March for the revenue model" asks on a card that
  says first how many slices and which models will run, and how many model runs that makes, then
  starts one backfill from the assistant. In Auto it starts by itself only when a tenant admin
  listed every model it runs, as any other run of models. A model that cannot be backfilled, or a
  range with too many slices, is refused before the card, in the same words as the CLI.
- **Where a table's numbers start.** Asked where a number comes from, the assistant follows the
  models back to an extract's data source, or to the connections a code model uses, names it,
  and stops there: it reads no rows of a source unless the person asks.
