---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant knows what you may do before it tries.** Its instructions carry a short summary
  of what your roles allow in the workspace you have open: per area (reading, drafting flows,
  scripts, tables, pages and docs, queries in SQL, running, starting, canceling, pausing
  triggers, deciding approvals, reading data sources, setting up data sources and connections,
  your own dashboards, deleting), yes, no, or only some paths, with the reason when it is no: the
  permission you lack, a production workspace, which takes no drafts, or the tenant's switch for
  code written in the console. It is
  not offered a tool you can never use there, such as a script's draft without `code:write`, or
  any draft in a production workspace. A new `can_i` tool, and `describe`, say whether you may
  read, run, start, draft or delete one path, and why not, without trying it. When you may not do
  something, it says so and that a tenant admin grants permissions, rather than proposing a card
  that would be refused. It is never more than you have: every tool still checks your permissions
  when it runs, and a refusal still gives the instance's words.
