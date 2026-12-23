---
"@volvel/sdk": patch
---

### For operators

- **A clone that a restart cut off now ends.** Before, it stayed "running", and nobody could delete the
  copy or the workspace that it was copied from. Now Volvel sees that the process which made the clone
  is gone, and says that the clone failed and why. This takes some seconds after the start, or about a
  minute when a machine lost its network. You can then delete both workspaces. A clone that is still
  copying is left alone, however long it takes. Clones that an earlier version left as "running" end
  too, after you update.
- **A clone that fails removes the files that it had copied.** For a tenant with its own database, it
  also removes the tables that it had made there.
- **A replica opens one more database connection while it clones workspaces.** It is not one of
  `DATABASE_POOL_SIZE`. If you keep the number of connections close to the limit of your database, leave
  room for it.
