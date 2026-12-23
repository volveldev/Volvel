---
"@volvel/sdk": patch
---

### For operators

- **A page shows and changes only the record that is open.** Some pages kept something of the last
  record when Back, Forward or a link led directly to another one. A save then changed the wrong
  one: a new value for one secret replaced the value of another, or a service account got the name
  and the description of the last one. On a slow connection, **Delete** on a service account of the
  instance asked about the last one and deleted the one that was opening. These pages now start
  empty for each record.
- **If you think that this happened to you, look at the audit log.** It names each secret that was
  set and each service account that was changed or deleted.
- **A question before something is deleted or stopped names the workspace.** It also says whether
  the workspace is dev or production. Before, "Delete the secret STRIPE_KEY?" was the same in both.
- **What a person or a group sees is never shown under another name.** On a slow connection, "See it
  as" in the row rules, the access of a member and the tools of an agent showed the last choice
  until the new one arrived. The bar at the top did the same with drafts and versions after a
  switch to another workspace.
- **The Git and Alerts pages ask before you leave what is not saved.** On the Git page, this is your
  commit message and your choices for conflicts.
- **A new key is shown with the name of its account.** The box with the key of a service account
  names the account. The box with the credential of a worker names its pool.
