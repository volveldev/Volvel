---
"@volvel/sdk": minor
---

### For operators

- **A clone with Safety off asks for more permissions.** It copies the secret values, connection credentials and data source passwords of the workspace. It now also needs `data_source:write` there. When the workspace is a production workspace, it also needs `promotion:write` there. A role that cloned with Safety off before can be refused now. Add these permissions to the role, or clone with Safety on.
- **A clone asks for its permissions again when it starts copying.** If someone loses one of them while the clone waits its turn, the clone stops and names the permission. Nothing is copied.
- **A clone that fails gives its reason in plain words.** An unexpected error shows "An unexpected error stopped it. The instance's log has the details." The error itself is in the instance's log.
