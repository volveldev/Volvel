---
title: Set when a model runs
description: Give a model schedules, run it when what it reads changes, say when it is stale, and run it by hand alone, with what it reads or with what reads it.
subjects: [pipelines, models, runs]
since: "0.10"
moved_from:
  - how-to/pipelines/schedule-a-model-and-run-a-cascade
---

## Set when a model runs

By the end you will have given a model a schedule, told it when to count as stale, deployed that, and run it by hand with the models that read it. The example is `revenue/paid_by_clinic`, from [Write a model in the console](write-a-model-in-the-console), for the schedule, and Fernhill's `revenue/daily_by_clinic` for the run with what reads it.

## Before you start

- A dev workspace such as Fernhill's `sandbox`, and a model of your own to schedule. Fernhill's own `revenue/daily_by_clinic` and `revenue/clinic_summary` are kept in the repository and already have their schedules; their editors show them read only.
- `resource:write` and `deployment:write` to set a schedule and deploy it, `model_run:write` to run a model, and `trigger:write` to pause or resume one. A workspace admin has them all. See the [permissions reference](../../../administer/reference/permissions).
- Triggers in a dev workspace start paused. The editor says "Paused by the workspace", and a model that has a schedule shows **Paused**. A schedule does not fire there, and a run by hand still works. A production workspace runs a promoted model's schedule.

## Set what starts it

:::steps
1. Open the model in its editor, from **Build**, then **Pipelines**: press the arrow at the start of its pipeline's row, then **Edit** beside the model. In the rail, find **When it runs**. It says "Only when someone presses Run" for a model with no schedule.
2. Press its pencil. The popover **When it runs** opens, with a line on top: "Runs only when someone presses Run."
3. Under **Schedules**, press **Schedule**. A schedule opens with **Every** (**Hour**, **Day**, **Week**, **Month** or **Cron**), **On** with a button for each day and **Weekdays**, **At**, and its time zone. A new one is every day at 06:00, in the workspace's zone.
4. Press **Hour**. The schedule reads "Every hour at :00". The line on top says "Runs every hour at :00, UTC." and lists **Next:** the next three runs, in the schedule's zone. Press **Cron** to write the cron line for anything else; what it reads as is shown under it.
5. To add another time, press **Schedule** again. A schedule's **⋯** has **Duplicate** and **Remove**. A model has at most 10 ways to start.
:::

::screenshot{name=console/model-when-it-runs alt="The When it runs popover: the line on top, the next runs, two schedules as sentences, the switch for when its inputs change, and the stale setting."}

## Run it when what it reads changes

:::steps
1. In the same popover, turn on **Also run when … change**. It is named with the tables the SQL reads, for example "Also run when invoices or clinics change".
2. It says "After 1 minute without a change, or 10 minutes at most". The model runs once the tables have stopped changing for the first, or have kept changing for the second. Each number is a blank: change either one.
:::

A model that copies a table from a data source has no such switch: a data source does not say when its tables change.

## Say when it is stale

:::steps
1. Under **If it falls behind**, type a number after "Call it stale after", and choose **hours** or **days**: "Call it stale after 2 hours without a good run." Left empty, it says "Not set: it is never called stale."
2. Read the line below it. It says where the alert goes: "and alerts go to ops-alerts (the workspace's alert setting) · Change", or "Nobody is alerted yet · Set where alerts go". Both are links to the workspace's **Alerts** setting. A model has no alert setting of its own: the destination is the workspace's. It is shown here and is not changed here.
3. Press **Done**. The rail says "Every hour at :00, UTC", "Stale after 2 hours without a good run", where the alert goes, and "Runs when invoices or clinics change, after 1 minute without a change".
:::

## Deploy it

:::steps
1. Press **Deploy draft**. It asks "Deploy revenue/paid_by_clinic?" and says "It changes when it runs." Press **Deploy**.
2. Open **Build**, then **Pipelines**. The model's row lists what starts it: "Every hour at :00" and "When invoices, clinics change".
:::

A run that a schedule or an inputs change starts also runs every model that reads the model's table, in order. You do not set that on each model. See [How pipelines work](../../explanation/pipelines/how-pipelines-work#a-run-starts-what-reads-the-model).

## Run it by hand

A person, the CLI or the API can always start a run, so By hand is not a setting: the line on top of the popover says so once.

