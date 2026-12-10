---
title: Save a query as a model
description: Turn a query you wrote in Queries into a model that builds a table from its SQL and runs after the models it reads, leaving the query as it is.
subjects: [pipelines, models, queries]
since: "0.12"
---

## Save a query as a model

By the end you will have a draft model, `vetbase/visits_by_clinic`, made from a query that adds up Fernhill's visits per clinic. The query stays as it was.

## Before you start

- A dev workspace such as Fernhill's `sandbox`. A production workspace has no models to make: models reach it by promotion.
- `resource:write` to make the model, and `sql:read` to run the query first. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- A query without parameters. A model's SQL takes none: with parameters, the menu says "A model's SQL takes no parameters, and this query has 1 parameter."

## Make the model

:::steps
1. Open **Data**, then **Queries**, and write the query. Name a model's table by its path, in quotation marks:

   ```sql
   select clinic, sum(visits) as visits
     from "vetbase/daily_visits"
     group by clinic
   ```

   Press **Run** to see its rows.
2. Press **Save ▾**. It has two choices, each with a line under it. **Save query…** says "Keep it under Saved queries to run again." **Save as a model…** says "Builds a table from it and keeps it current in a pipeline." Choose **Save as a model…**.
3. The dialog **Save as a model** shows the SQL, read only. Under **Pipeline**, the console has guessed: it offers the pipeline that builds the first model the query reads, marked "vetbase · where the table it reads is built". Keep it, or choose another pipeline, **Not in a pipeline** or **New pipeline…**.
4. Under **Name**, type `visits_by_clinic`. The dialog says what it will do: "The query stays as it is. The model is a copy of its SQL that builds vetbase/visits_by_clinic and runs after vetbase/daily_visits."
5. Press **Create draft and open**. The console says "vetbase/visits_by_clinic is made as a draft. The query is as it was." and the model's editor opens on the same SQL.
:::

## What it does and does not do

- The model is a copy of the SQL. Changing the query later does not change the model, and the reverse.
- It is a draft that has never been deployed: it runs once you deploy it. See [Write a model in the console](write-a-model-in-the-console) for the rest: description, how it updates, tests and **Deploy draft**.
- "Runs after vetbase/daily_visits" means that a run of that model starts this one too: it is a model that reads that model's table.

## The result

The editor opens on `vetbase/visits_by_clinic`, **Draft, never deployed**, with the query's SQL and its table's columns shown after a preview. The query is still under **Saved queries**, unchanged.

## In the console and in the repository

The result is an ordinary model file with the query's SQL in `sql`. In the repository you write the same file, `<path>.model.yaml`, with the pipeline as its folder:

```yaml title=platform/vetbase/visits_by_clinic.model.yaml
schemaVersion: 1
body:
  sql: |
    select clinic, sum(visits) as visits
      from "vetbase/daily_visits"
      group by clinic
```

The keys, and how a model's table is made from its SQL, are in [Models in detail](../../../develop/reference/pipelines/models-in-detail). **Save as a model…** is one of the ways to start a model; the others are on [the model editor's page](../../reference/screens/build/model-editor#a-new-model).

## If it does not work

- **Save as a model… is grayed out.** The query is empty ("Write the query first."), or it has parameters, which a model's SQL cannot take.
- **There is no Save ▾.** The workspace does not let you save queries: the menu is shown to someone who may.
- **The name is taken.** "*path* is taken. Try *name*_2." Choose another name.
- **The editor says a table is not there.** The query names a table the workspace does not have, or a model's table that no model builds yet. Quote the path of a model's table: `"vetbase/daily_visits"`.
