---
"@volvel/sdk": patch
---

### For operators

- **A chart that you add as soon as the app builder opens can be published.** Before, the chart did not know the columns of its table yet, so it had nothing to break the numbers down by. The builder said "1 to fix", and **Publish** stayed off. The chart now gets its columns when they arrive, if you changed nothing in it. The same is true for a pivot table and a list, and on dashboards.
