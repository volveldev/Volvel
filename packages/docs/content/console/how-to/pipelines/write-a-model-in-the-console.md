---
title: Write a model in the console
description: Make a model, write its SELECT with the checks of a deploy as you type, preview it, say how it writes and what its rows must hold, and deploy it.
subjects: [pipelines, models]
since: "0.10"
---

## Write a model in the console

By the end you will have a model, `revenue/paid_by_clinic`, deployed in the Sandbox workspace. It builds a derived table with what each Fernhill clinic has been paid.

## Before you start

- You are signed in as Devi Shah, or another member who may write resources and deploy, in a dev workspace such as Fernhill's `sandbox`. A production workspace has no model editor: models reach it by promotion. You need `resource:write` to write a model and `deployment:write` to deploy it. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- The tables the model reads exist. This one reads `invoices` and `clinics`, which Fernhill has.
- To know what a model and its derived table are, read [How pipelines work](../../explanation/pipelines/how-pipelines-work).

## Make the model

:::steps
1. Open **Build**, then **Pipelines**, then **New model**.
2. In **Pipeline**, choose `revenue`, or choose **A new folder…** and give a **Folder**. Under **Name**, type `paid_by_clinic`. The page says "Its path, and its derived table's, is revenue/paid_by_clinic."
3. In **Reads**, choose `invoices`. In **How it updates**, choose **Update rows by key**. **Key** lists the columns of `invoices`: leave the first one for now.
4. Press **Make the model**. A message says "revenue/paid_by_clinic is made as a draft." and the editor opens. The header says "Draft, never deployed" and **In the console**, and the SQL is `select` over every column of `invoices`.
:::

## Write the SELECT

:::steps
1. In the SQL, replace everything with:

   ```sql
   select c.code as clinic,
       count(*) as paid_invoices,
       sum(i.total) as paid_cents
     from invoices i
     join clinics c on c.id = i.clinic
     where i.status = 'paid'
     group by c.code
   ```

   Name each column as you want the table's column to be called. **READS** in the settings on the right lists `invoices` and `clinics`.
2. Read the line above the SQL. It says "Passes the checks a deploy runs." or "1 problem a deploy would refuse." A problem is listed under the SQL. Here the key is wrong: the settings say it names `number`, which the `SELECT` does not give, and that it gives `clinic`, `paid_invoices` and `paid_cents`. A table that is not there is marked on its line, with buttons such as **Use** *name* for the nearest names.
3. Press **Preview**, or :kbd[Ctrl+Enter] in the SQL. Under it you see **Its table's columns**, with their types, and the rows: `northside`, `riverside` and `hilltop`, each with its count and its total. The preview runs on a sample of up to 1,000 rows, reads as you do, and stops after 15 seconds.
:::

## Say how it writes, and what it must hold

:::steps
1. In the rail, press the **How it updates** sentence. Under **Update rows by key**, in **Key**, press `number` to take it out and `clinic` to put it in. The rail reads "Updates rows by clinic." Each run now changes the row of a clinic that has one, and adds one that does not.
2. On the **Tests** tab, press **+ Test** and choose **Unique**. In **Columns, taken together**, choose `clinic`, and press **Add test**. The test reads "Each clinic appears once", and "the key already makes this true". A run whose rows break a test keeps the rows the table had.
3. Under **About**, in **What it is for**, say what the table is. Under **Columns**, a note for each column is optional.
4. Press **Save**. A message says "revenue/paid_by_clinic is saved as a draft. It is checked again when it is deployed." and the line above the SQL says "Passes the checks a deploy runs."
:::

To make the model run on its own, see [Schedule a model and run a cascade](schedule-a-model-and-run-a-cascade).

## Deploy it

:::steps
1. In the message, press **Review and deploy**, or open **Operate**, then **Deploy**. The model is listed under **MODELS** as **NEW**. Other drafts of the workspace are listed too.
2. Tick the model's draft only. The panel on the right says "Deploying creates 1, changes 0 and removes 0." and "Table revenue/paid_by_clinic created."
3. Read **Check before deploying**. A model reads every row of what it reads, so the review warns when the rows of its table are open and an input's rules decide who sees which rows: "Give it row rules as strict as those of `invoices`." To act on it, return to the model and set **Who sees its rows**, then save and review again.
4. Press **Deploy the 1 chosen**. The screen lists a new version under **VERSIONS OF** the workspace.
:::

## The result

The model is deployed and **In the console**. Its derived table, `revenue/paid_by_clinic`, exists and is empty until the model runs: the model shows **Never built** on [Pipelines](../../reference/screens/build/pipelines), and the table shows **Derived** in **Data**, then **Tables**. A run starts it; see the next guide. The table's page says which model builds it, and its rows are read only: a write from anyone else is refused with "Built by revenue/paid_by_clinic. Change the model, not the rows."

Every control of the editor is in [The model editor](../../reference/screens/build/model-editor).

## If it does not work

- **The checks say a table is not there.** The SQL names a table the workspace does not have, or a model's table that no model builds yet. The line is marked, with the nearest names. Press **Use** *name*, or correct the name.
- **The checks say the key names a column the `SELECT` does not give.** The key is a column that was in the first `SELECT`. Choose the key again, from the columns the preview lists.
- **"A merge needs a key".** A merge model has no key. Pick one or more columns in **Key**, or pick another option in **How it updates**.
- **Preview is grayed out.** A preview runs the SQL, which takes `sql:read`. The editor says so under **Preview**. Ask whoever manages roles in the tenant.
- **The deploy is refused, and names another model.** The Deploy screen checks the drafts you chose. A draft of someone else's that is not valid does not stop yours when you choose only yours.
- **The editor is read only.** The notice says why: the workspace is a production workspace, you lack `resource:write`, or the model was deployed from the repository. For the last, see [Take over a repository model](take-over-a-repository-model).
