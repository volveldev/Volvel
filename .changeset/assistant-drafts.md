---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant drafts flows, scripts and tables, and never deploys them.** Ask "make a flow
  that asks a manager to approve any order over $5,000" or "add a `notes` column to `suppliers`"
  and the assistant proposes a draft: a card says what it will save ("Save a draft of the flow
  `inventory/large-orders` (new). Nothing changes in the running workspace until someone deploys
  it.") with the change as a diff of the file `volvel pull` writes. Nothing is saved until you
  press **Do it**. It saves the same draft the editor would, with the editor's checks:
  `resource:write`, `code:write` for a script, a dev workspace only, and the draft you saw. If
  someone saved the draft after the card was made, **Do it** is refused in the editor's words
  ("Someone else saved this draft after you opened it…") and the assistant offers to propose it
  again from their version. Afterwards it lists the editor's problems and what a deploy would
  refuse, and links to the draft in its editor, at the first problem's step. A table's draft
  reaches the database only when someone deploys it from the Deploy screen.
- **The flow editor's problems and the assistant's are the same list.** The checks the flow
  editor draws moved into one shared checker, so a draft the assistant saves is described in
  exactly the words the editor uses. The editor shows the same problems as before.