:::steps
1. Open the pipeline's page: **Build**, then **Pipelines**, then the pipeline's name. Fernhill's `revenue` shows the tables it reads under **FROM**, then its models in the order they run.
2. Choose the card of `revenue/daily_by_clinic`. Its panel opens beside the models, with **Reads** and **Read by** under **Lineage**.
3. Press **Run ▾** at the foot of the panel. Under each choice it says what it will do:
   - **Run this model**: "Rewrites its whole table, about 139 rows".
   - **Run what it reads, then it**: "It reads no other model, so it runs alone".
   - **Run it and what reads it**: "This one, then revenue/clinic_summary".
   - **Run a full refresh…**, for a model that reads only new rows or adds rows on each run, and **Backfill…**; see [Backfill months](backfill-months).
4. Choose **Run it and what reads it**. A window lists each model in the order it runs, with what its run rewrites. Press **Run 2 models**. The console says "Started a run of 2 models." with **Open the run**, which opens [the run's page](../../reference/screens/operate/pipeline-run).
:::

The heading's **Run ▾** has **Run the pipeline**, "2 models, revenue/daily_by_clinic first": each model, in run order. The editor's **Run ▾** offers the same three choices for the model you have open. A run runs what is deployed: with a draft, the window says "A run runs what is deployed. Your draft runs once it is deployed." The [assistant](../../reference/assistant) can start a run too, and it needs `model_run:write` as well.

## See what each model did

:::steps
1. Open **Operate**, then **Runs**, and set **Kind** to **Models**. A run of models is one row, with the model you asked for under **Target**, **By hand** under **Trigger** and its state.
2. Press the row. The panel on the right shows **Asked for**, **Started**, **Finished**, **Started by** and **Version**, then each model with its state and what it wrote.
3. Press **Open full view**. The run's page lists the models in the order they run, with each one's status, rows written and tests. Press a model to read its run.
:::

## The result

The model has a schedule, or an inputs trigger, in its deployed version, and says so on **Pipelines**. The run you started is in **Runs**, with each model's state. The derived tables hold the rows the run wrote, and a reader sees them all at once when the run ends.

## In the console and in the repository

The popover writes `triggers` and `freshness` in the model's file. Its foot says "Writes triggers · freshness". In the repository you write the same keys in `<path>.model.yaml`. This is Fernhill's `revenue/daily_by_clinic`, with two schedules and a stale limit of 7,200 seconds (2 hours):

```yaml title=platform/revenue/daily_by_clinic.model.yaml
  triggers:
    - type: schedule
      cron: 0 * * * *
      timezone: America/Los_Angeles
    - type: schedule
      cron: 30 6 * * 1-5
      timezone: America/Los_Angeles
  freshness:
    withinSeconds: 7200
```

A wait that **Also run when … change** leaves at its default writes no key. A `{type: manual}` in a file is kept as written. A code model also gets **Runs on a worker**, which writes `worker`, `timeoutSeconds`, `memoryMb`, `retries` and `uses`. The keys are in [Models in detail](../../../develop/reference/pipelines/models-in-detail#triggers), and the popover's every part in [The model editor](../../reference/screens/build/model-editor#when-it-runs). The pipeline's page is in [A pipeline's page](../../reference/screens/build/pipeline-page).

## If it does not work

- **The run buttons are grayed out.** Starting a run needs `model_run:write` in this workspace, and **Run** says so. Ask whoever manages roles.
- **The model shows Paused and the schedule does not fire.** The workspace's triggers are paused, or the model or its pipeline is. The popover says "Paused by the workspace" with **Resume**. The pipeline's **Settings** tab and its **⋯** can pause and resume the pipeline, and the model's panel can pause the model. Each takes `trigger:write`. A run by hand starts it whatever its pause.
- **A schedule says why it is refused.** The row says it in the words a deploy uses, for example for a cron line the scheduler cannot read. Change the schedule.
- **A model in the run says it was skipped.** A model with a pause on it is skipped in a run that did not name it: "It is paused, so it was not run. The models after it ran on the rows it had."
- **The run waits.** A model runs once at a time, and a workspace runs a limited number of model runs at once: 2 until a tenant admin sets another number from 1 to 10 in the workspace's [settings](../../reference/screens/configure/settings), under **Model runs at once**. The model's run says "Queued: it starts when the workspace runs fewer models than it may at once."
- **"A run of the model is already waiting to start."** A run was already waiting for the same model. Wait for it, or open it in **Runs**.
- **A model in the run did not run.** It is **Blocked** because a model it reads failed, or **Tests failing**. See [Find out why a run failed](find-out-why-a-run-failed).
- **"Run from here to…" is not in the choices.** The console no longer has it. The CLI and the API still run up to the models you name; see [Run models from the CLI](../../../develop/how-to/pipelines/run-models-from-the-cli).
