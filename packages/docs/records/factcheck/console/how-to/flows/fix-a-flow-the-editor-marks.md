# Fact-check record: console/how-to/flows/fix-a-flow-the-editor-marks

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Header "1 problem to fix" goes to the field | `apps/console/src/screens/FlowInspector.tsx:651-654`; `apps/console/src/screens/FlowEditor.tsx:1818-1859` | second agent, 2026-11-30 | holds |
| Message `quote returns unit_price, total, amount, needs_approval and lead_days; it has no "price"` | `packages/manifest/src/flow-check.ts:608` | second agent, 2026-11-30 | holds |
| Completion after `quote.` lists amount text, lead_days number, needs_approval true or false, total number, unit_price number | `apps/console/src/editor/celCompletion.ts:74-103` | second agent, 2026-11-30 | holds |
| A field named like the one filled comes first | `apps/console/src/editor/celCompletion.ts` sort order (`prefer`) | second agent, 2026-11-30 | holds |
| Nothing to fix. after the fix | `apps/console/src/screens/FlowInspector.tsx:488` | second agent, 2026-11-30 | holds |
| Open editor and Data you can use here | `apps/console/src/screens/CelOpenEditor.tsx:145-252` | second agent, 2026-11-30 | holds |
| What each start sends cells and footer; reorder's two starts send all six | `apps/console/src/screens/startSends.ts`; `apps/console/src/screens/FlowStart.tsx:200-295`; `examples/fernhill/platform/inventory/reorder.flow.yaml` | second agent, 2026-11-30 | holds |
| by_hand does not send "line": only low does | `packages/manifest/src/flow-check.ts:624`; `packages/manifest/src/flow-check.test.ts` (copy of reorder) | second agent, 2026-11-30 | holds |
| Types could not be read, so this is not checked. Saving still works. | `apps/console/src/screens/CelPreview.tsx` | second agent, 2026-11-30 | holds |
| Refusal toasts and test refusal text | `apps/console/src/kit/DeployMenu.tsx:73-82`; `apps/console/src/screens/FlowTestPanel.tsx:132-143` | second agent, 2026-11-30 | holds |

## Second check (2026-11-30)

Checked the header count, **Problems**, the checker's messages (`flow-check.ts:546-551,604-624`), completion type words, **Open editor**, **What each start sends** cells and the refusal texts against the sources in the table, and the reorder flow in `examples/fernhill/platform/inventory/reorder.flow.yaml` (`place` hands `total: quote.total` under **What inventory/place-order takes**, `FlowEditor.tsx:2482`). Nothing to correct. The quoted `by_hand` error is the start of the message; the full one goes on with how to guard the read.
