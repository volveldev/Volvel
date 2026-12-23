---
"@volvel/sdk": patch
---

### For tenant developers

- **The console asks only for what you can read on the overviews, Members, Dashboards and Deploy.**
  Before, these screens also asked for parts that your role does not give you, and the browser
  logged an error for each. Where a part is missing, the screen now says so and names the
  permission.
- **If you cannot see all drafts, Deploy tells you.** Before, it said that nothing was waiting, also
  when the workspace had drafts of a kind that you cannot read.
