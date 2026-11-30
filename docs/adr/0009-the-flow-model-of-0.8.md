# Decision 0009: the flow model of 0.8, typed scope, short paths and named outcomes

Status: **accepted** by the owner. Built for 0.8.0 in #161.
Date: 2026-11-29.
Supersedes: nothing.

## Summary

Before 0.8.0, an expression in a flow is CEL text that nothing checks. A wrong name fails when the flow runs. The editor cannot say what a step's output holds, an approval's refusal is a failure, and a flow can be drawn only left to right, by two renderers.

0.8.0 redesigns the flow builder. This record fixes its rules before the issues that build it (#139 to #160) start, so that the language issues, the engine issues and the console issues do not settle the same questions each their own way. It comes from the owner's decisions of 2026-11-29 and the design in `temp/flow builder redesign.md` (boards 1, 2, 4, 6 and 7).

In short:

- What an expression can name at a step is **computed from the flow**, and every step has an **output schema**.
- A step's name is a **root** of the scope (`quote.amount`).
- A **definite type error** refuses a deploy, a test run and `volvel build`. Anything untyped is never an error.
- An approval's outcomes are **edges**, wired like a branch's cases.
- A flow has a **direction**, and there is one renderer.
- Mistakes are shown as in a code editor. There is no fix dialog.

## Decision

1. **Typed scope.**
   - What an expression can name at a node is computed from the flow, not guessed. A step's name is in scope only when that step **certainly ran before** the node: it dominates the node, on every path from every start.
   - A field of a start (`trigger.<field>`) is **certain** only when every start that can reach the node sends it. When only some do, it is **optional**, and reading it needs a guard.
   - Only what is **never there** is an error: a name not in scope, a step not upstream, a key a closed schema does not have, a type mismatch the engine would throw on, a wrong result kind, syntax and limits, an unknown function. A field that is **optional** (not in `required`, or sent by only some starts), and a step that may not have run, are **warnings**: when it is there, the read works, and a path that reaches it may always have it, as in `has(steps.a) ? steps.a.output.x : steps.b.output.x`. Warnings never refuse a deploy, a test run or a build.
   - Two more cases are definite, so they are errors. **A field a typed start never sends:** when a start with a closed schema does not have a field that another start reaching the node declares, reading `trigger.<field>` unguarded fails on every run that start begins, so it is refused, naming the starts ("by_hand does not send line: only low does"). A field every typed start sends but one declares optional, and any field of an untyped start, stay warnings. **A script input whose type cannot fit:** an `inputs/<name>` expression must give the kind (text, number, true or false) the script's input schema declares for `<name>`, and a whole `input` written as a map (of a script, a sub-flow, or a foreach that runs a flow, the last two against the child's manual input schema) must give each key its kind and every required key. A key the script does not take is a warning. An input that is untyped, `any`, a union or a text with a `format` is never an error. The editor and the check read one function (`expectationOf` in `packages/manifest`), so they cannot disagree.
   - **Certain** means the value is there and has that type. **Optional** means it may be absent, and reading it unguarded is a warning. **Unknown** means nothing is declared: the value is untyped.
   - **Only a definite type error is an error.** An untyped value (a script with no declared output, an `any` schema, an undeclared webhook body, a field of an unknown) is never one, however it is used.
   - The scope is computed in `packages/manifest`, one function shared by the console, the control plane and the CLI. The same function serves completion and checking, so what the editor offers is what the check accepts. The run-time scope is unchanged: `trigger`, `steps`, `now`, and `item` and `index` in a loop.
