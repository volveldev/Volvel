---
"@volvel/sdk": minor
---

### For operators

- **A step's settings in the flow builder are in sections.** Whatever the kind of step, its panel reads in the same order: Runs, Input, Uses, then Then (or Where each goes, for a branch) and If it fails. A kind shows only the sections it has. Where a step goes next, and where it goes when it fails, are chosen from lists of steps, with "End of flow" and "Stop and mark the run failed" as choices, and each choice draws the same connection as dragging between the dots.
- **With nothing chosen, the panel is "This flow".** It shows what the flow does, everything that needs fixing, and its last four runs with a link to all of them. The list of steps that sat above the settings is gone: choose a step on the canvas.
- **"3 problems to fix" is a button.** It chooses the step of the first problem and puts the cursor in the field it is about; pressing it again goes to the next one. The list of problems above the canvas is gone, and the same list is in "This flow".
