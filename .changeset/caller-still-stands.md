---
"@volvel/sdk": patch
---

### For operators

- **A change stops when its API key or session ends while it runs.** This applies to changes to access, credentials, deployments and settings. Volvel now checks the key or the console session again just before it saves the change. If the key was revoked, or the person signed out, the answer is 401. Nothing is changed.
- **A disabled account does not finish a change it had started.** You can disable a person, or a service account of the instance. The same check then refuses their change. A clone that they started fails, and copies nothing. A run that already started goes on.
