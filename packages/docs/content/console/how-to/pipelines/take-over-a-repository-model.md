---
title: Take over a repository model
description: Change in the console a model that was deployed from the repository, deploy the change, and know what the next deploy of the repository does.
subjects: [pipelines, models]
since: "0.10"
---

## Take over a repository model

By the end you will have changed `revenue/clinic_summary`, which Fernhill deployed from its repository, in the console, and deployed the change. The model is then kept in the console.

## Before you start

- A dev workspace such as Fernhill's `sandbox`, and a model that says **In the repository** in its editor, and **Repository** under **Lives in** on [Pipelines](../../reference/screens/build/pipelines). A production workspace shows models read only.
- `resource:write` and `deployment:write`. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- Read what a take-over does: [How pipelines work](../../explanation/pipelines/how-pipelines-work#where-a-model-is-kept). The repository still holds the file. Take a model over only when the console should be where it is changed from now on, or for a change you will bring back to the repository.

## Open the model

:::steps
1. Open **Build**, then **Pipelines**. The list says **REPOSITORY** under **Lives in** for `revenue`. Press the arrow at the start of its row, **Show the models of revenue**: its models are listed under it.
2. Press **Edit** beside `revenue/clinic_summary`. (Or press **Open**, or the pipeline's name, for its page; press the model's card, then **Open model**.) The editor opens read only. A thin bar over the SQL says "Read-only. The repository owns this model; change it there, or take it over to change it here." The header says **In the repository**.
:::

A pipeline's page has its own bar and its own **Take over…**. It takes over the pipeline's `folder.yaml` alone, which holds its title and its description; each model is taken over in its own editor.

## Take it over

:::steps
1. In the bar, press **Take over…**. It asks "Take over revenue/clinic_summary?" and says, in three lines:
   - "You can change it here. Your changes are a draft until you deploy."
   - "Once deployed, the console owns it."
   - "Repository deploys are then refused until `volvel pull` brings your change into the repository, or `--force` takes it back."
2. Press **Take over**. The bar is gone and the header's badge says **Draft**. The SQL, the settings and the popovers can be changed.
3. Make the change. For example, press the description under the name and change it, or change the `SELECT`. Each change is saved to the draft on its own: the badge says **Saving…**, then **Draft · 1 change**.
4. Press **Deploy draft**. It asks "Deploy revenue/clinic_summary?" and says what changes, for example "It changes its description." Press **Deploy** to deploy this model alone: your other drafts stay drafts. Or press **Review** at the top to see every draft first: the model is listed under **MODELS** as **CHANGED**, with what changed. Tick it and press **Deploy the 1 chosen**.
:::

## The result

The model says **In the console** on **Pipelines**, on [its pipeline's page](../../reference/screens/build/pipeline-page) and in its editor, and you change it there. Its derived table keeps its rows, and the review says whether the next run builds it again from scratch.

The next deploy of the repository is refused while it would overwrite what the console changed: "The console changed or made resources that this deploy would overwrite or remove. Run `volvel pull`, review, commit, and deploy again." To bring the change back, run `volvel pull`, review the file it writes, and commit it. To give the model back to the repository instead, deploy with `--force`: the model is **In the repository** again, and the console's change is gone. See [Write a model in the repository](../../../develop/how-to/pipelines/write-a-model-in-the-repository).

## In the console and in the repository

A model is one file, `<path>.model.yaml`, in the repository and in the console alike: this one is `platform/revenue/clinic_summary.model.yaml`. The editor writes the keys of that file, and **File**, above the editor, shows it. Taking it over adds a draft of the same file in the console; the repository's copy does not change until you run `volvel pull` and commit.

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
```

A model defined in code in the repository, a `.model.ts` file, cannot be taken over: the bar says "Read-only. The repository owns this model; change it there." The same bar and the same three lines are used by every editor that can take a resource over. See [Definitions in code](../../../develop/explanation/cli/definitions-in-code), and [The model editor](../../reference/screens/build/model-editor#the-thin-bar) for the bar.

## If it does not work

- **There is no Take over… button.** The workspace is a production workspace, you lack `resource:write`, or the model is defined in code: the bar says "Read-only. The repository owns this model; change it there."
- **You took the model over, and you changed your mind.** In ⋯, press **Delete draft**. It asks "Delete this draft?" and says "The model goes back to how it was last deployed." Press **Delete draft**. The model stays **In the repository**.
- **A deploy of the repository is refused.** The model, or another resource, was changed in the console after the repository last had it. Run `volvel pull`, review, commit, and deploy again, or deploy with `--force` to take the repository's version.
- **The deploy review says "No change that matters to how it runs."** The change is to a description or another part that does not change how the model runs. It deploys all the same.
