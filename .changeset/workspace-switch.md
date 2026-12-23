---
"@volvel/sdk": patch
---

### For operators

- **When you switch to another workspace, the console no longer shows the lists of the last one.** On
  a slow connection, a list showed the rows of the last workspace until its own rows arrived. If you
  deleted or changed a row in that time, the console did it in the new workspace. For example, you
  switched from a dev workspace to production and deleted a secret, and a secret with the same name
  was deleted in production. This was true for secrets, variables, connections and data sources: the
  console finds them by name. The list now says that it is loading
  until its own rows arrive.
- **A new value that you typed for a secret does not go to another workspace.** If you went to the
  page of a secret with the same name in another workspace, with Back or a link, the value stayed in
  the field. A save then put it there. The console now asks before you leave a value that is not
  saved.
- **If you think that this happened to you, look at the audit log.** Each entry names the workspace
  in which something was deleted or replaced.
