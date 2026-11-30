---
"@volvel/sdk": minor
---

### For tenant developers

- **The flow canvas is drawn the way the flow runs.** A new flow is drawn top to bottom: a step's in point is at its top, its out points at its bottom, and a branch's cases are named along the bottom. A flow that does not say which way it is drawn stays left to right, with its steps where they were. "Top to bottom" and "Left to right" in the editor's header change the way, and Undo takes it back. The choice is saved in the flow's `direction`. "Tidy up" lays the steps out for the way chosen, and moving the steps is left to you until you press it.
- **A + on every connection adds a step between its two ends.** The connection becomes two, and a branch case's connection keeps the case's name on the first half.
- **Each step is a card** with an icon for what it is, its name, what it does, and "1 problem" when the editor finds something wrong with it. Long script paths and case names are cut, with the whole in a tooltip.
- **The canvas follows the console's light or dark**, whatever the system is set to. Before, it was always drawn light.
