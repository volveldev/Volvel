---
title: Describe a model's columns
description: Say what each column of a model's table holds, choose the column that stands for a row, make a column quick to look up, and attach a test to a column.
subjects: [pipelines, models]
since: "0.12"
---

## Describe a model's columns

By the end you will have said what each column of a model's table holds, chosen the column a row is shown as, and made a column quick to look up. The example is `revenue/paid_by_clinic`, from [Write a model in the console](write-a-model-in-the-console).

## Before you start

- A model of your own in a dev workspace, open in its editor, with its SQL checked. For the columns' types, press **Preview** once: before a preview the columns are the checked SQL's, or its table's as deployed, and the tab says "Preview to see each column's type."
- `resource:write` to change it. A workspace admin has it. See the [permissions reference](../../../administer/reference/permissions).

## Open the tab

:::steps
1. Under the SQL, press the **Columns** tab. It shows the count, and "1 of 3 described" at the strip's end once you start.
2. Each column of the SELECT is a row: **Column**, **Type**, **What it holds**, **Shown as**, **Look up fast**, **Tests** and **Access**. The foot says "Volvel adds id, created_at and updated_at. Types come from the SQL; cast a column there to change it."
:::

::screenshot{name=console/model-columns alt="The Columns tab of revenue/daily_by_clinic: each column's type, what it holds, the Shown as choice, Look up fast and its tests."}

## Say what a column holds

:::steps
1. In the row of `clinic`, press **What it holds**. It says "Say what one row of it holds" while it is empty.
2. Type "The clinic's code: northside, riverside or hilltop." and press :kbd[Enter]. Leaving the cell keeps it too. :kbd[Esc] puts it back. A description takes up to 500 characters, and emptying the cell takes it out.
3. Do the same for the others. A cell the draft changed has a dot. The strip says how many are described.
:::

The rail's **Columns** says "3 columns, 1 described".

## Choose the column a row is shown as

**Shown as** is one choice across the rows: the column that stands for a row when it is named in another table or a list.

:::steps
1. In the row of `clinic`, press its **Shown as** radio. Only text columns can be chosen: the others say "not text".
2. To go back to the default, press the **×** beside the heading. The default is the table's name column, else its title, else its first text column; the heading's tooltip names which.
:::

The rail says "Shown as clinic".

## Make a column quick to look up

:::steps
1. In the row of `paid_cents`, tick **Look up fast**. It makes an index on that column.
2. A column in the model's key shows a key where the box would be: a key is always looked up fast.
:::

An index of several columns, such as Fernhill's one on `day` and `clinic`, is written in the file. It is shown once under the table, "Looked up fast together: day + clinic · set in the file", and is not changed here.

## Test a column

:::steps
1. In the row of `clinic`, press its **Test** chip, or the **Add a test on clinic** control. It offers only the kinds that fit the column. For a text column, **Not empty**, **Unique** and **One of**.
2. Choose **Not empty** and press **Add test**. The column's row now has a chip, **Not empty**, and after a run, its last result.
:::

Those are the same tests as the Tests tab's. A chip opens the test. See [Test a model](test-a-model).

## Say what a column points to

A `uuid` column holds the IDs of the rows of another table. Its **Type** cell opens a menu to say which table: that sets `references`. Only a table can be chosen, not a derived table.

## The result

The tab shows each description, the **Shown as** choice, the quick lookups and the tests, and the draft holds them. Press **Deploy draft** to deploy them. A column the file names that the SQL no longer gives is struck through, with "Not in the SQL · Remove".

## In the console and in the repository

The tab writes `columns`, `display`, `indexes` and `tests` in the model's file. Its foot says "Writes columns · display · indexes · tests". In the repository you write the same keys in `<path>.model.yaml`. This is Fernhill's `revenue/daily_by_clinic`, which describes four of its five columns and shows a row as its clinic:

```yaml title=platform/revenue/daily_by_clinic.model.yaml
  columns:
    day:
      description: The day the invoices were issued.
    clinic:
      description: "The clinic's code: northside, riverside or hilltop."
    billed_cents:
      description: What the day's invoices ask for, in cents.
    paid_cents:
      description: What of it has been paid, in cents.
  display: clinic
```

The `invoices` column has no description, so the tab shows "Not described" for it. A quick lookup on one column is one entry of `indexes`, a list of the columns it covers:

```yaml
  indexes:
    - - paid_cents
```

 The keys are in [Models in detail](../../../develop/reference/pipelines/models-in-detail), and the tab's every control in [The model editor](../../reference/screens/build/model-editor).

## If it does not work

- **The cells have no inputs.** The model is read only: the repository owns it, the workspace is a production workspace, or you lack `resource:write`. The bar says which.
- **A column is struck through.** The file names a column the SQL no longer gives. Press **Remove**, or put the column back in the SELECT.
- **A column's Shown as says "not text".** Only text columns can be chosen. Cast the column in the SQL, or choose another.
- **There is no Look up fast box on a column.** It is in the model's key, which is always looked up fast.
- **The type says "—".** No preview has run. Press **Preview**.
