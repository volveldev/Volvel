# Fact-check record: console/reference/flows/starts

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| How it starts cards By hand, Event, Schedule, Webhook, Form, and Gives line | `apps/console/src/screens/FlowStart.tsx:33-106` | second agent, 2026-11-30 | holds |
| Start form field builder: Name/Label/Type/required/About of field N, types, Add a field, Edit as JSON Schema, Preview · start | `apps/console/src/screens/FieldBuilder.tsx:47-69,297-570`; `apps/console/src/screens/FlowStepFields.tsx:607-746`; `apps/console/src/screens/FlowStart.tsx:112-137` | second agent, 2026-11-30 | holds |
| What the event carries and the empty text | `apps/console/src/screens/FlowStart.tsx:140-186` | second agent, 2026-11-30 | holds |
| Only when must give true or false and reads only event | `apps/console/src/screens/FlowStepFields.tsx:332-375`; `packages/manifest/src/flow-types.ts:68-73` | second agent, 2026-11-30 | holds |
| What the body holds, I do not know the shape | `apps/console/src/screens/FlowStart.tsx:399-422` | second agent, 2026-11-30 | holds |
| Form: What it asks, 1 to 30, types, reserved names | `apps/console/src/screens/FlowSteps.tsx:774-867` | second agent, 2026-11-30 | holds |
| What each start sends: where, cells, footer, two or more starts | `apps/console/src/screens/FlowStart.tsx:200-295`; `apps/console/src/screens/startSends.ts:16-19,78` | second agent, 2026-11-30 | holds |
| A typed start that never sends a field is refused, naming it | `packages/manifest/src/flow-check.ts:547,624`; `packages/manifest/src/flow-check.test.ts` (by_hand does not send "line") | second agent, 2026-11-30 | holds |
| Tags: one expression per box, Add a tag, 10 at most | `apps/console/src/screens/FlowStepFields.tsx:142-159,172-322`; `apps/console/src/screens/FlowStart.tsx:465`; `apps/console/src/screens/FlowSteps.tsx:731`; `apps/console/src/screens/ScheduleForm.tsx:334`; `packages/manifest/src/kinds.ts:375-383,740,762,779` | second agent, 2026-11-30 | corrected: the page said any start may carry tags; only a webhook, schedule or event start can, and only those panels draw **Tags for each run**. Corrected. |
| Schedule: Often used presets, When, as a cron line, Time zone, the next five times, `0 8 * * *`, Skip on by default | `apps/console/src/screens/ScheduleForm.tsx:38-44,213-340`; `apps/console/src/screens/FlowStart.tsx:43-44,430-438`; `apps/control-plane/src/routes/execution.ts:2435-2449` | second agent, 2026-11-30 | corrected: the presets' field is **Often used**, not "Presets" |
| Fire now on Triggers, Fire it now in the command menu, needs `run:write`, not while paused | `apps/console/src/screens/Operate.tsx:253-254,533-545,609-611` | second agent, 2026-11-30 | corrected: the command menu says **Fire it now**; the permission is added |
| Webhook: 25 seconds, `x-flow-run`, 202 with `runId`, 120 a minute, `idempotency-key`, 401, 503 codes | `apps/control-plane/src/routes/execution.ts:3932-4025`; `apps/console/src/screens/FlowSteps.tsx:546-600` | second agent, 2026-11-30 | corrected: `x-flow-run` is on the flow's answer; with no answer in 25 seconds the reply is 202 with `runId` and no such header |
| Signature fields, What the sender signed, the timestamp header, How old a request may be (5 minutes, up to a day) | `apps/console/src/screens/FlowSteps.tsx:505-512,600-735` | second agent, 2026-11-30 | holds |
| Event: the workspace's events, then Volvel's; 10 deep; a refusal recorded on the trigger | `apps/console/src/kit/platformEvents.ts:10-22`; `apps/control-plane/src/kernel/flows/events.ts:18,88,127-187` | second agent, 2026-11-30 | holds |
| Form text limits 500, 5000 and 320; names `website`, `key`, `return` kept | `packages/manifest/src/form.ts:42-45` | second agent, 2026-11-30 | holds |
| A trigger source starts at most 100 runs for one answer | `apps/control-plane/src/kernel/execution/triggers.ts:716` | second agent, 2026-11-30 | holds |

## Second check (2026-11-30)

The second agent checked every row and every label against the code at `339944c6` with the branch, and added rows for the schedule, Fire now, the webhook's answers and limits, the signature, events, the form's limits and trigger sources. Corrected on the page: the presets field is **Often used**; the command menu says **Fire it now**, and both need `run:write`; a held webhook request that the flow does not answer in 25 seconds gets 202 with `runId` (the `x-flow-run` header is only on the flow's answer); tags are for webhook, schedule and event starts only. Not verified by a run: the 120-a-minute limit and the 503 codes, read from the route.
