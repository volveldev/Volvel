# Fact-check record: console/how-to/flows/start-a-flow

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| How it starts cards | `apps/console/src/screens/FlowStart.tsx:33-100` | second agent, 2026-11-30 | holds |
| Start form, Add a field, Preview · start | `apps/console/src/screens/FieldBuilder.tsx:297-570`; `apps/console/src/screens/FlowStart.tsx:112-137` | second agent, 2026-11-30 | holds |
| What the event carries for inventory/low | `apps/console/src/screens/FlowStart.tsx:140-186` | second agent, 2026-11-30 | holds |
| What the body holds | `apps/console/src/screens/FlowStart.tsx:399-422` | second agent, 2026-11-30 | holds |
| What each start sends at the bottom of a start's panel | `apps/console/src/screens/FlowStart.tsx:473`; `apps/console/src/screens/startSends.ts:78` | second agent, 2026-11-30 | holds |
| Starts in the picker only when nothing is chosen; By hand offered once | `apps/console/src/screens/flow/StepPicker.tsx:196,560-562` | second agent, 2026-11-30 | holds |
| A form's questions use the field builder: What it asks, Add a field | `apps/console/src/screens/FlowSteps.tsx:804-832`; `apps/console/src/screens/FieldBuilder.tsx:446-570` | second agent, 2026-11-30 | corrected: the page named labels Question, Answered with and Must be answered, which do not exist |
| Paused webhook answers 503 workspace_paused or trigger_paused | `apps/control-plane/src/routes/execution.ts:3977-3993` | second agent, 2026-11-30 | corrected: the instance's pause has its own words |

## Second check (2026-11-30)

Checked every start's labels against `FlowStart.tsx`, `FlowSteps.tsx`, `FieldBuilder.tsx`, `FlowStepFields.tsx`, `ScheduleForm.tsx`, `flow/StepPicker.tsx`, `flow/stepKinds.ts`, `Flows.tsx`, `Operate.tsx`, `kit/starts.ts`, `packages/manifest/src/form.ts` (reserved names) and the webhook route in `apps/control-plane/src/routes/execution.ts:3977-4003`. Corrected: a form's questions are made with the same field builder as a start form (**What it asks**, **Add a field**, `Name of field N`, `Field N is required`): the labels **Question**, **Answered with** and **Must be answered** do not exist. And with the whole instance paused a webhook answers `trigger_paused` with other words than a paused webhook's.
