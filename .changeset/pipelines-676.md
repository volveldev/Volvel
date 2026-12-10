---
"@volvel/sdk": patch
---

### For tenant developers

- **Each pipeline has its own page**, at `pipelines/p/<pipeline>`. Open a pipeline from Build ›
  Pipelines or from Lineage to see what feeds it, its models in the order they run, and what uses
  the last of them, with its runs and its settings in tabs of their own. Choosing a model opens a panel with how it works, what it reads
  and what reads it, and its columns. Rename and remove a pipeline from its page, and pause it
  there: its settings say who paused it and when, or that the workspace's pause holds it.
- **Run says what each choice will do before you press it.** Under "Run this model" it says, for
  example, "Rewrites Dec 6 to now, about 40 rows"; under "Run the pipeline", "2 models,
  vetbase/visits first". A choice that would be refused says why, and a run already going is
  said and opened instead. Run is offered on a phone too.
- "Run from here to…" is no longer offered in the console: run a model with what reads it, or
  run the whole pipeline. `volvel run <model> --to <model>` and the API still take it.
