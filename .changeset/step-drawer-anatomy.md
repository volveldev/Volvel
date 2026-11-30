---
"@volvel/sdk": patch
---

### For tenant developers

- **Every step's drawer in the flow builder reads like a sentence.** It starts with one line: the
  step's kind, its name with a pencil to rename it, how many problems it has, a ⋯ menu with
  Duplicate and Remove, and ×. Under it, a sentence says what the step does, written from its
  settings ("Runs `inventory/quote` with `trigger · sku` and `trigger · quantity`. Then goes to
  `route`."), and changes as you edit.
- **The same sections in the same order for every kind:** Runs, Input, Gives, Then, and the
  Options row. A section with nothing in it is left out.
- **Gives lists what the step gives,** field by field, with its type, the value from the last
  test run, and the steps that use it. **Reaches** is one row that opens to what the script may
  reach.
- **Then** has Next, If it fails ("Stop the run" or a step) and **+ Also go to**.
- **Problems sit under the setting they are about,** in plain words, and the count in the header
  takes you to the first.
- **Fields · Expression is on the Input heading.** Switching keeps the value: the fields become
  one map, and a map of fields is split back. An expression that is more than a map says so and
  stays one expression. Each switch is undone by itself.
- Help under a setting shows when it is empty, wrong, hovered or focused, not all the time.
- Remove is no longer a red button at the bottom of the drawer: it is in the ⋯ menu.
