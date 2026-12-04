---
"@volvel/sdk": minor
---

### For tenant developers

- **Model runs at once is a workspace setting.** A tenant admin sets it under the workspace's settings, beside the run limit: from 1 to 10, 2 until it is set. More at once means more load on the database. The runner uses a new value from the next model it queues, without a restart, and the change is in the audit log with the other settings. `PATCH …/workspaces/<id>` takes `modelRunsAtOnce`.
- **A run is found by the ID Runs shows.** The search palette and Runs' search find a script, flow or model run by the last 8 characters of its ID, as the list shows them, as well as by its whole ID or its first 8 or more; cancelling what Runs' search shows cancels the same runs.
- **The pipeline graph is read in run order.** Tab goes through its cards left to right, then top to bottom, as the models run, and a flow's graph in the way it runs. A drawer that opens over a graph or a list, on a tablet or a phone, puts the focus on its title, as it does beside the list, not on the first control inside it.
- **Counts and permissions in words.** A model's card says "1 row", not "1 rows", and so do a pivot's description and an import's summary. A control held back for lack of a permission says what the permission lets a person do, then its name: "Starting a run of a model takes the permission to run models (`model_run:write`)".
