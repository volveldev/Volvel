# Fact-check record: console/how-to/flows/draw-and-deploy-a-flow

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| New flow drawn Top to bottom | `apps/console/src/flowCanvas.ts:26` | second agent, 2026-11-30 | holds |
| Picker says Goes after start.; Enter adds and connects | `apps/console/src/screens/flow/StepPicker.tsx:44-49`; `apps/console/src/screens/FlowEditor.tsx:363-414` | second agent, 2026-11-30 | holds |
| Left to right, Tidy up | `apps/console/src/screens/FlowEditor.tsx:2968-3009` | second agent, 2026-11-30 | holds |
| N problems to fix; red underline refuses | `apps/console/src/screens/FlowInspector.tsx:651-654`; `apps/console/src/editor/cel.ts:158-176` | second agent, 2026-11-30 | holds |
| Not deployed: 1 error. with Go to the first | `apps/console/src/kit/DeployMenu.tsx:73-82`; `apps/console/src/kit/flowRefusal.ts:84-86` | second agent, 2026-11-30 | holds |
| Deployed <path> as version N. | `apps/console/src/kit/DeployMenu.tsx:104-114` | second agent, 2026-11-30 | holds |
| After the first change the other starter is disabled | `apps/console/src/screens/FlowEditor.tsx:3119-3121` | second agent, 2026-11-30 | corrected: the page said the starters are disabled; the chosen one stays enabled |

## Second check (2026-11-30)

Checked the editor's header, starters, picker, direction, problem count, save, autosave (1.5 s, `FlowEditor.tsx:1921`), deploy menu and refusals against `FlowEditor.tsx`, `starters.ts`, `flow/StepPicker.tsx`, `FlowInspector.tsx`, `kit/DeployMenu.tsx`, `kit/flowRefusal.ts`, `kit/status.tsx` and `Flows.tsx`. Corrected: after the first change only the starter not chosen is disabled (`FlowEditor.tsx:3121`), not both.
