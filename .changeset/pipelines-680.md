---
"@volvel/sdk": patch
---

### For tenant developers

- **How a model updates its table is one choice of five.** In the model editor, the rail's
  **How it updates** sentence opens a popover beside it: **Rebuild the whole table**, **Add new
  rows**, **Rewrite recent days**, **Update rows by key** or **Keep every version**, with the
  details of the one you pick. A live line and a strip of this month's days say what the next
  run rewrites, from what the last run kept ("The next run rewrites Dec 6 to now: 2 days before
  the newest day it has, Dec 8."). **Store by** offers Nothing, Day, Week and Month, in UTC. The
  footer names the keys it writes; nothing is renamed in the file. A combination of keys the five
  options cannot say is shown as the file has it, "Set in the file".
- **Every page says a model's updates in the same words.** The rail, the pipelines list, a
  pipeline's page, a derived table's page, a run's page and the assistant's card now say "Rebuilds
  the whole table.", "Adds rows.", "Rewrites the last 2 days, by day, stored by month.", "Updates
  rows by day + clinic." or "Keeps every version by code.", in place of "Replaces all rows." and
  "Merges on day.". The new-model page's **Write mode** is now **How it updates**, with the same
  option names.
