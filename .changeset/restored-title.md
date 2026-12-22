---
"@volvel/sdk": patch
---

### For tenant developers

- **Restore gives a draft its title back.** Before, a draft that you restored from **History** came
  back without the title that you gave it. A version that was saved before this update has no title
  in the history. When you restore one, the draft keeps the title that it has now. If the draft was
  deleted, the resource keeps the title that it was deployed with, and a new one has none.
- **When Volvel refuses to restore a draft, it now says what to do.** Another resource can have the
  path that the draft had. Before, the message told you to choose another path, but a restore has no
  path to choose. Now it tells you to rename or delete the other resource first.
