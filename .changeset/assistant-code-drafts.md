---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant asks before it saves a script or a code model, also in Auto.** A worker runs the code of such a draft to read its input and output. The card now says so. In Auto, the assistant still saves other drafts by itself.
- **A card of the assistant shows each value whole.** A long value shows 12 lines, and **Show all** shows the rest. The values in the card's sentence show as plain text, without formatting.
- **Undo in Auto deletes only the draft that the assistant saved.** If a person saved the draft again, Undo changes nothing and says so.
