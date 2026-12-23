---
"@volvel/sdk": patch
---

### For operators

- **A second click starts no second run.** If you selected **Fire now** on a schedule two times
  quickly, it ran two times. The same was true for **Run again with the same input**. The button now
  shows that it works, and a second click does nothing until the first one has its answer.
- **A second click makes no second link.** This is true for **Create a password reset link** and **New
  invitation link** of an end user. A new link stops the one before it.
- **End access says when the access did not end.** An operator can open access to a tenant for a
  service account of the instance. If the request to end it failed, the page said nothing. The row
  now stays and says why.
- **A message in the corner no longer covers the buttons of a side panel.** It now stays above them.
  Before, you had to close a message about an error before you could click **Fire now** again.
- **A screen reader can read a message about an error while a side panel or a dialog is open.** The
  message was on the screen, but hidden from the screen reader.
