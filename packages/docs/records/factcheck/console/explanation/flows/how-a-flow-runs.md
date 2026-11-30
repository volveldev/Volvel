# Fact-check record: console/explanation/flows/how-a-flow-runs

Code as of branch `phase-31-write-the-docs`, 2026-11-23. Written by the page's writer. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |

| Sweep every 2 s, up to 200 runs; three failed passes fail the run | apps/control-plane/src/kernel/execution/background.ts:29; apps/control-plane/src/kernel/flows/engine.ts:1570,1581-1594 | second agent, 2026-11-30 | holds |
| Foreach 1000 items; flow depth 10; answer 256 K | engine.ts:43,1133-1135,1359,531,1037 | second agent, 2026-11-30 | holds |
| 200 steps, 1000 connections | schemas/kinds/flow.v1.schema.json:27,849 | second agent, 2026-11-30 | holds |
| First path starts a step; Join waits for paths that can still arrive | engine.ts:797-810 | second agent, 2026-11-30 | holds |
| Workspace concurrency limits script runs only | apps/control-plane/src/kernel/execution/runs.ts:607-613; apps/control-plane/src/routes/workspaces.ts:417 | second agent, 2026-11-30 | holds |
| Events started by events 10 deep | apps/control-plane/src/kernel/flows/events.ts:18 | second agent, 2026-11-30 | holds |
| A canceled run publishes platform/run-finished with status cancelled | apps/control-plane/src/kernel/execution/runs.ts:855-858; apps/control-plane/src/kernel/flows/engine.ts:484-513 | second agent, 2026-11-30 | holds |

## Second check, 2026-11-23

Checked by: second agent, 2026-11-23. Every label and quoted string was searched for in `apps/console/src` and the manifest source by script; the ones below were read in the code or run on the instance (http://localhost:8091, own workspace `flows-check` and own flows `flows-…`).

- Sweep every 2000 ms (background.ts:29), 200 runs a pass (engine.ts:1349-1371), failed after 3 tries (engine.ts:1393). Depth 10 (engine.ts:1197, events.ts:13), 256 K response (engine.ts:484), 25 s answer wait (engine.ts:487), 1000 for each items (engine.ts:40), 1000 edges (kinds.ts:972).
- Corrected: canceling a flow run does not publish `platform/flow-run-finished` (cancelFlowTree, engine.ts:1202-1240, never reaches afterFlowRun); it cancels script runs, each publishing `platform/run-finished` with `cancelled` (execution/runs.ts:677-680). fault fixed (fa): a canceled flow run now publishes `platform/flow-run-finished` with `cancelled` (engine.ts:494, publishFlowRunFinished), so the page now says so, confirmed in the code.
- Link to develop/reference/platform-events resolves to the generated page (packages/docs/generated/develop/reference/platform-events.md).

## 0.8 (issue #160)

Code as of commit `339944c6`. The parts of the page changed for 0.8, by the writer, walked on a throwaway Fernhill instance (`http://localhost:8271`).

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| An approval leaves by approved, refused or gave up; approved with no path ends well; refused or gave up with none fails with the old words | `apps/control-plane/src/kernel/flows/engine.ts:607-665`; `apps/console/src/screens/FlowApproval.tsx:462-466,500-503`; `packages/manifest/src/flow.ts:208-212` | second agent, 2026-11-30 | holds |
| Error path only for a real failure | `packages/manifest/src/kinds.ts:1010-1013`; `apps/control-plane/src/kernel/flows/engine.ts:614-622` | second agent, 2026-11-30 | holds |
| Deploy and test run check expressions first | `apps/control-plane/src/kernel/execution/bundles.ts:101-187`; `apps/control-plane/src/routes/authoring.ts:1515-1544` | second agent, 2026-11-30 | holds |

The rest of the page is unchanged from its phase 31 record (paths, joins, waiting, versions, limits) and was not re-run.

## Second check (2026-11-30)

Checked by a second agent at commit `339944c6` with the branch `docs/flows-0-8`. Every claim on the page was read in the code, the parts unchanged from phase 31 too: the 2-second sweep of up to 200 runs and the three tries (`background.ts:29`, `engine.ts:1570,1581-1594`), the join rule (`engine.ts:797-810`), the approval outcomes and their words ("Rejected:", "Nobody decided before the approval timed out.", `engine.ts:607-665`), the error path only for a real failure, the output of the last steps (`engine.ts:1309-1321`), the limits (200 steps, 1000 connections, 1000 items, 10 deep, 30 days, 256 K, workspace limit 1 to 1000), the deploy order of kinds (`deploy.ts:1048`) and the canceled events (`runs.ts:855-858`, `engine.ts:484-513`). Nothing on the page was corrected. The sources of the phase 31 rows had moved: their lines are corrected in the table.

