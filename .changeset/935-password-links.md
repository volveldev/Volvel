---
"@volvel/sdk": patch
---

### For operators

- **All members says why you cannot create a password reset link.** The button is gray until you have
  operator access open to every tenant the member belongs to. Its reason names those tenants.
  Before, the button answered that the member was not found.
- **A password link's page says when there were too many tries.** It tells the person to wait one
  minute, and has a button to try again. Before, its title was "Nothing to set here". The
  portal's sign-in pages say it on a page of their own too, in place of one line of plain text.
- **A password reset link has the same question, dialog and words for a member and for an end user.**
  In End users the action is now called "Create a password reset link", and it asks before it
  replaces a link you made earlier.

### For tenant developers

- **The console does not ask for drafts that are not there.** Before, the browser's console
  showed a 404 error each time you opened a script, a flow, a model or another resource
  without a draft.
- **You can ask the API for the draft at one path.** `GET …/drafts?path=<path>` lists only that
  draft. The list is empty when there is no draft there, or none you may see.
