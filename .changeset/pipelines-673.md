---
"@volvel/sdk": patch
---

### For tenant developers

- **A model can be run after what it reads, and a whole pipeline can be run at once.**
  `volvel run <model> --upstream` runs every model it reads, directly or not, extracts included,
  and then it, in one pipeline run. `volvel run --pipeline <folder>` runs every model of a
  pipeline in the order they read each other; a model it reads outside the folder is read as it
  is, and `--downstream` adds what reads the pipeline's models. `POST …/models/run` takes
  `upstream`, and `pipeline` in place of `model`. The assistant's `run` takes both, and Auto runs
  them without asking when each model is listed, or its folder is.
- **A run's check says which days each model will rewrite.** `volvel run … --check`, and `check`
  on `POST …/models/run`, give each incremental model's window, from its table's highest value
  less the lookback to now, worked out as the run works it out; a model that replaces its table
  says it rewrites it whole. A model with a run going says so, with that run.
