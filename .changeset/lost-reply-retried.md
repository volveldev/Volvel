---
"@volvel/sdk": patch
---

### For operators

- **A reply of the assistant that Volvel could not finish is kept.** When Volvel stops while the assistant writes, the text written so far stays in the conversation, marked as cut off. Before, that text could be lost if the database failed at the same moment.
