# Fact-check record: console/how-to/operate/approve-and-reject.md

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs). Paths are under the repository root. Written by the writer; "Checked by" is for the second agent.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Console steps, prompts and toasts. | apps/console/src/screens/Operate.tsx:1148-1182 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Flow run page buttons and lines. | apps/console/src/screens/Flows.tsx:828-905 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Mail and link behavior and texts. | apps/control-plane/src/kernel/flows/approval-links.ts; apps/console/src/screens/ApproveLink.tsx | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Decided list shows Declined and the reason. | apps/console/src/screens/Operate.tsx:1270-1287 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |

## Second check (2026-11-23)

Checked by: second agent, 2026-11-23. Every label and quoted text of the page was searched in the source; the claims about who may decide, the link (48 hours or the step's limit, once), the mail and the batch were read (approvers.ts, approval-links.ts, ApproveLink.tsx) and run in a workspace of my own (Operate check, a dev workspace in Fernhill's tenant, with scripts, flows and triggers of mine deployed by the CLI, and a production workspace linked to it).

| Claim | Source | Result |
| --- | --- | --- |
| The mailed link, read from the instance's mail capture: subject, the link, opening it decides nothing, Reject without a comment is refused, Approve decides, a second visit says "Nothing to decide here". | approval-links.ts; ApproveLink.tsx; run | holds as run |
| Several at once: "N selected", Approve, one note kept with each. | run | holds as run |
| Waiting for others for a member outside the group; "Decided" says "decided from the mail". | run | holds as run |
| A flow with no error path fails when rejected, and when the step times out ("Nobody decided before the approval timed out."). | run | holds as run |

## 0.8 (issue #160)

Code as of commit `339944c6`. The parts of the page changed for 0.8, by the writer, walked on a throwaway Fernhill instance (`http://localhost:8271`).

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Approve / Reject words and toasts on the Approvals screen | `apps/console/src/screens/Operate.tsx:1088-1166`; `apps/console/src/kit/approvals.ts:5-6` | second agent, 2026-11-30 | holds |
| An outcome with no step fails the flow; choose Refused goes to and Gave up goes to | `apps/console/src/screens/FlowApproval.tsx:462-466`, `:497-500`; `apps/console/src/screens/FlowInspector.tsx:458`; `apps/control-plane/src/kernel/flows/engine.ts:646-664` | second agent, 2026-11-30 | corrected: source lines (the outcome words are at FlowApproval.tsx:462-466, the "goes to" label at FlowInspector.tsx:458) |

Only the last item of If it does not work changed for 0.8; the rest stands as checked in phase 31.

## Second check (2026-11-30)

The second agent checked the two 0.8 rows against the code at `339944c6`: the Approve and Reject words and toasts, the `REJECTING` sentence, the **Refused goes to** and **Gave up goes to** labels (built from `APPROVAL_OUTCOME_WORDS` in `packages/manifest/src/flow.ts:208-212`), and that an outcome with no step fails the run (`#failUnrouted`). Both hold. Only the source of the second row was corrected; the page was not changed.
