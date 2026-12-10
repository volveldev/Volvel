---
"@volvel/sdk": patch
---

### For tenant developers

- **Rules decide with no rule stays chosen on a model's Access tab.** Choosing Rules decide and
  keeping no rule writes the same `rules: []` as Only the all-rows permission, so the tab used to
  switch to Only the all-rows permission by itself when it opened again. Now the card stays chosen
  while you work, through other tabs, Undo and saves, and says that with no rule it is the same as
  Only the all-rows permission. After a reload the model opens on Only the all-rows permission,
  as the card told you.
