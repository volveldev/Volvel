# Fact-check record: console/how-to/pipelines/check-who-sees-a-models-rows

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/check-who-sees-a-models-rows.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Access** tab: three cards **Anyone who can read data** ("Every row, to everyone with data:read."), **Rules decide** ("A reader sees the rows a rule lets them."), **Only the all-rows permission** ("Nobody else sees any row.") | CO/screens/RowRules.tsx:793, 807, 49; seen in the run | writer, walked 2026-12-10 | holds |
| A model that has rules chosen but none yet: "No rule yet: nobody but the all-rows permission sees a row." | CO/screens/RowRules.tsx:882; seen in the run | writer, walked 2026-12-10 | holds |
| **or start from** offers "clinic is one of their groups", built from the table's columns | CO/screens/RowRules.tsx:200-215, 948; seen in the run | writer, walked 2026-12-10 | holds |
| The rule is a sentence with blanks "A reader sees a row when its [clinic] [is] [one of] [their groups]"; **one of** / **equal to**; **their groups**, an attribute, or them | CO/screens/RowRules.tsx:303, 509-523; seen in the run | writer, walked 2026-12-10 | holds |
| A column no rule can test is grayed: "day — a date: a rule tests text, IDs, whole numbers or choices" | CO/screens/RowRules.tsx:116; seen in the run | writer, walked 2026-12-10 | holds |
| The rail's **Who sees its rows**: "A reader sees a row when its clinic is one of their groups." | CO/pipelines/ModelRail.tsx:1027; seen in the run | writer, walked 2026-12-10 | holds |
| A draft shows "Changed in the draft. Deployed: Everyone who can read data sees every row." | CO/pipelines/ModelAccess.tsx:368; seen in the run | writer, walked 2026-12-10 | holds |
| **Check as**: "Choose a person or a group to see what they would see by these rules."; the list has people ("Jess Morgan · Front desk, northside") and groups; the answer "sees 1 of 3 clinics, 49 of 139 rows." | CO/pipelines/ModelAccess.tsx:171; seen in the run (on `revenue/daily_by_clinic` and on a docswalk model) | writer, walked 2026-12-10 | holds |
| Check as needs a model that has run: "Run it once to check who sees which rows." / "Deploy it, and run it once, to check who sees which rows."; an incomplete rule: "Fix the rule above to check it." | CO/pipelines/ModelAccess.tsx:122-127; not seen: both states were avoided in the run | writer, walked 2026-12-10 | holds |
| Check as takes `data_all:read` | `content/console/reference/screens/build/model-editor.md` (Access); not seen: the signed-in user is a tenant admin | writer, walked 2026-12-10 | holds |
| "`invoices` has its own rules, but this table keeps every row it builds. These rules are what protect them here."; the warning has **Start from invoices' rules** | CO/pipelines/ModelAccess.tsx:289, 303; seen in the run (the first sentence) | writer, walked 2026-12-10 | holds |
| "Only the all-rows permission" writes `rules: { type: rules, rules: [] }`; "Writes rules" at the foot | `develop/reference/pipelines/models-in-detail.md` (Where the console writes each key); CO/pipelines/ModelEditors.tsx:15 | writer, walked 2026-12-10 | holds |
| Fernhill's rule is `rules: {type: rules, rules: [{allow: read, when: {column: clinic, in: groups}}]}` | examples/fernhill/platform/revenue/daily_by_clinic.model.yaml:rules | writer, walked 2026-12-10 | holds |
| Not promised: fixed groups, fixed values and "is not" rules are not in 0.12.2 (#709); the page does not mention them | docs-context decision; checked by reading the page | writer, walked 2026-12-10 | holds |
