# Fact-check record: start/tutorials/your-first-approval-flow

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Editor header on a new flow: New flow, Draft, Top to bottom, Left to right, Tidy up, Test, Save draft | `apps/console/src/screens/FlowEditor.tsx:2918-3092` | second agent, 2026-11-30 | holds |
| Decide, then answer: start, size (large / otherwise), large, small, top to bottom | `apps/console/src/screens/starters.ts:102-131` | second agent, 2026-11-30 | holds |
| Picker "Goes after large.", Approval tile, step approve connected with approved / refused / gave up | `apps/console/src/screens/flow/StepPicker.tsx:44-49`; `apps/console/src/flowCanvas.ts:89-94` | second agent, 2026-11-30 | holds |
| Default title Approve; Field, Label, Value; completion offers amount (number); "Gives a number." | `apps/console/src/screens/FlowApproval.tsx:203-251`; `apps/console/src/editor/celCompletion.ts:74-103` | second agent, 2026-11-30 | holds |
| Groups shows practice-managers; Gives up after (optional) Never; Listed in This workspace | `apps/console/src/screens/FlowStepFields.tsx:387-467`; `apps/console/src/screens/FlowApproval.tsx:406-448` | second agent, 2026-11-30 | holds |
| Approved goes to End of flow; Refused goes to Fail the run | `apps/console/src/screens/FlowApproval.tsx:462-466`; `apps/console/src/screens/FlowInspector.tsx:458` | second agent, 2026-11-30 | holds |
| Draft saved just now; address /flows/edit/tut-approve | `apps/console/src/screens/FlowEditor.tsx:2216-2228` | second agent, 2026-11-30 | holds |
| Banner "The test run is waiting at approve" with Approve as me, Refuse as me, Stop | `apps/console/src/screens/flow/RunBanner.tsx:15-51,203-210` | second agent, 2026-11-30 | holds |
| Rowan's row: Approve a large amount, Amount: 250, tut-approve · Sandbox, the Practice managers group | `apps/console/src/screens/Operate.tsx:1190,1233-1237`; `apps/control-plane/src/kernel/flows/approvers.ts:211` | second agent, 2026-11-30 | holds |
| Dialog Approve “Approve a large amount”? with Note (optional) | `apps/console/src/screens/Operate.tsx:1146-1151` | second agent, 2026-11-30 | holds |
| The test run succeeded; Went on by approved; It gave outcome, approved, comment, decided_by | `apps/console/src/screens/flow/RunBanner.tsx:35-39`; `apps/console/src/screens/flow/StepRun.tsx:129-143,225-229` | second agent, 2026-11-30 | holds |
| Refuse as me asks Why is it refused?; run fails at approve with Rejected: and the reason | `apps/console/src/screens/flow/RunBanner.tsx:117-147`; `apps/control-plane/src/kernel/flows/engine.ts:645-664` | second agent, 2026-11-30 | holds |

## Second check (2026-11-30)

Checked by a second agent at commit `339944c6` with the branch `docs/flows-0-8`, in the code, not on an instance: the editor's header buttons, the starter **Decide, then answer** (`starters.ts`), the picker's "Goes after large.", the approval's default title, ports and outcome words (`flow.ts:208-212`), the panel's sections (**Input**, **Who decides**, **Where each goes**), **Groups**, **Gives up after**, **Listed in**, the test panel and banner strings, the Approvals row and dialog, "the Practice managers group" (`approvers.ts:211`), "Went on by", **It gave**, and the refusal message. The permissions (`resource:write`, `flow_run:write`, `approval:write`) and the seeded password match the code and `setup.mjs:31`. Nothing on the page was corrected; four sources were given exact lines.

