---
"@volvel/sdk": patch
---

### For tenant developers

- **An expression field shows what each value held, and offers what fits.** At rest, each value in
  a flow step's field reads with its sample from the last test run or the saved sample
  (`trigger · sku = "AMX-250"`), or its type when nothing has run. **Pick**, inside the field, lists
  what fits the kind the field takes first (For each's Items offers lists, with "3 items in the
  last test run") and grays out the rest with why; a text field also lets you type a value. Typing
  still works as before, and completion now puts what fits first and marks what doesn't with
  "is text, this needs a list". ↗ still opens the large editor.
- **An expression that can't be read says why in plain words.** `trigger.` reads
  `"trigger." needs a name after the dot` instead of "Expected IDENTIFIER, got EOF", in the
  editor, the flow's problems and a refused deploy.
