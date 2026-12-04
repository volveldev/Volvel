---
"@volvel/sdk": minor
---

### For tenant developers

- **See how your models feed each other.** A workspace's pipeline graph (`…/pipelines/graph`) draws each model and the table it builds as one card: what starts it and how it writes above, the table's status, rows, tests and where it is kept below. The tables a model reads are plain cards before it, and a model runs after the models it reads, left to right.
- **Drafts on the graph.** In a dev workspace, **With drafts** shows the graph as it will be once your drafts are deployed: a model a draft makes has a dashed card, a connection only a draft makes is dashed, and a legend under the graph says so.
- **Large graphs stay readable.** Find a model or a table, show only the models that are failing or stale, focus on a model's neighbourhood a number of levels up and down, and collapse a folder into one card that says how many models it holds and the worst status among them. The map of the graph is there as in the flow editor.
- **A list of the same graph,** in run order, for the keyboard, screen readers and phones: each model with its folder, status, what it reads and what reads it. On a phone the graph is this list.
- **Choosing a card opens its drawer,** with its status in words, how it writes, its tests and starts, what it reads and what reads it, and **Open editor**. From a tablet up, **Run**, **Run with what reads it** and **Run from here to…** (which highlights what the model reaches) show first which tables the run would change. Models can't be run from the console in this version yet: the button says why.
