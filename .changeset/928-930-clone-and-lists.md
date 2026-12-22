---
"@volvel/sdk": patch
---

### For tenant developers

- **The clone dialog says what Safety needs before you submit.** If you do not have a permission
  that a copy with Safety off needs, **Off** is gray, and the text under the field names the
  permission. On a phone, the field shows its whole value.
- **Volvel refuses a clone that you cannot finish, and makes no empty workspace.** A copy also gets
  the roles and bindings of the workspace. If you do not have the permission to make them in a new
  workspace, the refusal names that permission. If a clone fails later, the dialog says how to
  delete the empty workspace.
- **Lists keep their words whole.** On **Data sources** and in other lists with folders, a narrow
  column no longer breaks a word in two. If a table on a phone has more columns than fit, such as
  the preview under **See it as**, it scrolls sideways.

### For operators

- **Database locations has no empty cells.** A location without a description says "Not said", and
  one whose address Volvel cannot read says so in its row.
