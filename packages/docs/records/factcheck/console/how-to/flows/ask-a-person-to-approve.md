# Fact-check record: console/how-to/flows/ask-a-person-to-approve

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Add an approval from the picker; it is named approve and connected | `apps/console/src/screens/flow/stepKinds.ts`; `apps/console/src/screens/FlowEditor.tsx:1274-1334` | second agent, 2026-11-30 | holds |
| Approval fields and outcome pickers | `apps/console/src/screens/FlowApproval.tsx:376-511` | second agent, 2026-11-30 | holds |
| Gave up goes to appears once Gives up after is set | `apps/console/src/screens/FlowApproval.tsx:455-475` | second agent, 2026-11-30 | holds |
| Approve as me / Refuse as me in a test | `apps/console/src/screens/flow/RunBanner.tsx:117-210` | second agent, 2026-11-30 | holds |
| Approvals screen words Approve / Reject and toasts | `apps/console/src/screens/Operate.tsx:1088-1166`; `apps/console/src/kit/approvals.ts:5-6` | second agent, 2026-11-30 | holds |
| Failed run words Rejected: and Nobody decided… | `apps/control-plane/src/kernel/flows/engine.ts:645-664` | second agent, 2026-11-30 | holds |
| Went on by `refused` | `apps/console/src/screens/flow/StepRun.tsx:225-229` | second agent, 2026-11-30 | holds |
| Link works until 48 hours or Gives up after; at most 50 mailed | `apps/control-plane/src/kernel/flows/approval-links.ts:20,92-97`; `apps/control-plane/src/kernel/flows/approvers.ts:248` | second agent, 2026-11-30 | corrected: the label is Gives up after, not Give up after |

## Second check (2026-11-30)

Checked every label, quoted string, limit and permission on the page against `FlowApproval.tsx`, `FlowStepFields.tsx` (`DurationField`, `ApproversFields`), `FlowInspector.tsx`, `flow/stepKinds.ts`, `flow/RunBanner.tsx`, `Operate.tsx`, `ApproveLink.tsx`, `Flows.tsx`, `approval-links.ts` (`LINK_HOURS` 48), `approvers.ts` (`MAX_ASKED` 50), `flow-schemas.ts` (`APPROVAL_OUTPUT_SCHEMA`) and `engine.ts` (`#failUnrouted`). Corrected: the link's limit named the field **Give up after**; its label is **Gives up after**.
