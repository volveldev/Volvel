---
"@volvel/sdk": minor
---

### For tenant developers

- **A pipeline run has a page of its own.** Open a model's run from Operate › Runs, a derived table's History or a notice after Run, and its page lists the models of the run in the order they run, and draws them as a graph, each with how it ended, what it wrote and how its tests went. It says which model failed and why, and opens on that model.
- **Each model's run, on the same page.** What started it and from where (by hand from the console, the CLI or the API, a schedule, its inputs changing, a retry), when it waited, ran and ended, the rows it read from each input, the rows its SELECT gave and how many were added, changed and removed, each test with a few of the rows that failed it, and the statement that ran. A model that was blocked or is still waiting says what it waits for. Its address, `…/pipeline-runs/<id>/models/<model run id>`, can be shared, and survives a reload.
- **Cancel, and three kinds of retry.** A run that goes on can be canceled. One that ended can be run again as it was asked, or only what failed (the models that failed, failed their tests, were blocked or canceled), or from one model: that model alone, or with every model of the run that reads it. Each retry is a new run that says which run it retries; every model reads its inputs again. The API's `POST …/pipeline-runs/<id>/retry` takes the same choices: `{"only": "failed"}`, or `{"model": "<path>", "downstream": true}`.
