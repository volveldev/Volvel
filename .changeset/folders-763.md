---
"@volvel/sdk": minor
---

### For operators

- **After the upgrade, a run of a pipeline runs its sub-pipelines too.** A sub-pipeline is a folder
  of models inside a pipeline's folder. A retry of a run made before 0.13 also runs them, because
  a retry runs what the pipeline holds at the time of the retry. Tell the people who run pipelines
  by hand or from CI before you upgrade.

### For tenant developers

- **A run of a pipeline now runs its sub-pipelines too.** For example, `revenue/forecast` is a
  sub-pipeline of `revenue`. A run of `revenue` runs every deployed model in `revenue` and in each
  folder under it, in one pipeline run. The models run in the order they read each other, across
  all of the folders. Before 0.13, the run took only the models directly in the folder.
- **A retry of an older run of a pipeline runs its sub-pipelines too.** A run made before 0.13 ran
  only the models directly in its folder. Its retry now runs the sub-pipelines with them.
- **A folder whose models are all in folders under it is a pipeline.** `GET …/models/graph` and
  `GET …/models/status` list it. Each pipeline now says its `parent` and its `children`, and its
  `title` from its `folder.yaml`.
- **The status names the folder whose pause holds a model.** A model with `pausedBy: "folder"`
  has `pausedByFolder`, the path of the nearest paused folder above it. A pause of a pipeline
  holds its sub-pipelines. A sub-pipeline's own pause stays when its parent resumes.
- **The check of a run says each model's pipeline.** `POST …/models/run` with `check: true` gives
  each model its `pipeline` and `heldBy`, the pause that holds it. The plan's `pipelines` lists the
  pipelines of the run with their titles. The assistant's card for a run of a pipeline lists its
  models by pipeline and sub-pipeline.
- **The plan of a run and its page group the models by pipeline and sub-pipeline.** The plan of
  **Run the pipeline** lists the models in groups, with a count for each, and says which models a
  pause skips. Its button says how many models run, such as **Run 7 models**. The run's page
  groups the model runs in the same way, in the list and on the graph.
- **A parent pipeline's page shows each sub-pipeline as a group that opens.** The group shows the
  sub-pipeline's title, its number of models and its worst status. It opens in place, in the
  graph and in the list. A sub-pipeline whose parent is paused says "Paused with its parent", with
  a link to the parent.
- **Lineage puts each sub-pipeline's lane under its parent's.** The lane shows the parent's title
  before its own, such as "Revenue › Forecast".
