---
title: Write a model in the console
description: Make a model from a kind and a name, write its SELECT with the checks of a deploy as you type, preview it, say what it holds, and deploy it.
subjects: [pipelines, models]
since: "0.10"
---

## Write a model in the console

By the end you will have a model, `revenue/paid_by_clinic`, deployed in Fernhill's Sandbox workspace. It builds a derived table with what each clinic has been paid.

## Before you start

- You are signed in as Devi Shah, or another member who may write resources and deploy, in a dev workspace such as Fernhill's `sandbox`. A production workspace has no model editor: models reach it by promotion. You need `resource:write` to write a model and `deployment:write` to deploy it. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- The tables the model reads exist. This one reads `invoices` and `clinics`, which Fernhill has.
- To know what a model and its derived table are, read [How pipelines work](../../explanation/pipelines/how-pipelines-work).

## Make the model

:::steps
1. Open **Build**, then **Pipelines**, and press **Model**. (From a pipeline's page, **+ Model** starts the dialog in that pipeline. On the `invoices` table's page, **New model reading this** starts it with the SQL on that table.) The dialog **New model** opens over the page.
2. Choose the kind. **SQL** is first and has the focus: "A SELECT over this workspace's tables." **Code** is "TypeScript that yields rows." **Copy a table** is "From a data source, so SQL can join it." Choose **SQL**.
3. Under **Name**, type `paid_by_clinic`. At the foot, choose **Select a pipeline**, then `revenue`. The dialog says "Builds the table revenue/paid_by_clinic." (To make a new pipeline instead, choose **New pipeline…** in the same menu and type its name. It writes no file: the pipeline exists once its first model does.)
4. Press **Create draft and open**. The console says "revenue/paid_by_clinic is made as a draft." and the editor opens. Its header says **Draft, never deployed**, and the SQL is `select * from`.
:::

::screenshot{name=console/model-new alt="The New model dialog: three cards for SQL, Code and Copy a table, a Name field and the pipeline at the foot."}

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

   Name each column as you want the table's column to be called. Under **Lineage**, the rail lists `invoices` and `clinics` as what it **Reads**.
2. Read the line above the SQL. It says **Checks pass** when the checks a deploy runs pass, or "1 problem" when a deploy would refuse it. A problem is listed under the SQL. One about a table that is not there can have **Use** *name* buttons for the nearest names.
3. Press **Preview**, or :kbd[Ctrl+Enter] in the SQL. Under it you see "3 rows" and how long it took, which tables it read, and the rows: `northside`, `riverside` and `hilltop`, each with its count and its total. A preview runs on a sample, up to the number **Limit** says, reads as you do, and stops after 15 seconds.
:::

The table browser on the left lists the workspace's tables with their row counts, and the tables models build. Drag a table or a column into the SQL, or press :kbd[Enter] on a column to put its name at the cursor.

## Say what it holds

A change is saved to the draft on its own, a moment after the last one. There is no **Save** button.

:::steps
1. Under the model's name, press **Say what this table holds** and type "What each clinic has been paid: its paid invoices and their total, in cents." Press :kbd[Enter].
2. In the rail, read what the model does. **How it updates** says "Rebuilds the whole table." That is right for a model this small. To change it, see [Choose how a model updates](choose-how-a-model-updates).
3. In the rail, **Columns** says "3 columns, 0 described" and **Tests** says "No tests". To describe a column or add a check, see [Describe a model's columns](describe-a-models-columns) and [Test a model](test-a-model).
:::

## Deploy it

:::steps
1. Press **Deploy draft**. It asks "Deploy revenue/paid_by_clinic?" and says "It is made, and its table with it. It becomes a version of this workspace, alone: your other drafts stay drafts." (To see every draft first, press **Review** at the top, or open **Operate**, then **Deploy**, and tick the model's draft: the panel says "Deploying creates 1, changes 0 and removes 0.")
2. Press **Deploy**. The console says "Deployed revenue/paid_by_clinic as version N."
3. In the review, read **Check before deploying** if you used it. A model reads every row of what it reads, so the review warns when the rows of its table are open while an input's rules decide who sees which rows. To act on it, see [Check who sees a model's rows](check-who-sees-a-models-rows).
:::

## The result

The model is deployed and says **In the console**. Its derived table, `revenue/paid_by_clinic`, exists and is empty until the model runs: the rail says **Never built**, and the table shows **Derived** in **Data**, then **Tables**. To build it, press **Run** and choose **Run this model**; see [Set when a model runs](set-when-a-model-runs). The table's page says which model builds it, and its rows are read only: a write from anyone else is refused with "Built by revenue/paid_by_clinic. Change the model, not the rows."

## In the console and in the repository

The editor writes one file per model. The SQL editor writes `sql`, the line under the name writes `description`, and the rest of the rail writes the keys named at the foot of each popover and tab. **File**, next to **SQL** above the editor, shows the file as it will be committed, read only. In the repository you write the same file, `<path>.model.yaml`, and `volvel deploy` sends it:

```yaml title=platform/revenue/paid_by_clinic.model.yaml
schemaVersion: 1
body:
  description: "What each clinic has been paid: its paid invoices and their total, in cents."
  sql: |
    select c.code as clinic,
        count(*) as paid_invoices,
        sum(i.total) as paid_cents
      from invoices i
      join clinics c on c.id = i.clinic
      where i.status = 'paid'
      group by c.code
```

A model made in the console says **In the console**. One deployed from the repository says **In the repository**; its editor is read only until you take it over. See [Take over a repository model](take-over-a-repository-model). To write one from the repository, see [Write a model in the repository](../../../develop/how-to/pipelines/write-a-model-in-the-repository), and for every key, [Models in detail](../../../develop/reference/pipelines/models-in-detail).

Every control of the editor is in [The model editor](../../reference/screens/build/model-editor). The pipeline's own page is in [A pipeline's page](../../reference/screens/build/pipeline-page).

## If it does not work

- **The checks say a table is not there.** The SQL names a table the workspace does not have, or a model's table that no model builds yet. The line is marked, with the nearest names. Press **Use** *name*, or correct the name.
- **"A merge needs a key".** The model is set to **Update rows by key** and no column is picked as the **Key**. Pick one or more, or choose another option in **How it updates**.
- **Preview is grayed out.** A preview runs the SQL, which takes `sql:read`. The editor says so under **Preview**. Ask whoever manages roles in the tenant. The checks still run.
- **"revenue/paid_by_clinic is taken. Try paid_by_clinic_2."** A resource already has that path in this workspace. Choose another name: a path takes lowercase letters, digits, `-` and `_`.
- **Code is grayed out in the dialog.** Writing code takes `code:write`.
- **The deploy is refused, and names another model.** **Deploy draft** deploys this model's draft alone. In the review, a draft of someone else's that is not valid does not stop yours when you tick only yours.
- **The editor is read only.** The bar over the SQL says why: the workspace is a production workspace, you lack `resource:write`, or the repository owns the model. For the last, see [Take over a repository model](take-over-a-repository-model).
