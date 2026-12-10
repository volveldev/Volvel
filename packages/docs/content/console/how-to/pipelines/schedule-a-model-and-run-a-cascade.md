---
title: Schedule a model and run a cascade
description: Give a model a schedule or an inputs trigger, then run it by hand with the models that read it, or only as far as the ones you choose, and see what each model did.
subjects: [pipelines, models, runs]
since: "0.10"
---

## Schedule a model and run a cascade

By the end you will have given a model a schedule, and run Fernhill's `revenue/daily_by_clinic` by hand together with the model that reads it, `revenue/clinic_summary`.

## Before you start

- A dev workspace such as Fernhill's `sandbox`, and a model of your own to schedule: `revenue/paid_by_clinic`, from [Write a model in the console](write-a-model-in-the-console). Fernhill's own `revenue/daily_by_clinic` and `revenue/clinic_summary` are kept in the repository and already run, so the editor shows them read only. You can run them from the graph.
- `resource:write` and `deployment:write` to set a schedule and deploy it, `model_run:write` to run a model, and `trigger:write` to pause or resume one. A workspace admin has them all. See the [permissions reference](../../../administer/reference/permissions).
- Triggers in a dev workspace start paused. The header says "Paused", and a model that has a schedule shows **Paused** instead of **Fresh** or **Never built**. A schedule does not fire there, and a run by hand still works. A production workspace runs a promoted model's schedule.

## Set what starts it

:::steps
1. Open **Build**, then **Pipelines**, and choose the pipeline's row. Under **Its models**, press the model's name, `paid_by_clinic`. The editor opens.
2. In the rail, press the pencil of **When it runs**. Its popover opens, with a line that says what starts the model. Press **+ Schedule**. A schedule opens with **Every** (**Hour**, **Day**, **Week**, **Month** or **Cron**), **On** with the days and **Weekdays**, **At**, and the time zone, which a new schedule takes from the workspace. It starts every day at 06:00.
3. Press **Hour**. The schedule reads "Every hour at :00", and the line on top lists the next runs, merged across the schedules, in the schedule's zone. Press **Cron** and write the cron line for anything else. Press **+ Schedule** again for a second time of day. A schedule's **⋯** duplicates or removes it.
4. To run the model when what it reads changes, turn on **Also run when … change**. It waits 1 minute without a change, or 10 minutes at most: the model runs once the tables have stopped changing for the first, or have kept changing for the second. Change either number in the sentence. Press **Done**.
5. Press **Save**, then **Review and deploy**. In the review, tick the model's draft. It says what changes: "Its when it runs changes." Press **Deploy the 1 chosen**.
:::

On **Pipelines**, the pipeline's **Started by** now reads "Schedule · every hour at :00".

A run that a schedule or an inputs change starts also runs every model that reads the model's table, in order. You do not set that on each model. See [How pipelines work](../../explanation/pipelines/how-pipelines-work#a-run-starts-what-reads-the-model).

## Run it with what reads it

:::steps
1. On **Pipelines**, press the pipeline's name, or **Open pipeline**. The graph shows each model with the derived table it builds, and the tables it reads before it.
2. Choose the model's card, `revenue/daily_by_clinic`. The drawer lists **READS** and **READ BY**, and under **Run** it has three buttons: **Run…**, **Run with what reads it…** and **Run from here to…**. The last two are grayed out for a model that nothing reads, and the drawer says "No model reads it, so it runs alone."
3. Press **Run with what reads it…**. A sheet opens, titled "Run with what reads it". It says "This run and the models after it change 2 tables" and how many rows, which of them are rebuilt from scratch, and which models read each table.
4. Press **Run 2 models**. A message says "Started a run of 2 models." with **Open the run**, which opens [the run's page](../../reference/screens/operate/pipeline-run).
:::

The graph is one way to start a run. The [assistant](../../reference/assistant) can start one too: ask it to run a model, with what reads it, or only to the models you name. Its card names each model in the order they run, and the run is recorded as started from the assistant, by you. It needs `model_run:write` too. It shows a card first, unless the chat is in Auto and a tenant admin listed the model, or a folder it is in: a run of several models goes without a card only when each is listed.

To stop at a model on the way, choose **Run from here to…** instead. The graph says "Run from `revenue/daily_by_clinic` to the models you choose. What it reaches is highlighted; choose one or more of them." Choose a highlighted card, press **What this run changes**, read the sheet, and press **Run**. Only the models on the way from the first to the ones you chose run. **Run…** runs the model alone.

A run runs what is deployed. A model that only a draft makes can be run once it is deployed.

## See what each model did

:::steps
1. Open **Operate**, then **Runs**, and set **Kind** to **Models**. A run of models is one row, with the model you asked for under **Target**, **By hand** under **Trigger** and its state.
2. Press the row. The panel on the right shows **Asked for** ("`revenue/daily_by_clinic`, and every model that reads it"), **Started**, **Finished**, **Started by** and **Version**, then **2 models**: each model with its state and what it wrote, for example "0 added, 0 changed, 0 removed".
3. Press **Open full view**. The run's page lists the models in the order they run, with each one's status, rows written and tests. Press a model to read its run: what it read, what its `SELECT` gave, what it wrote, each test, and the statement that ran. **Graph** draws the same models as cards.
:::

## The result

The model has a schedule, or an inputs trigger, in its deployed version. The run you started is in **Runs**, with each model's state. The derived tables hold the rows the run wrote, and a reader sees them all at once when the run ends. On **Pipelines**, **Last cascade** says how long ago the run started.

The controls of the graph are in [The pipeline graph](../../reference/screens/build/pipeline-graph).

## If it does not work

- **The run buttons are grayed out.** Starting a run needs `model_run:write` in this workspace, and the drawer says so. Ask whoever manages roles.
- **The model shows Paused and the schedule does not fire.** The workspace's triggers are paused, or the model or its pipeline is. The drawer says "Every model in this workspace is paused. It is resumed where it was paused.", or "Its pipeline is paused", or offers **Resume**; a paused pipeline is resumed by **Pause this pipeline** at the top of its graph. Both take `trigger:write`. A run by hand starts it whatever its pause.
- **A model in the run says it was skipped.** A model with a pause on it is skipped in a run that did not name it: "It is paused, so it was not run. The models after it ran on the rows it had."
- **The run waits.** A model runs once at a time, and a workspace runs a limited number of model runs at once: 2 until a tenant admin sets another number from 1 to 10 in the workspace's [settings](../../reference/screens/configure/settings), under **Model runs at once**. The model's run says "Queued: it starts when the workspace runs fewer models than it may at once." and starts when there is room.
- **"A run of the model is already waiting to start."** A run was already waiting for the same model. Wait for it, or open it in **Runs**.
- **A model in the run did not run.** It is **Blocked** because a model it reads failed, or **Tests failing**. See [Find out why a run failed](find-out-why-a-run-failed).
