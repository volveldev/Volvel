---
"@volvel/sdk": patch
---

### For tenant developers

- **Lineage shows each pipeline as a lane, with the tables it reads.** On **Pipelines**, choose
  **Lineage** beside the title: every pipeline is a lane in a fixed place, its models listed as
  chips with their status, and the tables and data sources it reads beside it. Opening a lane
  shows its models in place, as cards that say what each does and what starts it; the lanes
  below make room, and nothing else moves. The view you chose last is kept for you in each
  tenant, and it is in the address as `?view=lineage`. On a phone the list opens, with lineage
  a press away.
- **Each pipeline has a page of its own**, at `pipelines/p/<pipeline>`: its graph, with only its
  models and what they read or what reads them, and **Pause this pipeline** at the top. The
  workspace graph and its folder boxes are gone. **Old pipeline graph links open the new
  pages**: a link to `pipelines/graph?model=…` opens the model on its pipeline's page, one with
  `folder=` opens that pipeline, and any other opens lineage.
