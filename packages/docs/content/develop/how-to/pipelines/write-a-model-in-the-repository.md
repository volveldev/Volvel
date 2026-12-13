---
title: Write a model in the repository
description: Write a model as a file, have volvel build check it, deploy it to a dev workspace, run it with what reads it, and see what the same model looks like in code.
subjects: [models, pipelines, cli]
since: "0.10"
---

## Write a model in the repository

By the end you have two models in a pipeline, `revenue`, that build two derived tables from Fernhill's invoices. They are deployed to a dev workspace, they have run, and you have read what they wrote.

## Before you start

- A tenant repository you can build and deploy: `volvel build` works in it and `volvel whoami` names you. See [Deploy a repository](../cli/deploy-a-repository).
- A dev workspace to deploy to. This page uses the tenant `fernhill` and its dev workspace `sandbox`; see [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).
- In that workspace, the tables `invoices` and `clinics`. Fernhill's `invoices` has the columns `clinic` (a reference to `clinics`), `total` (whole cents), `status` (`unpaid`, `paid` or `void`) and `issued_on` (a date); `clinics` has a text column `code`.
- To deploy: `bundle:write` and `deployment:write`. To run: `model_run:write`. The built-in role Workspace admin holds all three. Developer holds `bundle:write` and `model_run:write`, and the role Deployer holds `deployment:write`. See the [permissions reference](../../../administer/reference/permissions).
- No `revenue/` folder in the repository yet. Fernhill's own repository already holds the two files below in `examples/fernhill/platform/revenue/`; start from a repository without them to write them yourself.

## Write the first model

A model is one SELECT and how its rows are written into a table. The file is named `<path>.model.yaml`, and its path is also the path of the table it builds. A folder that holds models is a pipeline: the two files here make the pipeline `revenue`. A `folder.yaml` beside them can give the pipeline a title and say what it is for: see [Describe a folder in folder.yaml](../folders/describe-a-folder).

