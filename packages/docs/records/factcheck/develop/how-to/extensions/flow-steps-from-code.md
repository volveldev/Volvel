# Fact-check record: develop/how-to/extensions/flow-steps-from-code

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs), 2026-11-23. Paths are under `apps/console/src` unless they start with `apps/control-plane` or `packages`. `Au` = `screens/Authoring.tsx`, `CS` = `screens/CodeSettings.tsx`. Written by the writer; "Checked by" is for the second agent. Run log: `packages/docs/records/runs/develop/how-to/extensions/flow-steps-from-code.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Settings group Use as a flow step: Step name (max 60, hint), Icon (None and list), Group (max 40, placeholder This workspace's), A step may hand it (A connection, A table, An event). | `Au:649-715` | writer, run | holds as run |
| Emptying the name drops node; typing it again restores icon and group. | `Au:522-534, 649-715` | writer, code | holds in code |
| Palette groups Core, the step's Group or This workspace's, Scripts. | `screens/FlowEditor.tsx:990-1010`; run (Core, Scripts, Fernhill steps seen) | writer, run | holds as run |
| defineScript node: label, icon, category, takes. | `SDK:220-230` | writer | holds |
| node label 1-60, icon pattern, category | `packages/manifest/src/kinds.ts:319-345` | writer | holds |
| x-pick connection/table/event offers the workspace's things; form uses title, description, enum, default. | `screens/FlowSteps.tsx:36-50, 86-96, 222`; `.meta` carries x-pick: run with zod | writer, run | holds as run |
| Its input: Field by field / As one expression. | `screens/FlowSteps.tsx:199-205` | writer | holds |
| step.script with { tables: [...] } hands exactly that. | `SDK:858-897`; `apps/control-plane/src/extensions.test.ts:1127-1150` | writer | holds |
| Deploy errors "which does not take one"; "not a table in this repository". | `packages/manifest/src/bundle-check.ts:436-450, 226` | writer | holds |
| Paths under core/ kept for the platform. | `packages/manifest/src/bundle-check.ts:161-168` | writer | holds |
| Core steps: labels, paths, takes, time allowed, limit 1-1000 default 50, required fields, failOnError default. | `packages/nodes/src/index.ts:50-340` | writer | holds |
| A bundle carries only the core steps a flow uses. | `packages/nodes/src/index.ts:1-10` | writer | holds |
| Code sample type-checks against the SDK. | run: `tsc --noEmit -p examples/fernhill` with the sample added | writer, run | holds as run |

Checked by: second agent, 2026-11-23. Run: the Code tab deploy, `does not take one` and `not a table in this repository` refusals, the palette order (Starts, Steps, Logic, Core, groups, Scripts), a flow test with the step. Corrected: the palette order, and the refusal for a console-made table (fault fixed (fc item 17): in a flow the repository owns, `FlowEditor.tsx` `ofKind` offers only code-owned tables and no drafts, confirmed in the code; the page says so and the refusal row no longer says the form lists console tables).

## Phase 34, A7 (YAML first), 2026-11-24

Commit `d619bfbd` plus the working tree. Written by the A7 writer; second agent checked 2026-11-24 (a7r). Run on the throwaway instance of lane a7 (http://localhost:8712, Fernhill seeded).

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Flow YAML with `type: script`, `with.tables`. | run: `volvel convert` of the TypeScript flow gave this file; deployed to `walk1` | writer, 2026-11-24 | holds as run |
| Build refusals: `refers to "nope", which is not a table in this repository`; `which does not take one`. | run: `volvel build` with each fault | writer, 2026-11-24 | holds as run |

### Second check (a7r), 2026-11-24, second agent

Lane a7r build (a7 merged), throwaway instance http://localhost:8722 (database a7r34, Fernhill seeded), lane CLI `packages/cli/dist/bin.js`. `pnpm docs:check` passes. Built the page's script and flow file together with a `visits` table file: builds as the page says.

## 0.8 (issue #160)

Code as of commit `339944c6`. The parts of the page changed for 0.8, by the writer, walked on a throwaway Fernhill instance (`http://localhost:8271`).

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Picker groups: Your scripts first (workspace scripts, drafts, then the steps that come with Volvel), then Flow, Logic, Starts | `apps/console/src/screens/flow/stepKinds.ts:25`; `apps/console/src/screens/FlowEditor.tsx:1382-1408`; `apps/console/src/screens/flow/StepPicker.tsx:174-185`; `apps/console/src/kit/shortcuts.ts:92-97` | second agent, 2026-11-30 | holds |
| Input: What <script> takes, Field by field / One expression; a box of the wrong kind is refused | `apps/console/src/screens/FlowEditor.tsx:2478-2486`; `apps/console/src/screens/FlowSteps.tsx:307-366`; `packages/manifest/src/flow-types.ts:68-73`; `apps/console/src/screens/CelField.tsx:353`; `apps/control-plane/src/kernel/execution/bundles.ts:160` | second agent, 2026-11-30 | holds |

Only the steps that name the picker and the input changed for 0.8; the rest stands as checked in phase 31.

## Second check (2026-11-30)

The second agent checked the 0.8 rows against the code at `339944c6`: the picker's groups in order (**Your scripts**, **Flow**, **Logic**, **Starts**), the order inside **Your scripts** (the workspace's scripts, then drafts, then the `core/` steps), the `A` shortcut, the **Input** heading "What *script* takes", the choices **Field by field** and **One expression**, the wavy underline on a box of the wrong kind and the deploy's refusal of it (`checkFlowTypes`). All hold. The sources gained the shortcut, underline and deploy lines; the page was not changed.
