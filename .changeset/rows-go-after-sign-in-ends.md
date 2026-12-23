---
"@volvel/sdk": patch
---

### For operators

- **An app says when you are not signed in any more.** A message offers **Sign in again** in a new tab. When you come back to the page, it goes on from where you were. What you typed in a form that is still open stays there. Before, each part of the page said "The interface was not found."
- **Old rows do not stay after such a refresh.** The rows and the open record go from the page. If you typed something that was not saved, a message says so. After a short failure, such as a lost network, the last rows stay, as before.
- **A list in the console follows the same rule.** When a list or the rows of a table can no longer be read, the console shows the reason and not the old rows.

### For tenant developers

- **A widget of your own gets the state `forbidden` when the person is not signed in any more.** Its `message` says so, and the widget gets no rows. When the thing it reads is not there, it gets `failed` and no rows. For any other failure it keeps its last rows.
