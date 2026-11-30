# Fact-check record: console/how-to/flows/test-a-flow

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Panel controls, Use a sample, Start from | `apps/console/src/screens/FlowTestPanel.tsx:70-125` | second agent, 2026-11-30 | holds |
| Banner texts and buttons | `apps/console/src/screens/flow/RunBanner.tsx:15-256` | second agent, 2026-11-30 | corrected: Approve as me is shown to anyone with flow_run:write and refused by the server to anyone but the starter (`apps/control-plane/src/routes/flows.ts:1970-1978`) |
| Strong and dashed connections, Not reached | `apps/console/src/screens/FlowEditor.tsx:2066-2093`; `apps/console/src/screens/flow/runState.ts:29-96` | second agent, 2026-11-30 | holds |
| It got / It gave / Log, Run from this step again, Save as a sample dialog | `apps/console/src/screens/flow/StepRun.tsx:40-282` | second agent, 2026-11-30 | holds |
| Refused test text | `apps/console/src/screens/FlowTestPanel.tsx:132-143` | second agent, 2026-11-30 | holds |
| Add a trigger: a test starts where the flow would. | `apps/console/src/screens/FlowEditor.tsx:2030-2035` | second agent, 2026-11-30 | holds |
| Samples need flow:write, 20 per start | `apps/control-plane/src/routes/flow-samples.ts:17,193-197` | second agent, 2026-11-30 | holds |
| Fernhill's sample Amoxicillin low for low | `examples/fernhill/setup/setup.mjs` (step "A sample for the sandbox's reorder flow") | second agent, 2026-11-30 | holds |

## Second check (2026-11-30)

Checked the panel, banner, step-run and sample words against `FlowTestPanel.tsx`, `flow/RunBanner.tsx`, `flow/StepRun.tsx`, `FlowEditor.tsx`, `routes/flows.ts` (the test-decide route) and `routes/flow-samples.ts` (`MAX_SAMPLES_PER_START` 20, `flow:write`). Corrected: **Approve as me** is drawn for anyone with `flow_run:write` (`mayRun`), and the server refuses it, 403, to anyone but the person who started the test (`apps/control-plane/src/routes/flows.ts:1970-1978`); the troubleshooting line said it is not there for them.
