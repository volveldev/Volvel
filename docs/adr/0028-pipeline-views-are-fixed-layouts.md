# Decision 0028: pipeline views are fixed layouts

Status: **accepted**, 2026-12-10. For 0.12.2 (#687), from #677.
Date: 2026-12-10.
Amends: decision 0015 (the pipeline graph is drawn by the flow canvas), sections 2 and 3, and decision 0009 (7), "one renderer", for the views of pipelines. Builds on decision 0027 (a pipeline is a folder of models and an optional `pipeline.yaml`).

## Summary

Decision 0015 drew the whole workspace as one graph, laid out by dagre, with each folder collapsed into a node or opened into a box. Opening a folder ran the layout again: the folder that was clicked moved, often to the bottom, with no motion, and it looked as if nothing happened (board 00 of the owner's mock, F8). A folder was also the same idea as a pipeline, drawn as another thing (F7).

From 0.12.2 every view of pipelines has a **fixed layout**: where a thing is drawn follows from what it is, never from a layout pass that runs again when something opens.

1. **Workspace lineage is lanes** (#677). Every pipeline is a lane, in the order of their names, the models in no pipeline last. The tables and data sources they read are a column beside the lanes. A table's card sits beside the first lane that reads it, with an edge into each lane that reads it. A closed lane lists every model as a chip with its status. Opening a lane grows it down from its own top over 200 ms: the lanes below slide down with it, and the opened lane never moves. Under reduced motion it changes at once.
2. **A pipeline's page is columns** (#676): what feeds it, its models in run order, and what reads it. Selecting a card opens a side panel; nothing moves.
3. **No pipeline is ever a node.** There is no folder node, folder box, folder drawer or folder pause. A pipeline's pause is a switch of its own, `PipelinePause`, on its page (and #676's Settings tab and ⋯ menu). The API keeps its words (`…/models/pauses/<folder>`, `pausedBy: "folder"`; #687 settled default 7). *Amended by [decision 0031](0031-folders-organize-a-workspace-and-folder-yaml-names-them.md), section 7 (#763): a sub-pipeline is a group that opens in place on its parent's page, and a run's page frames each pipeline of the run with its title. A pipeline is still never a node of a graph.*
4. **Lanes and columns are plain DOM, not the flow canvas.** A lane is a section in a CSS grid, its chips and cards are links and articles, and the edges are an SVG drawn over the grid from where the cards are (measured after each draw, and while a lane grows). This amends decision 0009 (7) for these views: the flow canvas stays the one renderer for graphs that need a canvas (flows, a run's cascade), and lineage and a pipeline's columns are lists with lines, not a canvas.
5. **The run page's cascade stays on the flow canvas** (`PipelineRunPage.tsx`), laid out by one dagre pass as decision 0015 says. It draws one finished run, nothing in it opens or collapses, and so the layout never runs again under a person's click. Its models are grouped by pipeline: each pipeline is a block of rows across the columns it spans, and its frame holds only its own models (`framedLayout` in `pipelines/frames.ts`, #810). No pipeline is a node there either.
6. **The addresses.** A pipeline's page is `…/pipelines/p/<pipeline>` (`pipelineHref`), with `?model=` for the model chosen. The `p/` keeps it apart from `pipelines/new`, `pipelines/edit/…` and `pipelines/graph`, whatever a pipeline is called. Lineage is `…/pipelines?view=lineage`, and the list `…/pipelines?view=list`; the last one chosen is kept per tenant (`pipelines.view:<tenant>`). The old `…/pipelines/graph?…` addresses redirect (`graphAddressNow`): `model=` or `focus=` to the model's pipeline page with it chosen, `folder=` to that pipeline's page, `view=list` to the list, and anything else to lineage. The models in no pipeline have no page (#687, settled default 9): one opens in its editor.
7. **Until the pipeline page lands (#676)**, `pipelines/p/<pipeline>` draws that one pipeline's graph on the flow canvas: its models, what they read and what reads them, and no other pipeline. That graph has no folder nodes and nothing that opens. #676 replaces it with the columns of (2).

## Context

| Fact | Evidence |
| --- | --- |
| Opening a folder re-ran the layout and moved the folder clicked | board 00 (F8); `drawnGraph` with `collapsed`, `usePipelineLayout`, before this change |
| A folder was a node, a box, a drawer and a pause beside the pipeline | `FolderNodeCard`, `FolderBoxNode` (`FlowCanvasParts.tsx`), `FolderDrawer`, `FolderPause` (`PipelineGraph.tsx`), before this change |
| The redesign draws a pipeline as a lane and as a page | boards 02 and 03 of the owner's mock (#687) |
| Decision 0015 chose one dagre pass because compound layouts were slow and failed at 500 nodes | decision 0015, section 2 |
| The flows' builder and the run page still need a canvas: zoom, pan, a minimap, a large graph | `FlowCanvas.tsx`, `PipelineRunPage.tsx` |

## Measures

Lineage on the walk machine (WSL2, Chromium, production build), with a workspace answered by stand-ins of 50 pipelines and 300 models, each pipeline reading two of 40 tables:

- lineage opened from the list, its four answers fetched and 50 lanes, 300 chips and 110 lines drawn: 364 to 391 ms over three runs. A cold page load to the 50th lane: 498 ms, and 1,152 ms once, when the console's files were read again;
- a lane opened: its six cards drawn 24 to 40 ms after the press, its growth done at 215 to 265 ms (the 200 ms of the motion, and the frame it is seen to end in). Under reduced motion it changes at once.

dagre and its worker stay: the flows' layout (`flowCanvas.ts`) and the run page's cascade use them.

## Options considered

- **Keep the canvas and pin the layout** (lay the whole graph out once, then never again). Opening a folder still has to put its models somewhere: either everything below moves by a layout the person did not ask for, or the open folder overlaps what is under it.
- **Lanes on the flow canvas** (each lane a group node). The canvas would then be laying out a list. A lane's height would be set by hand, the edges would be the canvas's, and keyboard order, Tab and screen readers would read a canvas instead of a list of sections and links. Plain DOM gives all of that, and the motion is the browser's own.
- **Lineage as a list only.** The question it answers, which tables feed which pipelines, is about the lines between them. The list (#675) stays the view for a phone, where lineage opens as the list (§5: a list view for every graph).

## Consequences

- `drawnGraph` takes only what to keep. `folderNode`, `worstOf`, `folderBoxes` and the canvas's folder cards are gone.
- The pipeline page (#676) builds on `lineage.ts`'s shape of a pipeline and on `ModelCard` and `ModelChip` (`pipelines/ModelCard.tsx`), and on `PipelinePause`.
- Docs that described the workspace graph and its folders are rewritten in #686.
