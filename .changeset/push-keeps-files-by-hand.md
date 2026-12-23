---
"@volvel/sdk": patch
---

### For tenant developers

- **A push from Git sync no longer replaces a file or a symlink that you made by hand.** Before, a
  file with the name of a folder that the push writes to, such as `platform/orders`, was replaced by
  that folder. A folder with the name of a file was replaced too, with everything in it. The push said
  that it was done. It now writes nothing and names the path. Rename or remove what is there, and push
  again. The release branch and the branch for the tenant's access are kept in the same way. For the
  access branch, the reason is only in the log of the server.
- **To get back a file that such a push replaced, look in the history of the branch.** The commit
  before the push still has it.
