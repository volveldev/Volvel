---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant now asks before it saves a script or a code model, also in Auto.** A worker runs
  the code of such a draft to read its input and output. The card now says so. In Auto, the
  assistant still saves other drafts without asking.
- **An assistant card now shows each value in full.** A long value shows 12 lines, and **Show all**
  shows the rest. The values in the card's sentence show as plain text, without formatting.
- **Undo in Auto deletes a draft that the assistant was the last to save.** If a person saved the
  draft after the assistant, Undo changes nothing and says so.
