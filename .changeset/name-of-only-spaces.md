---
"@volvel/sdk": patch
---

### For operators

- **A name cannot be only spaces.** Before, the API took such a name for a tenant or a workspace, and lists showed an entry with nothing to read. Now the API removes the spaces around a name and then checks it, as the console does. This is also for the names of groups, service accounts, API keys, dashboards, saved views and sign-in providers. Names that are saved already stay as they are.
