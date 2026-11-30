# Fact-check record: console/explanation/flows/how-the-editor-checks-a-flow

Code as of commit `339944c6` (main, 2026-11-30), with the branch `docs/flows-0-8` of issue #160. Written by the page's writer for 0.8; the walk is on the throwaway instance `http://localhost:8271` seeded by `examples/fernhill/setup/setup.mjs` from this branch. This record replaces the one written for phase 31.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Every step has an output schema: fixed, inferred, declared | `packages/manifest/src/flow-schemas.ts:49-87,160-297`; ADR `docs/adr/0009-the-flow-model-of-0.8.md` (2) | second agent, 2026-11-30 | holds |
| A step is in scope only when it certainly ran (dominates) | `packages/manifest/src/flow-scope.ts:470-490,356-366` | second agent, 2026-11-30 | corrected: a step that ran on only some ways here is in scope too, as maybe (optional); "in scope only when it certainly ran" became "in scope when it ran on at least one way here, and certain only when every way passes through it" |
| Short paths and reserved names | `packages/manifest/src/flow-scope.ts:27-28`; `packages/manifest/src/flow-words.ts:139-207` | second agent, 2026-11-30 | holds |
| Certain / optional / unknown | `packages/manifest/src/flow-scope.ts:7-10,229-231` | second agent, 2026-11-30 | holds |
| Optional read unguarded is a warning; untyped is never flagged | `packages/manifest/src/flow-check.ts:15-16,543-552,455-466` | second agent, 2026-11-30 | holds |
| The list of definite errors | `packages/manifest/src/flow-check.ts:37-57,803-811,1203-1218`; `packages/manifest/src/flow-types.ts:68-73,122-137`; `packages/manifest/src/kinds.ts:426-431` (2,000 characters) | second agent, 2026-11-30 | corrected: a wait's `until` may give text or a moment, so "a wait's date that is not a date" became "a wait's time that is neither a date nor text" |
| Deploy, test run and volvel build refuse; deployed flows keep running | `apps/control-plane/src/kernel/execution/bundles.ts:160-185`; `packages/cli/src/build.ts:556-581`; `.changeset/definite-type-errors-refuse.md` | second agent, 2026-11-30 | holds |
| One function for console, control plane and CLI | ADR 0009 (1, 4); `packages/manifest/src/flow-check.ts` imported by `apps/console/src/kit/celScope.ts`, `apps/control-plane`, `packages/cli` | second agent, 2026-11-30 | holds |
| No fix buttons | `apps/console/src/editor/cel.ts:8-9`; red and amber wavy underlines `apps/console/src/screens/CelField.tsx:353,366`; **This flow**, **Problems** `apps/console/src/screens/FlowInspector.tsx:612,632` | second agent, 2026-11-30 | holds |

## Second check (2026-11-30)

Checked by a second agent at commit `339944c6` with the branch `docs/flows-0-8`: the output shapes (approval and branch in `flow-schemas.ts`), the scope and its three degrees (`flow-scope.ts`), the reserved names, each kind of definite error and its severity in `flow-check.ts` and `flow-types.ts`, the 2,000-character limit (the manifest's `expression` schema, `kinds.ts:426-431`, and the editor, `FlowEditor.tsx:179`; `checkExpression`'s own `too_long` is at 4,000), the refusals of deploy, test run and `volvel build`, and the underlines and **Problems** in the editor. Corrected on the page: a step reached on only some ways is in scope as optional, not out of it (`flow-scope.ts:487-489`), which the page's own "Optional" list already said; and a wait's `until` may give text as well as a moment (`flow-types.ts:122-137`).

