---
title: Choose how a model updates
description: Choose how each run of a model writes its table, from five options, read what the next run will read, and say how its rows are stored.
subjects: [pipelines, models]
since: "0.12"
---

## Choose how a model updates

By the end you will have told a model how each run writes its table, and you will have read what its next run reads before you deploy. The example is `revenue/paid_by_clinic`, from [Write a model in the console](write-a-model-in-the-console): it starts out rebuilding its whole table, and you will make it update the row of a clinic that has one.

## Before you start

- A model of your own in a dev workspace, open in its editor. A model kept in the repository shows the same popover read only, with **Take over…** (see [Take over a repository model](take-over-a-repository-model)).
- `resource:write` to change it, and `deployment:write` to deploy the change. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- To know what each mode does to the rows, read [How pipelines work](../../explanation/pipelines/how-pipelines-work#how-a-run-writes).

## Open the popover

:::steps
1. In the rail beside the SQL, find **How it updates**. It is one sentence: "Rebuilds the whole table." Under it, what each run reads: "Reads every row of its inputs each run. Not stored by date."
2. Press the sentence, or the pencil beside it. The popover **How each run updates its table** opens beside the rail. Below 1,280 px it is a sheet, and on a phone it fills the screen.
:::

::screenshot{name=console/model-how-it-updates alt="The How each run updates its table popover with its five options, the live line on top and the keys it writes at the foot."}

## Pick an option

At the top, the live line says what the next run reads, from the values on screen and what the last run kept. Each option below it is a card; pressing one opens its fields.

| Option | What a run does | What it writes |
| --- | --- | --- |
| **Rebuild the whole table** | "Every run replaces every row." | `writeMode: replace` |
| **Add new rows** | "Adds the rows its SELECT gives to the rows it has. Never changes a row." | `writeMode: append` |
| **Rewrite recent days** | "Replaces the rows of the last few days, for rows that arrive late or change." | `writeMode: replace`, `incremental`, and `partition` and `keep` if you store it by a date |
| **Update rows by key** | "Adds new keys and changes rows whose key it has." | `writeMode: merge`, `mergeKey` |
| **Keep every version** | "When a key's row changes, closes the old one and adds the new one." | `writeMode: history`, `mergeKey`, `history` |

:::steps
1. Press **Update rows by key**. Its **Key** shows the columns the SELECT gives as buttons: `clinic`, `paid_invoices` and `paid_cents`. The key is the columns that say which row a row is.
2. Press `clinic`. The live line says "The next run reads every row of its inputs." Until you pick a key, the popover says "A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`."
3. Leave **Each run reads** on **Every row**. Press **Done**. The rail now says "Updates rows by clinic."
:::

Each run now changes the row of a clinic that has one, and adds one that does not. The change takes effect on the next run. Old rows are not rewritten by the change; a [backfill](backfill-months) does that.

## Read only what changed

Two options read fewer rows than the whole inputs. Both need a date or a time column in the SELECT.

:::steps
1. For **Rewrite recent days**, choose **By**: the column that dates a row. Only date and time columns are offered; the others are listed as, for example, "clinic · text, needs a date". Then set **Look back**: a number, and its unit (days or weeks for a date, and hours or minutes for a time). Each run replaces the rows of the last few days.
2. For **Update rows by key**, set **Each run reads** to **Only rows newer than…**, then choose **By** and **Look back** the same way.
3. Read the live line. For Fernhill's `vetbase/daily_visits`, which is **Rewrite recent days** by `day` with a look back of 2 days, stored by month, it says "The next run rewrites Jun 1, 2023 to now: the whole month that holds Jun 27, 2023, 2 days before the newest day it has, Jun 29, 2023. Older months stay." A model no run has read by its column says "The first run reads every row."
:::

## Store it by a day, week or month

**Store by** is in **Rewrite recent days**, and in **Update rows by key** once it reads by a date or a time. Before that it says "Pick Rewrite recent days or a By column first."

:::steps
1. Choose **Nothing**, **Day**, **Week** or **Month**. The table is kept in parts of that size, and a run rewrites whole parts. There is no year. The parts are in UTC: the popover says "Partitions are months in UTC."
2. With one chosen, **Delete *months* older than** is offered, and off by default. Set it to drop parts older than that. It writes `keep`.
3. Press **Done**.
:::

## Keep every version

**Keep every version** is for a table that holds how a row used to be.

:::steps
1. Press **Keep every version** and pick the **Key**.
2. Under **Opens a version when these change**, pick the columns whose change opens a new version. Left empty, any column but the key does.
3. Choose **Dated by**: "The time of each run", or a column. Choose **A key no longer given**: **Close its version** or **Keep it current**.
4. Volvel adds `valid_from`, `valid_to` and `is_current` to every row.
:::

When you move from one option to another, the popover keeps what still applies, and says what it took out: "Took out its key clinic. Picking the option again puts it back."

## Deploy it

The change is a draft, saved on its own. Press **Deploy draft**, then **Deploy**. The review says what the change does to its derived table: rebuilt at the next run, or carried on with the rows it holds.

## The result

The rail says how the model updates in the sentence you chose. The next run writes that way, and the live line says which rows it reads. **File**, above the editor, shows the keys written.

## In the console and in the repository

The popover writes `writeMode`, `mergeKey`, `history`, `incremental`, `partition` and `keep` in the model's file. Its foot says "Writes writeMode · mergeKey · history · incremental · partition · keep". In the repository you write the same keys in `<path>.model.yaml`. Fernhill's `vetbase/daily_visits` rewrites the last 2 days by `day`, stored by month:

```yaml title=platform/vetbase/daily_visits.model.yaml
  writeMode: replace
  incremental:
    by: day
    lookback: 2 days
  partition: month
```

and `practice/clinic_hours` keeps every version of a clinic's opening hours:

```yaml title=platform/practice/clinic_hours.model.yaml
  writeMode: history
  mergeKey:
    - clinic
  history:
    track:
      - opens
      - closes
      - saturday_closes
```

A file whose keys none of the five options says, such as a merge that looks back hours on a date column, is shown as the file has it, with no option picked. Picking an option replaces it. Every key, and what each write mode does, is in [Models in detail](../../../develop/reference/pipelines/models-in-detail). To do the same from the repository, see [Make a model incremental](../../../develop/how-to/pipelines/make-a-model-incremental) and [Keep the history of a table](../../../develop/how-to/pipelines/keep-the-history-of-a-table). The popover's every part is in [The model editor](../../reference/screens/build/model-editor#how-each-run-updates-its-table).

## If it does not work

- **"A merge needs a key".** **Update rows by key** or **Keep every version** has no **Key**. Pick the columns.
- **The checks say the key names a column the SELECT does not give.** The key is a column of an earlier SELECT. Choose the key again, from the columns the popover lists.
- **A column is listed "needs a date".** **By** takes date and time columns only. Cast the column in the SQL, for example `...::date as day`, and it is offered.
- **The popover is read only.** The repository owns the model, the workspace is a production workspace, or you lack `resource:write`. The bar says which.
- **The table is not what you expected after a run.** A change takes effect on the next run, and does not rewrite old rows. Run a [backfill](backfill-months) over the days or months you want read again.