2. **Every step has an output schema** (JSON Schema, in `packages/manifest`).
   - **Fixed:** approval (`{ approved, comment, decided_by, via? }`), respond, branch, delay, join, fail and the trigger steps.
   - **Branch:** the output is `{ case: <chosen> }`, as the engine stores it (`engine.ts:829`). The words in `flow-words.ts` say "Nothing", which is wrong. #139 corrects the words, and the engine is the authority.
   - **Inferred:** `set` (from its expressions), `foreach` (the list of the body's output), `subflow` (the child's output, see below), and a table node (from its table's columns).
   - **Declared:** a script's `output`, an event's `payload`, a manual start's `input`, a form's `fields`, an optional webhook `input`, an optional flow `output`. Platform events are published as JSON Schema.
   - **A missing declaration** makes the value untyped. It is never an error and never a warning that blocks.
   - **A flow's `output`** describes the object the engine produces: keyed by the names of the flow's last steps, the nodes nothing leads on from (`engine.ts:1175-1190`). A `subflow` step's output is that same object. This is the simplest rule, since it states what is there and changes no run. With no declaration the schema is inferred from the last steps' schemas. A declaration replaces the inference, so an author can state a contract. It is not checked against the inferred one.
3. **Short paths.**
   - A step's name is also a root of the scope: `quote.amount` reads `steps.quote.output.amount`. The editor writes the short form. `steps.x.output.y` keeps working, and is not rewritten.
   - The names `trigger`, `now`, `item`, `index`, `event` and `steps` are refused as step names, **at save**, with the reason in the message. They are the roots that already exist, and `event` is held for the future. The words CEL itself refuses as names (such as `list`, `in` or `null`) are refused too; #143 lists them.
   - **Upgrade.** A flow that already has a step with one of these names is refused at its **next save and deploy**, naming the step. Nothing is renamed for the author, since a rename must also change the expressions that read it. A flow that is already stored keeps running as it is. 0.x allows a break in a minor (the versioning policy in CONTRIBUTING.md), and the release notes list it.
   - **`flowRename`** rewrites both forms. `steps.old.output.y` becomes `steps.new.output.y`, and `old.y` becomes `new.y`, in every expression of the flow, including edges and the bodies of loops.
4. **Definite type errors block.** A deploy, a test run and `volvel build` refuse a flow with one. The refusal names `{ path, message }` for each expression.
   - They share **one code path**: the checker in `packages/manifest`. The control plane calls it at deploy and at a test run, and the CLI calls it in `volvel build`.
   - Only what the scope proves is checked. Nothing untyped is ever refused (1).
   - The release notes list what may now be refused: a name that is not in scope, a field a schema does not have, a key that is never there, and a type that cannot fit its use.
5. **Approval outcomes.**
   - An approval has three outcomes, `approved`, `refused` and `timed_out`, each an edge wired like a branch case (`output` carries the name). The error path is for real failures only.
   - The output gains `decided_by`, which the step row already stores (`engine.ts:1353`).
   - **Upgrade.** An existing error edge from an approval becomes a `refused` edge, and a copy of it becomes the `timed_out` edge, so an old flow behaves as before. An approval with **no** error edge gets none: an outcome with no edge fails the step, and so the run, as a refusal or a timeout did before. A **run in flight** at the upgrade keeps its decision rules, since the engine reads the outcome of a rejection from the flow version the run started on.
6. **Direction.**
   - `body.direction` is `vertical` or `horizontal`. New flows are vertical. A flow without the field reads as horizontal, so its saved `layout` still looks right.
   - It is a view setting, like `layout`. It changes nothing about how a flow runs. Connection points follow it, and tidy up lays out either.
   - **Choosing a direction in the editor tidies the flow for it** (owner, 2026-11-30, 0.8.1, #217). This replaces 0.8.0's "the steps are left where they were". The change of direction and the new positions are one history entry, so one Undo brings back both. **Tidy up** stays, for tidying without changing direction. The read-only canvas draws the saved positions.
   - **Handles are not placed dynamically.** Choosing for each edge the side that is nearest conflicts with the labelled ports of a branch's cases and an approval's outcomes, which must sit along one side in a fixed order, so that a label always names the same port. It also conflicts with tidy up, which has to be repeatable: the same flow must give the same picture, and a side chosen by where nodes happen to be would move when a node is dragged.
7. **One renderer.** The read-only `FlowGraph` and the run graph are replaced by the editor's canvas in read-only mode. Direction, node cards and ports are defined once (POLISH-013).
8. **No fix dialog.**
   - Completion lists what is available, with types and samples. A wavy underline marks what is wrong, and hovering says why. There are no one-click fixes.
   - Board 1's fix chips and board 2's popover are **deliberately not built**.
   - The add-step tiles of board 6 use the design tokens, in light and dark. The mock's white tiles are a defect of the mock.
   - Anything that can use a typed picker does, wherever a contract exists.
9. **Samples** are saved per flow, per start. They feed completion and preview. A start with no sample and no run shows types only.
10. **Where it lives.**
    - Flows stay in the console, in their place in the navigation, with no separate package.
    - The editor is Monaco with a CEL language (`apps/console/src/editor/monaco.ts`, `CodeEditor.tsx`).
    - "Wait until a date" is `delay.until`, an expression.

## Consequences

- Later issues cite a numbered decision of this record and do not restate it.
- The checker is the single place that knows scope, so the console, the control plane and the CLI cannot disagree.
- A flow that read a name which could be absent now needs a guard. A flow with a step named like a root cannot be saved until it is renamed.
- Fernhill has no type mistake, so the checks are shown on test fixtures and on drafts made in a walk.

## Alternatives

- **A looser check that only warns.** Rejected for definite errors: a flow that can only fail would still deploy, and a warning on every deploy is soon ignored. It stays right for the untyped, which is not flagged at all.
- **Step names are not roots.** Rejected. `steps.quote.output.amount` is long, and the editor could not tell the author what to type. Keeping the long form working costs nothing.
- **Dynamic handles, each edge on the nearest side.** Rejected (6).
- **A fix dialog with one-click fixes.** Not built (8).
- **A flow `output` the author shapes, with the engine mapping into it.** Not chosen. It changes how runs end for a gain that a declared schema over the keyed object already gives.
