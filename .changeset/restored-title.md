---
"@volvel/sdk": patch
---

### For tenant developers

- **Restore gives a draft its title back.** Before, a draft that you restored from **History** came
  back without the title that you gave it. Saves from before this update have no title in the
  history. When you restore one of those, check the title before you deploy.
- **When Volvel refuses to restore a draft, it now says what to do.** Another resource can have the
  path that the draft had. Before, the message told you to choose another path, but a restore has no
  path to choose. Now it tells you to rename or delete the other resource first.
