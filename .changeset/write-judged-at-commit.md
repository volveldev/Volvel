---
"@volvel/sdk": patch
---

### For tenant developers

- **A change that matters is judged by the caller's access when it is made, not only when it was asked.** Giving or taking a role, changing members, groups, roles or service accounts, setting a secret, a connection or a data source, deciding an approval, deploying, promoting, and changing the settings of the tenant or a workspace each check the caller's permission again inside their own transaction. If someone takes that permission away while the request is under way, the request now answers as it would have if it came after: 403, or 404 when the caller is no longer in the tenant. Before, it went through. Writing rows, saving drafts and starting runs are checked as before, only when the request comes in. A deploy waits for a change to access in the same tenant to finish, and holds one back, only when it brings roles or bindings.
