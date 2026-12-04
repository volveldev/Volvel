---
title: Take over a repository model
description: Change in the console a model that was deployed from the repository, deploy the change, and know what the next deploy of the repository does.
subjects: [pipelines, models]
since: "0.10"
---

## Take over a repository model

By the end you will have changed `revenue/clinic_summary`, which Fernhill deployed from its repository, in the console, and deployed the change. The model is then kept in the console.

## Before you start

- A dev workspace such as Fernhill's `sandbox`, and a model that says **In the repository** on [Pipelines](../../reference/screens/build/pipelines). A production workspace shows models read only.
- `resource:write` and `deployment:write`. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- Read what a take-over does: [How pipelines work](../../explanation/pipelines/how-pipelines-work#where-a-model-is-kept). The repository still holds the file. Take a model over only when the console should be where it is changed from now on, or for a change you will bring back to the repository.

## Take it over

:::steps
1. Open **Build**, then **Pipelines**, and press the `revenue` row. The panel says **In the repository** under **Kept**. Under **Its models**, press `clinic_summary`.
2. The editor opens read only, with **In the repository** at the top and the notice: "This model was last deployed from the tenant's repository, and is changed there. Take it over to change it here: once its draft is deployed it is kept in the console. A deploy of the repository is then refused until volvel pull brings the change to the repository, or --force takes it back."
3. Press **Take it over**. The notice becomes "You are taking this model over from the repository", and the SQL and the settings can be changed. **Rename**, **Remove** and **Save** appear.
4. Make the change. For example, in **About**, under **What it is for**, change the description, or change the `SELECT`.
5. Press **Save**. The header says **Draft** beside **In the repository**: it stays there until the draft is deployed.
6. Press **Review and deploy**. The model is listed under **MODELS** as **CHANGED**, with what changed. A change that does not matter to how the model runs says "No change that matters to how it runs." Tick it and press **Deploy the 1 chosen**.
:::

## The result

The model says **In the console** on **Pipelines**, on [the pipeline graph](../../reference/screens/build/pipeline-graph) and in its editor, and you change it there. Its derived table keeps its rows, and the review said whether the next run builds it again from scratch.

The next deploy of the repository is refused while it would overwrite what the console changed: "The console changed or made resources that this deploy would overwrite or remove. Run `volvel pull`, review, commit, and deploy again." To bring the change back, run `volvel pull`, review the file it writes, and commit it. To give the model back to the repository instead, deploy with `--force`: the model is **In the repository** again, and the console's change is gone. See [Write a model in the repository](../../../develop/how-to/pipelines/write-a-model-in-the-repository).

## If it does not work

- **There is no Take it over button.** The workspace is a production workspace, or you lack `resource:write`, or the model is defined in code: the editor says "This model lives in the repository. Change it there and deploy: the console shows it as it is deployed."
- **The editor says you are taking the model over, and you changed your mind.** Press **Discard draft**. The model goes back to how it was last deployed and stays **In the repository**.
- **A deploy of the repository is refused.** The model, or another resource, was changed in the console after the repository last had it. Run `volvel pull`, review, commit, and deploy again, or deploy with `--force` to take the repository's version.
