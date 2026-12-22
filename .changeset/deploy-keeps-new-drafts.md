---
"@volvel/sdk": patch
---

### For tenant developers

- **`volvel deploy` no longer deletes a draft that you did not pull.** `volvel pull` takes the
  drafts of the console into your folder, and `volvel deploy` then removes those drafts. When a
  draft was deleted or deployed after your pull, and another person started a new one, the deploy
  removed the new one. Now the new draft stays. You do not have to update the CLI for this.
- **History also keeps the drafts that a deploy took.** Before, a draft was gone after the deploy.
  Now **History** lists it, and **Restore** makes it the draft again. The revision number of a new
  draft goes on from the last one of that resource, and does not start at 1 again.