:::steps
1. Make the file `platform/revenue/daily_by_clinic.model.yaml`. If your repository keeps its console files in another folder, put it there; see [Repository layout](../../reference/command-line/repository-layout).

   ```yaml title=platform/revenue/daily_by_clinic.model.yaml
   schemaVersion: 1
   body:
     description: "Each clinic's invoices for each day they were issued: how many, what was billed and what has been paid, in cents. Void invoices are left out."
     sql: |
       select i.issued_on as day,
           c.code as clinic,
           count(*) as invoices,
           sum(i.total) as billed_cents,
           coalesce(sum(i.total) filter (where i.status = 'paid'), 0) as paid_cents
         from invoices i
         join clinics c on c.id = i.clinic
         where i.status <> 'void'
         group by i.issued_on, c.code
     writeMode: merge
     mergeKey:
       - day
       - clinic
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
     # Why these rules differ from those of `invoices`: `invoices` lets a clinic's group read its
     # invoices through `clinic.code`, and a client read their own through `client.code`. This table
     # has a clinic's code in `clinic` and no client, and each row adds up a clinic's day, so only the
     # clinic's group reads it: no one sees a figure built from invoices they could not see. `clinics`
     # lets everyone read. The deploy review cannot compare the two shapes, so it says to check them
     # (a note, not a warning).
     rules:
       type: rules
       rules:
         - allow: read
           when:
             column: clinic
             in: groups
     triggers:
       - type: schedule
         cron: 0 * * * *
         timezone: America/Los_Angeles
       # Again on weekday mornings, before the clinics open, for the morning's figures.
       - type: schedule
         cron: 30 6 * * 1-5
         timezone: America/Los_Angeles
     freshness:
       withinSeconds: 7200
     tests:
       - type: not_null
         column: day
       - type: unique
         columns:
           - day
           - clinic
       - type: accepted_values
         column: clinic
         values:
           - northside
           - riverside
           - hilltop
       - type: sql
         name: paid_not_over_billed
         description: A day's paid cents are never more than its billed cents.
         sql: |
           select day, clinic, billed_cents, paid_cents
             from this
             where paid_cents > billed_cents
   ```

   What each part does:

   - `sql` is one SELECT. Each column of the derived table is named by the SELECT, so every expression has an `as`. Write the SQL as a block (`sql: |`), with the SQL on the lines below it: the build refuses a model file whose SQL is written any other way, and reports a problem in the SQL on its line.
   - `writeMode: merge` with a `mergeKey` adds a row whose `day` and `clinic` are new and changes the row that has them. Left out, a model replaces all its rows at each run.
   - `columns` are notes about columns: what each holds. The columns and their types come from the SELECT. `display` says which column stands for a row where it is shown, here the clinic.
   - `rules` says who reads the rows: here, a person who is in a group named by the row's `clinic`.
   - `triggers` starts a run on a schedule: on the hour, and again at 06:30 on weekdays, in Pacific time. With no triggers, a model runs only when someone asks.
   - `freshness` marks the table stale when its last good run is older than two hours.
   - `tests` hold each run's rows back if they fail. The last is a test of your own: a SELECT of the rows that break a rule, here a day's paid cents above its billed cents. See [Hold a model's rows to a rule](test-a-models-rows). Every field is on [the model kind](../../reference/kinds/model).
2. Check it:

   ```bash
   volvel build
   ```

   ```text
   Bundle 5d953d520e2c, 768 KB of code, SDK 0.9.1
     table      clinics
     table      invoices
     model      revenue/daily_by_clinic
     script     hello
   Written to .platform/bundle.json
   ```

   The build runs the checks every deploy runs, with the SQL parser that is in the command. It refuses SQL that is not one SELECT a query could run, a table that is not there, a merge without a key, and a column the SELECT does not name or names twice. Misspell `invoices` as `invoice` and it says where:

   ```text
   The build failed:
     - platform/revenue/daily_by_clinic.model.yaml:10:12: There is no table "invoice" in this repository, and no model builds one. Did you mean "invoices"? A table made in the console is in the repository once `volvel pull` has written it. A table is named by its path, in double quotes when it has a "/" or a "-".
   ```

   The numbers are the file's line and the SQL's column. Put the name back before you go on.
:::

## Write a model that reads it

A model reads another model's table the way it reads any table: by its path, in double quotes because the path has a `/`.

:::steps
1. Make `platform/revenue/clinic_summary.model.yaml`:

   ```yaml title=platform/revenue/clinic_summary.model.yaml
   schemaVersion: 1
   body:
     description: "Each clinic's invoices to date, from the daily figures: the days it billed, what it billed and what has been paid, in cents."
     sql: |
       select clinic,
           count(*) as days,
           sum(invoices) as invoices,
           sum(billed_cents) as billed_cents,
           sum(paid_cents) as paid_cents,
           max(day) as last_day
         from "revenue/daily_by_clinic"
         group by clinic
     rules:
       type: rules
       rules:
         - allow: read
           when:
             column: clinic
             in: groups
     tests:
       - type: not_null
         column: clinic
       - type: unique
         columns:
           - clinic
   ```

   It has no `writeMode`, so it replaces all its rows at each run, and no `triggers`: it runs after `revenue/daily_by_clinic` whenever that is run with what reads it.
2. Build again. Both models are listed. Models that read each other in a circle are refused, each naming the file and line that closes it: `Models may not read each other in a circle: "revenue/clinic_summary" reads "revenue/daily_by_clinic", which reads "revenue/clinic_summary". One of them has to read what the others read, not their tables.`
:::

## Deploy and run

:::steps
1. Look at what a deploy would do:

   ```bash
   volvel deploy --preview --tenant fernhill --workspace sandbox
   ```

   ```text
   Deploying would leave sandbox (dev) with: 2 created, 0 updated, 0 deleted, 3 unchanged.
     created  model      revenue/daily_by_clinic
     created  model      revenue/clinic_summary
     Table revenue/clinic_summary created.
     Table revenue/daily_by_clinic created.
   Model revenue/clinic_summary (new)
     A new derived table: it replaces all its rows at each run, and is empty until its first run.
     Column `invoices` is numeric in the SQL and kept as a number, which holds about 15 significant digits. Where every digit matters, round it in the SQL, or cast to text.
     Nothing reads it.
   Model revenue/daily_by_clinic (new)
     A new derived table: it merges rows at each run on `day` and `clinic`, and is empty until its first run.
     Columns `billed_cents` and `paid_cents` are numeric in the SQL and kept as a number, which holds about 15 significant digits. Where every digit matters, round them in the SQL, or cast to text.
     Read by model revenue/clinic_summary.
   Nothing was changed. Run it again without --preview to deploy.
   ```

   For each model the review says whether its table is new, what a change does to the rows it holds, and what reads it.
2. Deploy it:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   ```

   The command prints the same review, then `Deployed version N to sandbox (dev)`. The deploy makes the two derived tables, empty. Later, a deploy from a repository that has no file for a model is refused until you name it with `--allow-delete revenue/clinic_summary`, as for any resource of **Files**; the model is then removed and its table is retired with its rows kept. See [Deploy a repository](../cli/deploy-a-repository).
3. Run the first model and what reads it:

   ```bash
   volvel run revenue/daily_by_clinic --downstream --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a2429d-da50-7178-8a72-d48f838d1c22: 2 models: revenue/daily_by_clinic, revenue/clinic_summary.
   revenue/daily_by_clinic: succeeded. 9 inserted, 0 updated, 0 deleted.
   revenue/clinic_summary: succeeded. 3 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   The counts depend on your invoices. The second model waited for the first, because it reads its table. See [Run models from the command line](run-models-from-the-cli) for the other ways to start a run.
:::

## The result

Both derived tables hold rows. Read them as you read any table: in the console under **Data** › **Tables**, where each is marked **Derived** and its rows are read only, from an app or a dashboard, in a query, or from a script. Only the model writes them: an attempt to add a row through the API is refused with 409 `derived_table`, "Built by revenue/clinic_summary. Change the model, not the rows."

Run the first model again and nothing changes: `0 inserted, 0 updated, 0 deleted`. A merge touches a row, and moves its `updated_at`, only when a value in it changed. Add an invoice and run it again, and the day's row is changed or a new one is added.

The models are now kept **In the repository**: the console shows them read only until someone chooses **Take over…**, and the next deploy of the repository is refused if it would overwrite what the console then changed. See [Keep the console and the repository in step](../cli/keep-in-step).

## The same model in code

A model is a resource that can be a file, so a file is the way to write it. Write it in code when its SQL or its tests share a value with other definitions in your code, or code imports the definition for its type: see [Definitions in code](../../explanation/cli/definitions-in-code). The file above for `revenue/clinic_summary`, as a definition exported from the entry file:

```ts title=src/index.ts
import { defineModel } from "@volvel/sdk";

export const clinicSummary = defineModel({
  path: "revenue/clinic_summary",
  description:
    "Each clinic's invoices to date, from the daily figures: the days it billed, what it billed and what has been paid, in cents.",
  sql: `select clinic,
    count(*) as days,
    sum(invoices) as invoices,
    sum(billed_cents) as billed_cents,
    sum(paid_cents) as paid_cents,
    max(day) as last_day
  from "revenue/daily_by_clinic"
  group by clinic
`,
  rules: { type: "rules", rules: [{ allow: "read", when: { column: "clinic", in: "groups" } }] },
  tests: [
    { type: "not_null", column: "clinic" },
    { type: "unique", columns: ["clinic"] },
  ],
});
```

It takes the same fields as the file's `body`, and the same checks hold. A model written in code is kept as **Code**: the console shows it read only, and only a deploy changes it. A model has one path, so delete the file when you write the definition.

## If it does not work

- **`The build failed` with a file, a line and a column.** The SQL or a field is wrong, in the words the problem gives. The nearest table names are suggested when one is not found.
- **`There is no deployed model "revenue/daily_by_clinic" in sandbox. Deploy it first, or check its path.`** The run asks for a model the workspace does not have. Deploy first, and use the model's path as `volvel build` lists it.
- **A refusal that names `model_run:write`.** Ask a workspace admin for it.
- **A deploy refused for a model.** The review or the refusal names the model and the field. A model whose output type cannot be a column is refused with the cast to write: a time without a time zone, an array or an interval.
- **A run ends `tests failed` or `failed`.** Its derived table keeps the rows it had. See [Models in detail](../../reference/pipelines/models-in-detail) for what each ending means.

Next: [Run models from the command line](run-models-from-the-cli).
