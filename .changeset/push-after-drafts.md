---
"@volvel/sdk": patch
---

### For operators

- **A push after Push with drafts leaves the work of the drafts on the branch.** Before, if a draft renamed or moved a resource, the next push failed. If a draft deleted a resource, the next push put its file back. Now, while the drafts are saved, a push leaves alone the files that they wrote and removed. After you delete the drafts, the next push makes the branch the same as what is deployed.
- **A push that would leave files that do not build says what you can do.** The message names the files. It then says how to correct them, in the console or on the branch.
