---
"@volvel/sdk": minor
---

### For operators

- **A clone with Safety off needs more permissions.**
  Such a clone copies the secret values, connection credentials and data source passwords of the
  workspace. It now also needs `data_source:write` there, and `promotion:write` when it is a
  production workspace. A role that cloned with Safety off before can be refused now, so add these
  permissions to the role, or clone with Safety on.
- **A clone checks its permissions again when it starts copying.**
  If someone loses one of them while the clone waits its turn, the clone stops and names the
  permission. Nothing is copied.
- **A clone that fails gives its reason in plain words.**
  For an unexpected error, it shows "An unexpected error stopped it. The instance's log has the
  details." The error itself is in the instance's log.
