---
"@volvel/sdk": patch
---

### For tenant developers

- **You can take over a shared dashboard whose owner was removed from the tenant.** Before, nobody
  was able to change or delete it. Press **Take over…** on **Dashboards**, or on the dashboard. You
  need `workspace:write` and `dashboard:write` in the workspace, and the dashboard must be shared
  with you. It becomes yours, and the same people see it. You cannot give it back: if the earlier
  owner is added again, the dashboard stays yours.
