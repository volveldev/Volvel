# Volvel UI design framework: failure patterns and how to redesign

Status: working standard for the Volvel console and the sites it serves.
Date: 2026-12-05.
It sums up what the redesigns so far have in common:

- documentation console and served docs;
- App Builder and its widget inspectors;
- flow builder and its step drawers;
- pipelines UI plan;
- Help and Assistant panel.

Related docs:

- [polish-prevention-rules.md](polish-prevention-rules.md), POLISH-001 to 015: what a finished screen must hold. This framework says how a screen is designed so that it holds it;
- [milestone-polish-quality-gate.md](milestone-polish-quality-gate.md), the polish gate: how both are applied to an issue and its pull request;
- the [terms table](../master-spec.md#core-concepts) of the master specification, the one name per concept (§7).

The owner's design notes on the step drawer (the seven drawer rules), on the pipelines UI (console and code parity), and on the Help and Assistant panel (panel behavior) are not in the repository.

---

## 1. The root cause

Most screens that failed were built **from the data model outward**:

- every field in the schema became a form field;
- every form field got a paragraph explaining it;
- every option the engine supports was shown at once.

Each screen was correct and complete, and still hard to use. The person had to turn what they wanted into the platform's internal structure.

The redesigns work the other way, **from the person's question inward**:

1. What is this person trying to find out or do here?
2. What is the least they must see to know the answer?
3. What is the least they must touch to change it?

The full model is still there: one click away, and in the file for code.

> A screen should describe the user's intent, not the configuration's serialization.

---

## 2. Failure patterns

Each pattern below gives the symptom, examples from screens reviewed so far, why it hurts, and the fix that replaced it.

### F1. Schema-shaped forms

**Symptom:** the UI mirrors the stored structure, with numbered fields, internal names, and one input per property.

**Seen in:**
- Chart: "Show totals in place of rows", "Group 1 / Gathered", "Total 1 / Of", "What to draw", "Along the bottom, or each slice".
- Start form fields: "Name of field 1", "Label of field 1", "Shortest of field 1", "Longest of field 1", with seven boxes per field.
- Raw JSON Schema in a textarea for a manual trigger.
- Approval "Detail to show" typed as an object expression.

**Why it hurts:** people have to learn the data model before they can do anything. Small tasks take many decisions, such as the twelve steps to set up "invoiced by week".

**Fix:**
- Re-ask the configuration as the person's own questions: Measure, For each, Split into colors.
- Lists become rows that each open their own editor.
- Raw formats (JSON, expressions) stay as an escape hatch ("Edit as JSON Schema", "Write as an expression"), never the default.

### F2. Prose in place of design

**Symptom:** a paragraph of help under every field, explaining what the control should have made obvious.

**Seen in:**
- "Press Enter to rename. Expressions that read this step are changed to the new name."
- "Same as dragging from the step's next dot on the canvas", repeated on many rows.
- "Put plain text in quotes".
- Empty states that are a paragraph of code instructions.
- "Size and position live on the page…" at the bottom of every inspector tab.

**Why it hurts:** a wall of text, so nothing stands out. The repeated lines teach people to skip all help, including the help that matters.

**Fix:**
- Help appears only when a value is **empty, wrong, or hovered**.
- Behavior is explained once, where it happens, as a tooltip or a single hint under a group.
- If a control needs a sentence to explain it, redesign the control.

### F3. Flat hierarchy: everything visible, nothing ranked

**Symptom:** every setting has the same weight and is always expanded. The drawer becomes a long scroll of same-looking boxes.

**Seen in:**
- Table column cards with a checkbox, up/down arrows and a rename box each.
- Inspector tabs that stack ten form fields.
- "optional" tags on most labels.
- Starts panels listing every trigger kind as large buttons.

**Why it hurts:** the one setting that matters is buried among nine that rarely change. People can't see the current state at a glance.

**Fix:**
- Group settings in a fixed order.
- Each setting becomes a **row that shows its value**.
- Rarely used options go in one quiet row (**Options**, **More…**) whose summary names only what differs from the default.
- At most two levels of disclosure.

### F4. Controls that don't look like what they do

**Symptom:** pickers styled as text inputs, buttons styled as fields, and chips sitting inside full-width input boxes.

**Seen in:**
- A data source shown as a text input with an ×.
- "Numbers look like" drawn as a centered button with a "Change" link.
- "Who can see it" drawn as an input.
- Data chips placed inside empty-looking text boxes.

**Why it hurts:** people don't know whether to type, click or pick, and guess wrong.

**Fix:**
- One look per behavior.
- A row with a value and a chevron opens a picker.
- A switch is a switch.
- A chip is a chosen value, with an × to remove it.
- An editable title shows a pencil on hover.

### F5. Typing where picking is possible

**Symptom:** free text for values the system already knows.

**Seen in:**
- "Status is not `void`" typed by hand.
- `steps.quote.output.total` typed with no suggestions.
- Event names typed into a filter.
- Field types chosen from a bare dropdown with no follow-up.

**Why it hurts:**
- Typos.
- Errors that only show up at run time ("No such key: output").
- People have to remember internal paths.

**Fix:**
- Values come from **pickers that know the types**.
- Data is offered as typed chips with sample values from the last test run.
- Choice columns offer their actual values, with row counts.
- Operators follow the value's type.
- Autocomplete covers every place an expression is still typed.

### F6. Errors as reports, not fixes

**Symptom:** red text that states a technical fact, far from the cause, with no way out.

**Seen in:**
- "No such key: output".
- "No such key: clinic".
- "terms[0].term is text", which was raised on a valid value.
- "10 problems to fix", with no path to them.

**Why it hurts:** people must work out what went wrong and how to fix it, often in another screen.

**Fix:**
- The error sits **on the row that caused it** and is written in plain words: "by_hand doesn't send line. Only the low start does."
- The likely fix comes first as a button: "Add line to the Start form", "Use quote · lines".
- The header count links to each problem.
- Problems are shown while editing, not only at deploy.

### F7. One concept, many places and names

**Symptom:**
- The same idea is configured in two places or under two names.
- Similar widgets solve the same problem in different ways.
- A label describes the implementation, not what happens.

**Seen in:**
- Chart axes split between "Break down by" (Data) and "Along the bottom" (Display).
- Rules worded differently per widget: "Can be pressed when", "Show this widget", "Changes no data".
- A folder and its index page shown as two rows in the docs tree.
- "New docs app" actually creates a folder.
- "Data source" against "Source", and "pipeline" used loosely.

**Why it hurts:**
- People learn every screen from scratch.
- Settings appear to contradict each other.
- Labels set the wrong expectations.

**Fix:**
- **One name per concept**, written once in the terms table.
- **Shared tabs and pieces are designed once** and reused: Actions, Rules, Options, data picker, condition builder, number format.
- A concept lives in one place. If it appears in two, both are views of the same setting.

### F8. Unstable layout and broken scrolling

**Symptom:** layout that shifts with content, and nested scroll areas.

**Seen in:**
- The docs home and search page shrink to their content's width.
- The page width changes when there's no nav.
- A double scrollbar in the long Assistant chat.
- Native scrollbars and arrows on tab strips.
- Drawers whose tab strip scrolls.

**Why it hurts:** the interface feels broken, and people lose their place.

**Fix:**
- Fixed content widths. Reading pages use `max-w-4xl`, about 896 px, whatever the content.
- **One scroll region per panel**, with the header and the composer fixed.
- Tab strips never scroll.

### F9. Destructive and rare actions in prime spots

**Symptom:** red Remove buttons on every drawer, and Discard beside Save at the same weight.

**Seen in:**
- "Remove this step" at the bottom of every flow drawer.
- "Remove page" in the page inspector.
- "Discard draft" placed right beside the main actions.

**Why it hurts:** it draws the eye to the action least often wanted and the most costly to hit by accident.

**Fix:**
- Delete, duplicate and disable go in the **⋯ menu**.
- Destructive actions confirm and offer Undo.
- The main action is the only filled button.

**Buttons (#736).** Every button looks like a button at rest, not only when pointed at, and every edge stands out 3:1 or more against canvas, surface and raised (WCAG 1.4.11):

| Look | Drawn as | Light: canvas / surface / raised | Dark: canvas / surface / raised | For |
| --- | --- | --- | --- | --- |
| Primary | Filled `action` | 5.54 / 6.05 / 6.05 | 9.22 / 8.92 / 8.06 | The one main action of a view |
| Secondary | An outline in `line-button` (`line-control` mixed 30% toward `ink`) | 5.84 / 6.38 / 6.38 | 6.34 / 6.13 / 5.54 | Other actions |
| Quiet (ghost) | An outline in `line-control`, no fill; a focus ring | 3.67 / 4.01 / 4.01 | 3.94 / 3.81 / 3.44 | The least of the actions, a menu's own trigger (with a chevron), the dashed add place |
| Icon-only (#788) | No outline at rest: the icon in `ink-muted`. Pointed at: the `hover` fill and the `line-control` edge. Open or pressed: the `selected` fill and the `line-control` edge. Focused: the focus ring | Icon 6.81 / 7.44 / 7.44, edge as the ghost's, focus ring 5.54 / 6.05 / 6.05 | Icon 7.52 / 7.28 / 6.57, edge as the ghost's, focus ring 9.22 / 8.92 / 8.06 | A button that shows only an icon: ⋯ menus, close (✕), copy, panel toggles, toolbars, row actions |
| Danger | An outline in `danger`, red words | 5.98 / 6.54 / 6.54 | 8.29 / 8.02 / 7.24 | An action that removes |
| Disabled | Its own look, outline kept, at half opacity | | | |

**Icon-only buttons are exempt from the outline at rest** (owner, 2026-12-13, #788). The icon alone says that it is a button. A row of outlined squares (the ⋯ menus, ✕, the toolbars) adds noise beside the buttons with words. A button with words keeps its outline, also when it has an icon. A `danger` or `primary` icon-only button keeps its own look: a red edge, or a fill. One icon-only button keeps a ring at rest, by the owner's decision (2026-12-13): the round **+** on an edge of the flow canvas ("Add a step between …", `FlowCanvasParts.tsx`). It sits on a line, not on a surface, and the ring makes it read as a control. In forced colors, an icon-only button has a `ButtonText` edge, as every button has. Draw one with `IconButton` from `@volvel/ui`. Its `label` is required: it is the button's `aria-label` and its tooltip. Its `size` is square: `tiny` (24 px), `small` (28 px), `medium` (32 px), `regular` (36 px) or `large` (40 px). A toggle sets `pressed`. A trigger that the kit draws itself, such as a menu's (`triggerClassName`), or a `<button>` that must stay a `<button>`, takes the same look from `iconClassesOf(look, size, extra)`. `enforce.test.ts` refuses a `<Button>` whose only children are icons, an icon-only `<button>` with no name, and an icon-only `<button>` with an outline at rest. It allows the flow canvas's **+** by name. `contrast.test.ts` checks the icon, the edge and the focus ring.

On the tinted grounds (sunken, structure, selected and the soft tones) the ghost's edge is 3.41 or more in light and 3.18 or more in dark. The order primary > secondary > ghost reads by fill, then by the strength of the edge. `line` and `line-strong` are for panels and dividers, never a button's edge. Words that go to another page, in a sentence, stay links. A `<button>` written by hand in the console has an outline of 3:1, or says what else it is (a row, a tab, a chip's part) with `button-look:`; `enforce.test.ts` checks it, and `contrast.test.ts` checks the edges.

### F10. State and context are lost

**Symptom:** the UI forgets where the person was, or shows something different from what will happen.

**Seen in:**
- Switching Help and Assistant reset the scroll.
- The editor preview rendered tabs differently from the served page.
- It was unclear whether you were looking at the draft or what is live.
- Panel size reset on every visit.

**Why it hurts:**
- People repeat work.
- They can't trust the preview.
- They make changes in the wrong place.

**Fix:**
- Remember position, size, tab and scroll, per session and per tenant.
- **The preview uses the same renderer as the real output.**
- Draft and deployed are always visibly different: a draft badge, dashed draft edges, and "Compare with deployed".

### F11. Missing capabilities and dead ends

**Symptom:** something can only be done in code, or not at all, and the UI doesn't say so.

**Seen in:**
- No way to create folders or rename files in the docs console.
- No undo in the docs editor.
- No way to insert a component except by typing its syntax.
- Pipeline settings available only in code comments (in Windmill, which Volvel avoids).

**Why it hurts:** people hit walls and have to leave the console. The UI feels like an afterthought.

**Fix:**
- **Parity:** every setting has a place on screen and in the file. A setting the console can't edit yet is shown read-only, with "set in the file".
- Basic editing tools (undo, insert, rename, move) are always there.

### F12. Every option offered, valid or not

**Symptom:** pickers list every possible value, including ones that can't work here.

**Seen in:**
- All six chart types offered for any data.
- For each accepting any value as items.
- Every column offered for grouping, including unique IDs.

**Why it hurts:** people choose something invalid and only learn it later.

**Fix:**
- Show only what fits.
- Gray out the rest, **with the reason**: "needs a date", "not a list", "every row differs".
- Rank by usefulness: columns with few values come first for grouping.

### F13. Effects hidden until after the action

**Symptom:** no preview of what a change does before saving, running or deploying.

**Seen in:**
- Stat comparisons configured with no preview.
- Write modes with no row outcome.
- Renames with no view of who is affected.

**Why it hurts:** people change things blind, and surprises reach the apps and people who use them.

**Fix:**
- **Live previews with real sample data**: stat card, chart type, approver card, start form, list row.
- An **impact preview** before Save, Run, Backfill, Deploy and Rollback, listing what changes and who reads it.

### F14. A weak visual vocabulary

**Symptom:** kinds and statuses told apart by text alone, or by color alone.

**Seen in:**
- Flow nodes all styled the same, with no kind color.
- Statuses shown as a colored dot only.
- Badge text like "CHANGED, NOT DEPLOYED" squeezed into a pill.

**Why it hurts:** people can't scan for meaning, and anyone who can't tell the colors apart loses the information.

**Fix:**
- Each **kind has an icon and a color**: start in green, script in cyan, branch and loop in purple, approval in amber, failure in red.
- Each **status is icon + color + word**.
- Short badges carry an icon: "Draft", "Site", "Derived".

---

## 3. The redesign framework

### 3.1 The process

The steps below were used for every redesign, in this order.

1. **Name the question.** Write the one question the screen answers for the person, for example "Is this table right, right now?" or "What does this step do and where does it go?". If there are two, the screen may be two screens or two tabs.
2. **Write the summary sentence.** Describe the current configuration in one plain sentence, with its real values: "Runs inventory/quote with sku and quantity, then goes to route." If the sentence is hard to write, the settings are modelled wrong. Fix the model before drawing.
3. **List every control, then rank it:**
   - **Always:** needed for the summary to be true.
   - **Often:** changed in most edits.
   - **Sometimes:** goes into Options or More.
   - **Never in this view:** internal, code-only or derived. Remove it, or show it read-only.
4. **Turn internal names into the person's concepts.** Rename, merge settings that answer one question, split settings that answer two, and drop numbering. "Group 1 / Gathered / Total 1" becomes "Measure / For each".
5. **Choose the control from the value's type.** If a value has a known set of options, pick it. If it is data, use a typed chip with a sample. If it is on/off, use a switch. If it is free text, use a plain text field. If it is a list, use rows that each open an editor. An expression is only an escape hatch.
6. **Fix the order and the groups.** Use the same sections in the same order for every item of the same family, for example Runs → Input → Gives → Then → Options. Leave a section out when it doesn't apply.
7. **Design the states:**
   - empty, with the next step;
   - wrong, with an error on the row and a fix button;
   - loading;
   - draft against live;
   - read-only, with the reason;
   - disabled, with the reason.
8. **Add the preview and the impact.** Where a choice changes what people see or what the data becomes, show the outcome live with sample data. Where an action reaches beyond this item, show who is affected first.
9. **Cut the noise:**
   - prose a control already makes clear;
   - repeated hints;
   - "optional" tags (mark required instead);
   - destructive buttons, which move to the ⋯ menu;
   - extra borders where spacing already groups things.
10. **Check against the shared kit.** Reuse the existing pieces: header, summary, row, chip, picker, condition builder, Options, Actions, Rules, impact preview, status, badges. Build a new piece only when the shared one truly can't do the job, and then add it to the kit.
11. **Check parity.** Everything set here can be set in the file, and the other way round. Every action has a CLI and API equivalent.

### 3.2 The principles

1. **Start from the question, not the schema.** The data model is the engine's concern. The screen is the person's.
2. **Read first, edit second.** Rows show their current values, and a click opens the editor beside them. You should understand the state without opening anything.
3. **A summary sentence comes first.** If the sentence is right, the rest needs no reading.
4. **One pattern everywhere.** Same header, same tabs, same section order, same shared pieces. Learn it once, use it on every widget and step.
5. **Pick, don't type.** Options know their types, offer only what fits, and gray out the rest with the reason.
6. **Show the outcome.** Live previews with real samples, and an impact preview before anything that reaches beyond the item.
7. **Problems on the spot, with the fix.** Plain words on the row that caused it, the likely fix as the first button, and caught while editing.
8. **Defaults stay quiet.** Uncommon settings live in one row that names only what differs. At most two levels of disclosure.
9. **Labels and values, not paragraphs.** Help appears when empty, wrong or hovered.
10. **Things look like what they do.** Destructive actions go in menus, there is one filled button per view, and a chip is a chosen value.
11. **A stable layout, and state that is kept.**
    - Fixed widths and one scroll region per panel.
    - Size, tab, scroll and position are remembered.
    - The preview matches the real output.
12. **One name per concept,** in the person's words. Labels describe what happens, not how it's built. "New folder", not "New docs app".
13. **Status is icon + color + word,** and every kind has its own icon and color.
14. **Console and code are equal.** One file format and one validator, no setting that exists on only one side, and the same messages everywhere.
15. **Accessible as drawn.**
    - Real buttons and inputs.
    - Keyboard alternatives to dragging (arrow keys, numeric fields).
    - Visible focus.
    - A list view beside any graph.
    - Text contrast that passes.

---

## 4. The shared kit

These pieces were designed once and are reused across features.

"In the code today" says where each piece lives as of 0.12.1. Where a feature has its own copy of a piece, both are named: moving it to the shared one is POLISH-002 and POLISH-013 work. Where it says "not built yet", the first issue that needs the piece builds it in the shared place and updates this table.

| Piece | Used in | In the code today |
|---|---|---|
| **Drawer header:** kind icon and color, name with click-to-rename, kind label, problem badge, ⋯, close | Inspectors, step drawers, model drawers | `DrawerHeader` in `packages/ui/src/drawer/Drawer.tsx`, used by the widget inspector (`apps/console/src/kit/inspector/Inspector.tsx`). Flow step drawers have their own `DrawerHeader` in `apps/console/src/screens/flow/StepDrawer.tsx`. Model drawers: not built yet. |
| **Summary sentence,** with data chips and step chips | Step drawers, model and asset drawers | Flow steps: `apps/console/src/screens/flow/stepSentence.ts`, drawn by `SentenceView` in `apps/console/src/screens/flow/StepDrawer.tsx`. Models and assets: not built yet (`WriteModeSentence` in `apps/console/src/kit/pipelines.tsx` says the write mode only). |
| **Grouped rows:** label, value, chevron | Every inspector and drawer | `DrawerGroup`, `DrawerRow` and `DrawerEditor` in `packages/ui/src/drawer/Drawer.tsx`. Flow step drawers have their own `DrawerRows` and `DrawerRow` in `apps/console/src/screens/flow/StepDrawer.tsx`. |
| **Typed data chip** (`source · path`), with type badge and sample value | Flow inputs, conditions, app actions | `chipsOf` in `apps/console/src/kit/celChips.ts`, drawn by `apps/console/src/screens/CelField.tsx`. Samples: `sampleNote` and `chipNote` in `apps/console/src/kit/celPick.ts`. |
| **Data picker:** search, grouped by source, filtered by the type needed | Flow inputs, For each, conditions, expressions | `CelPicker` in `apps/console/src/screens/CelPicker.tsx`, with its entries from `apps/console/src/kit/celPick.ts`. |
| **Condition sentence builder:** type-aware operators, value pickers | Only include, Rules, Branch cases, triggers | `ConditionEditor` and `SentenceChip` in `packages/ui/src/drawer/` (`EditorBodies.tsx`, `Chips.tsx`), used by `apps/console/src/kit/inspector/rowsItUses.tsx`. Branch cases: `apps/console/src/screens/CaseSentenceEditor.tsx`. Triggers: not built yet. |
| **Number format picker,** with real sample values | Stats, charts, tables, pivots, goals | `NumberFormatPicker` and `NumberFormatRow` in `packages/ui/src/drawer/NumberFormat.tsx`. |
| **Actions tab:** a trigger sentence, then numbered steps | Buttons, row actions, charts, forms | `apps/console/src/kit/inspector/ActionsTab.tsx`, with `actionControls.tsx` and `actionModel.ts` beside it. |
| **Rules tab:** when shown, who can see, when it can be used, and a security note | Every widget | `apps/console/src/kit/inspector/RulesTab.tsx`. |
| **Options row and editor:** concurrency, failure handling, retries, time limit | Flow steps, models | Flow steps: `StepOptionsRow` and `StepOptionsEditor` in `apps/console/src/screens/flow/StepOptions.tsx`. Models: not built yet. |
| **Then section:** one row per way out, with step chips | Flow steps | `ThenRows` and `ThenNote` in `apps/console/src/screens/FlowInspector.tsx`. |
| **Impact preview** | Save, Run, Backfill, Deploy, Rollback | `ImpactPreview` in `apps/console/src/kit/pipelines.tsx`, used by backfill, model review, table identity and the Assistant's action card. An app action's confirmation preview is `ConfirmPreview` in `apps/console/src/kit/inspector/confirmPreview.tsx`. |
| **Status vocabulary:** icon, color and word | Pipelines, runs, flows, docs drafts | `StatePill` and the states in `apps/console/src/kit/status.tsx`. Pipelines map onto them in `apps/console/src/kit/pipelines.tsx` (`ModelStatusPill`). |
| **Badges:** Draft, Site, Derived, ownership (console or repository), engine | Docs, pipelines, data | `Badge` in `packages/ui/src/Badge.tsx`. In `apps/console/src/kit/status.tsx`: `Tag`, `DraftMark` (Draft) and `OwnershipTag`, with its words in `apps/console/src/kit/ownership.ts`. `DerivedTag` in `apps/console/src/kit/pipelines.tsx`. Site: drawn in place in `apps/console/src/screens/docs/Docs.tsx`. Engine: not built yet. |
| **History row:** what it was (a word, tags, a version or a commit), its message, who made it, when, and what can be done with it. In a row under 36 rem wide (48 rem when it has a detail or an action), the lead and the actions are the first line, the message and the time share the second, and the detail is the third, so a tag never pushes the time to a line of its own | Git sync's **History**, Deploy's **Versions** and **Not yet run here** | `HistoryRow` in `apps/console/src/kit/layout.tsx` (#841, #845). |
| **Tagged row:** a name or a path, what else is said of it, and its tags at the end of its first line. The name wraps to two lines before it is cut, with its whole text as the tooltip | Git sync's **Files that differ** and **Branches** | `TaggedRow` in `apps/console/src/kit/layout.tsx` (#845). Alerts' **Recent alerts** and Promotion requests are not this shape: they wrap and do not cut. |
| **Picker dialog:** search, suggestions for this context, a grid with distinct icons, a preview panel | Add to page, Add step, Insert component | Add to page: `apps/console/src/screens/builder/AddToPage.tsx`. Add step: `apps/console/src/screens/flow/StepPicker.tsx`. Insert component: the Insert menu of `apps/console/src/kit/markdown/MarkdownEditor.tsx`. Each is its own; no shared dialog yet. |
| **Icon picker:** a grid of the icons a docs site draws, each with its name, a search by name, and **No icon** | A docs folder's **Edit icon…**; later any kind's folder page, for `folder.yaml`'s `icon` | `IconPicker` (and `SiteIcon`, which draws one icon as the site does) in `apps/console/src/kit/IconPicker.tsx`, with the names from `@volvel/docs-site/icons`. |
| **Side panel shell:** resizable, can pop out, one scroll region, keeps its state | Help and Assistant, inspectors | `SideDock` in `apps/console/src/help/SideDock.tsx`, with `FloatingSlot` in `apps/console/src/help/FloatingSlot.tsx`, for Help and the Assistant. The App Builder's inspector has its own: docked in `apps/console/src/screens/builder/EditorShell.tsx`, and `SideSheet` (`packages/ui/src/SideSheet.tsx`) when narrow. |

---

## 5. Review checklist

Run this on any new or changed screen before building it.

**Understanding**
- [ ] Can I say what question this screen answers, in one sentence?
- [ ] Is there a summary sentence, and is it true for the current values?
- [ ] Can someone tell the current state without opening anything?

**Structure**
- [ ] Are the sections in the family's standard order?
- [ ] Is every shared piece used where one exists?
- [ ] Are rare settings in one Options or More row that names only what differs?
- [ ] Are there no more than two levels of disclosure?

**Controls**
- [ ] Is every value with known options picked, not typed?
- [ ] Do pickers offer only valid choices, and gray out the rest with a reason?
- [ ] Does each control look like what it does?
- [ ] Is there only one filled button, with destructive actions in ⋯?

**Feedback**
- [ ] Is every error on its row, in plain words, with a fix button?
- [ ] Is there a live preview for anything that changes what people see?
- [ ] Is there an impact preview for anything that reaches beyond this item?
- [ ] Are draft and live clearly different?

**Copy**
- [ ] Are there no help paragraphs that a better control would remove?
- [ ] Are there no repeated hints, and no "optional" spam?
- [ ] Do labels say what happens, in the person's words, with one name per concept?

**Layout and state**
- [ ] Are content widths fixed, with one scroll region per panel?
- [ ] Are tab, scroll, size and position kept where people would expect?
- [ ] Does the preview use the same renderer as the real output?

**Parity and access**
- [ ] Can everything here also be done in the file and through the CLI and API?
- [ ] Is there a keyboard path for every drag, and a list view for every graph?
- [ ] Are statuses icon + color + word, with contrast that passes?

---

## 6. Before and after

| Screen | Before | After | Patterns fixed |
|---|---|---|---|
| Docs console tree | Folder and index page as separate rows; "New docs app"; no rename, no folders, no drag | One row per folder (`name/ · index.md`); New folder; rename in place; drag handles; draft icon on the row | F7, F11, F3 |
| Docs editor | No undo; syntax typed by hand; preview didn't match the page | Undo and redo; an Insert menu that knows where the cursor is; the same renderer; front matter as Page details | F11, F5, F10 |
| Served docs | Narrow, shifting content; search on a separate page | Fixed 896 px column; search as you type in a ⌘K dialog | F8 |
| Chart inspector | Group, Gathered, Total and What to draw across two tabs | Measure, For each and Split into colors, with a read-back sentence; types that don't fit grayed with reasons | F1, F7, F12 |
| Table inspector | A card per column with checkbox, arrows and a rename box | One line per column (eye, drag, click to edit); badge colors per value | F3, F1 |
| Stat inspector | `{previous}` tokens; four comparison dropdowns | Live preview; one comparison switch with two choices | F5, F13, F3 |
| Widget selector | One long column; same icon on six items | A grid with distinct icons, suggestions for this page, a preview panel | F14, F3 |
| Flow step drawers | Rename help; fields with paragraphs; red Remove; errors without fixes | Header, summary sentence, typed inputs with samples, errors with fixes, Then rows, Options | F2, F6, F9, F5 |
| Start form | Seven boxes per field; raw JSON Schema | Field rows; a field editor whose follow-up changes with the kind of answer; a preview of the form | F1, F3 |
| Branch and For each | Conditions as expressions; any value accepted as a list | Sentence-style cases with type-aware operators; a list picker that offers only lists | F5, F12 |
| Help and Assistant | Fixed width; double scrollbar; scroll lost between tabs | Resizable, can pop out, one scroll region, scroll kept, Back to chat | F8, F10 |

---

## 7. Writing for the UI

- **Labels are nouns, buttons are verbs:** "Save draft", "Add a condition", "Back to chat".
- **Sentences describe outcomes,** not mechanics: "Merges on day. Last run: 32 new, 118 changed."
- **Mark what's required** instead of tagging everything else optional.
- **Name the thing, not its implementation:** "Start form", not "JSON Schema"; "New folder", not "New docs app".
- **Errors** say what's wrong, where it is, and the fix, in that order: "by_hand doesn't send line. Add line to the Start form."
- **One term per concept,** taken from the [spec's terms table](../master-spec.md#core-concepts). A new term goes into that table before it reaches a screen.
- **No jargon the person didn't bring.** Technical terms appear when the person is in a technical place (an expression editor, a source view), not in the default view.
