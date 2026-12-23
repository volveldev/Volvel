---
"@volvel/sdk": patch
---

### For tenant developers

- **A deploy says which apps and widgets really changed.** Before, a change to one script made every
  app of files and every custom widget count as "updated", in the preview, the deploy and the
  promotion. A changed file of an app, with no change to a script, counted as "unchanged". Volvel now
  compares the files of each app and widget. (#1200)
- **The groups that a widget is given come in the order of its rows.** This is the list `groups`, with
  how many rows each group has. It came in no fixed order. A choice now comes as its table lists the
  values, and the group with no value is last. (#1202)
