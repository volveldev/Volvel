# Fact-check record: console/reference/flows/steps

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Section order and It gives lines | `apps/console/src/screens/FlowInspector.tsx:35-85`; `apps/console/src/screens/FlowEditor.tsx:2804-2877` | second agent, 2026-11-30 | corrected: the list of sections left out **What arrives**, which a Join has after **Runs**. Added. |
| Run a script: What <script> takes, Field by field / One expression, Uses and Reaches nothing outside the flow | `apps/console/src/screens/FlowEditor.tsx:2478-2486`; `apps/console/src/screens/FlowSteps.tsx:242-486`; `apps/console/src/screens/FlowStepFields.tsx:488-581` | second agent, 2026-11-30 | holds |
| Run a flow: Which flow, Always the same one / Chosen by the data, Flows it may start | `apps/console/src/screens/FlowStepRunFlow.tsx:142-257` | second agent, 2026-11-30 | holds |
| Set values: Name, Worked out from, Value button, 50 values | `apps/console/src/screens/FlowStepSet.tsx:40-87`; `apps/console/src/screens/FlowRows.tsx:32-230` | second agent, 2026-11-30 | holds |
| Answer the request: Status, Headers, Body, What will be sent, 256 KB | `apps/console/src/screens/FlowStepAnswer.tsx:267-352` | second agent, 2026-11-30 | holds |
| Branch: Cases, tried in order; Write as an expression; output `case` | `apps/console/src/screens/FlowEditor.tsx:3319-3414`; `packages/manifest/src/flow-schemas.ts:160-208` | second agent, 2026-11-30 | holds |
| For each: What it runs for each item, Items, Each item gets, How many at once, Keep going | `apps/console/src/screens/FlowStepForeach.tsx:63-238` | second agent, 2026-11-30 | holds |
| Wait: For a time / Until a date, Pick a date and time, Wait until; 1 s to 30 days; until has an error path | `apps/console/src/screens/FlowStepWait.tsx:14,64-157`; `packages/manifest/src/flow.ts:9-10,530-537`; `apps/console/src/flowCanvas.ts:96-100` | second agent, 2026-11-30 | holds |
| Approval: What is being approved, Shows the approver, Who may decide, Gives up after, Listed in, three outcome pickers | `apps/console/src/screens/FlowApproval.tsx:376-511` | second agent, 2026-11-30 | holds |
| Approved with no step ends the flow well; refused and gave up fail with the old words | `apps/console/src/screens/FlowApproval.tsx:455-507`; `apps/control-plane/src/kernel/flows/engine.ts:645-664` | second agent, 2026-11-30 | holds |
| Gave up goes to shown only with a time limit or a connection | `apps/console/src/screens/FlowApproval.tsx:455-475` | second agent, 2026-11-30 | holds |
| Approval output and decided_by null when it gave up | `packages/manifest/src/flow-schemas.ts:54-72`; `apps/control-plane/src/kernel/flows/engine.ts:1215-1224` | second agent, 2026-11-30 | holds |
| Fail: Message, nothing can follow | `apps/console/src/screens/FlowStepFail.tsx` | second agent, 2026-11-30 | holds |
| 200 steps, 1000 connections, no loops | `packages/manifest/src/kinds.ts:708-710,996`; `packages/manifest/src/flow.ts:610-618` | second agent, 2026-11-30 | holds |
| Limits: 20 of each reach, 1 to 50 set values, 20 cases, status 200 to 599, 20 headers, 1 to 50 flows, 1 to 20 at once, title 200, 30 days | `packages/manifest/src/kinds.ts:658-700,797-801,816-833,856-866,890-895,926-941` | second agent, 2026-11-30 | holds |
| 1000 items, 10 deep, one at a time by default | `apps/control-plane/src/kernel/flows/engine.ts:43,1251,1359` | second agent, 2026-11-30 | holds |
| Answer at most 256 KB; some headers refused | `apps/control-plane/src/kernel/flows/engine.ts:531`; `packages/manifest/src/flow.ts:186-195` | second agent, 2026-11-30 | holds |
| Who may decide: Groups by key, Roles; empty means `approval:write`; groups matched by key, then name | `apps/console/src/screens/FlowStepFields.tsx:382-470`; `apps/control-plane/src/kernel/flows/approvers.ts:40-50,176` | second agent, 2026-11-30 | holds |
| Mailed to up to 50; links 48 hours; a refusal needs a reason; title masked | `apps/control-plane/src/kernel/flows/approvers.ts:248`; `apps/control-plane/src/kernel/flows/approval-links.ts:20`; `apps/control-plane/src/kernel/flows/engine.ts:1505`; `apps/control-plane/src/kernel/flows/approval-detail.ts:19-20` | second agent, 2026-11-30 | holds |
| Core nodes: timeouts, GET sends no body, Fail on an error status on by default, Read rows 1000 and 50, none retries | `packages/nodes/src/index.ts:57-88,122-124,162-166,218-245,277-290,321-325,399-400` | second agent, 2026-11-30 | holds |
| A script retries none by default | `packages/sdk/src/index.ts:329-332` | second agent, 2026-11-30 | holds |

## Second check (2026-11-30)

The second agent checked every row and every label of the steps table against the code at `339944c6` with the branch, and added rows for the limits, the approval's people and mail, the core nodes and retries. Corrected on the page: the section order now names **What arrives**, the Join's section. Source corrected for the wait's error path in `flowCanvas.ts`. Not verified: "a value written in a file that the list does not have is kept and shown as an expression", read from the panels' code without a run.
