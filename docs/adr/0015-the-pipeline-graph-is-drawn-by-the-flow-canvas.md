# Decision 0013: the pipeline graph is drawn by the flow canvas

Status: **proposed**, 2026-12-03. For 0.10.0 (#412), from the research on #404.
Date: 2026-12-03.
Supersedes: nothing. Extends decision 0009 (7), "one renderer", from flows to pipelines.

## Summary

0.10.0 draws a pipeline: each model and the table it builds as one node, with what each model reads. Decision 0009 (7) says there is one renderer for a graph, the flow canvas (`@xyflow/react` 13 with dagre). This record says the pipeline graph is drawn by that canvas too, and fixes what has to change in it so that the screens that show a pipeline (#404, #405, #406, #408) do not each answer it their own way.

- The canvas gets a **model node type**. It is added to the one `nodeTypes` map, beside the flow step's card, and shares its chrome, colours, focus ring and theme. There is no second `ReactFlow` set-up.
- A pipeline is laid out by **one dagre pass**. It does not use the flow layout's port ordering, and it runs **off the main thread** when the graph is large.
- **A folder is collapsed into one node by the graph given to the layout**, not by dagre's compound graphs. An open folder is a box drawn behind its nodes, sized from where they were placed.
- **Dashed means one thing in a pipeline**: a draft-only connection. Dimming means "outside what is highlighted".
- A **list view** draws the same graph data, and is the way the graph is read by keyboard and screen readers.

## Decision

1. **One renderer, more node types.**
   - `FlowCanvasParts.tsx` exports `nodeTypes = { flow: FlowNodeCard }` (`:384`). A `model` card is added there, and nowhere else. It has two parts: the model above (name, write mode), its derived table below (row count, `StatePill`, test badge, ownership badge). A custom table that a model reads is an `input` card, the plain half.
   - The card's size comes from `flowCanvas.ts` (`cardSize`), like a step's.
   - The read-only canvas, `FlowCanvas.tsx`, is today shaped for flows. Its props take a `FlowRunDetail` and `readRun`, and its height is capped at 640 px, for a graph inside a page. The parts that are not about flows are moved out first: the `ReactFlow` props, `CANVAS_COLORS`, the fit rules, `Controls` and `FlowMiniMap`. `FlowCanvas` and the pipeline graph are then both built on them. There is no copy (POLISH-013).
   - The contexts the cards read stay as they are: `NodeRuns` for status, `NodeUnreached` for what is dimmed and `NodeProblems` for problems. A pipeline passes its own maps.

2. **Layout.**

   Measured with `@dagrejs/dagre` 3.1.4 in Node 24, on a pipeline-shaped graph: 15% inputs, each model reading 1 to 3 earlier nodes, cards 232 by 124. Each figure is the median time in ms.

   | nodes (edges) | one dagre pass | `autoLayout` (flows) | dagre compound, one cluster per folder | folders collapsed |
   |---|---|---|---|---|
   | 50 (78) | 21 | 53 | 34 | 4 |
   | 200 (339) | 145–159 | 329 | 372 | 36–41 |
   | 500 (862) | 1,123 | 3,635 | **throws** | 401 |

   - The flows' `autoLayout` (`flowCanvas.ts:153`) lays a graph out up to six times, and passes every connection through a point of its own, so that named ports keep their order. A model has one way out, so a pipeline does not need this. It takes one pass.
   - Up to about 200 nodes, that pass takes under a fifth of a second and can run as the page draws. Above that, it runs in a Web Worker, so the screen does not stop. The page shows the list view or the folders collapsed while it runs. The positions are kept per pipeline and version, so a graph is laid out once until it changes.
   - The graph opens with **folders collapsed** when it has more than about 200 models, and opens on a model's neighbourhood ("N levels up or down") when it is opened from a model.
   - At 500 nodes, `onlyRenderVisibleElements` (xyflow 13) is on, so only what is in view is drawn.

3. **Folders.**
   - dagre's compound graphs (`setParent`) are slower than a plain pass, and at 500 nodes with folders they threw "Not possible to find intersection inside of the rectangle". They are not used.
   - **Collapsed**, a folder is one node in the graph given to the layout. Its connections are the connections that cross its edge, merged. The node says how many models it holds and the worst status among them.
   - **Open**, a folder is a group node drawn behind its models, with `parentId` (xyflow 13). It is sized from the box around the positions they were given, and has no part in the layout.

4. **What lines and shading mean.**
   - In a flow, a dashed connection means "not taken by this run" (`EDGE_NOT_TAKEN`, `FlowCanvasParts.tsx:53`) or "the error path" (`canvasEdges.ts:36`). A dashed card means "not reached" (`:194`).
   - A pipeline has neither, so in a pipeline dashed means **only in a draft**, for a connection and for a card. A model changed in a draft carries the shared draft marker (#402). The edge style is named once in `FlowCanvasParts.tsx` (`EDGE_DRAFT`), beside the others, with a legend on the graph.
   - **Highlighting what a model reaches** (to choose "run from here") dims everything else, as a run dims what it did not reach. The reachable set is worked out from the graph's own edges (xyflow's `getOutgoers`, repeated). It is the same set the impact preview lists.

5. **Live status.**
   - A node's status is a `StatePill` state (`kit/status.tsx:87`), through `NodeRuns`. The new states (fresh, stale, tests failing, blocked, never built) are added to `STATES`, and are not drawn by the card itself.
   - Updates come from the workspace's event stream (`stream.ts`). That stream carries `run`, `flow_run` and `step` today, and gets a kind for a model run (#401). The graph reads the statuses again when one arrives, as run pages do. The event never carries data.

6. **Minimap.** The editor's `FlowMiniMap` (`screens/flow/FlowMiniMap.tsx`) is used as it is, with its toggle and the choice it keeps. Its paint function learns the model card's status colours.

7. **List view.**
   - The same nodes and edges, as a table: model, folder, status, what it reads, what reads it, last run. It is sorted in run order (topological), and filtered by the same search and "only failing or stale" as the graph.
   - It is the graph's keyboard and screen-reader form, and what a phone shows (status and history only).
   - The canvas keeps its `ariaLabel` per card (name and status), as flows do.

## Consequences

- #404 builds the model card and the shared canvas set-up first. #405, #406 and #408 then draw on them.
- A pipeline over about 200 models costs a worker and a layout cache. Smaller ones cost nothing new.
- A dashed line means different things in a flow and in a pipeline. The legend on each graph says which. The other choice was to change how a flow draws a run, after 0.8 made it so, and it was rejected.
- No new dependency. ELK (`elkjs`) lays out compound graphs well, but it would be a second layout engine and a large one. It is weighed again only if collapsing and the worker are not enough.

## Rejected

- **A second renderer** for pipelines, such as a hand-drawn SVG or a lineage library. This is what decision 0009 (7) removed for flows.
- **dagre compound graphs for folders.** They are slow and they failed at 500 nodes (2).
- **The flows' `autoLayout` for pipelines.** It is three times slower, for port ordering that a model does not have.
