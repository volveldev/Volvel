<!-- The title is a conventional commit: `feat(console): …`, `fix(worker): …`, `docs: …`. It becomes the squashed commit and the changelog line. -->

## What it does

## Related issue

Closes #

## Checks

- [ ] `pnpm typecheck` and the unit tests of what it touched
- [ ] Its reach is wider than its imports (configuration, SQL, something many screens share): labeled `full-ci`
- [ ] A changed contract (manifest schema, bundle, worker protocol, tenant export) is updated in the same PR, and old bundles and workers still work
- [ ] A change a person would notice has a changeset (`pnpm changeset`), written for the release notes
- [ ] A breaking change is marked with `!` in the title, and its changeset says what to do about it

## Tests removed or weakened

<!-- Leave empty unless the check **Tests kept** lists something. Then name each file it lists, with why: a moved test says where it went, a removed one what replaced it or why nothing needs to. For example: - `e2e/folders.spec.ts`: moved to `e2e/folder-menu.spec.ts`. -->

## Why no failing test

<!-- For a `fix` only, and only when no unit test failed before it (the check **Fix has a failing test**). Write one line that starts with one of these reasons:
- CI or build configuration: the fix changes nothing else.
- Documentation or copy only: which text.
- Browser spec: the spec that failed before the fix, such as `e2e/folders.spec.ts`.
- Service CI does not run: which service, and what you ran instead.
For any other reason, the owner adds the label `no-failing-test`. -->

## Polish gate

<!-- For anything a person sees. Answer each step of docs/engineering/milestone-polish-quality-gate.md, and the §5 review checklist of docs/engineering/ui-design-framework.md, or say "not applicable: no screen changed". -->

- Rules and patterns: the POLISH rules and the F-codes touched (docs/engineering/ui-design-framework.md), each with its answer:
- UI design framework §5 checklist: the items that apply, each with its answer:
- Walk (Fernhill, 1440 / 768 / 390, light and dark, keyboard, reload):
- What the walk found:
