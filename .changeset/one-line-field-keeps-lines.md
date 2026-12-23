---
"@volvel/sdk": patch
---

### For operators

- **A field that shows a stored text of several lines keeps its lines.** Before, a field of one line joined them, and the first change saved the text as one line. This was so for the default of a text column and for the input of a flow or a script. The field now shows such a text in a larger box, where **Enter** makes a new line. A text of one line looks and works as before.
