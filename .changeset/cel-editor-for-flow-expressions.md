---
"@volvel/sdk": minor
---

### For operators

- **Expressions in the flow editor are written in a code editor that knows the flow.** A field shows chips at rest (`trigger · quantity`). Click it, or press Enter on it, and it opens in place with colour for the language, a list of what the step can use as you type (each name with its type and, after a test run, a real value), and a wavy line under a name that is wrong. Hover the line for why, for example that a step has no `price` and what it does return. Nothing offers to fix it for you; you type. Esc goes back to the chips and keeps the text.
- **"Open editor" opens the expression at full size.** Beside it, "Data you can use here" lists the start and each earlier step with types and values; click one to write its path at the cursor. Under it, "With the test run's data, this gives" shows the result, and whether the field can use it.
- **A mistake in an expression is counted in the header and listed with the other problems.** Pressing it opens the step and the field. A value of unknown type is never marked.
- **A start's filter is written the same way.** An event start's "Only when" now completes `event.name` and `event.payload`, and offers neither `trigger` nor `steps`.
